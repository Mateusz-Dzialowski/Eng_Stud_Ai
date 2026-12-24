#include "engstud/gemma_client.h"

#include "engstud/json_util.h"

#include <cstddef>
#include <limits>
#include <stdexcept>
#include <string>
#include <string_view>
#include <utility>

namespace engstud {
namespace {

constexpr std::size_t kMaxResponseBytes = 4ULL * 1024ULL * 1024ULL;

struct CurlResponseBuffer {
    std::string body;
    bool overflow = false;
};

std::size_t write_response_cb(
    char* ptr,
    std::size_t size,
    std::size_t nmemb,
    void* userdata
) {
    auto* buffer = static_cast<CurlResponseBuffer*>(userdata);
    if (buffer == nullptr || ptr == nullptr) {
        return 0;
    }
    if (size != 0 && nmemb > (std::numeric_limits<std::size_t>::max() / size)) {
        buffer->overflow = true;
        return 0;
    }
    const std::size_t total_bytes = size * nmemb;
    if (total_bytes > kMaxResponseBytes ||
        buffer->body.size() > kMaxResponseBytes - total_bytes) {
        buffer->overflow = true;
        return 0;
    }
    buffer->body.append(ptr, total_bytes);
    return total_bytes;
}

void check_curl(CURLcode rc, const char* context) {
    if (rc != CURLE_OK) {
        throw std::runtime_error(std::string(context) + ": " + curl_easy_strerror(rc));
    }
}

std::string derive_models_url(std::string_view endpoint_url) {
    constexpr std::string_view kChatSuffix = "/chat/completions";
    if (endpoint_url.size() >= kChatSuffix.size() &&
        endpoint_url.compare(
            endpoint_url.size() - kChatSuffix.size(),
            kChatSuffix.size(),
            kChatSuffix
        ) == 0) {
        std::string url(endpoint_url.substr(0, endpoint_url.size() - kChatSuffix.size()));
        url.append("/models");
        return url;
    }
    return std::string(endpoint_url);
}

}  // namespace

GemmaClient::GemmaClient(
    std::string unix_socket_path,
    std::string endpoint_url,
    std::string model_name,
    long connect_timeout_sec,
    long request_timeout_sec
)
    : unix_socket_path_(std::move(unix_socket_path)),
      endpoint_url_(std::move(endpoint_url)),
      model_name_(std::move(model_name)),
      connect_timeout_sec_(connect_timeout_sec),
      request_timeout_sec_(request_timeout_sec) {}

LlmResponse GemmaClient::chat(
    const std::vector<ChatMessage>& messages,
    const LlmOptions& opts
) {
    const std::string payload = build_chat_request_json(model_name_, messages, opts);

    CurlEasyPtr curl(curl_easy_init());
    if (!curl) {
        throw std::runtime_error("Failed to initialize libcurl easy handle");
    }

    CurlSlistPtr headers(curl_slist_append(nullptr, "Content-Type: application/json"));
    if (!headers) {
        throw std::runtime_error("Failed to allocate libcurl HTTP header list");
    }

    CurlResponseBuffer response;
    if (!unix_socket_path_.empty()) {
        check_curl(
            curl_easy_setopt(curl.get(), CURLOPT_UNIX_SOCKET_PATH, unix_socket_path_.c_str()),
            "CURLOPT_UNIX_SOCKET_PATH"
        );
    }
    check_curl(curl_easy_setopt(curl.get(), CURLOPT_URL, endpoint_url_.c_str()), "CURLOPT_URL");
    check_curl(curl_easy_setopt(curl.get(), CURLOPT_POST, 1L), "CURLOPT_POST");
    check_curl(curl_easy_setopt(curl.get(), CURLOPT_HTTPHEADER, headers.get()), "CURLOPT_HTTPHEADER");
    check_curl(curl_easy_setopt(curl.get(), CURLOPT_POSTFIELDS, payload.data()), "CURLOPT_POSTFIELDS");
    check_curl(
        curl_easy_setopt(
            curl.get(),
            CURLOPT_POSTFIELDSIZE_LARGE,
            static_cast<curl_off_t>(payload.size())
        ),
        "CURLOPT_POSTFIELDSIZE_LARGE"
    );
    check_curl(
        curl_easy_setopt(curl.get(), CURLOPT_CONNECTTIMEOUT, connect_timeout_sec_),
        "CURLOPT_CONNECTTIMEOUT"
    );
    check_curl(
        curl_easy_setopt(curl.get(), CURLOPT_TIMEOUT, request_timeout_sec_),
        "CURLOPT_TIMEOUT"
    );
    check_curl(curl_easy_setopt(curl.get(), CURLOPT_NOSIGNAL, 1L), "CURLOPT_NOSIGNAL");
    check_curl(
        curl_easy_setopt(curl.get(), CURLOPT_WRITEFUNCTION, write_response_cb),
        "CURLOPT_WRITEFUNCTION"
    );
    check_curl(curl_easy_setopt(curl.get(), CURLOPT_WRITEDATA, &response), "CURLOPT_WRITEDATA");

    const CURLcode rc = curl_easy_perform(curl.get());
    if (response.overflow) {
        throw std::runtime_error("LLM response exceeded maximum allowed size");
    }
    if (rc != CURLE_OK) {
        throw std::runtime_error(std::string("LLM request failed: ") + curl_easy_strerror(rc));
    }

    long http_status = 0;
    check_curl(
        curl_easy_getinfo(curl.get(), CURLINFO_RESPONSE_CODE, &http_status),
        "CURLINFO_RESPONSE_CODE"
    );
    if (http_status >= 400) {
        throw std::runtime_error(
            "LLM HTTP error " + std::to_string(http_status) +
            (response.body.empty() ? "" : ": " + response.body)
        );
    }

    return parse_chat_response_json(response.body);
}

bool GemmaClient::is_available() {
    CurlEasyPtr curl(curl_easy_init());
    if (!curl) {
        return false;
    }

    const std::string models_url = derive_models_url(endpoint_url_);
    CurlResponseBuffer response;

    if (!unix_socket_path_.empty() &&
        curl_easy_setopt(curl.get(), CURLOPT_UNIX_SOCKET_PATH, unix_socket_path_.c_str()) !=
            CURLE_OK) {
        return false;
    }
    if (curl_easy_setopt(curl.get(), CURLOPT_URL, models_url.c_str()) != CURLE_OK ||
        curl_easy_setopt(curl.get(), CURLOPT_HTTPGET, 1L) != CURLE_OK ||
        curl_easy_setopt(curl.get(), CURLOPT_CONNECTTIMEOUT, 2L) != CURLE_OK ||
        curl_easy_setopt(curl.get(), CURLOPT_TIMEOUT, 3L) != CURLE_OK ||
        curl_easy_setopt(curl.get(), CURLOPT_NOSIGNAL, 1L) != CURLE_OK ||
        curl_easy_setopt(curl.get(), CURLOPT_WRITEFUNCTION, write_response_cb) != CURLE_OK ||
        curl_easy_setopt(curl.get(), CURLOPT_WRITEDATA, &response) != CURLE_OK) {
        return false;
    }

    if (curl_easy_perform(curl.get()) != CURLE_OK) {
        return false;
    }

    long http_status = 0;
    if (curl_easy_getinfo(curl.get(), CURLINFO_RESPONSE_CODE, &http_status) != CURLE_OK) {
        return false;
    }
    return http_status >= 200 && http_status < 300;
}

std::string GemmaClient::build_chat_request_json(
    std::string_view model,
    const std::vector<ChatMessage>& messages,
    const LlmOptions& opts
) {
    JsonValue::Array msg_array;
    msg_array.reserve(messages.size());
    for (const auto& msg : messages) {
        JsonValue::Object entry;
        entry.emplace("role", msg.role);
        entry.emplace("content", msg.content);
        msg_array.emplace_back(std::move(entry));
    }

    JsonValue::Object chat_template_kwargs;
    chat_template_kwargs.emplace("enable_thinking", opts.enable_thinking);

    JsonValue::Object root;
    root.emplace("model", std::string(model));
    root.emplace("messages", std::move(msg_array));
    root.emplace("max_tokens", opts.max_tokens);
    root.emplace("temperature", opts.temperature);
    root.emplace("chat_template_kwargs", std::move(chat_template_kwargs));

    return to_json_string(JsonValue(std::move(root)));
}

LlmResponse GemmaClient::parse_chat_response_json(std::string_view raw_json) {
    const auto parsed = parse_json(raw_json);
    if (!parsed.has_value()) {
        throw std::runtime_error("LLM response is not valid JSON");
    }

    const auto* root = parsed->as_object();
    if (root == nullptr) {
        throw std::runtime_error("LLM response root JSON value is not an object");
    }

    if (const auto err_it = root->find("error");
        err_it != root->end() && !err_it->second.is_null()) {
        if (const auto msg = err_it->second.get_string("message")) {
            throw std::runtime_error("LLM API error: " + *msg);
        }
        if (const auto msg = err_it->second.as_string()) {
            throw std::runtime_error("LLM API error: " + *msg);
        }
        throw std::runtime_error("LLM API returned an error response");
    }

    const auto choices_it = root->find("choices");
    if (choices_it == root->end()) {
        throw std::runtime_error("LLM response missing 'choices' field");
    }
    const auto* choices = choices_it->second.as_array();
    if (choices == nullptr || choices->empty()) {
        throw std::runtime_error("LLM response 'choices' must be a non-empty array");
    }

    const JsonValue& first_choice = (*choices)[0];
    const auto* choice_obj = first_choice.as_object();
    if (choice_obj == nullptr) {
        throw std::runtime_error("LLM response choices[0] is not an object");
    }

    const auto msg_it = choice_obj->find("message");
    if (msg_it == choice_obj->end()) {
        throw std::runtime_error("LLM response choices[0] missing 'message' field");
    }
    const auto* msg_obj = msg_it->second.as_object();
    if (msg_obj == nullptr) {
        throw std::runtime_error("LLM response choices[0].message is not an object");
    }

    LlmResponse resp;
    if (const auto content_it = msg_obj->find("content"); content_it != msg_obj->end()) {
        if (content_it->second.is_null()) {
            resp.content.clear();
        } else if (const auto content = content_it->second.as_string()) {
            resp.content = *content;
        } else {
            throw std::runtime_error("LLM response message.content must be a string or null");
        }
    }

    if (const auto reasoning = msg_it->second.get_string("reasoning_content")) {
        resp.reasoning_content = *reasoning;
    }
    if (const auto finish_reason = first_choice.get_string("finish_reason")) {
        resp.finish_reason = *finish_reason;
    }

    if (const auto usage_it = root->find("usage");
        usage_it != root->end() && usage_it->second.is_object()) {
        if (const auto prompt_tokens = usage_it->second.get_int("prompt_tokens")) {
            resp.prompt_tokens = static_cast<int>(*prompt_tokens);
        }
        if (const auto completion_tokens = usage_it->second.get_int("completion_tokens")) {
            resp.completion_tokens = static_cast<int>(*completion_tokens);
        }
    }

    return resp;
}

}  // namespace engstud
