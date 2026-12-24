#pragma once

#include "engstud/llm_client.h"

#include <cstddef>
#include <cstdint>
#include <span>
#include <string>
#include <string_view>
#include <vector>

namespace engstud {

// Flashcard stored in SQLite and scheduled with SM-2.
struct Card {
    std::int64_t id = 0;
    std::string front;
    std::string back;
    std::string example;
    std::string source;
    int repetitions = 0;
    int interval_days = 0;
    double ease_factor = 2.5;
    std::int64_t next_review_utc_sec = 0;
};

// Flashcard content before it is stored: no row id and no SM-2 state yet.
struct NewCard {
    std::string front;
    std::string back;
    std::string example;
    std::string source;
};

// Deterministic output of one SM-2 review step.
struct Sm2Result {
    int repetitions = 0;
    int interval_days = 1;
    double ease_factor = 2.5;
    std::int64_t next_review_utc_sec = 0;
};

// Structured tutor response extracted from LLM output.
struct TutorReply {
    std::string reply_en;
    std::string correction_pl;
    std::string corrected_sentence;
    bool parsed_structured = false;
};

// Single multiple-choice grammar question.
struct GrammarQuestion {
    std::string prompt;
    std::vector<std::string> options;
    int correct_index = -1;
    std::string explanation_pl;
};

// Saved English reading text with optional source note.
struct ReadingPassage {
    std::int64_t id = 0;
    std::string title;
    std::string level;
    std::string body;
    std::int64_t created_at_utc_sec = 0;
};

// Computes the next SM-2 scheduling state using the caller-supplied UTC timestamp.
// Throws std::invalid_argument if quality is outside [0, 5], prev_repetitions < 0,
// prev_interval_days < 0, or prev_ease_factor is not finite (NaN/Inf).
// Updates ease_factor with the SM-2 formula for every quality in [0, 5] and clamps it
// to a minimum of 1.3. For quality < 3, resets repetitions to 0 and interval_days to 1.
// For quality >= 3: rep 0 -> 1 day, rep 1 -> 6 days,
// rep >= 2 -> round(prev_interval_days * new_ease_factor), clamped to [1, 36500] days.
Sm2Result compute_sm2(
    int prev_repetitions,
    int prev_interval_days,
    double prev_ease_factor,
    int quality,
    std::int64_t now_utc_sec
);

// Conservatively estimates token count as ceil(bytes / 3) because Polish text
// tokenizes less efficiently than English and we do not embed the Gemma tokenizer.
std::size_t estimate_tokens(std::string_view text) noexcept;

// Builds a tutor chat prompt that fits inside context_window with a 15% safety margin.
// Prepends a concise built-in system prompt (at most 150 estimated tokens), keeps only
// "user" and "assistant" messages from history (ignoring any caller-supplied "system"
// or unknown role), drops the oldest history messages if needed (and strips any leading
// "assistant" message left after trimming), and appends user_input as the final user message.
// Throws std::invalid_argument if user_input is empty or whitespace-only, or if the
// system prompt + user_input + max_output_tokens exceed the safe budget.
std::vector<ChatMessage> build_tutor_prompt(
    std::span<const ChatMessage> history,
    std::string_view user_input,
    std::size_t context_window = 4096,
    std::size_t max_output_tokens = 512
);

// Parses raw LLM tutor output into a TutorReply.
// Attempts to extract the first JSON object with keys reply_en, correction_pl,
// and corrected_sentence. If parsing fails or reply_en is missing, returns the raw
// trimmed text in reply_en with parsed_structured set to false.
TutorReply parse_tutor_output(std::string_view raw_output);

// Splits a reading passage into chunks each fitting within max_chunk_tokens.
// Prefers splitting on paragraph boundaries, then sentences, then whitespace.
// Never splits in the middle of a multibyte UTF-8 code point.
// Returns an empty vector for empty or whitespace-only text.
// Throws std::invalid_argument if max_chunk_tokens < 2 (a 4-byte UTF-8 code point needs 2 tokens).
std::vector<std::string> split_reading_chunks(
    std::string_view text,
    std::size_t max_chunk_tokens = 600
);

// Checks whether selected_index matches question.correct_index and is in bounds.
bool check_quiz_answer(const GrammarQuestion& question, int selected_index) noexcept;

}  // namespace engstud
