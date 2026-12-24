#pragma once

#include <filesystem>
#include <mutex>
#include <string>
#include <string_view>
#include <unordered_set>

namespace engstud {

// Tells whether a word is English, using a dictionary file with one word per line (on macOS
// /usr/share/dict/words). Used to keep foreign words off the vocabulary import list.
//
// The file is read once, at the first call of contains(), and kept in memory. contains() may be
// called from several threads at once. Because of the mutex-like std::once_flag member the
// object cannot be copied or moved.
class EnglishWords {
public:
    // Only remembers the path; does not touch the file.
    explicit EnglishWords(std::filesystem::path dictionary_path);

    // Returns true if word is in the dictionary, ignoring ASCII letter case, or is a simple form
    // of a word that is:
    // - with the ending s, es, ed, ing, er, est, ly or 's ("cats", "boxes", "walked"),
    // - with ies or ied instead of y ("cities", "tried"),
    // - with an e dropped before the ending ("making"),
    // - with a consonant doubled before the ending ("running").
    // A word with hyphens is also English when every part of at least 2 characters is English
    // ("well-known", "e-mail") and there is at least one such part.
    // An empty word is not English.
    // When the dictionary file is missing, unreadable or empty, the filter is off and every
    // word counts as English. Does not throw for such a file.
    bool contains(std::string_view word);

private:
    std::filesystem::path dictionary_path_;
    std::once_flag load_once_;
    // Lower-case dictionary words; empty when the file could not be read.
    std::unordered_set<std::string> words_;
};

}  // namespace engstud
