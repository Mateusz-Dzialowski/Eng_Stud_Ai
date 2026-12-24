#include "engstud/vocab_generator.h"

#include <stdexcept>

namespace engstud {

bool is_cefr_level(std::string_view /*level*/) noexcept {
    // Not implemented. A noexcept function must not throw, so no level is accepted yet.
    return false;
}

std::string pick_random_topic() {
    throw std::logic_error("pick_random_topic: not implemented");
}

std::vector<std::string> build_avoid_list(
    std::span<const std::string> /*rejected*/,
    std::span<const Card> /*stored*/
) {
    throw std::logic_error("build_avoid_list: not implemented");
}

std::vector<ChatMessage> build_generation_prompt(
    std::string_view /*level*/,
    std::string_view /*topic*/,
    std::span<const std::string> /*avoid*/,
    std::size_t /*context_window*/,
    std::size_t /*max_output_tokens*/
) {
    throw std::logic_error("build_generation_prompt: not implemented");
}

std::vector<NewCard> parse_generated_cards(std::string_view /*raw_output*/) {
    throw std::logic_error("parse_generated_cards: not implemented");
}

std::vector<NewCard> select_new_cards(
    std::span<const NewCard> /*cards*/,
    std::span<const std::string> /*known_fronts*/,
    std::size_t /*max_count*/
) {
    throw std::logic_error("select_new_cards: not implemented");
}

}  // namespace engstud
