#include "engstud/study_service.h"

#include "engstud/json_util.h"

#include <algorithm>
#include <cctype>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <limits>
#include <stdexcept>
#include <string>
#include <string_view>
#include <vector>

namespace engstud {
namespace {

constexpr std::int64_t kSecondsPerDay = 86400;
constexpr int kMaxSm2IntervalDays = 36500;
constexpr double kMinEaseFactor = 1.3;

constexpr std::string_view kTutorSystemPrompt =
    "You are a concise English tutor for a Polish speaker. "
    "Respond only with a valid JSON object containing exact keys: "
    "{\"reply_en\":\"natural reply in English\","
    "\"correction_pl\":\"brief grammar/style explanation in Polish, or empty string\","
    "\"corrected_sentence\":\"corrected user sentence in English, or empty string\"}.";

bool is_ascii_space(char ch) noexcept {
    return std::isspace(static_cast<unsigned char>(ch)) != 0;
}

std::string_view trim_view(std::string_view sv) noexcept {
    while (!sv.empty() && is_ascii_space(sv.front())) {
        sv.remove_prefix(1);
    }
    while (!sv.empty() && is_ascii_space(sv.back())) {
        sv.remove_suffix(1);
    }
    return sv;
}

std::size_t max_bytes_for_tokens(std::size_t max_tokens) noexcept {
    constexpr std::size_t kMaxSafeTokens = std::numeric_limits<std::size_t>::max() / 3U;
    if (max_tokens >= kMaxSafeTokens) {
        return std::numeric_limits<std::size_t>::max();
    }
    return max_tokens * 3U;
}

// Appends piece to current (separated by sep when current is non-empty) if it fits
// within max_bytes; otherwise flushes current into out and starts a new chunk.
void append_fitting_piece(
    std::vector<std::string>& out,
    std::string& current,
    std::string_view piece,
    std::string_view sep,
    std::size_t max_bytes
) {
    if (piece.empty()) {
        return;
    }
    if (current.empty()) {
        current.assign(piece);
        return;
    }
    if (current.size() + sep.size() + piece.size() <= max_bytes) {
        current.append(sep);
        current.append(piece);
        return;
    }
    out.push_back(std::move(current));
    current.assign(piece);
}

void flush_current(std::vector<std::string>& out, std::string& current) {
    if (!current.empty()) {
        out.push_back(std::move(current));
        current.clear();
    }
}

// Splits a single oversized word on valid UTF-8 code point boundaries.
void split_oversized_word(
    std::vector<std::string>& out,
    std::string& current,
    std::string_view word,
    std::size_t max_bytes
) {
    flush_current(out, current);

    std::size_t pos = 0;
    while (pos < word.size()) {
        std::size_t end = std::min(pos + max_bytes, word.size());
        if (end < word.size()) {
            // Walk backwards across UTF-8 continuation bytes (10xxxxxx) so we never split mid-code-point.
            while (end > pos && (static_cast<unsigned char>(word[end]) & 0xC0U) == 0x80U) {
                --end;
            }
            if (end == pos) {
                // Defensive fallback for malformed UTF-8 sequences longer than max_bytes.
                end = std::min(pos + max_bytes, word.size());
            }
        }
        out.emplace_back(word.substr(pos, end - pos));
        pos = end;
    }
}

// Splits a paragraph or sentence on ASCII whitespace, packing words into chunks.
void split_by_whitespace(
    std::vector<std::string>& out,
    std::string& current,
    std::string_view text,
    std::size_t max_bytes
) {
    std::size_t pos = 0;
    while (pos < text.size()) {
        while (pos < text.size() && is_ascii_space(text[pos])) {
            ++pos;
        }
        if (pos >= text.size()) {
            break;
        }
        std::size_t end = pos;
        while (end < text.size() && !is_ascii_space(text[end])) {
            ++end;
        }
        const std::string_view word = text.substr(pos, end - pos);
        if (word.size() <= max_bytes) {
            append_fitting_piece(out, current, word, " ", max_bytes);
        } else {
            split_oversized_word(out, current, word, max_bytes);
        }
        pos = end;
    }
}

// Splits a paragraph into sentences ending in '.', '!', or '?' followed by whitespace.
std::vector<std::string_view> split_sentences(std::string_view paragraph) {
    std::vector<std::string_view> sentences;
    std::size_t start = 0;
    std::size_t i = 0;

    while (i < paragraph.size()) {
        const char ch = paragraph[i];
        if (ch == '.' || ch == '!' || ch == '?') {
            std::size_t end = i + 1U;
            while (end < paragraph.size() &&
                   (paragraph[end] == '"' || paragraph[end] == '\'' || paragraph[end] == ')')) {
                ++end;
            }
            if (end == paragraph.size() || is_ascii_space(paragraph[end])) {
                const std::string_view sent = trim_view(paragraph.substr(start, end - start));
                if (!sent.empty()) {
                    sentences.push_back(sent);
                }
                start = end;
                while (start < paragraph.size() && is_ascii_space(paragraph[start])) {
                    ++start;
                }
                i = start;
                continue;
            }
        }
        ++i;
    }

    if (start < paragraph.size()) {
        const std::string_view tail = trim_view(paragraph.substr(start));
        if (!tail.empty()) {
            sentences.push_back(tail);
        }
    }
    return sentences;
}

// Splits trimmed text on blank-line ("\n\n") paragraph boundaries.
std::vector<std::string_view> split_paragraphs(std::string_view text) {
    std::vector<std::string_view> paragraphs;
    std::size_t start = 0;
    while (start < text.size()) {
        const std::size_t sep = text.find("\n\n", start);
        if (sep == std::string_view::npos) {
            const std::string_view para = trim_view(text.substr(start));
            if (!para.empty()) {
                paragraphs.push_back(para);
            }
            break;
        }
        const std::string_view para = trim_view(text.substr(start, sep - start));
        if (!para.empty()) {
            paragraphs.push_back(para);
        }
        start = sep + 2U;
    }
    return paragraphs;
}

}  // namespace

Sm2Result compute_sm2(
    int prev_repetitions,
    int prev_interval_days,
    double prev_ease_factor,
    int quality,
    std::int64_t now_utc_sec
) {
    if (quality < 0 || quality > 5) {
        throw std::invalid_argument("SM-2 quality must be in [0, 5]");
    }
    if (prev_repetitions < 0) {
        throw std::invalid_argument("SM-2 prev_repetitions must be >= 0");
    }
    if (prev_interval_days < 0) {
        throw std::invalid_argument("SM-2 prev_interval_days must be >= 0");
    }
    if (!std::isfinite(prev_ease_factor)) {
        throw std::invalid_argument("SM-2 prev_ease_factor must be finite");
    }

    const double diff = static_cast<double>(5 - quality);
    double new_ef = prev_ease_factor + (0.1 - diff * (0.08 + diff * 0.02));
    if (new_ef < kMinEaseFactor) {
        new_ef = kMinEaseFactor;
    }

    int repetitions = 0;
    int interval_days = 1;
    if (quality >= 3) {
        repetitions = prev_repetitions + 1;
        if (prev_repetitions == 0) {
            interval_days = 1;
        } else if (prev_repetitions == 1) {
            interval_days = 6;
        } else {
            const double raw_days = std::round(static_cast<double>(prev_interval_days) * new_ef);
            const double clamped_days = std::clamp(raw_days, 1.0, static_cast<double>(kMaxSm2IntervalDays));
            interval_days = static_cast<int>(clamped_days);
        }
    }

    const std::int64_t next_review_utc_sec =
        now_utc_sec + static_cast<std::int64_t>(interval_days) * kSecondsPerDay;

    return Sm2Result{repetitions, interval_days, new_ef, next_review_utc_sec};
}

std::size_t estimate_tokens(std::string_view text) noexcept {
    return (text.size() / 3U) + ((text.size() % 3U) != 0U ? 1U : 0U);
}

std::vector<ChatMessage> build_tutor_prompt(
    std::span<const ChatMessage> history,
    std::string_view user_input,
    std::size_t context_window,
    std::size_t max_output_tokens
) {
    if (trim_view(user_input).empty()) {
        throw std::invalid_argument("user_input must not be empty");
    }

    const std::size_t safe_total =
        (context_window / 100U) * 85U + ((context_window % 100U) * 85U) / 100U;
    if (safe_total <= max_output_tokens) {
        throw std::invalid_argument("context_window safe budget must exceed max_output_tokens");
    }

    const std::size_t prompt_budget = safe_total - max_output_tokens;
    const std::size_t base_tokens = estimate_tokens(kTutorSystemPrompt) + estimate_tokens(user_input);
    if (base_tokens > prompt_budget) {
        throw std::invalid_argument("system prompt and user_input exceed token budget");
    }

    std::vector<ChatMessage> filtered;
    filtered.reserve(history.size());
    for (const auto& msg : history) {
        if (msg.role == "user" || msg.role == "assistant") {
            filtered.push_back(msg);
        }
    }

    const std::size_t remaining_budget = prompt_budget - base_tokens;
    std::size_t used_tokens = 0;
    std::size_t keep_from = filtered.size();

    while (keep_from > 0) {
        const std::size_t msg_tokens = estimate_tokens(filtered[keep_from - 1U].content);
        if (used_tokens + msg_tokens > remaining_budget) {
            break;
        }
        used_tokens += msg_tokens;
        --keep_from;
    }

    while (keep_from < filtered.size() && filtered[keep_from].role == "assistant") {
        ++keep_from;
    }

    std::vector<ChatMessage> result;
    result.reserve(2U + (filtered.size() - keep_from));
    result.push_back(ChatMessage{"system", std::string(kTutorSystemPrompt)});
    for (std::size_t i = keep_from; i < filtered.size(); ++i) {
        result.push_back(std::move(filtered[i]));
    }
    result.push_back(ChatMessage{"user", std::string(user_input)});
    return result;
}

TutorReply parse_tutor_output(std::string_view raw_output) {
    const std::string_view trimmed = trim_view(raw_output);
    const auto parsed = extract_first_json_object(trimmed);
    if (parsed.has_value()) {
        const auto reply_en = parsed->get_string("reply_en");
        if (reply_en.has_value() && !reply_en->empty()) {
            return TutorReply{
                *reply_en,
                parsed->get_string("correction_pl").value_or(""),
                parsed->get_string("corrected_sentence").value_or(""),
                true
            };
        }
    }

    return TutorReply{std::string(trimmed), "", "", false};
}

std::vector<std::string> split_reading_chunks(
    std::string_view text,
    std::size_t max_chunk_tokens
) {
    if (max_chunk_tokens < 2U) {
        throw std::invalid_argument("max_chunk_tokens must be at least 2");
    }

    const std::string_view trimmed = trim_view(text);
    if (trimmed.empty()) {
        return {};
    }

    const std::size_t max_bytes = max_bytes_for_tokens(max_chunk_tokens);
    std::vector<std::string> chunks;
    std::string current;

    for (const std::string_view paragraph : split_paragraphs(trimmed)) {
        if (paragraph.size() <= max_bytes) {
            append_fitting_piece(chunks, current, paragraph, "\n\n", max_bytes);
            continue;
        }

        flush_current(chunks, current);
        for (const std::string_view sentence : split_sentences(paragraph)) {
            if (sentence.size() <= max_bytes) {
                append_fitting_piece(chunks, current, sentence, " ", max_bytes);
            } else {
                flush_current(chunks, current);
                split_by_whitespace(chunks, current, sentence, max_bytes);
            }
        }
    }

    flush_current(chunks, current);
    return chunks;
}

bool check_quiz_answer(const GrammarQuestion& question, int selected_index) noexcept {
    return question.correct_index >= 0 &&
           selected_index == question.correct_index &&
           static_cast<std::size_t>(selected_index) < question.options.size();
}

}  // namespace engstud
