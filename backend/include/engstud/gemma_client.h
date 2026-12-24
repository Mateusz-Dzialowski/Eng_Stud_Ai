#pragma once

#include "engstud/llm_client.h"

#include <curl/curl.h>

#include <memory>
#include <string>
#include <string_view>
#include <vector>

namespace engstud {

// RAII deleters for libcurl C handles.
struct CurlEasyDeleter {
    void operator()(CURL* handle) const noexcept {
        if (handle) {
            curl_easy_cleanup(handle);
        }
    }
};

struct CurlSlistDeleter {
    void operator()(curl_slist* list) const noexcept {
        if (list) {
            curl_slist_free_all(list);
        }
    }
};

using CurlEasyPtr = std::unique_ptr<CURL, CurlEasyDeleter>;
using CurlSlistPtr = std::unique_ptr<curl_slist, CurlSlistDeleter>;

// libcurl client communicating with Docker Model Runner over a local Unix socket.
// curl_global_init() must be called once in main() before creating worker threads.
class GemmaClient final : public ILlmClient {
public:
    GemmaClient(
        std::string unix_socket_path,
        std::string endpoint_url,
        std::string model_name,
        long connect_timeout_sec = 5,
        long request_timeout_sec = 90
    );

    LlmResponse chat(const std::vector<ChatMessage>& messages, const LlmOptions& opts) override;

    bool is_available() override;

    // Builds the OpenAI-compatible JSON request body sent to Docker Model Runner.
    // Includes chat_template_kwargs.enable_thinking to control Gemma 4 reasoning_content.
    static std::string build_chat_request_json(
        std::string_view model,
        const std::vector<ChatMessage>& messages,
        const LlmOptions& opts
    );

    // Parses an OpenAI-compatible chat completion JSON response.
    // Captures content (JSON null is treated as empty string ""), optional reasoning_content,
    // finish_reason, and token usage.
    // Throws std::runtime_error on malformed JSON, API error objects, missing/empty choices,
    // or a missing message object in choices[0].
    static LlmResponse parse_chat_response_json(std::string_view raw_json);

private:
    std::string unix_socket_path_;
    std::string endpoint_url_;
    std::string model_name_;
    long connect_timeout_sec_;
    long request_timeout_sec_;
};

}  // namespace engstud
