#include "engstud/english_words.h"

#include <array>
#include <cstddef>
#include <fstream>
#include <utility>

namespace engstud {
namespace {

using WordSet = std::unordered_set<std::string>;

// A stem shorter than this is not treated as a word, and such a part of a hyphenated word is
// ignored.
constexpr std::size_t kMinStemLength = 2;
// Room for /usr/share/dict/words, so the set is not rehashed while it is loaded.
constexpr std::size_t kExpectedWords = 250'000;

struct Ending {
    std::string_view suffix;
    // Put in place of the suffix ("cities" -> "city").
    std::string_view replacement;
    // Before this ending the stem may lose an e ("making") or double a consonant ("running").
    bool changes_stem;
};

constexpr std::array<Ending, 10> kEndings{{
    {"s", "", false},
    {"es", "", false},
    {"'s", "", false},
    {"ly", "", false},
    {"ed", "", true},
    {"ing", "", true},
    {"er", "", true},
    {"est", "", true},
    {"ies", "y", false},
    {"ied", "y", false},
}};

std::string to_lower_ascii(std::string_view text) {
    std::string out(text);
    for (char& c : out) {
        if (c >= 'A' && c <= 'Z') {
            c = static_cast<char>(c - 'A' + 'a');
        }
    }
    return out;
}

bool is_consonant(char c) {
    return c >= 'a' && c <= 'z' && std::string_view("aeiou").find(c) == std::string_view::npos;
}

// Returns an empty set when the file cannot be read.
WordSet read_dictionary(const std::filesystem::path& path) {
    std::ifstream file(path);
    if (!file) {
        return {};
    }
    WordSet words;
    words.reserve(kExpectedWords);
    std::string line;
    while (std::getline(file, line)) {
        if (line.ends_with('\r')) {
            line.pop_back();
        }
        if (!line.empty()) {
            words.insert(to_lower_ascii(line));
        }
    }
    if (file.bad()) {
        return {};
    }
    return words;
}

// word must be in lower case. True if it is in words or is a simple form of a word that is.
bool is_word_or_form(const WordSet& words, const std::string& word) {
    if (words.contains(word)) {
        return true;
    }
    for (const auto& [suffix, replacement, changes_stem] : kEndings) {
        if (!word.ends_with(suffix) || word.size() < suffix.size() + kMinStemLength) {
            continue;
        }
        std::string stem = word.substr(0, word.size() - suffix.size());
        if (words.contains(stem + std::string(replacement))) {
            return true;
        }
        if (!changes_stem) {
            continue;
        }
        if (words.contains(stem + 'e')) {
            return true;
        }
        if (stem.size() > kMinStemLength && is_consonant(stem.back()) &&
            stem[stem.size() - 2] == stem.back()) {
            stem.pop_back();
            if (words.contains(stem)) {
                return true;
            }
        }
    }
    return false;
}

// True if every part between hyphens that is long enough is English and there is such a part.
bool are_parts_english(const WordSet& words, std::string_view word) {
    bool found_part = false;
    while (!word.empty()) {
        const auto hyphen = word.find('-');
        const auto part = word.substr(0, hyphen);
        if (part.size() >= kMinStemLength) {
            if (!is_word_or_form(words, std::string(part))) {
                return false;
            }
            found_part = true;
        }
        word = (hyphen == std::string_view::npos) ? std::string_view{} : word.substr(hyphen + 1);
    }
    return found_part;
}

}  // namespace

EnglishWords::EnglishWords(std::filesystem::path dictionary_path)
    : dictionary_path_(std::move(dictionary_path)) {}

bool EnglishWords::contains(std::string_view word) {
    std::call_once(load_once_, [this] { words_ = read_dictionary(dictionary_path_); });
    if (word.empty()) {
        return false;
    }
    if (words_.empty()) {
        return true;  // no dictionary, the filter is off
    }
    const std::string lower = to_lower_ascii(word);
    return is_word_or_form(words_, lower) ||
           (lower.find('-') != std::string::npos && are_parts_english(words_, lower));
}

}  // namespace engstud
