#pragma once

#include "engstud/llm_client.h"
#include "engstud/study_service.h"

#include <cstddef>
#include <span>
#include <string>
#include <string_view>
#include <vector>

namespace engstud {

// Number of words requested in one model call.
inline constexpr std::size_t kGeneratedWordsPerCall = 10;
inline constexpr int kGenerationMaxTokens = 1024;

// Limits in bytes, not characters.
inline constexpr std::size_t kMaxGeneratedWordBytes = 40;
inline constexpr std::size_t kMaxGeneratedBackBytes = 120;
inline constexpr std::size_t kMaxGeneratedExampleBytes = 240;
inline constexpr std::size_t kMaxTopicBytes = 80;

// Total size of the avoided words, including the ", " separators.
inline constexpr std::size_t kMaxAvoidListBytes = 1500;

// Returns true for exactly "A1", "A2", "B1", "B2" or "C1".
bool is_cefr_level(std::string_view level) noexcept;

// Returns a random everyday topic. Used when the learner gives none, so that repeated requests
// do not always produce the same words.
std::string pick_random_topic();

// Lists the words the model should not use: first those from rejected, then the fronts of stored
// cards from the highest id (newest) to the lowest. Skips blank words, words longer than
// kMaxGeneratedWordBytes (for example whole sentences saved by the tutor), words with control
// characters, and repeats (ASCII case ignored). Stops before the list would exceed
// kMaxAvoidListBytes.
std::vector<std::string> build_avoid_list(
    std::span<const std::string> rejected,
    std::span<const Card> stored
);

// Builds one "system" and one "user" message asking for kGeneratedWordsPerCall flashcards, one
// JSON object per line. Throws std::invalid_argument if level is not a CEFR level, topic is blank
// or longer than kMaxTopicBytes, or if the prompt (measured with estimate_tokens) plus
// max_output_tokens exceeds context_window minus a 15% safety margin.
std::vector<ChatMessage> build_generation_prompt(
    std::string_view level,
    std::string_view topic,
    std::span<const std::string> avoid,
    std::size_t context_window = 4096,
    std::size_t max_output_tokens = kGenerationMaxTokens
);

// Reads flat JSON objects with the string keys "word", "pl" and "example" from the model answer.
// Accepts one object per line, a JSON array, a wrapping object, and Markdown fences. Trims the
// fields, removes a leading "to " (ASCII case ignored) from the word, and sets source to "gemma".
// Drops an object when a field is missing, blank, too long or has control characters, when the
// word contains anything except ASCII letters, spaces, apostrophes and hyphens or has no ASCII
// letter, when the translation equals the word (ASCII case ignored), or when the word was already
// read. An object cut off by the token limit is dropped, the earlier ones are kept. Bad model
// output never causes an exception.
std::vector<NewCard> parse_generated_cards(std::string_view raw_output);

// Returns the first max_count cards whose front is not in known_fronts, in the same order.
// known_fronts must come from Database::find_known_fronts(), which keeps the caller's spelling.
std::vector<NewCard> select_new_cards(
    std::span<const NewCard> cards,
    std::span<const std::string> known_fronts,
    std::size_t max_count
);

}  // namespace engstud
