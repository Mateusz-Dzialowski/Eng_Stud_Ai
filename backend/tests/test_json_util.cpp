#include "tests.h"

#include "engstud/json_util.h"

#include <cmath>
#include <cstdint>
#include <string>

namespace {

using engstud::JsonValue;
using engstud::extract_first_json_object;
using engstud::parse_json;
using engstud::to_json_string;
using engstud::test::TestContext;

void test_parse_json_primitives(TestContext& ctx) {
    {
        const auto val = parse_json("null");
        ctx.check(val.has_value() && val->is_null(), "parse_json null");
    }
    {
        const auto t = parse_json("true");
        const auto f = parse_json("false");
        ctx.check(t.has_value() && t->is_bool() && t->as_bool() == true, "parse_json true");
        ctx.check(f.has_value() && f->is_bool() && f->as_bool() == false, "parse_json false");
    }
    {
        const auto pos = parse_json("42");
        const auto neg = parse_json("-17");
        const auto zero = parse_json("0");
        ctx.check(pos.has_value() && pos->is_int() && pos->as_int() == 42, "parse_json positive int");
        ctx.check(neg.has_value() && neg->is_int() && neg->as_int() == -17, "parse_json negative int");
        ctx.check(zero.has_value() && zero->is_int() && zero->as_int() == 0, "parse_json zero int");
    }
    {
        const auto dbl = parse_json("3.14159");
        ctx.check(dbl.has_value() && dbl->is_double(), "parse_json double type");
        if (dbl.has_value() && dbl->as_double().has_value()) {
            ctx.check(std::abs(*dbl->as_double() - 3.14159) < 1e-9, "parse_json double value");
        }
    }
    {
        const std::string utf8_input = "\"Zażółć gęślą jaźń — test\"";
        const auto str = parse_json(utf8_input);
        ctx.check(str.has_value() && str->is_string(), "parse_json UTF-8 string type");
        ctx.check(str.has_value() && str->as_string() == "Zażółć gęślą jaźń — test",
                  "parse_json UTF-8 string with Polish diacritics");
    }
}

void test_parse_json_nested(TestContext& ctx) {
    const std::string raw =
        R"({"name":"Ala","active":true,"scores":[1,2.5,null,"ok"],"meta":{"city":"Łódź","level":2}})";
    const auto val = parse_json(raw);
    ctx.check(val.has_value() && val->is_object(), "parse_json nested object");
    if (!val.has_value() || !val->is_object()) {
        return;
    }

    ctx.check(val->get_string("name") == "Ala", "nested object string field");
    ctx.check(val->get_bool("active") == true, "nested object bool field");

    const auto* obj = val->as_object();
    ctx.check(obj != nullptr, "as_object returns non-null");
    if (!obj) {
        return;
    }

    const auto scores_it = obj->find("scores");
    ctx.check(scores_it != obj->end() && scores_it->second.is_array(), "scores is array");
    if (scores_it != obj->end() && scores_it->second.as_array() != nullptr) {
        const auto& arr = *scores_it->second.as_array();
        ctx.check(arr.size() == 4, "scores array size == 4");
        if (arr.size() == 4) {
            ctx.check(arr[0].as_int() == 1, "scores[0] == 1");
            ctx.check(arr[1].as_double().has_value() && std::abs(*arr[1].as_double() - 2.5) < 1e-9,
                      "scores[1] == 2.5");
            ctx.check(arr[2].is_null(), "scores[2] is null");
            ctx.check(arr[3].as_string() == "ok", "scores[3] == ok");
        }
    }

    const auto meta_it = obj->find("meta");
    ctx.check(meta_it != obj->end() && meta_it->second.is_object(), "meta is object");
    if (meta_it != obj->end()) {
        ctx.check(meta_it->second.get_string("city") == "Łódź", "nested meta.city");
        ctx.check(meta_it->second.get_int("level") == 2, "nested meta.level");
    }
}

void test_parse_json_invalid(TestContext& ctx) {
    ctx.check(!parse_json("").has_value(), "parse_json empty input -> nullopt");
    ctx.check(!parse_json("   \t\n  ").has_value(), "parse_json whitespace input -> nullopt");
    ctx.check(!parse_json("{invalid").has_value(), "parse_json unclosed brace -> nullopt");
    ctx.check(!parse_json("[1, 2,").has_value(), "parse_json truncated array -> nullopt");
    ctx.check(!parse_json("tru").has_value(), "parse_json invalid keyword -> nullopt");
    ctx.check(!parse_json("123 trailing").has_value(), "parse_json trailing garbage after int -> nullopt");
    ctx.check(!parse_json("{} extra").has_value(), "parse_json trailing garbage after object -> nullopt");
    ctx.check(!parse_json("\"hello\" 42").has_value(), "parse_json trailing garbage after string -> nullopt");
}

void test_extract_first_json_object(TestContext& ctx) {
    {
        const auto obj = extract_first_json_object(R"({"reply":"hello","count":3})");
        ctx.check(obj.has_value() && obj->is_object(), "extract plain JSON object");
        if (obj.has_value()) {
            ctx.check(obj->get_string("reply") == "hello", "plain extracted reply");
            ctx.check(obj->get_int("count") == 3, "plain extracted count");
        }
    }
    {
        const std::string fenced =
            "Sure! Here is your JSON response:\n"
            "```json\n"
            "{\n"
            "  \"reply_en\": \"Good job!\",\n"
            "  \"score\": 5\n"
            "}\n"
            "```\n"
            "Let me know if you need anything else.";
        const auto obj = extract_first_json_object(fenced);
        ctx.check(obj.has_value() && obj->is_object(), "extract object wrapped in markdown fences and prose");
        if (obj.has_value()) {
            ctx.check(obj->get_string("reply_en") == "Good job!", "fenced extracted reply_en");
            ctx.check(obj->get_int("score") == 5, "fenced extracted score");
        }
    }
    {
        const std::string tricky =
            R"(Prefix text {"pattern":"a}b{c","quoted":"say \"hi}\" now","inner":{"n":7}} suffix {"second":2})";
        const auto obj = extract_first_json_object(tricky);
        ctx.check(obj.has_value() && obj->is_object(),
                  "extract object with braces in strings and escaped quotes");
        if (obj.has_value()) {
            ctx.check(obj->get_string("pattern") == "a}b{c", "braces inside string preserved");
            ctx.check(obj->get_string("quoted") == R"(say "hi}" now)", "escaped quotes with brace preserved");
            const auto* map = obj->as_object();
            ctx.check(map != nullptr && map->find("inner") != map->end() &&
                          map->at("inner").get_int("n") == 7,
                      "nested inner object preserved");
            ctx.check(map != nullptr && map->find("second") == map->end(),
                      "stops after first balanced object");
        }
    }
    {
        ctx.check(!extract_first_json_object("No JSON here, only [1, 2, 3].").has_value(),
                  "extract_first_json_object with no object -> nullopt");
        ctx.check(!extract_first_json_object(R"(Broken {"a": 1, "b": [2, 3])").has_value(),
                  "extract_first_json_object with unbalanced braces -> nullopt");
        ctx.check(!extract_first_json_object(R"(Leading } then unclosed {"a": 1)").has_value(),
                  "extract_first_json_object with stray closing and unclosed brace -> nullopt");
        ctx.check(!extract_first_json_object(R"({"a": "unterminated)").has_value(),
                  "extract_first_json_object with unterminated string -> nullopt");
    }
    {
        // Earlier non-JSON braces must not prevent finding a valid JSON object later.
        const auto obj = extract_first_json_object(R"(Use {verb} form: {"reply_en":"Great!"})");
        ctx.check(obj.has_value() && obj->is_object(),
                  "extract skips invalid earlier braces to parse valid JSON object");
        if (obj.has_value()) {
            ctx.check(obj->get_string("reply_en") == "Great!", "skipped-braces extracted reply_en");
        }
    }
    {
        // Transparent comparator std::less<> allows string_view lookup without copying.
        const auto obj = extract_first_json_object(R"({"answer":"ok","n":7})");
        ctx.check(obj.has_value() && obj->as_object() != nullptr, "object exists for string_view lookup");
        if (obj.has_value() && obj->as_object() != nullptr) {
            constexpr std::string_view kKey = "answer";
            const auto it = obj->as_object()->find(kKey);
            ctx.check(it != obj->as_object()->end() && it->second.as_string() == "ok",
                      "heterogeneous string_view lookup in JsonValue::Object");
        }
    }
}

void test_to_json_string(TestContext& ctx) {
    {
        const JsonValue::Array arr{
            JsonValue(nullptr),
            JsonValue(true),
            JsonValue(false),
            JsonValue(std::int64_t{-99}),
            JsonValue(12.5),
            JsonValue(std::string("Cześć świecie!"))
        };
        JsonValue::Object root;
        root.emplace("items", JsonValue(arr));
        root.emplace("nested", JsonValue(JsonValue::Object{{"ok", JsonValue(true)}}));

        const std::string serialized = to_json_string(JsonValue(root));
        ctx.check(!serialized.empty(), "to_json_string produces non-empty output");

        const auto reparsed = parse_json(serialized);
        ctx.check(reparsed.has_value() && reparsed->is_object(), "to_json_string round-trip parses as object");
        if (reparsed.has_value() && reparsed->as_object() != nullptr) {
            const auto& obj = *reparsed->as_object();
            const auto items_it = obj.find("items");
            ctx.check(items_it != obj.end() && items_it->second.as_array() != nullptr,
                      "round-trip items array exists");
            if (items_it != obj.end() && items_it->second.as_array() != nullptr) {
                const auto& out_arr = *items_it->second.as_array();
                ctx.check(out_arr.size() == 6, "round-trip array length == 6");
                if (out_arr.size() == 6) {
                    ctx.check(out_arr[0].is_null(), "round-trip null");
                    ctx.check(out_arr[1].as_bool() == true, "round-trip true");
                    ctx.check(out_arr[2].as_bool() == false, "round-trip false");
                    ctx.check(out_arr[3].as_int() == -99, "round-trip int");
                    ctx.check(out_arr[4].as_double().has_value() &&
                                  std::abs(*out_arr[4].as_double() - 12.5) < 1e-9,
                              "round-trip double");
                    ctx.check(out_arr[5].as_string() == "Cześć świecie!", "round-trip UTF-8 string");
                }
            }
            const auto nested_it = obj.find("nested");
            ctx.check(nested_it != obj.end() && nested_it->second.get_bool("ok") == true,
                      "round-trip nested object");
        }
    }
    {
        const std::string special = "line1\nline2\t\"quoted\"\\backslash";
        const std::string serialized = to_json_string(JsonValue(special));
        ctx.check(serialized.find("\\n") != std::string::npos, "to_json_string escapes newline");
        ctx.check(serialized.find("\\\"") != std::string::npos, "to_json_string escapes quotes");
        ctx.check(serialized.find("\\\\") != std::string::npos, "to_json_string escapes backslash");

        const auto reparsed = parse_json(serialized);
        ctx.check(reparsed.has_value() && reparsed->as_string() == special,
                  "to_json_string round-trip preserves escaped characters");
    }
}

}  // namespace

int run_test_json_util() {
    TestContext ctx;

    ctx.run_case("parse_json_primitives", [&] { test_parse_json_primitives(ctx); });
    ctx.run_case("parse_json_nested", [&] { test_parse_json_nested(ctx); });
    ctx.run_case("parse_json_invalid", [&] { test_parse_json_invalid(ctx); });
    ctx.run_case("extract_first_json_object", [&] { test_extract_first_json_object(ctx); });
    ctx.run_case("to_json_string", [&] { test_to_json_string(ctx); });

    return ctx.failed;
}
