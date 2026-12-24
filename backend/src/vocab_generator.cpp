#include "engstud/vocab_generator.h"

#include "engstud/json_util.h"

#include <algorithm>
#include <array>
#include <functional>
#include <random>
#include <set>
#include <stdexcept>
#include <utility>

namespace engstud {
namespace {

constexpr std::string_view kGenerationSystemPrompt =
    "You write English vocabulary flashcards for a Polish learner. Reply with one JSON object "
    "per line and nothing else: no Markdown, no numbering, no comments. Every object has exactly "
    "these keys: \"word\" (an English word or short phrase in its dictionary form, without "
    "\"to\" or an article), \"pl\" (its most common Polish translation), \"example\" (one natural "
    "English sentence of 5 to 12 words using the word in that meaning). Never repeat a word.";

std::string_view trim(std::string_view text) noexcept {
    constexpr std::string_view kSpaces = " \t\r\n\v\f";
    const auto first = text.find_first_not_of(kSpaces);
    if (first == std::string_view::npos) {
        return {};
    }
    return text.substr(first, text.find_last_not_of(kSpaces) - first + 1);
}

// ASCII only, so that the result does not depend on the process locale.
std::string to_lower_ascii(std::string_view text) {
    std::string out(text);
    for (char& c : out) {
        if (c >= 'A' && c <= 'Z') {
            c = static_cast<char>(c - 'A' + 'a');
        }
    }
    return out;
}

bool has_control_chars(std::string_view text) noexcept {
    return std::any_of(text.begin(), text.end(), [](char c) {
        const auto byte = static_cast<unsigned char>(c);
        return byte < 0x20U || byte == 0x7FU;
    });
}

bool is_ascii_letter(char c) noexcept {
    return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z');
}

bool is_word_char(char c) noexcept {
    return is_ascii_letter(c) || c == ' ' || c == '\'' || c == '-';
}

bool is_usable_field(std::string_view text, std::size_t max_bytes) noexcept {
    return !text.empty() && text.size() <= max_bytes && !has_control_chars(text);
}

// Turns one object of the model answer into a card, or std::nullopt if it is unusable.
std::optional<NewCard> to_card(const JsonValue& json) {
    const auto word = json.get_string("word");
    const auto pl = json.get_string("pl");
    const auto example = json.get_string("example");
    if (!word || !pl || !example) {
        return std::nullopt;
    }

    std::string_view front = trim(*word);
    if (to_lower_ascii(front.substr(0, 3)) == "to ") {
        front = trim(front.substr(3));
    }
    const std::string_view back = trim(*pl);
    const std::string_view sentence = trim(*example);

    if (!is_usable_field(front, kMaxGeneratedWordBytes) ||
        !std::all_of(front.begin(), front.end(), is_word_char) ||
        !std::any_of(front.begin(), front.end(), is_ascii_letter) ||
        !is_usable_field(back, kMaxGeneratedBackBytes) ||
        !is_usable_field(sentence, kMaxGeneratedExampleBytes) ||
        // An untranslated word teaches nothing.
        to_lower_ascii(front) == to_lower_ascii(back)) {
        return std::nullopt;
    }
    return NewCard{std::string(front), std::string(back), std::string(sentence), "gemma"};
}

}  // namespace

bool is_cefr_level(std::string_view level) noexcept {
    return level == "A1" || level == "A2" || level == "B1" || level == "B2" || level == "C1";
}

std::string pick_random_topic() {
    static constexpr std::array<std::string_view, 12> kTopics{
        "travel",       "food and cooking", "work",    "health",
        "home",         "shopping",         "weather", "free time",
        "education",    "technology",       "nature",  "city life",
    };
    std::random_device random;
    return std::string(kTopics[random() % kTopics.size()]);
}

std::vector<std::string> build_avoid_list(
    std::span<const std::string> rejected,
    std::span<const Card> stored
) {
    // Ids grow with time, so the highest id is the newest card. The caller's order may differ.
    std::vector<std::reference_wrapper<const Card>> newest_first(stored.begin(), stored.end());
    std::sort(newest_first.begin(), newest_first.end(), [](const Card& a, const Card& b) {
        return a.id > b.id;
    });

    std::vector<std::string> words;
    std::set<std::string> seen;
    std::size_t total_bytes = 0;
    // Returns false when the list is full.
    const auto add = [&](const std::string& word) {
        if (trim(word).empty() || !is_usable_field(word, kMaxGeneratedWordBytes) ||
            !seen.insert(to_lower_ascii(word)).second) {
            return true;
        }
        const std::size_t added_bytes = word.size() + (words.empty() ? 0U : 2U);
        if (total_bytes + added_bytes > kMaxAvoidListBytes) {
            return false;
        }
        total_bytes += added_bytes;
        words.push_back(word);
        return true;
    };

    for (const auto& word : rejected) {
        if (!add(word)) {
            return words;
        }
    }
    for (const Card& card : newest_first) {
        if (!add(card.front)) {
            break;
        }
    }
    return words;
}

std::vector<ChatMessage> build_generation_prompt(
    std::string_view level,
    std::string_view topic,
    std::span<const std::string> avoid,
    std::size_t context_window,
    std::size_t max_output_tokens
) {
    if (!is_cefr_level(level)) {
        throw std::invalid_argument("level must be A1, A2, B1, B2 or C1");
    }
    if (trim(topic).empty() || topic.size() > kMaxTopicBytes) {
        throw std::invalid_argument(
            "topic must not be blank or longer than " + std::to_string(kMaxTopicBytes) + " bytes"
        );
    }

    std::string request = "Write " + std::to_string(kGeneratedWordsPerCall) +
                          " flashcards at CEFR level " + std::string(level) +
                          ". Topic: " + std::string(topic) + ".";
    if (!avoid.empty()) {
        request += " Do not use any of these words: ";
        for (std::size_t i = 0; i < avoid.size(); ++i) {
            if (i > 0) {
                request += ", ";
            }
            request += avoid[i];
        }
        request += '.';
    }

    // 85% of the window, computed in two parts so that a huge value cannot overflow.
    const std::size_t safe_total = context_window / 100U * 85U + context_window % 100U * 85U / 100U;
    const std::size_t prompt_tokens =
        estimate_tokens(kGenerationSystemPrompt) + estimate_tokens(request);
    if (max_output_tokens > safe_total || prompt_tokens > safe_total - max_output_tokens) {
        throw std::invalid_argument("generation prompt does not fit in the context window");
    }

    return {
        {"system", std::string(kGenerationSystemPrompt)},
        {"user", std::move(request)},
    };
}

std::vector<NewCard> parse_generated_cards(std::string_view raw_output) {
    std::vector<NewCard> cards;
    std::set<std::string> seen;
    // Each object is read on its own, so a cut off or broken one does not lose the others.
    // The text between two '}' holds at most one flat object: it starts at the last '{', which
    // skips the opening of a wrapping object.
    std::size_t start = 0;
    for (auto end = raw_output.find('}'); end != std::string_view::npos;
         end = raw_output.find('}', start)) {
        const auto chunk = raw_output.substr(start, end - start + 1);
        start = end + 1;
        const auto open = chunk.rfind('{');
        if (open == std::string_view::npos) {
            continue;
        }
        const auto json = parse_json(chunk.substr(open));
        if (!json) {
            continue;
        }
        auto card = to_card(*json);
        if (card && seen.insert(to_lower_ascii(card->front)).second) {
            cards.push_back(std::move(*card));
        }
    }
    return cards;
}

std::vector<NewCard> select_new_cards(
    std::span<const NewCard> cards,
    std::span<const std::string> known_fronts,
    std::size_t max_count
) {
    std::vector<NewCard> selected;
    for (const auto& card : cards) {
        if (selected.size() >= max_count) {
            break;
        }
        if (std::find(known_fronts.begin(), known_fronts.end(), card.front) == known_fronts.end()) {
            selected.push_back(card);
        }
    }
    return selected;
}

}  // namespace engstud
