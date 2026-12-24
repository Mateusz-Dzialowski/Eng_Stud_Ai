// Tests of the vocabulary import endpoints, sent directly to TlsServer::handle_request().
//
// POST /api/cards/lookup     {"fronts":["..."]}
//     -> 200 {"known":["..."]}
// POST /api/cards/bulk       {"cards":[{"front":"...","back":"...","example":"...","source":"..."}]}
//     -> 200 {"created":N,"skipped":["..."]}
// POST /api/vocab/translate  {"items":[{"word":"...","context":"..."}]}
//     -> 200 {"translations":[{"word":"...","back":"..."}]}
//
// "example", "source" and "context" are optional.

#include "engstud/json_util.h"
#include "engstud/tls_server.h"
#include "tests.h"

#include <atomic>
#include <chrono>
#include <cstddef>
#include <cstdint>
#include <optional>
#include <semaphore>
#include <stdexcept>
#include <string>
#include <string_view>
#include <thread>
#include <utility>
#include <vector>

namespace {

using engstud::HttpResponse;
using engstud::JsonValue;
using engstud::test::TestContext;
using Strings = std::vector<std::string>;
using WordPairs = std::vector<std::pair<std::string, std::string>>;

const std::string kLookupPath = "/api/cards/lookup";
const std::string kBulkPath = "/api/cards/bulk";
const std::string kTranslatePath = "/api/vocab/translate";

// Returns a fixed answer and remembers the last prompt.
class FakeLlmClient final : public engstud::ILlmClient {
public:
    bool throw_next = false;
    int calls = 0;
    std::string content = R"({"1":"jabłko"})";
    std::string last_user_message;

    engstud::LlmResponse chat(
        const std::vector<engstud::ChatMessage>& messages,
        const engstud::LlmOptions&
    ) override {
        ++calls;
        last_user_message = messages.empty() ? "" : messages.back().content;
        if (throw_next) {
            throw_next = false;
            throw std::runtime_error("simulated LLM timeout");
        }
        engstud::LlmResponse resp;
        resp.content = content;
        resp.finish_reason = "stop";
        return resp;
    }

    bool is_available() override { return true; }
};

// Stays inside chat() until the test releases it, to simulate a busy model.
class BlockingLlmClient final : public engstud::ILlmClient {
public:
    std::atomic<int> calls{0};
    std::binary_semaphore entered{0};
    std::binary_semaphore release{0};

    engstud::LlmResponse chat(
        const std::vector<engstud::ChatMessage>&,
        const engstud::LlmOptions&
    ) override {
        // Only the first call reports and waits, so a wrong second call cannot block the test.
        if (++calls == 1) {
            entered.release();
            (void)release.try_acquire_for(std::chrono::seconds(10));
        }
        engstud::LlmResponse resp;
        resp.content = R"({"1":"jabłko"})";
        resp.finish_reason = "stop";
        return resp;
    }

    bool is_available() override { return true; }
};

// Sends one POST. content_type == std::nullopt means that the header is missing.
HttpResponse send_post(
    engstud::TlsServer& server,
    const std::string& path,
    const std::string& body,
    const std::optional<std::string>& content_type = "application/json"
) {
    engstud::HttpRequest req;
    req.method = "POST";
    req.path = path;
    if (content_type) {
        req.headers["content-type"] = *content_type;
    }
    req.body = body;
    return server.handle_request(req);
}

// A server with its own empty in-memory database and fake model.
struct Api {
    engstud::Database db{":memory:"};
    FakeLlmClient llm;
    engstud::TlsServer server{engstud::ServerConfig{}, db, llm};

    HttpResponse post(const std::string& path, const std::string& body) {
        return send_post(server, path, body);
    }

    std::size_t card_count() { return db.list_cards(false, 0, 1000).size(); }
};

void check_status(
    TestContext& ctx,
    const HttpResponse& resp,
    int expected,
    const std::string& label
) {
    ctx.check(resp.status_code == expected, label + ": status " + std::to_string(expected) +
                                                ", got " + std::to_string(resp.status_code));
}

// Returns the array stored under key, or nullptr if json is not an object with such an array.
const JsonValue::Array* find_array(const std::optional<JsonValue>& json, std::string_view key) {
    const auto* object = json ? json->as_object() : nullptr;
    if (!object) {
        return nullptr;
    }
    const auto it = object->find(key);
    return it == object->end() ? nullptr : it->second.as_array();
}

// Reads an array of strings from the response. A missing array or another element type gives
// std::nullopt, so it is never mistaken for an empty array.
std::optional<Strings> read_strings(const HttpResponse& resp, std::string_view key) {
    const auto json = engstud::parse_json(resp.body);
    const auto* array = find_array(json, key);
    if (!array) {
        return std::nullopt;
    }
    Strings out;
    for (const auto& item : *array) {
        auto text = item.as_string();
        if (!text) {
            return std::nullopt;
        }
        out.push_back(std::move(*text));
    }
    return out;
}

std::optional<std::int64_t> read_created(const HttpResponse& resp) {
    const auto json = engstud::parse_json(resp.body);
    return json ? json->get_int("created") : std::nullopt;
}

std::optional<WordPairs> read_translations(const HttpResponse& resp) {
    const auto json = engstud::parse_json(resp.body);
    const auto* array = find_array(json, "translations");
    if (!array) {
        return std::nullopt;
    }
    WordPairs out;
    for (const auto& item : *array) {
        auto word = item.get_string("word");
        auto back = item.get_string("back");
        if (!word || !back) {
            return std::nullopt;
        }
        out.emplace_back(std::move(*word), std::move(*back));
    }
    return out;
}

std::string make_lookup_body(const Strings& fronts) {
    return engstud::to_json_string(JsonValue::Object{
        {"fronts", JsonValue(JsonValue::Array(fronts.begin(), fronts.end()))},
    });
}

JsonValue make_card_json(
    const std::string& front,
    const std::string& back,
    const std::string& example = ""
) {
    return JsonValue(JsonValue::Object{
        {"front", JsonValue(front)},
        {"back", JsonValue(back)},
        {"example", JsonValue(example)},
        {"source", JsonValue("import")},
    });
}

std::string make_bulk_body(const JsonValue::Array& cards) {
    return engstud::to_json_string(JsonValue::Object{{"cards", JsonValue(cards)}});
}

std::string make_translate_body(const Strings& words) {
    JsonValue::Array items;
    for (const auto& word : words) {
        items.push_back(JsonValue(JsonValue::Object{
            {"word", JsonValue(word)},
            {"context", JsonValue("Some context.")},
        }));
    }
    return engstud::to_json_string(JsonValue::Object{{"items", JsonValue(items)}});
}

// Returns prefix0, prefix1, ... as count different words.
Strings make_words(const std::string& prefix, std::size_t count) {
    Strings words;
    for (std::size_t i = 0; i < count; ++i) {
        words.push_back(prefix + std::to_string(i));
    }
    return words;
}

// Expects a 400 answer that neither reaches the model nor saves anything.
void expect_bad_request(
    TestContext& ctx,
    const std::string& label,
    const std::string& path,
    const std::string& body
) {
    const std::string full_label = path + " " + label;
    ctx.run_case(full_label, [&] {
        Api api;
        const auto resp = api.post(path, body);
        check_status(ctx, resp, 400, full_label);
        const auto json = engstud::parse_json(resp.body);
        ctx.check(json && !json->get_string("error").value_or("").empty(),
                  full_label + ": has an error message");
        ctx.check(api.llm.calls == 0, full_label + ": model is not called");
        ctx.check(api.card_count() == 0, full_label + ": nothing is saved");
    });
}

// Bodies that are wrong for every endpoint reading an array named key.
void expect_array_validation(TestContext& ctx, const std::string& path, const std::string& key) {
    expect_bad_request(ctx, "empty body", path, "");
    expect_bad_request(ctx, "malformed JSON", path, "{\"" + key + "\":[");
    expect_bad_request(ctx, "body is an array", path, "[]");
    expect_bad_request(ctx, "missing array", path, "{}");
    expect_bad_request(ctx, "null instead of an array", path, "{\"" + key + "\":null}");
    expect_bad_request(ctx, "string instead of an array", path, "{\"" + key + "\":\"apple\"}");
    expect_bad_request(ctx, "empty array", path, "{\"" + key + "\":[]}");
    expect_bad_request(ctx, "number as an element", path, "{\"" + key + "\":[5]}");
}

// The server already answers 415 before routing, so the first check (a valid request must work)
// is the one that fails until the endpoint exists.
void test_content_type(TestContext& ctx) {
    const std::vector<std::pair<std::string, std::string>> valid_requests{
        {kLookupPath, make_lookup_body({"apple"})},
        {kBulkPath, make_bulk_body({make_card_json("apple", "jabłko")})},
        {kTranslatePath, make_translate_body({"apple"})},
    };
    for (const auto& request : valid_requests) {
        const std::string& path = request.first;
        const std::string& body = request.second;
        ctx.run_case(path + " requires JSON Content-Type", [&] {
            Api control;
            check_status(ctx, control.post(path, body), 200, path + " with JSON Content-Type");

            const std::vector<std::optional<std::string>> rejected_types{std::nullopt, "text/plain"};
            for (const auto& type : rejected_types) {
                const std::string label = path + " with Content-Type " + type.value_or("(missing)");
                Api api;
                check_status(ctx, send_post(api.server, path, body, type), 415, label);
                ctx.check(api.llm.calls == 0, label + ": model is not called");
                ctx.check(api.card_count() == 0, label + ": nothing is saved");
            }
        });
    }
}

void test_lookup(TestContext& ctx) {
    ctx.run_case("lookup returns known fronts", [&] {
        Api api;
        api.db.add_card("apple", "jabłko", "", "", 0);
        api.db.add_card("żółw", "turtle", "", "", 0);

        const auto resp = api.post(kLookupPath, make_lookup_body({"żółw", "cloud", "Apple"}));
        check_status(ctx, resp, 200, "lookup");
        ctx.check(read_strings(resp, "known") == Strings{"żółw", "Apple"},
                  "lookup: known fronts in the order and spelling of the request");
        ctx.check(api.llm.calls == 0, "lookup: model is not called");
        ctx.check(api.card_count() == 2, "lookup: nothing is saved");
    });

    ctx.run_case("lookup without matches", [&] {
        Api api;
        const auto resp = api.post(kLookupPath, make_lookup_body({"cloud"}));
        check_status(ctx, resp, 200, "lookup without matches");
        ctx.check(read_strings(resp, "known") == Strings{}, "lookup without matches: known is []");
    });

    ctx.run_case("lookup accepts 500 fronts", [&] {
        Api api;
        api.db.add_card("word499", "ostatnie", "", "", 0);
        const auto resp = api.post(kLookupPath, make_lookup_body(make_words("word", 500)));
        check_status(ctx, resp, 200, "lookup with 500 fronts");
        ctx.check(read_strings(resp, "known") == Strings{"word499"},
                  "lookup with 500 fronts: the last one is checked too");
    });

    expect_array_validation(ctx, kLookupPath, "fronts");
    expect_bad_request(ctx, "501 fronts", kLookupPath, make_lookup_body(make_words("word", 501)));
    expect_bad_request(ctx, "number after a valid front", kLookupPath, R"({"fronts":["apple",5]})");
}

void test_bulk_success(TestContext& ctx) {
    ctx.run_case("bulk creates cards and skips duplicates", [&] {
        Api api;
        api.db.add_card("river", "rzeka", "", "", 0);
        const std::string body = make_bulk_body({
            make_card_json("Apple", "jabłko", "Zjadła jabłko."),
            make_card_json("apple", "duplikat"),
            make_card_json("RIVER", "duplikat"),
            make_card_json("cloud", "chmura"),
        });

        const auto resp = api.post(kBulkPath, body);
        check_status(ctx, resp, 200, "bulk");
        ctx.check(read_created(resp) == 2, "bulk: created 2");
        ctx.check(read_strings(resp, "skipped") == Strings{"apple", "RIVER"}, "bulk: skipped fronts");
        ctx.check(api.card_count() == 3, "bulk: 3 cards in total");
        ctx.check(api.llm.calls == 0, "bulk: model is not called");

        bool found = false;
        for (const auto& card : api.db.list_cards(false, 0, 1000)) {
            found = found || (card.front == "Apple" && card.back == "jabłko" &&
                              card.example == "Zjadła jabłko." && card.source == "import");
        }
        ctx.check(found, "bulk: all fields are stored");

        const auto again = api.post(kBulkPath, body);
        check_status(ctx, again, 200, "bulk repeated");
        ctx.check(read_created(again) == 0, "bulk repeated: created 0");
        ctx.check(read_strings(again, "skipped") == Strings{"Apple", "apple", "RIVER", "cloud"},
                  "bulk repeated: all fronts are skipped");
        ctx.check(api.card_count() == 3, "bulk repeated: still 3 cards");
    });

    ctx.run_case("bulk without example and source", [&] {
        Api api;
        const auto resp = api.post(kBulkPath, R"({"cards":[{"front":"apple","back":"jabłko"}]})");
        check_status(ctx, resp, 200, "bulk without optional fields");
        ctx.check(read_created(resp) == 1, "bulk without optional fields: created 1");
        ctx.check(read_strings(resp, "skipped") == Strings{},
                  "bulk without optional fields: skipped is []");
    });

    ctx.run_case("bulk accepts 100 cards", [&] {
        Api api;
        JsonValue::Array cards;
        for (const auto& word : make_words("word", 100)) {
            cards.push_back(make_card_json(word, "tekst"));
        }
        const auto resp = api.post(kBulkPath, make_bulk_body(cards));
        check_status(ctx, resp, 200, "bulk with 100 cards");
        ctx.check(read_created(resp) == 100, "bulk with 100 cards: created 100");
        ctx.check(api.card_count() == 100, "bulk with 100 cards: 100 cards stored");
    });

    ctx.run_case("bulk accepts fields at the length limits", [&] {
        Api api;
        const auto card =
            make_card_json(std::string(120, 'f'), std::string(240, 'b'), std::string(400, 'e'));
        const auto resp = api.post(kBulkPath, make_bulk_body({card}));
        check_status(ctx, resp, 200, "bulk with 120/240/400 bytes");
        ctx.check(read_created(resp) == 1, "bulk with 120/240/400 bytes: created 1");
    });
}

void test_bulk_rejected(TestContext& ctx) {
    expect_array_validation(ctx, kBulkPath, "cards");

    JsonValue::Array too_many;
    for (const auto& word : make_words("word", 101)) {
        too_many.push_back(make_card_json(word, "tekst"));
    }
    expect_bad_request(ctx, "101 cards", kBulkPath, make_bulk_body(too_many));

    // The invalid card stands between valid ones, so saving cards one by one would be noticed.
    std::string many_letters;
    for (int i = 0; i < 61; ++i) {
        many_letters += "ł";
    }
    const std::vector<std::pair<std::string, JsonValue>> invalid_cards{
        {"empty front", make_card_json("", "tekst")},
        {"blank front", make_card_json(" \t\n", "tekst")},
        {"empty back", make_card_json("word", "")},
        {"blank back", make_card_json("word", "   ")},
        {"front of 121 bytes", make_card_json(std::string(121, 'f'), "tekst")},
        {"front of 61 letters and 122 bytes", make_card_json(many_letters, "tekst")},
        {"back of 241 bytes", make_card_json("word", std::string(241, 'b'))},
        {"example of 401 bytes", make_card_json("word", "tekst", std::string(401, 'e'))},
        {"missing front", JsonValue(JsonValue::Object{{"back", JsonValue("tekst")}})},
        {"missing back", JsonValue(JsonValue::Object{{"front", JsonValue("word")}})},
        {"number as front",
         JsonValue(JsonValue::Object{{"front", JsonValue(5)}, {"back", JsonValue("tekst")}})},
        {"string instead of a card", JsonValue("word")},
    };
    for (const auto& invalid : invalid_cards) {
        const JsonValue::Array cards{
            make_card_json("apple", "jabłko"),
            invalid.second,
            make_card_json("river", "rzeka"),
        };
        expect_bad_request(ctx, invalid.first, kBulkPath, make_bulk_body(cards));
    }
}

void test_translate_success(TestContext& ctx) {
    ctx.run_case("translate returns all words", [&] {
        Api api;
        api.llm.content = "```json\n{\"1\":\"jabłko\",\"2\":\"rzeka\"}\n```";
        const auto resp = api.post(
            kTranslatePath,
            R"({"items":[{"word":"Apple","context":"She ate it."},{"word":"river"}]})"
        );
        check_status(ctx, resp, 200, "translate");
        ctx.check(read_translations(resp) == WordPairs{{"Apple", "jabłko"}, {"river", "rzeka"}},
                  "translate: words of the request with their translations");
        ctx.check(api.llm.calls == 1, "translate: one model call");
        const std::string& prompt = api.llm.last_user_message;
        ctx.check(prompt.find("Apple") != std::string::npos &&
                      prompt.find("She ate it.") != std::string::npos &&
                      prompt.find("river") != std::string::npos,
                  "translate: the prompt contains words and context");
        ctx.check(api.card_count() == 0, "translate: nothing is saved");
    });

    ctx.run_case("translate skips missing items", [&] {
        Api api;
        api.llm.content = R"({"1":"jabłko","2":7,"4":"chmura"})";
        const auto resp =
            api.post(kTranslatePath, make_translate_body({"apple", "river", "stone", "cloud"}));
        check_status(ctx, resp, 200, "translate with gaps");
        ctx.check(read_translations(resp) == WordPairs{{"apple", "jabłko"}, {"cloud", "chmura"}},
                  "translate with gaps: the other words keep their own translations");
    });

    ctx.run_case("translate accepts 12 items", [&] {
        Api api;
        api.llm.content = R"({"12":"ostatnie"})";
        const auto resp = api.post(kTranslatePath, make_translate_body(make_words("word", 12)));
        check_status(ctx, resp, 200, "translate 12 items");
        ctx.check(read_translations(resp) == WordPairs{{"word11", "ostatnie"}},
                  "translate 12 items: the last one is translated");
    });
}

void test_translate_rejected(TestContext& ctx) {
    expect_array_validation(ctx, kTranslatePath, "items");
    expect_bad_request(ctx, "13 items", kTranslatePath,
                       make_translate_body(make_words("word", 13)));
    expect_bad_request(ctx, "empty word", kTranslatePath, make_translate_body({"apple", ""}));
    expect_bad_request(ctx, "blank word", kTranslatePath, make_translate_body({"apple", " \t\n"}));
    expect_bad_request(ctx, "word of 81 bytes", kTranslatePath,
                       make_translate_body({"apple", std::string(81, 'w')}));
    expect_bad_request(ctx, "missing word", kTranslatePath, R"({"items":[{"context":"text"}]})");
    expect_bad_request(ctx, "number as word", kTranslatePath, R"({"items":[{"word":5}]})");
    expect_bad_request(ctx, "number as context", kTranslatePath,
                       R"({"items":[{"word":"apple","context":5}]})");
}

void test_translate_model_errors(TestContext& ctx) {
    const std::vector<std::pair<std::string, std::string>> unusable_outputs{
        {"empty output", ""},
        {"plain text", "I cannot translate that."},
        {"truncated JSON", R"({"1":"jabł)"},
        {"empty object", "{}"},
        {"wrong value type", R"({"1":5})"},
        {"only keys out of range", R"({"2":"rzeka"})"},
    };
    for (const auto& output : unusable_outputs) {
        const std::string label = "translate, model returns " + output.first;
        ctx.run_case(label, [&] {
            Api api;
            api.llm.content = output.second;
            check_status(ctx, api.post(kTranslatePath, make_translate_body({"apple"})), 502, label);
            ctx.check(api.llm.calls == 1, label + ": model is called once");
        });
    }

    ctx.run_case("translate, model call fails", [&] {
        Api api;
        api.llm.throw_next = true;
        const std::string body = make_translate_body({"apple"});
        check_status(ctx, api.post(kTranslatePath, body), 502, "translate, model call fails");
        check_status(ctx, api.post(kTranslatePath, body), 200, "translate after a failed call");
    });
}

// Takes about 2 seconds once implemented: the server waits that long for a busy model.
void test_translate_busy(TestContext& ctx) {
    ctx.run_case("translate while the model is busy", [&] {
        engstud::Database db(":memory:");
        BlockingLlmClient llm;
        engstud::TlsServer server(engstud::ServerConfig{}, db, llm);
        const std::string body = make_translate_body({"apple"});

        HttpResponse first;
        HttpResponse second;
        bool model_started = false;
        {
            // Declared last, so the thread is joined before anything it uses is destroyed.
            const std::jthread first_request(
                [&] { first = send_post(server, kTranslatePath, body); }
            );
            model_started = llm.entered.try_acquire_for(std::chrono::seconds(2));
            if (model_started) {
                second = send_post(server, kTranslatePath, body);
            }
            llm.release.release();
        }

        ctx.check(model_started, "busy model: the first request reaches the model");
        if (!model_started) {
            return;
        }
        check_status(ctx, second, 503, "busy model, second request");
        check_status(ctx, first, 200, "busy model, first request");
        ctx.check(llm.calls.load() == 1, "busy model: the second request does not reach the model");
    });
}

}  // namespace

int run_test_vocab_api() {
    TestContext ctx;

    test_content_type(ctx);
    test_lookup(ctx);
    test_bulk_success(ctx);
    test_bulk_rejected(ctx);
    test_translate_success(ctx);
    test_translate_rejected(ctx);
    test_translate_model_errors(ctx);
    test_translate_busy(ctx);

    // Regression guard: the web client sends "source" once, next to the cards.
    ctx.run_case("bulk applies the top-level source", [&] {
        Api api;
        const auto resp = api.post(
            kBulkPath,
            R"({"source":"import-pdf","cards":[{"front":"apple","back":"jabłko"},)"
            R"({"front":"river","back":"rzeka","source":"manual"}]})"
        );
        check_status(ctx, resp, 200, "bulk with a top-level source");
        ctx.check(read_created(resp) == 2, "bulk with a top-level source: created 2");

        bool default_stored = false;
        bool override_stored = false;
        for (const auto& card : api.db.list_cards(false, 0, 1000)) {
            default_stored =
                default_stored || (card.front == "apple" && card.source == "import-pdf");
            override_stored = override_stored || (card.front == "river" && card.source == "manual");
        }
        ctx.check(default_stored, "bulk: a card without its own source gets the top-level one");
        ctx.check(override_stored, "bulk: the source of a card overrides the top-level one");
    });

    return ctx.failed;
}
