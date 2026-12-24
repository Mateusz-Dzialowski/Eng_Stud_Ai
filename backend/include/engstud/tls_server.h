#pragma once

#include "engstud/config.h"
#include "engstud/db.h"
#include "engstud/english_words.h"
#include "engstud/handles.h"
#include "engstud/llm_client.h"

#include <openssl/ssl.h>

#include <atomic>
#include <condition_variable>
#include <cstddef>
#include <deque>
#include <filesystem>
#include <map>
#include <memory>
#include <mutex>
#include <optional>
#include <semaphore>
#include <string>
#include <string_view>
#include <thread>
#include <vector>

namespace engstud {

// RAII deleters for OpenSSL handles.
struct SslCtxDeleter {
    void operator()(SSL_CTX* ctx) const noexcept {
        if (ctx) {
            SSL_CTX_free(ctx);
        }
    }
};

struct SslDeleter {
    void operator()(SSL* ssl) const noexcept {
        if (ssl) {
            SSL_free(ssl);
        }
    }
};

using SslCtxPtr = std::unique_ptr<SSL_CTX, SslCtxDeleter>;
using SslPtr = std::unique_ptr<SSL, SslDeleter>;

// Status returned by incremental HTTP/1.1 request parsing.
enum class HttpParseStatus {
    Complete,
    Incomplete,
    Malformed,
    HeaderTooLarge,
    BodyTooLarge
};

// Parsed HTTP/1.1 request (Connection: close, no chunked request encoding).
// Header keys are normalized to lowercase ASCII (e.g. "host", "content-length").
// query does not include the leading '?'.
struct HttpRequest {
    std::string method;
    std::string path;
    std::string query;
    std::map<std::string, std::string> headers;
    std::string body;
};

struct HttpParseResult {
    HttpParseStatus status = HttpParseStatus::Incomplete;
    HttpRequest request;
};

// HTTP/1.1 response to serialize back over TLS.
struct HttpResponse {
    int status_code = 200;
    std::string reason = "OK";
    std::string content_type = "application/json; charset=utf-8";
    std::string body;
};

// Resolved static file path and MIME type inside static_root.
struct StaticFileMatch {
    std::filesystem::path file_path;
    std::string mime_type;
};

// Parses a raw HTTP/1.1 request buffer.
// Normalizes header names to lowercase ASCII and enforces max_header_bytes / max_body_bytes.
// Rejects Transfer-Encoding as well as duplicate, negative, non-numeric, or overflowing
// Content-Length headers with HttpParseStatus::Malformed.
// Returns HttpParseStatus::Incomplete when headers or body have not arrived in full yet.
HttpParseResult parse_http_request(
    std::string_view raw,
    std::size_t max_header_bytes = 16384,
    std::size_t max_body_bytes = 65536
);

// Serializes an HttpResponse as an HTTP/1.1 message with Connection: close and Content-Length.
// Every response also carries X-Content-Type-Options: nosniff (the browser must not guess the
// file type) and X-Frame-Options: DENY (no other page may show the app inside a frame).
std::string serialize_http_response(const HttpResponse& resp);

// Safely maps a request URL path to an existing regular file under static_root.
// Decodes percent-encoding (rejecting malformed %XX sequences), rejects NUL bytes,
// backslashes, directory targets, and path traversal attempts (including symlink escapes)
// using std::filesystem::weakly_canonical.
// Rejects "/api" and "/api/..." AFTER percent-decoding and normalization.
// Allowed extensions: .html, .js, .mjs, .css, .json, .svg, .png, .jpg, .jpeg,
// .webp, .ico, .woff2, .txt.
// For non-API extensionless paths that do not exist, falls back to static_root/index.html
// only if it exists as a regular file. Missing assets with extensions return std::nullopt.
std::optional<StaticFileMatch> resolve_static_path(
    const std::filesystem::path& static_root,
    std::string_view url_path
);

// HTTPS server using POSIX sockets, OpenSSL, a fixed worker pool, and a semaphore
// ensuring at most one concurrent request reaches the local Gemma 4 model.
// Construction does NOT load TLS certificates or bind a socket; start() performs those steps
// so handle_request() can be unit-tested with an in-memory ILlmClient fake.
// Signal handlers should only flip an atomic flag and never call stop() directly.
class TlsServer {
public:
    TlsServer(ServerConfig config, Database& db, ILlmClient& llm);
    ~TlsServer();

    TlsServer(const TlsServer&) = delete;
    TlsServer& operator=(const TlsServer&) = delete;
    TlsServer(TlsServer&&) = delete;
    TlsServer& operator=(TlsServer&&) = delete;

    // Dispatches a parsed request through the REST API or static file handler.
    // Acquires llm_gate_ via SemaphoreTryGuard for LLM routes so exceptions always release it.
    HttpResponse handle_request(const HttpRequest& req);

    // Loads TLS certificates, binds the listening socket, and runs until stop() is called.
    void start();

    // Requests shutdown of the accept loop and wakes all worker threads.
    void stop();

private:
    ServerConfig config_;
    Database& db_;
    ILlmClient& llm_;
    std::atomic<bool> running_{false};
    std::atomic<bool> stop_requested_{false};

    // Declared BEFORE workers_ so threads are joined before ssl_ctx_, llm_gate_,
    // or the connection queue are destroyed (reverse member destruction order).
    SslCtxPtr ssl_ctx_;
    std::counting_semaphore<1> llm_gate_{1};
    // Loads the dictionary at the first word check. Uses config_, which is declared above.
    EnglishWords english_words_{config_.dictionary_path};
    std::mutex queue_mutex_;
    std::condition_variable_any queue_cv_;
    std::deque<Fd> conn_queue_;
    std::vector<std::jthread> workers_;
};

}  // namespace engstud
