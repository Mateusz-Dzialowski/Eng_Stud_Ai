#include "engstud/vocab_service.h"

#include <stdexcept>

namespace engstud {

std::vector<ChatMessage> build_translation_prompt(
    std::span<const TranslationItem> /*items*/,
    std::size_t /*context_window*/,
    std::size_t /*max_output_tokens*/
) {
    throw std::logic_error("build_translation_prompt: not implemented");
}

std::vector<std::optional<std::string>> parse_translation_output(
    std::string_view /*raw_output*/,
    std::size_t /*item_count*/
) {
    throw std::logic_error("parse_translation_output: not implemented");
}

}  // namespace engstud
