// Unit tests for the translation prompt and the model output parser from vocab_service.h.

#include "engstud/study_service.h"
#include "engstud/vocab_service.h"
#include "tests.h"

#include <cstddef>
#include <optional>
#include <stdexcept>
#include <string>
#include <string_view>
#include <vector>

namespace {

using engstud::ChatMessage;
using engstud::TranslationItem;
using engstud::test::TestContext;
using Translations = std::vector<std::optional<std::string>>;

std::string repeat(std::string_view text, std::size_t count) {
    std::string out;
    out.reserve(text.size() * count);
    for (std::size_t i = 0; i < count; ++i) {
        out += text;
    }
    return out;
}

// Returns count items with distinct words and contexts of the given length in bytes.
std::vector<TranslationItem> make_items(
    std::size_t count,
    std::size_t word_bytes = 5,
    std::size_t context_bytes = 0
) {
    std::vector<TranslationItem> items;
    for (std::size_t i = 0; i < count; ++i) {
        const auto offset = static_cast<char>(i);
        items.push_back({
            std::string(word_bytes, static_cast<char>('a' + offset)),
            std::string(context_bytes, static_cast<char>('A' + offset)),
        });
    }
    return items;
}

// Returns the content of the final message, which must come from the user.
// Throws so that run_case records a FAIL when the prompt has another shape.
std::string user_text(const std::vector<ChatMessage>& messages) {
    if (messages.size() != 2 || messages[0].role != "system" || messages[1].role != "user") {
        throw std::runtime_error("prompt must be one system message and one user message");
    }
    return messages[1].content;
}

bool contains(std::string_view text, std::string_view part) {
    return text.find(part) != std::string_view::npos;
}

// Checks that every lead byte is followed by the right number of continuation bytes.
bool is_valid_utf8(std::string_view text) {
    std::size_t pos = 0;
    while (pos < text.size()) {
        const auto lead = static_cast<unsigned char>(text[pos]);
        std::size_t length = 0;
        if (lead < 0x80U) {
            length = 1;
        } else if ((lead & 0xE0U) == 0xC0U) {
            length = 2;
        } else if ((lead & 0xF0U) == 0xE0U) {
            length = 3;
        } else if ((lead & 0xF8U) == 0xF0U) {
            length = 4;
        } else {
            return false;
        }
        if (text.size() - pos < length) {
            return false;
        }
        for (std::size_t i = 1; i < length; ++i) {
            if ((static_cast<unsigned char>(text[pos + i]) & 0xC0U) != 0x80U) {
                return false;
            }
        }
        pos += length;
    }
    return true;
}

void test_prompt_content(TestContext& ctx) {
    ctx.run_case("prompt lists numbered items in order", [&] {
        const std::vector<TranslationItem> items{
            {"apple", "She ate it."},
            {"look forward to", ""},
            {"cloud", "Dark sky today."},
        };
        const auto messages = engstud::build_translation_prompt(items);
        const std::string user = user_text(messages);

        ctx.check(contains(messages[0].content, "JSON"), "prompt: system message asks for JSON");
        ctx.check(contains(messages[0].content, "Polish"), "prompt: system message names Polish");
        ctx.check(contains(user, "She ate it."), "prompt: first context is present");
        ctx.check(contains(user, "Dark sky today."), "prompt: third context is present");

        std::size_t search_from = 0;
        for (std::size_t i = 0; i < items.size(); ++i) {
            const std::string label = "prompt: item " + std::to_string(i + 1);
            const std::size_t word_pos = user.find(items[i].word, search_from);
            ctx.check(word_pos != std::string::npos, label + " follows the previous one");
            if (word_pos == std::string::npos) {
                return;
            }
            // The number must stand between the previous word and this one.
            const std::string before = user.substr(search_from, word_pos - search_from);
            ctx.check(contains(before, std::to_string(i + 1)), label + " has its number");
            search_from = word_pos + items[i].word.size();
        }
    });
}

void test_prompt_item_limits(TestContext& ctx) {
    ctx.expect_throw<std::invalid_argument>("prompt rejects 0 items", [] {
        (void)engstud::build_translation_prompt(std::vector<TranslationItem>{});
    });
    ctx.run_case("prompt accepts 12 items", [&] {
        const auto items = make_items(12);
        const std::string user = user_text(engstud::build_translation_prompt(items));
        ctx.check(contains(user, items.front().word), "12 items: first word is present");
        ctx.check(contains(user, items.back().word), "12 items: last word is present");
    });
    ctx.expect_throw<std::invalid_argument>("prompt rejects 13 items", [] {
        (void)engstud::build_translation_prompt(make_items(13));
    });
}

void test_prompt_word_validation(TestContext& ctx) {
    for (const std::string blank : {"", "   ", "\t\r\n"}) {
        ctx.expect_throw<std::invalid_argument>("prompt rejects a blank word", [&] {
            // Placed between valid items, so checking only the first one is not enough.
            const std::vector<TranslationItem> items{{"apple", ""}, {blank, "text"}, {"pear", ""}};
            (void)engstud::build_translation_prompt(items);
        });
    }

    // 40 two-byte letters: exactly at the limit in bytes, half of it in characters.
    const std::string longest_word = repeat("ł", 40);
    ctx.run_case("prompt accepts a word of 80 bytes", [&] {
        const std::vector<TranslationItem> items{{longest_word, ""}};
        ctx.check(contains(user_text(engstud::build_translation_prompt(items)), longest_word),
                  "80-byte word is present in full");
    });
    ctx.expect_throw<std::invalid_argument>("prompt rejects a word of 81 bytes", [&] {
        const std::vector<TranslationItem> items{{"apple", ""}, {longest_word + "a", ""}};
        (void)engstud::build_translation_prompt(items);
    });
}

void test_prompt_context_truncation(TestContext& ctx) {
    struct Case {
        std::string label;
        std::string context;
        std::string kept;
        std::string removed;
    };
    const std::vector<Case> cases{
        {"context of 160 bytes is kept", repeat("Q", 160), repeat("Q", 160), "TAIL"},
        {"context of 161 bytes loses one byte", repeat("Q", 161), repeat("Q", 160),
         repeat("Q", 161)},
        // Bytes 159-160 hold one letter, so the cut has to move back to byte 159.
        {"context cut inside a 2-byte letter", repeat("Q", 159) + "łTAIL", repeat("Q", 159), "TAIL"},
        // Bytes 158-161 hold one emoji, so the cut has to move back by two bytes.
        {"context cut inside a 4-byte emoji", repeat("Q", 158) + "😀TAIL", repeat("Q", 158), "TAIL"},
        {"context of Polish letters", repeat("ż", 80) + "TAIL", repeat("ż", 80), "TAIL"},
    };
    for (const auto& test_case : cases) {
        ctx.run_case(test_case.label, [&] {
            const std::vector<TranslationItem> items{{"apple", test_case.context}};
            const std::string user = user_text(engstud::build_translation_prompt(items));
            ctx.check(contains(user, test_case.kept), test_case.label + ": prefix is present");
            ctx.check(!contains(user, test_case.removed), test_case.label + ": rest is removed");
            ctx.check(is_valid_utf8(user), test_case.label + ": prompt is valid UTF-8");
        });
    }
}

void test_prompt_budget(TestContext& ctx) {
    const auto largest = make_items(
        engstud::kMaxTranslationItems,
        engstud::kMaxTranslationWordBytes,
        engstud::kMaxTranslationContextBytes
    );

    ctx.run_case("largest allowed prompt fits the default budget", [&] {
        const auto messages = engstud::build_translation_prompt(largest);
        const std::string user = user_text(messages);

        std::size_t tokens = 768;  // Reserved for the answer.
        for (const auto& message : messages) {
            tokens += engstud::estimate_tokens(message.content);
        }
        ctx.check(tokens <= 4096 * 85 / 100,
                  "largest prompt keeps a 15% margin, uses " + std::to_string(tokens) + " tokens");

        // Fitting must not be achieved by dropping data.
        for (const auto& item : largest) {
            ctx.check(contains(user, item.word), "largest prompt: full word is present");
            ctx.check(contains(user, item.context), "largest prompt: full context is present");
        }
    });
    ctx.expect_throw<std::invalid_argument>("prompt rejects a context window that is too small", [&] {
        (void)engstud::build_translation_prompt(largest, 1024, 768);
    });
    ctx.expect_throw<std::invalid_argument>("prompt rejects an output larger than the window", [] {
        (void)engstud::build_translation_prompt(make_items(1), 512, 768);
    });
}

void expect_parsed(
    TestContext& ctx,
    const std::string& label,
    std::string_view raw_output,
    const Translations& expected
) {
    ctx.run_case(label, [&] {
        const auto parsed = engstud::parse_translation_output(raw_output, expected.size());
        ctx.check(parsed == expected, label);
    });
}

void test_parse_valid(TestContext& ctx) {
    expect_parsed(ctx, "parse flat JSON map", R"({"1":"jabłko","2":"żółw"})", {"jabłko", "żółw"});
    expect_parsed(ctx, "parse keys in any order", R"({"2":"kot","1":"pies"})", {"pies", "kot"});
    expect_parsed(ctx, "parse trims translations", R"({"1":"  pies \n"})", {"pies"});
    expect_parsed(ctx, "parse Markdown-fenced JSON",
                  "```json\n{\"1\":\"pies\",\"2\":\"kot\"}\n```", {"pies", "kot"});
    expect_parsed(ctx, "parse JSON surrounded by text",
                  "Here you go: {\"1\":\"pies\"} Hope it helps!", {"pies"});

    // Two-digit keys, which break code that sorts keys as text or reads one digit only.
    ctx.run_case("parse 12 translations", [&] {
        std::string raw = "{";
        Translations expected;
        for (int number = 1; number <= 12; ++number) {
            const std::string text = "tekst" + std::to_string(number);
            raw += (number > 1 ? ",\"" : "\"") + std::to_string(number) + "\":\"" + text + "\"";
            expected.emplace_back(text);
        }
        raw += "}";
        ctx.check(engstud::parse_translation_output(raw, 12) == expected, "parse 12 translations");
    });
}

void test_parse_incomplete(TestContext& ctx) {
    expect_parsed(ctx, "parse missing key", R"({"1":"pies","3":"kot"})", {"pies", std::nullopt, "kot"});
    expect_parsed(ctx, "parse empty object", "{}", {std::nullopt, std::nullopt});
    expect_parsed(ctx, "parse wrong value types",
                  R"({"1":5,"2":null,"3":["pies"],"4":{"pl":"pies"},"5":true,"6":"kot"})",
                  {std::nullopt, std::nullopt, std::nullopt, std::nullopt, std::nullopt, "kot"});
    expect_parsed(ctx, "parse blank values", R"({"1":"","2":" \n\t","3":"kot"})",
                  {std::nullopt, std::nullopt, "kot"});
    expect_parsed(ctx, "parse ignores keys out of range",
                  R"({"0":"zero","1":"pies","2":"kot","3":"mysz","-1":"minus","word":"tekst"})",
                  {"pies", "kot"});
    expect_parsed(ctx, "parse with 0 items", R"({"1":"pies"})", {});
}

void test_parse_unusable(TestContext& ctx) {
    const Translations nothing{std::nullopt, std::nullopt};
    expect_parsed(ctx, "parse truncated JSON", R"({"1":"pies","2":"ko)", nothing);
    expect_parsed(ctx, "parse truncated fenced JSON", "```json\n{\"1\":\"pies\",", nothing);
    expect_parsed(ctx, "parse empty output", "", nothing);
    expect_parsed(ctx, "parse plain text", "I cannot translate that.", nothing);
    expect_parsed(ctx, "parse JSON array", R"(["pies","kot"])", nothing);
}

}  // namespace

int run_test_vocab_service() {
    TestContext ctx;

    test_prompt_content(ctx);
    test_prompt_item_limits(ctx);
    test_prompt_word_validation(ctx);
    test_prompt_context_truncation(ctx);
    test_prompt_budget(ctx);
    test_parse_valid(ctx);
    test_parse_incomplete(ctx);
    test_parse_unusable(ctx);

    return ctx.failed;
}
