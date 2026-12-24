// Unit tests for the static JSON helpers of GemmaClient. No network or model is used.

#include "engstud/gemma_client.h"
#include "engstud/json_util.h"
#include "tests.h"

#include <cmath>
#include <cstddef>
#include <stdexcept>
#include <string>
#include <string_view>
#include <vector>

namespace {

using engstud::GemmaClient;
using engstud::JsonValue;
using engstud::test::TestContext;

constexpr std::string_view kValidResponse = R"json({
    "id": "chatcmpl-1",
    "object": "chat.completion",
    "model": "docker.io/ai/gemma4:4B",
    "choices": [
        {
            "index": 0,
            "message": {"role": "assistant", "content": "Hello!\nHow are \"you\"?"},
            "finish_reason": "stop"
        }
    ],
    "usage": {"prompt_tokens": 21, "completion_tokens": 7, "total_tokens": 28}
})json";

// Returns a pointer to obj[key], or nullptr when obj is not an object or has no such key.
const JsonValue* member(const JsonValue& value, const std::string& key) {
    const auto* object = value.as_object();
    if (!object) {
        return nullptr;
    }
    const auto it = object->find(key);
    return it == object->end() ? nullptr : &it->second;
}

void check_request(
    TestContext& ctx,
    const std::vector<engstud::ChatMessage>& messages,
    const engstud::LlmOptions& opts,
    const std::string& label
) {
    const std::string model = "docker.io/ai/gemma4:4B";
    const std::string raw = GemmaClient::build_chat_request_json(model, messages, opts);
    const auto json = engstud::parse_json(raw);
    ctx.check(json.has_value(), label + ": request is valid JSON");
    if (!json) {
        return;
    }

    ctx.check(json->get_string("model") == model, label + ": model");
    ctx.check(json->get_int("max_tokens") == opts.max_tokens, label + ": max_tokens");

    const JsonValue* temperature = member(*json, "temperature");
    const auto temperature_value = temperature ? temperature->as_double() : std::nullopt;
    ctx.check(temperature_value && std::abs(*temperature_value - opts.temperature) < 1e-6,
              label + ": temperature");

    const JsonValue* kwargs = member(*json, "chat_template_kwargs");
    ctx.check(kwargs && kwargs->get_bool("enable_thinking") == opts.enable_thinking,
              label + ": chat_template_kwargs.enable_thinking");

    const JsonValue* list = member(*json, "messages");
    const JsonValue::Array* array = list ? list->as_array() : nullptr;
    ctx.check(array && array->size() == messages.size(), label + ": messages count");
    if (!array || array->size() != messages.size()) {
        return;
    }
    for (std::size_t i = 0; i < messages.size(); ++i) {
        const std::string prefix = label + ": message " + std::to_string(i);
        ctx.check((*array)[i].get_string("role") == messages[i].role, prefix + " role");
        ctx.check((*array)[i].get_string("content") == messages[i].content, prefix + " content");
    }
}

void test_build_request(TestContext& ctx) {
    // Quotes, backslash, newline and non-ASCII letters verify JSON escaping.
    const std::vector<engstud::ChatMessage> messages{
        {"system", "You are an English tutor."},
        {"user", "Fix: \"he go\" \\ now\nZa\xC5\xBC\xC3\xB3\xC5\x82\xC4\x87"},
        {"assistant", "he goes"},
    };

    ctx.run_case("build request with default options", [&] {
        check_request(ctx, messages, engstud::LlmOptions{}, "defaults");
    });

    ctx.run_case("build request with thinking disabled", [&] {
        engstud::LlmOptions opts;
        opts.max_tokens = 128;
        opts.temperature = 0.7;
        opts.enable_thinking = false;
        check_request(ctx, messages, opts, "thinking off");
    });

    ctx.run_case("build request with thinking enabled", [&] {
        engstud::LlmOptions opts;
        opts.max_tokens = 1024;
        opts.temperature = 0.0;
        opts.enable_thinking = true;
        check_request(ctx, messages, opts, "thinking on");
    });
}

void test_parse_valid(TestContext& ctx) {
    ctx.run_case("parse valid response", [&] {
        const auto resp = GemmaClient::parse_chat_response_json(kValidResponse);
        ctx.check(resp.content == "Hello!\nHow are \"you\"?", "valid: content");
        ctx.check(resp.reasoning_content.empty(), "valid: no reasoning_content");
        ctx.check(resp.finish_reason == "stop", "valid: finish_reason");
        ctx.check(resp.prompt_tokens == 21, "valid: prompt_tokens");
        ctx.check(resp.completion_tokens == 7, "valid: completion_tokens");
    });

    ctx.run_case("parse response truncated during reasoning", [&] {
        const auto resp = GemmaClient::parse_chat_response_json(R"json({
            "choices": [
                {
                    "index": 0,
                    "message": {
                        "role": "assistant",
                        "content": "",
                        "reasoning_content": "Let me think about the tense"
                    },
                    "finish_reason": "length"
                }
            ],
            "usage": {"prompt_tokens": 40, "completion_tokens": 512}
        })json");
        ctx.check(resp.content.empty(), "reasoning: empty content");
        ctx.check(resp.reasoning_content == "Let me think about the tense",
                  "reasoning: reasoning_content");
        ctx.check(resp.finish_reason == "length", "reasoning: finish_reason");
        ctx.check(resp.prompt_tokens == 40, "reasoning: prompt_tokens");
        ctx.check(resp.completion_tokens == 512, "reasoning: completion_tokens");
    });

    ctx.run_case("parse response with null content", [&] {
        const auto resp = GemmaClient::parse_chat_response_json(R"json({
            "choices": [
                {
                    "index": 0,
                    "message": {"role": "assistant", "content": null},
                    "finish_reason": "stop"
                }
            ]
        })json");
        ctx.check(resp.content.empty(), "null content treated as empty string");
        ctx.check(resp.finish_reason == "stop", "null content finish_reason");
    });
}

void expect_parse_error(TestContext& ctx, std::string_view label, std::string_view raw) {
    ctx.run_case(label, [&] {
        // Control: a parser stub that always throws must not pass the error cases.
        // If this call throws, run_case records the FAIL.
        GemmaClient::parse_chat_response_json(kValidResponse);

        ctx.expect_throw<std::runtime_error>(label, [raw] {
            GemmaClient::parse_chat_response_json(raw);
        });
    });
}

void test_parse_errors(TestContext& ctx) {
    expect_parse_error(ctx, "empty input", "");
    expect_parse_error(ctx, "malformed JSON", "{\"choices\": [");
    expect_parse_error(ctx, "non-JSON text", "Internal Server Error");
    expect_parse_error(
        ctx, "API error object",
        R"json({"error": {"message": "model not found", "type": "not_found", "code": 404}})json");
    expect_parse_error(ctx, "missing choices",
                       R"json({"usage": {"prompt_tokens": 1, "completion_tokens": 0}})json");
    expect_parse_error(ctx, "choices is not an array", R"json({"choices": {}})json");
    expect_parse_error(ctx, "empty choices array", R"json({"choices": []})json");
    expect_parse_error(ctx, "missing message object",
                       R"json({"choices": [{"index": 0, "finish_reason": "stop"}]})json");
}

}  // namespace

int run_test_gemma_client() {
    TestContext ctx;

    test_build_request(ctx);
    test_parse_valid(ctx);
    test_parse_errors(ctx);

    return ctx.failed;
}
