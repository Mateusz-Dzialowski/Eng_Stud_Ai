#include "engstud/english_words.h"

#include <stdexcept>
#include <utility>

namespace engstud {

EnglishWords::EnglishWords(std::filesystem::path dictionary_path)
    : dictionary_path_(std::move(dictionary_path)) {}

bool EnglishWords::contains(std::string_view /*word*/) {
    throw std::logic_error("EnglishWords::contains: not implemented");
}

}  // namespace engstud
