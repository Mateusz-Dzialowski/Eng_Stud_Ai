#pragma once

#include <cstdint>
#include <functional>
#include <map>
#include <optional>
#include <string>
#include <string_view>
#include <variant>
#include <vector>

namespace engstud {

// Lightweight JSON value representation independent of json-c, OpenSSL, SQLite, and libcurl.
// Keeping json-c confined to json_util.cpp avoids leaking C headers into domain code.
struct JsonValue {
    using Array = std::vector<JsonValue>;
    using Object = std::map<std::string, JsonValue, std::less<>>;
    using Storage = std::variant<std::nullptr_t, bool, std::int64_t, double, std::string, Array, Object>;

    Storage data = nullptr;

    JsonValue() = default;
    JsonValue(std::nullptr_t) : data(nullptr) {}
    JsonValue(bool value) : data(value) {}
    JsonValue(std::int64_t value) : data(value) {}
    JsonValue(int value) : data(static_cast<std::int64_t>(value)) {}
    JsonValue(double value) : data(value) {}
    JsonValue(std::string value) : data(std::move(value)) {}
    JsonValue(const char* value) : data(std::string(value)) {}
    JsonValue(Array value) : data(std::move(value)) {}
    JsonValue(Object value) : data(std::move(value)) {}

    bool is_null() const noexcept { return std::holds_alternative<std::nullptr_t>(data); }
    bool is_bool() const noexcept { return std::holds_alternative<bool>(data); }
    bool is_int() const noexcept { return std::holds_alternative<std::int64_t>(data); }
    bool is_double() const noexcept { return std::holds_alternative<double>(data); }
    bool is_string() const noexcept { return std::holds_alternative<std::string>(data); }
    bool is_array() const noexcept { return std::holds_alternative<Array>(data); }
    bool is_object() const noexcept { return std::holds_alternative<Object>(data); }

    std::optional<std::string> as_string() const {
        if (const auto* val = std::get_if<std::string>(&data)) {
            return *val;
        }
        return std::nullopt;
    }

    std::optional<std::int64_t> as_int() const noexcept {
        if (const auto* val = std::get_if<std::int64_t>(&data)) {
            return *val;
        }
        return std::nullopt;
    }

    std::optional<double> as_double() const noexcept {
        if (const auto* d = std::get_if<double>(&data)) {
            return *d;
        }
        if (const auto* i = std::get_if<std::int64_t>(&data)) {
            return static_cast<double>(*i);
        }
        return std::nullopt;
    }

    std::optional<bool> as_bool() const noexcept {
        if (const auto* val = std::get_if<bool>(&data)) {
            return *val;
        }
        return std::nullopt;
    }

    const Array* as_array() const noexcept {
        return std::get_if<Array>(&data);
    }

    const Object* as_object() const noexcept {
        return std::get_if<Object>(&data);
    }

    // Returns the string field for key if this value is an object and the field is a string.
    std::optional<std::string> get_string(std::string_view key) const {
        const auto* obj = as_object();
        if (!obj) {
            return std::nullopt;
        }
        const auto it = obj->find(key);
        if (it == obj->end()) {
            return std::nullopt;
        }
        return it->second.as_string();
    }

    // Returns the integer field for key if this value is an object and the field is an int.
    std::optional<std::int64_t> get_int(std::string_view key) const noexcept {
        const auto* obj = as_object();
        if (!obj) {
            return std::nullopt;
        }
        const auto it = obj->find(key);
        if (it == obj->end()) {
            return std::nullopt;
        }
        return it->second.as_int();
    }

    // Returns the boolean field for key if this value is an object and the field is a bool.
    std::optional<bool> get_bool(std::string_view key) const noexcept {
        const auto* obj = as_object();
        if (!obj) {
            return std::nullopt;
        }
        const auto it = obj->find(key);
        if (it == obj->end()) {
            return std::nullopt;
        }
        return it->second.as_bool();
    }
};

// Parses a complete JSON document using json-c.
// Returns std::nullopt on empty input, syntax error, or trailing garbage.
std::optional<JsonValue> parse_json(std::string_view input);

// Extracts and parses the first valid balanced JSON object ({...}) found inside text.
// If an earlier {...} fragment is not valid JSON (for example, "Use {verb}: {\"a\":1}"),
// scanning continues to subsequent '{' candidates until a valid JSON object is parsed.
// Returns std::nullopt if no balanced valid JSON object exists.
std::optional<JsonValue> extract_first_json_object(std::string_view text);

// Serializes value into a compact valid UTF-8 JSON string using json-c.
std::string to_json_string(const JsonValue& value);

}  // namespace engstud
