// Unit tests for the HTTP helpers and static path resolution declared in tls_server.h.
//
// Negative cases first run a positive "control" call. Without it, a stub that
// always returns std::nullopt would make every rejection test pass by accident.

#include "engstud/handles.h"
#include "engstud/json_util.h"
#include "engstud/tls_server.h"
#include "tests.h"

#include <chrono>
#include <cctype>
#include <cstddef>
#include <filesystem>
#include <fstream>
#include <initializer_list>
#include <map>
#include <optional>
#include <random>
#include <semaphore>
#include <stdexcept>
#include <string>
#include <string_view>
#include <system_error>

namespace {

namespace fs = std::filesystem;
using engstud::test::TestContext;
using namespace std::string_view_literals;

// Unique temporary directory, removed with all its content by the destructor (RAII).
class TempDir {
public:
    TempDir() {
        std::random_device random;
        for (int attempt = 0; attempt < 16; ++attempt) {
            fs::path candidate =
                fs::temp_directory_path() / ("engstud_static_" + std::to_string(random()));
            // create_directory returns false when the directory already exists.
            if (fs::create_directory(candidate)) {
                path_ = candidate;
                return;
            }
        }
        throw std::runtime_error("cannot create a unique temporary directory");
    }

    ~TempDir() {
        // The error_code overload never throws, which is required in a destructor.
        // remove_all deletes symlinks themselves and does not follow them.
        std::error_code ignored;
        fs::remove_all(path_, ignored);
    }

    TempDir(const TempDir&) = delete;
    TempDir& operator=(const TempDir&) = delete;

    const fs::path& path() const noexcept { return path_; }

private:
    fs::path path_;
};

void write_file(const fs::path& path, std::string_view content) {
    std::ofstream out(path, std::ios::binary);
    out << content;
    out.close();
    if (!out) {
        throw std::runtime_error("cannot write test file: " + path.string());
    }
}

// Layout:
//   <base>/root/            static root
//   <base>/secret.html      real traversal target one level above the root
//   <base>/secret           real extensionless traversal target
//   <base>/outside/         target of the symlinks placed inside the root
void create_fixture(const fs::path& base) {
    const fs::path root = base / "root";
    const fs::path outside = base / "outside";
    fs::create_directories(root / "assets");
    fs::create_directories(root / "api");
    fs::create_directories(outside);

    write_file(root / "index.html", "<!doctype html><title>index</title>");
    write_file(root / "assets" / "app.js", "console.log('app');");
    write_file(root / "assets" / "style.css", "body { margin: 0; }");
    write_file(root / "notes.txt", "notes");
    // These exist on purpose: rejection must come from the rules, not from a missing file.
    write_file(root / "secret.env", "KEY=dummy");
    write_file(root / "file.exe", "MZ");
    write_file(root / "api" / "data.js", "api");

    write_file(base / "secret.html", "secret");
    write_file(base / "secret", "secret");
    write_file(outside / "secret.html", "secret");

    // Allowed extension, so only the symlink check can reject these.
    fs::create_symlink(outside / "secret.html", root / "leak.html");
    fs::create_directory_symlink(outside, root / "linkdir");
}

bool same_path(const fs::path& left, const fs::path& right) {
    // weakly_canonical resolves symlinks such as /var -> /private/var on macOS.
    return fs::weakly_canonical(left) == fs::weakly_canonical(right);
}

// Throws so that run_case records a FAIL when the control request does not work.
void require_control(const fs::path& root) {
    if (!engstud::resolve_static_path(root, "/index.html")) {
        throw std::runtime_error("control failed: /index.html was not resolved");
    }
}

void expect_file(
    TestContext& ctx,
    const fs::path& root,
    std::string_view url,
    const fs::path& expected,
    std::initializer_list<std::string_view> mime_prefixes
) {
    const std::string label = "resolve " + std::string(url);
    ctx.run_case(label, [&] {
        const auto match = engstud::resolve_static_path(root, url);
        ctx.check(match.has_value(), label + ": has a match");
        if (!match) {
            return;
        }
        ctx.check(same_path(match->file_path, expected), label + ": file path");

        // Prefix match, so an optional "; charset=..." suffix is accepted.
        bool mime_ok = false;
        for (const std::string_view prefix : mime_prefixes) {
            mime_ok = mime_ok || std::string_view(match->mime_type).starts_with(prefix);
        }
        ctx.check(mime_ok, label + ": MIME type, got '" + match->mime_type + "'");
    });
}

void expect_rejected(
    TestContext& ctx,
    const fs::path& root,
    std::string_view label,
    std::string_view url
) {
    ctx.run_case(label, [&] {
        require_control(root);
        ctx.check(!engstud::resolve_static_path(root, url).has_value(), label);
    });
}

void test_resolve_allowed(TestContext& ctx, const fs::path& root) {
    const fs::path index = root / "index.html";
    const fs::path app = root / "assets" / "app.js";

    expect_file(ctx, root, "/", index, {"text/html"});
    expect_file(ctx, root, "/index.html", index, {"text/html"});
    expect_file(ctx, root, "/assets/app.js", app,
                {"text/javascript", "application/javascript"});
    expect_file(ctx, root, "/assets/style.css", root / "assets" / "style.css", {"text/css"});
    expect_file(ctx, root, "/assets/app%2Ejs", app,
                {"text/javascript", "application/javascript"});
    expect_file(ctx, root, "/cards", index, {"text/html"});
    expect_file(ctx, root, "/decks/42/review", index, {"text/html"});
}

void test_resolve_query_string(TestContext& ctx, const fs::path& root) {
    // The header does not say whether a query may be passed here (HttpRequest keeps it
    // separately). Both rejecting it and ignoring it are accepted; another file is not.
    ctx.run_case("query string never selects another file", [&] {
        require_control(root);

        const auto plain = engstud::resolve_static_path(root, "/assets/app.js?v=123");
        ctx.check(!plain || same_path(plain->file_path, root / "assets" / "app.js"),
                  "query string: ignored or rejected");

        const auto evil = engstud::resolve_static_path(root, "/assets/app.js?f=/../../secret.html");
        ctx.check(!evil || same_path(evil->file_path, root / "assets" / "app.js"),
                  "query string with traversal: no escape");
    });
}

void test_resolve_missing_asset(TestContext& ctx, const fs::path& root) {
    ctx.run_case("missing asset has no SPA fallback", [&] {
        require_control(root);
        const auto match = engstud::resolve_static_path(root, "/assets/missing.js");
        ctx.check(!match.has_value(), "missing .js must return nullopt");
    });
}

void test_resolve_rejected(TestContext& ctx, const fs::path& root) {
    expect_rejected(ctx, root, "traversal /../etc/passwd", "/../etc/passwd");
    expect_rejected(ctx, root, "traversal to existing file", "/../secret.html");
    expect_rejected(ctx, root, "traversal lowercase encoded", "/%2e%2e/secret");
    expect_rejected(ctx, root, "traversal uppercase encoded", "/%2E%2E/secret");
    expect_rejected(ctx, root, "traversal encoded to existing file", "/%2e%2e/secret.html");
    expect_rejected(ctx, root, "traversal encoded slash", "/..%2fsecret.html");
    expect_rejected(ctx, root, "traversal through subdirectory", "/assets/../../secret");
    expect_rejected(ctx, root, "traversal through subdirectory to file",
                    "/assets/../../secret.html");
    expect_rejected(ctx, root, "backslash traversal", "/..\\secret");
    expect_rejected(ctx, root, "encoded backslash traversal", "/..%5csecret.html");
    // The sv suffix keeps the embedded NUL byte inside the string_view.
    expect_rejected(ctx, root, "literal NUL byte", "/index.html\0.js"sv);
    expect_rejected(ctx, root, "encoded NUL byte", "/index.html%00.js");
    expect_rejected(ctx, root, "malformed percent encoding", "/%zz");
    expect_rejected(ctx, root, "directory path", "/assets");
    expect_rejected(ctx, root, "symlinked file escape", "/leak.html");
    expect_rejected(ctx, root, "symlinked directory escape", "/linkdir/secret.html");
    expect_rejected(ctx, root, "API root path", "/api");
    expect_rejected(ctx, root, "API health path", "/api/health");
    expect_rejected(ctx, root, "API path with existing file", "/api/data.js");
    expect_rejected(ctx, root, "percent-encoded API path", "/%61pi/data.js");
    expect_rejected(ctx, root, "disallowed .env", "/secret.env");
    expect_rejected(ctx, root, "disallowed .exe", "/file.exe");
}

// Header names are case-insensitive in HTTP and the header file does not fix the
// casing of the map keys, so the lookup ignores case.
std::optional<std::string> find_header(
    const std::map<std::string, std::string>& headers,
    std::string_view name
) {
    for (const auto& [key, value] : headers) {
        if (key.size() != name.size()) {
            continue;
        }
        bool equal = true;
        for (std::size_t i = 0; i < key.size(); ++i) {
            equal = equal && std::tolower(static_cast<unsigned char>(key[i])) ==
                                 std::tolower(static_cast<unsigned char>(name[i]));
        }
        if (equal) {
            return value;
        }
    }
    return std::nullopt;
}

std::string make_post(std::string_view body) {
    return "POST /api/chat HTTP/1.1\r\n"
           "Host: localhost\r\n"
           "Content-Type: application/json\r\n"
           "Content-Length: " +
           std::to_string(body.size()) + "\r\n\r\n" + std::string(body);
}

void expect_parse_status(
    TestContext& ctx,
    std::string_view label,
    std::string_view raw,
    engstud::HttpParseStatus expected,
    std::size_t max_header_bytes = 16384,
    std::size_t max_body_bytes = 65536
) {
    ctx.run_case(label, [&] {
        const auto control = engstud::parse_http_request("GET / HTTP/1.1\r\nHost: localhost\r\n\r\n");
        if (control.status != engstud::HttpParseStatus::Complete) {
            throw std::runtime_error("control failed: minimal GET was not parsed");
        }
        const auto result = engstud::parse_http_request(raw, max_header_bytes, max_body_bytes);
        ctx.check(result.status == expected, label);
    });
}

void test_parse_valid(TestContext& ctx) {
    ctx.run_case("parse GET with query and headers", [&] {
        const auto parsed = engstud::parse_http_request(
            "GET /api/cards?limit=10&due=1 HTTP/1.1\r\n"
            "Host: 192.0.2.10:8443\r\n"
            "Accept: application/json\r\n"
            "\r\n");
        ctx.check(parsed.status == engstud::HttpParseStatus::Complete, "GET: Complete status");
        if (parsed.status != engstud::HttpParseStatus::Complete) {
            return;
        }
        const auto& req = parsed.request;
        ctx.check(req.method == "GET", "GET: method");
        ctx.check(req.path == "/api/cards", "GET: path without query");
        ctx.check(req.query == "limit=10&due=1", "GET: query without '?'");
        ctx.check(req.headers.count("host") == 1 && req.headers.at("host") == "192.0.2.10:8443",
                  "GET: lowercase host header");
        ctx.check(req.headers.count("accept") == 1 && req.headers.at("accept") == "application/json",
                  "GET: lowercase accept header");
        ctx.check(req.body.empty(), "GET: empty body");
    });

    ctx.run_case("parse POST with Content-Length and body", [&] {
        const std::string body = "{\"text\":\"line1\\r\\n\\r\\nline2\"}\r\n\r\ntail";
        const auto parsed = engstud::parse_http_request(make_post(body));
        ctx.check(parsed.status == engstud::HttpParseStatus::Complete, "POST: Complete status");
        if (parsed.status != engstud::HttpParseStatus::Complete) {
            return;
        }
        const auto& req = parsed.request;
        ctx.check(req.method == "POST", "POST: method");
        ctx.check(req.path == "/api/chat", "POST: path");
        ctx.check(req.query.empty(), "POST: empty query");
        ctx.check(find_header(req.headers, "content-length") == std::to_string(body.size()),
                  "POST: content-length header");
        ctx.check(req.body == body, "POST: exact body, including CRLF CRLF inside it");
    });

    ctx.run_case("parse body exactly at the limit", [&] {
        const auto parsed = engstud::parse_http_request(make_post("0123456789"), 16384, 10);
        ctx.check(parsed.status == engstud::HttpParseStatus::Complete && parsed.request.body == "0123456789",
                  "body == limit is accepted");
    });
}

void test_parse_rejected(TestContext& ctx) {
    using engstud::HttpParseStatus;
    const std::string long_header =
        "GET / HTTP/1.1\r\nX-Pad: " + std::string(200, 'a') + "\r\n\r\n";
    expect_parse_status(ctx, "oversized header, custom limit", long_header,
                        HttpParseStatus::HeaderTooLarge, 128);

    const std::string huge_header =
        "GET / HTTP/1.1\r\nX-Pad: " + std::string(20000, 'a') + "\r\n\r\n";
    expect_parse_status(ctx, "oversized header, default limit", huge_header,
                        HttpParseStatus::HeaderTooLarge);

    expect_parse_status(ctx, "oversized body, custom limit",
                        make_post(std::string(20, 'b')), HttpParseStatus::BodyTooLarge, 16384, 10);
    expect_parse_status(ctx, "oversized body, default limit",
                        make_post(std::string(70000, 'b')), HttpParseStatus::BodyTooLarge);

    expect_parse_status(ctx, "empty input", "", HttpParseStatus::Incomplete);
    expect_parse_status(ctx, "incomplete headers",
                        "GET / HTTP/1.1\r\nHost: localhost\r\n", HttpParseStatus::Incomplete);
    expect_parse_status(ctx, "incomplete body",
                        "POST /api/chat HTTP/1.1\r\nContent-Length: 10\r\n\r\nabc",
                        HttpParseStatus::Incomplete);
    expect_parse_status(ctx, "request line with one token", "GARBAGE\r\n\r\n",
                        HttpParseStatus::Malformed);
    expect_parse_status(ctx, "request line without version", "GET /\r\n\r\n",
                        HttpParseStatus::Malformed);
    expect_parse_status(ctx, "empty request line", "\r\n\r\n", HttpParseStatus::Malformed);
    expect_parse_status(ctx, "non-numeric Content-Length",
                        "POST /api/chat HTTP/1.1\r\nContent-Length: abc\r\n\r\n",
                        HttpParseStatus::Malformed);
    expect_parse_status(ctx, "negative Content-Length",
                        "POST /api/chat HTTP/1.1\r\nContent-Length: -5\r\n\r\n",
                        HttpParseStatus::Malformed);
    expect_parse_status(ctx, "duplicate Content-Length",
                        "POST /api/chat HTTP/1.1\r\nContent-Length: 2\r\nContent-Length: 2\r\n\r\nhi",
                        HttpParseStatus::Malformed);
    expect_parse_status(ctx, "Transfer-Encoding chunked rejected",
                        "POST /api/chat HTTP/1.1\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n\r\n",
                        HttpParseStatus::Malformed);
}

class FakeLlmClient final : public engstud::ILlmClient {
public:
    bool throw_next = false;
    int calls = 0;
    std::string content = R"({"reply_en":"Hi!","correction_pl":"","corrected_sentence":""})";
    std::string finish_reason = "stop";

    engstud::LlmResponse chat(
        const std::vector<engstud::ChatMessage>&,
        const engstud::LlmOptions&
    ) override {
        ++calls;
        if (throw_next) {
            throw_next = false;
            throw std::runtime_error("simulated LLM timeout");
        }
        engstud::LlmResponse resp;
        resp.content = content;
        resp.finish_reason = finish_reason;
        return resp;
    }

    bool is_available() override { return true; }
};

void test_semaphore_guard_and_handle_request(TestContext& ctx) {
    ctx.run_case("SemaphoreTryGuard releases on exception", [&] {
        std::counting_semaphore<1> sem{1};
        bool threw = false;
        try {
            engstud::SemaphoreTryGuard guard(sem, std::chrono::milliseconds(50));
            ctx.check(guard.acquired(), "guard acquires free semaphore");
            throw std::runtime_error("boom");
        } catch (const std::runtime_error&) {
            threw = true;
        }
        ctx.check(threw, "exception propagated");
        engstud::SemaphoreTryGuard second(sem, std::chrono::milliseconds(50));
        ctx.check(second.acquired(), "semaphore released after exception");
    });

    ctx.run_case("TlsServer::handle_request unknown API returns 404", [&] {
        engstud::ServerConfig cfg;
        engstud::Database db(":memory:");
        FakeLlmClient llm;
        engstud::TlsServer server(cfg, db, llm);

        engstud::HttpRequest req;
        req.method = "GET";
        req.path = "/api/does-not-exist";
        const auto resp = server.handle_request(req);
        ctx.check(resp.status_code == 404, "unknown API route returns 404");
    });

    ctx.run_case("TlsServer::handle_request releases LLM gate after exception", [&] {
        engstud::ServerConfig cfg;
        engstud::Database db(":memory:");
        FakeLlmClient llm;
        llm.throw_next = true;
        engstud::TlsServer server(cfg, db, llm);

        engstud::HttpRequest req;
        req.method = "POST";
        req.path = "/api/tutor/chat";
        req.headers["content-type"] = "application/json";
        req.body = R"({"message":"Hello tutor"})";

        const auto first = server.handle_request(req);
        ctx.check(first.status_code >= 500, "LLM error yields 5xx response");
        const auto second = server.handle_request(req);
        ctx.check(second.status_code == 200, "subsequent LLM request succeeds (gate released)");
    });
}

// Checks the framing of a serialized response: status line, headers, blank line, body.
void check_serialized(
    TestContext& ctx,
    const engstud::HttpResponse& resp,
    const std::string& label
) {
    const std::string out = engstud::serialize_http_response(resp);
    const std::string status_line =
        "HTTP/1.1 " + std::to_string(resp.status_code) + " " + resp.reason + "\r\n";
    ctx.check(out.starts_with(status_line), label + ": status line");

    const std::size_t blank = out.find("\r\n\r\n");
    ctx.check(blank != std::string::npos, label + ": blank line after headers");
    if (blank == std::string::npos) {
        return;
    }
    // Keep the CRLF of the last header so every header line ends the same way.
    const std::string head = out.substr(0, blank + 2);
    const auto has_line = [&head](const std::string& line) {
        return head.find("\r\n" + line + "\r\n") != std::string::npos;
    };
    ctx.check(has_line("Content-Type: " + resp.content_type), label + ": Content-Type");
    ctx.check(has_line("Content-Length: " + std::to_string(resp.body.size())),
              label + ": Content-Length");
    ctx.check(has_line("Connection: close"), label + ": Connection: close");
    ctx.check(out.substr(blank + 4) == resp.body, label + ": exact body bytes");
}

// Every answer (API, static file, error) goes through serialize_http_response.
void test_security_headers(TestContext& ctx) {
    ctx.run_case("security headers in every response", [&] {
        engstud::HttpResponse ok;
        ok.body = "{}";
        engstud::HttpResponse missing;
        missing.status_code = 404;
        missing.reason = "Not Found";
        for (const engstud::HttpResponse& resp : {ok, missing}) {
            const std::string out = engstud::serialize_http_response(resp);
            const std::string head = out.substr(0, out.find("\r\n\r\n") + 2);
            const std::string label = "status " + std::to_string(resp.status_code);
            ctx.check(head.find("\r\nX-Content-Type-Options: nosniff\r\n") != std::string::npos,
                      label + ": X-Content-Type-Options: nosniff");
            ctx.check(head.find("\r\nX-Frame-Options: DENY\r\n") != std::string::npos,
                      label + ": X-Frame-Options: DENY");
        }
    });
}

void test_serialize(TestContext& ctx) {
    ctx.run_case("serialize default 200 response", [&] {
        engstud::HttpResponse resp;
        resp.body = "{\"ok\":true}";
        check_serialized(ctx, resp, "200");
    });

    ctx.run_case("serialize 404 with binary and UTF-8 body", [&] {
        engstud::HttpResponse resp;
        resp.status_code = 404;
        resp.reason = "Not Found";
        resp.content_type = "text/plain; charset=utf-8";
        // Explicit length keeps the NUL byte; "\xC5\x82" is one two-byte UTF-8 letter.
        resp.body = std::string("a\0b\r\n\r\n\xC5\x82", 9);
        check_serialized(ctx, resp, "404");
    });

    ctx.run_case("serialize empty body", [&] {
        const engstud::HttpResponse resp;
        check_serialized(ctx, resp, "empty body");
    });
}

// Sends one POST to a fresh server with an in-memory database.
// content_type == std::nullopt means that the header is missing.
void expect_post_status(
    TestContext& ctx,
    const std::string& path,
    const std::optional<std::string>& content_type,
    int expected_status
) {
    const std::string label =
        "POST " + path + " with Content-Type " + content_type.value_or("(missing)");
    ctx.run_case(label, [&] {
        engstud::ServerConfig cfg;
        engstud::Database db(":memory:");
        FakeLlmClient llm;
        engstud::TlsServer server(cfg, db, llm);

        engstud::HttpRequest req;
        req.method = "POST";
        req.path = path;
        if (content_type) {
            req.headers["content-type"] = *content_type;
        }
        // A valid card, so only the Content-Type can be the reason for a rejection.
        req.body = R"({"front":"apple","back":"jablko"})";

        const auto resp = server.handle_request(req);
        ctx.check(resp.status_code == expected_status,
                  label + ": status " + std::to_string(expected_status) + ", got " +
                      std::to_string(resp.status_code));
        ctx.check(llm.calls == 0, label + ": LLM is not called");

        const std::size_t expected_cards = expected_status == 201 ? 1 : 0;
        ctx.check(db.list_cards(false, 0).size() == expected_cards,
                  label + ": number of cards in the database");
    });
}

// Sends one tutor message to a fresh server whose model returns the given output.
engstud::HttpResponse send_tutor_message(
    const std::string& content,
    const std::string& finish_reason
) {
    engstud::ServerConfig cfg;
    engstud::Database db(":memory:");
    FakeLlmClient llm;
    llm.content = content;
    llm.finish_reason = finish_reason;
    engstud::TlsServer server(cfg, db, llm);

    engstud::HttpRequest req;
    req.method = "POST";
    req.path = "/api/tutor/chat";
    req.headers["content-type"] = "application/json";
    req.body = R"({"message":"Hello tutor"})";
    return server.handle_request(req);
}

}  // namespace

// A reply cut off by the token limit must not reach the learner as raw JSON.
void test_tutor_truncated_reply() {
    TestContext ctx;

    ctx.run_case("tutor reply truncated by the token limit", [&] {
        const auto resp = send_tutor_message(R"({"reply_en":"Hello)", "length");
        ctx.check(resp.status_code == 502,
                  "truncated reply: status 502, got " + std::to_string(resp.status_code));
        const auto json = engstud::parse_json(resp.body);
        const std::string error = json ? json->get_string("error").value_or("") : "";
        ctx.check(error.find("cut off") != std::string::npos ||
                      error.find("shorter") != std::string::npos,
                  "truncated reply: error explains the cut, got '" + error + "'");
    });

    ctx.run_case("tutor plain text reply is still accepted", [&] {
        const auto resp = send_tutor_message("Hello, nice to meet you!", "stop");
        ctx.check(resp.status_code == 200,
                  "plain text reply: status 200, got " + std::to_string(resp.status_code));
        const auto json = engstud::parse_json(resp.body);
        ctx.check(json.has_value(), "plain text reply: body is JSON");
        if (!json) {
            return;
        }
        ctx.check(json->get_bool("parsed_structured") == false,
                  "plain text reply: parsed_structured is false");
        ctx.check(json->get_string("reply_en") == "Hello, nice to meet you!",
                  "plain text reply: reply_en is the model text");
    });

    if (ctx.failed > 0) {
        throw std::runtime_error("test_tutor_truncated_reply: " + std::to_string(ctx.failed) +
                                 " failed checks");
    }
}

// The API must accept JSON only. Browsers let any website send "simple" cross-origin
// POSTs (no header, text/plain, form data) without asking the server for permission first.
void test_api_content_type() {
    TestContext ctx;

    for (const std::string path : {"/api/cards", "/api/quiz/grammar"}) {
        expect_post_status(ctx, path, std::nullopt, 415);
        expect_post_status(ctx, path, "text/plain", 415);
        expect_post_status(ctx, path, "application/x-www-form-urlencoded", 415);
        // These two catch a check that only looks for a prefix or a substring.
        expect_post_status(ctx, path, "application/jsonp", 415);
        expect_post_status(ctx, path, "text/plain; application/json", 415);
    }

    expect_post_status(ctx, "/api/cards", "application/json; charset=utf-8", 201);
    expect_post_status(ctx, "/api/cards", "Application/JSON", 201);

    if (ctx.failed > 0) {
        throw std::runtime_error("test_api_content_type: " + std::to_string(ctx.failed) +
                                 " failed checks");
    }
}

int run_test_static_path() {
    TestContext ctx;

    // The outer case records a fixture setup error (for example, a failed symlink).
    ctx.run_case("static path fixture", [&ctx] {
        const TempDir temp;
        create_fixture(temp.path());
        const fs::path root = temp.path() / "root";

        test_resolve_allowed(ctx, root);
        test_resolve_query_string(ctx, root);
        test_resolve_missing_asset(ctx, root);
        test_resolve_rejected(ctx, root);
    });

    test_parse_valid(ctx);
    test_parse_rejected(ctx);
    test_serialize(ctx);
    test_security_headers(ctx);
    test_semaphore_guard_and_handle_request(ctx);

    return ctx.failed;
}
