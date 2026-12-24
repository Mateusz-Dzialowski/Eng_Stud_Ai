#pragma once

#include <string>
#include <vector>

namespace engstud {

// Single message in an OpenAI-compatible chat request.
struct ChatMessage {
    std::string role;
    std::string content;
};

// Generation parameters passed to the local LLM backend.
// enable_thinking defaults to false because Gemma 4 E4B enables reasoning_content
// by default, which can exhaust small max_tokens budgets before emitting content.
struct LlmOptions {
    int max_tokens = 512;
    double temperature = 0.3;
    bool enable_thinking = false;
};

// Parsed response returned by a chat completion backend.
struct LlmResponse {
    std::string content;
    std::string reasoning_content;
    std::string finish_reason;
    int prompt_tokens = 0;
    int completion_tokens = 0;
};

// Abstract interface allowing tests to replace GemmaClient with an in-memory fake.
class ILlmClient {
public:
    virtual ~ILlmClient() = default;

    // Sends messages with opts and returns the parsed completion.
    // Throws std::runtime_error on transport, timeout, or API errors.
    virtual LlmResponse chat(const std::vector<ChatMessage>& messages, const LlmOptions& opts) = 0;

    // Returns true when the underlying model backend is reachable.
    virtual bool is_available() = 0;
};

}  // namespace engstud
