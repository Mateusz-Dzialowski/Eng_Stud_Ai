#pragma once

#include "engstud/llm_client.h"

#include <cstddef>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <vector>

namespace engstud {

// Largest number of words translated by one model request.
inline constexpr std::size_t kMaxTranslationItems = 12;

// Limits in bytes, not characters: a Polish letter such as "ł" takes 2 bytes in UTF-8.
inline constexpr std::size_t kMaxTranslationWordBytes = 80;
inline constexpr std::size_t kMaxTranslationContextBytes = 160;

// One English word or phrase to translate.
struct TranslationItem {
    std::string word;
    // Sentence containing the word, used to pick the right meaning. May be empty.
    std::string context;
};

// Builds a prompt asking the model to translate items from English to Polish.
// Returns a "system" message followed by one "user" message. The user message lists the items
// in order, each one preceded by its number starting from 1. The system message asks for a flat
// JSON object that maps these numbers to translations: {"1":"...","2":"..."}.
// A context longer than kMaxTranslationContextBytes is shortened to the longest prefix within
// that limit that does not split a UTF-8 code point.
// Throws std::invalid_argument if items is empty or has more than kMaxTranslationItems elements,
// if any word is blank or longer than kMaxTranslationWordBytes, or if the prompt (measured with
// estimate_tokens) plus max_output_tokens exceeds context_window minus a 15% safety margin.
// With the default arguments every list that respects the other limits fits.
std::vector<ChatMessage> build_translation_prompt(
    std::span<const TranslationItem> items,
    std::size_t context_window = 4096,
    std::size_t max_output_tokens = 768
);

// Parses the model answer to build_translation_prompt().
// Always returns exactly item_count elements; element i is the translation of item i (JSON key
// i + 1) with surrounding whitespace removed, or std::nullopt if the key is missing or its value
// is not a string or is blank. Keys outside [1, item_count] are ignored.
// Uses the first valid JSON object found in raw_output, so Markdown fences and text around it are
// allowed. Without one (plain text, or JSON cut off by the token limit) every element is
// std::nullopt. Bad model output is expected here and never causes an exception.
std::vector<std::optional<std::string>> parse_translation_output(
    std::string_view raw_output,
    std::size_t item_count
);

}  // namespace engstud
