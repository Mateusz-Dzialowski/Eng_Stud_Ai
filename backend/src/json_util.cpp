#include "engstud/json_util.h"

#include <json-c/json.h>

#include <algorithm>
#include <cctype>
#include <cstddef>
#include <limits>
#include <memory>
#include <stdexcept>
#include <string>
#include <string_view>
#include <variant>

namespace engstud {
namespace {

struct JsonObjDeleter {
    void operator()(json_object* obj) const noexcept {
        if (obj != nullptr) {
            json_object_put(obj);
        }
    }
};

struct JsonTokenerDeleter {
    void operator()(json_tokener* tok) const noexcept {
        if (tok != nullptr) {
            json_tokener_free(tok);
        }
    }
};

using JsonObjPtr = std::unique_ptr<json_object, JsonObjDeleter>;
using JsonTokenerPtr = std::unique_ptr<json_tokener, JsonTokenerDeleter>;

bool is_ascii_space(char ch) noexcept {
    return std::isspace(static_cast<unsigned char>(ch)) != 0;
}

bool is_all_whitespace(std::string_view sv) noexcept {
    return std::all_of(sv.begin(), sv.end(), is_ascii_space);
}

// Recursively converts a borrowed json_object* tree into an owning JsonValue.
JsonValue from_json_object(json_object* obj) {
    if (obj == nullptr) {
        return JsonValue(nullptr);
    }

    switch (json_object_get_type(obj)) {
        case json_type_null:
            return JsonValue(nullptr);
        case json_type_boolean:
            return JsonValue(json_object_get_boolean(obj) != 0);
        case json_type_int:
            return JsonValue(static_cast<std::int64_t>(json_object_get_int64(obj)));
        case json_type_double:
            return JsonValue(json_object_get_double(obj));
        case json_type_string: {
            const char* str = json_object_get_string(obj);
            const int len = json_object_get_string_len(obj);
            if (str == nullptr || len <= 0) {
                return JsonValue(std::string{});
            }
            return JsonValue(std::string(str, static_cast<std::size_t>(len)));
        }
        case json_type_array: {
            const std::size_t len = json_object_array_length(obj);
            JsonValue::Array arr;
            arr.reserve(len);
            for (std::size_t i = 0; i < len; ++i) {
                arr.push_back(from_json_object(json_object_array_get_idx(obj, i)));
            }
            return JsonValue(std::move(arr));
        }
        case json_type_object: {
            JsonValue::Object map;
            auto it = json_object_iter_begin(obj);
            const auto end = json_object_iter_end(obj);
            while (!json_object_iter_equal(&it, &end)) {
                const char* key = json_object_iter_peek_name(&it);
                json_object* val = json_object_iter_peek_value(&it);
                map.emplace(key != nullptr ? std::string(key) : std::string{},
                            from_json_object(val));
                json_object_iter_next(&it);
            }
            return JsonValue(std::move(map));
        }
    }

    return JsonValue(nullptr);
}

// Recursively builds an owning json_object* tree from a JsonValue.
JsonObjPtr to_json_object(const JsonValue& value) {
    return std::visit(
        [](const auto& alt) -> JsonObjPtr {
            using T = std::decay_t<decltype(alt)>;
            if constexpr (std::is_same_v<T, std::nullptr_t>) {
                return JsonObjPtr(nullptr);
            } else if constexpr (std::is_same_v<T, bool>) {
                JsonObjPtr obj(json_object_new_boolean(alt ? 1 : 0));
                if (!obj) {
                    throw std::runtime_error("json_object_new_boolean failed");
                }
                return obj;
            } else if constexpr (std::is_same_v<T, std::int64_t>) {
                JsonObjPtr obj(json_object_new_int64(alt));
                if (!obj) {
                    throw std::runtime_error("json_object_new_int64 failed");
                }
                return obj;
            } else if constexpr (std::is_same_v<T, double>) {
                JsonObjPtr obj(json_object_new_double(alt));
                if (!obj) {
                    throw std::runtime_error("json_object_new_double failed");
                }
                return obj;
            } else if constexpr (std::is_same_v<T, std::string>) {
                if (alt.size() > static_cast<std::size_t>(std::numeric_limits<int>::max())) {
                    throw std::runtime_error("JSON string exceeds INT_MAX bytes");
                }
                JsonObjPtr obj(json_object_new_string_len(alt.data(), static_cast<int>(alt.size())));
                if (!obj) {
                    throw std::runtime_error("json_object_new_string_len failed");
                }
                return obj;
            } else if constexpr (std::is_same_v<T, JsonValue::Array>) {
                JsonObjPtr arr(json_object_new_array());
                if (!arr) {
                    throw std::runtime_error("json_object_new_array failed");
                }
                for (const auto& item : alt) {
                    JsonObjPtr child = to_json_object(item);
                    if (json_object_array_add(arr.get(), child.get()) != 0) {
                        throw std::runtime_error("json_object_array_add failed");
                    }
                    // Ownership of child transferred to arr on success.
                    child.release();
                }
                return arr;
            } else {
                JsonObjPtr obj(json_object_new_object());
                if (!obj) {
                    throw std::runtime_error("json_object_new_object failed");
                }
                for (const auto& [key, val] : alt) {
                    JsonObjPtr child = to_json_object(val);
                    if (json_object_object_add(obj.get(), key.c_str(), child.get()) != 0) {
                        throw std::runtime_error("json_object_object_add failed");
                    }
                    // Ownership of child transferred to obj on success.
                    child.release();
                }
                return obj;
            }
        },
        value.data
    );
}

}  // namespace

std::optional<JsonValue> parse_json(std::string_view input) {
    if (input.empty() || is_all_whitespace(input)) {
        return std::nullopt;
    }

    // Reserve 1 extra byte for a trailing space delimiter so json_tokener_parse_ex
    // terminates top-level numbers cleanly without reading past input.size().
    constexpr std::size_t kMaxLen = static_cast<std::size_t>(std::numeric_limits<int>::max()) - 1U;
    if (input.size() > kMaxLen) {
        return std::nullopt;
    }

    std::string padded;
    padded.reserve(input.size() + 1U);
    padded.append(input);
    padded.push_back(' ');

    JsonTokenerPtr tok(json_tokener_new());
    if (!tok) {
        throw std::runtime_error("Failed to allocate json_tokener");
    }
    json_tokener_set_flags(tok.get(), JSON_TOKENER_STRICT);

    JsonObjPtr root(json_tokener_parse_ex(tok.get(), padded.data(), static_cast<int>(padded.size())));
    if (json_tokener_get_error(tok.get()) != json_tokener_success) {
        return std::nullopt;
    }

    const std::size_t parse_end = json_tokener_get_parse_end(tok.get());
    if (parse_end < input.size()) {
        const std::string_view trailing = input.substr(parse_end);
        if (!is_all_whitespace(trailing)) {
            return std::nullopt;
        }
    }

    return from_json_object(root.get());
}

std::optional<JsonValue> extract_first_json_object(std::string_view text) {
    for (std::size_t start = 0; start < text.size(); ++start) {
        if (text[start] != '{') {
            continue;
        }

        bool in_string = false;
        bool escaped = false;
        int depth = 0;

        for (std::size_t pos = start; pos < text.size(); ++pos) {
            const char ch = text[pos];
            if (in_string) {
                if (escaped) {
                    escaped = false;
                } else if (ch == '\\') {
                    escaped = true;
                } else if (ch == '"') {
                    in_string = false;
                }
                continue;
            }

            if (ch == '"') {
                in_string = true;
            } else if (ch == '{') {
                ++depth;
            } else if (ch == '}') {
                --depth;
                if (depth == 0) {
                    const std::string_view candidate = text.substr(start, pos - start + 1U);
                    auto parsed = parse_json(candidate);
                    if (parsed.has_value() && parsed->is_object()) {
                        return parsed;
                    }
                    // This balanced {...} was not valid JSON; continue scanning from the next '{'.
                    break;
                }
            }
        }
    }

    return std::nullopt;
}

std::string to_json_string(const JsonValue& value) {
    JsonObjPtr root = to_json_object(value);
    if (!root) {
        return "null";
    }

    const char* raw = json_object_to_json_string_ext(
        root.get(),
        JSON_C_TO_STRING_PLAIN | JSON_C_TO_STRING_NOSLASHESCAPE
    );
    if (raw == nullptr) {
        throw std::runtime_error("json_object_to_json_string_ext failed");
    }
    return std::string(raw);
}

}  // namespace engstud
