// Tests of Database::list_cards_page(), EnglishWords and the two /api/words routes.
//
// GET  /api/words?offset=0&limit=25          -> 200 {"total":N,"cards":[...]}, 400 for bad values
// POST /api/words/check {"words":[...]}      -> 200 {"english":[...]}, 400 for a bad body
//
// Every case uses its own ":memory:" database and its own small dictionary file; the system
// dictionary is never read.

#include "engstud/db.h"
#include "engstud/english_words.h"
#include "engstud/json_util.h"
#include "engstud/tls_server.h"
#include "tests.h"

#include <unistd.h>

#include <atomic>
#include <cstddef>
#include <cstdint>
#include <filesystem>
#include <fstream>
#include <stdexcept>
#include <string>
#include <thread>
#include <vector>

namespace {

using engstud::Database;
using engstud::EnglishWords;
using engstud::HttpResponse;
using engstud::JsonValue;
using engstud::test::TestContext;
using Words = std::vector<std::string>;

constexpr std::int64_t kNow = 1'800'000'000;

// A dictionary file in the temporary directory, removed at the end of the case.
class TempDictionary {
public:
    TempDictionary() : path_(unique_path()) {
        std::ofstream file(path_);
        for (const char* word : {"apple", "river", "cat", "make", "nice", "run", "stop", "big",
                                 "city", "try", "carry", "walk", "box", "tall", "quick", "well",
                                 "known", "mail", "shirt", "Poland"}) {
            file << word << '\n';
        }
        if (!file) {
            throw std::runtime_error("setup: cannot write the dictionary");
        }
    }
    ~TempDictionary() {
        std::error_code ignored;
        std::filesystem::remove(path_, ignored);
    }
    TempDictionary(const TempDictionary&) = delete;
    TempDictionary& operator=(const TempDictionary&) = delete;

    const std::filesystem::path& path() const { return path_; }

    static std::filesystem::path unique_path() {
        static std::atomic<int> counter{0};
        return std::filesystem::temp_directory_path() /
               ("engstud_test_words_" + std::to_string(::getpid()) + "_" +
                std::to_string(counter++) + ".txt");
    }

private:
    std::filesystem::path path_;
};

// The model is never needed for these routes.
class UnusedLlmClient final : public engstud::ILlmClient {
public:
    engstud::LlmResponse chat(
        const std::vector<engstud::ChatMessage>&,
        const engstud::LlmOptions&
    ) override {
        throw std::runtime_error("the model must not be called");
    }

    bool is_available() override { return true; }
};

engstud::ServerConfig config_with(const std::filesystem::path& dictionary) {
    engstud::ServerConfig config;
    config.dictionary_path = dictionary.string();
    return config;
}

// A server with its own empty database and the small dictionary (or the given path).
struct Api {
    TempDictionary dictionary;
    Database db{":memory:"};
    UnusedLlmClient llm;
    engstud::TlsServer server;

    Api() : server(config_with(dictionary.path()), db, llm) {}
    explicit Api(const std::filesystem::path& path) : server(config_with(path), db, llm) {}

    HttpResponse get(const std::string& path, const std::string& query = "") {
        engstud::HttpRequest req;
        req.method = "GET";
        req.path = path;
        req.query = query;
        return server.handle_request(req);
    }

    HttpResponse check(const std::string& body, const std::string& type = "application/json") {
        engstud::HttpRequest req;
        req.method = "POST";
        req.path = "/api/words/check";
        req.headers["content-type"] = type;
        req.body = body;
        return server.handle_request(req);
    }
};

std::int64_t add_card(Database& db, const std::string& front) {
    return db.add_card(front, "back of " + front, "", "manual", kNow);
}

// "word000", "word001", ... so the alphabetical order is the order of the numbers.
std::string numbered(int i) {
    std::string digits = std::to_string(i);
    return "word" + std::string(3 - digits.size(), '0') + digits;
}

void add_numbered(Database& db, int count) {
    // Added backwards, so that the order of ids differs from the order of fronts.
    for (int i = count - 1; i >= 0; --i) {
        add_card(db, numbered(i));
    }
}

Words fronts_of(const std::vector<engstud::Card>& cards) {
    Words fronts;
    for (const auto& card : cards) {
        fronts.push_back(card.front);
    }
    return fronts;
}

void check_status(
    TestContext& ctx,
    const HttpResponse& resp,
    int expected,
    const std::string& label
) {
    ctx.check(resp.status_code == expected, label + ": status " + std::to_string(expected) +
                                                ", got " + std::to_string(resp.status_code));
}

// The array under key of a 200 answer. Throws when the answer has no such array.
JsonValue::Array array_of(const HttpResponse& resp, const std::string& key) {
    const auto json = engstud::parse_json(resp.body);
    const auto* object = json ? json->as_object() : nullptr;
    if (resp.status_code != 200 || !object || !object->contains(key) ||
        !object->at(key).is_array()) {
        throw std::runtime_error("no \"" + key + "\" array, status " +
                                 std::to_string(resp.status_code));
    }
    return *object->at(key).as_array();
}

std::int64_t total_of(const HttpResponse& resp) {
    const auto json = engstud::parse_json(resp.body);
    return json ? json->get_int("total").value_or(-1) : -1;
}

Words fronts_of(const JsonValue::Array& cards) {
    Words fronts;
    for (const auto& card : cards) {
        fronts.push_back(card.get_string("front").value_or(""));
    }
    return fronts;
}

std::string words_body(const Words& words) {
    return to_json_string(JsonValue::Object{
        {"words", JsonValue::Array(words.begin(), words.end())},
    });
}

Words english_of(const HttpResponse& resp) {
    Words words;
    for (const auto& word : array_of(resp, "english")) {
        words.push_back(word.as_string().value_or(""));
    }
    return words;
}

// ---------------------------------------------------------------------------
// Database::list_cards_page
// ---------------------------------------------------------------------------

void test_page_empty(TestContext& ctx) {
    Database db(":memory:");
    const auto page = db.list_cards_page(0, 25);
    ctx.check(page.total == 0 && page.cards.empty(), "empty database: no cards, total 0");
}

void test_page_order(TestContext& ctx) {
    Database db(":memory:");
    const auto banana = add_card(db, "banana");
    const auto upper_apple = add_card(db, "Apple");
    const auto cherry = add_card(db, "cherry");
    const auto lower_apple = add_card(db, "apple");
    const auto upper_banana = add_card(db, "Banana");

    const auto page = db.list_cards_page(0, 10);
    std::vector<std::int64_t> ids;
    for (const auto& card : page.cards) {
        ids.push_back(card.id);
    }
    ctx.check(ids == std::vector<std::int64_t>{upper_apple, lower_apple, banana, upper_banana,
                                               cherry},
              "order: front ignoring case, then id");
    ctx.check(page.total == 5, "order: total 5");
}

void test_page_slices(TestContext& ctx) {
    Database db(":memory:");
    add_numbered(db, 30);

    const auto first = db.list_cards_page(0, 25);
    ctx.check(first.cards.size() == 25 && first.total == 30, "first page: 25 of 30");
    ctx.check(!first.cards.empty() && first.cards.front().front == numbered(0) &&
                  first.cards.back().front == numbered(24),
              "first page: words 0 to 24");

    const auto second = db.list_cards_page(25, 25);
    ctx.check(second.cards.size() == 5 && second.total == 30, "second page: 5 of 30");
    ctx.check(fronts_of(db.list_cards_page(24, 2).cards) == Words{numbered(24), numbered(25)},
              "any offset works");

    for (const int offset : {30, 1000}) {
        const auto past = db.list_cards_page(offset, 25);
        ctx.check(past.cards.empty() && past.total == 30,
                  "offset past the end: no cards, total 30");
    }
}

void test_page_card_fields(TestContext& ctx) {
    Database db(":memory:");
    const auto id = db.add_card("apple", "jabłko", "An apple a day.", "manual", kNow);
    (void)db.review_card(id, 5, kNow);
    const auto stored = db.get_card(id);
    const auto page = db.list_cards_page(0, 25);
    ctx.check(stored && page.cards.size() == 1 && page.cards[0].back == "jabłko" &&
                  page.cards[0].example == stored->example &&
                  page.cards[0].source == stored->source &&
                  page.cards[0].repetitions == stored->repetitions &&
                  page.cards[0].next_review_utc_sec == stored->next_review_utc_sec,
              "a card of a page has all fields");
}

void test_page_invalid(TestContext& ctx) {
    Database db(":memory:");
    ctx.expect_throw<std::invalid_argument>("negative offset", [&] {
        (void)db.list_cards_page(-1, 25);
    });
    ctx.expect_throw<std::invalid_argument>("limit 0", [&] { (void)db.list_cards_page(0, 0); });
    ctx.expect_throw<std::invalid_argument>("negative limit", [&] {
        (void)db.list_cards_page(0, -1);
    });
}

// ---------------------------------------------------------------------------
// EnglishWords
// ---------------------------------------------------------------------------

void expect_words(TestContext& ctx, const Words& words, bool expected) {
    const TempDictionary dictionary;
    EnglishWords english(dictionary.path());
    for (const auto& word : words) {
        ctx.run_case("contains '" + word + "'", [&] {
            ctx.check(english.contains(word) == expected,
                      "'" + word + "' must " + (expected ? "" : "not ") + "be English");
        });
    }
}

void test_dictionary_words(TestContext& ctx) {
    expect_words(ctx, {"apple", "Apple", "APPLE", "poland", "Poland"}, true);
    expect_words(ctx, {"rzeka", "kot", "zzz", "appl", "applex", ""}, false);
}

void test_dictionary_forms(TestContext& ctx) {
    expect_words(ctx, {"cats", "Cats", "boxes", "walked", "walking", "walker", "taller",
                       "tallest", "quickly", "cat's"},
                 true);
    expect_words(ctx, {"cities", "tried", "carried"}, true);
    expect_words(ctx, {"making", "maker", "nicer", "nicest"}, true);
    expect_words(ctx, {"running", "runner", "stopped", "bigger", "biggest"}, true);
    expect_words(ctx, {"rzeki", "koty", "kotami", "domek", "ing", "s"}, false);
}

void test_dictionary_hyphens(TestContext& ctx) {
    expect_words(ctx, {"well-known", "Well-Known", "e-mail", "t-shirt", "quick-walking"}, true);
    expect_words(ctx, {"well-rzeka", "rzeka-known", "kot-pies"}, false);
}

void test_dictionary_missing(TestContext& ctx) {
    EnglishWords english(TempDictionary::unique_path());
    ctx.check(english.contains("rzeka"), "missing file: every word is English");
    ctx.check(english.contains("apple"), "missing file: apple is English");
}

void test_dictionary_loaded_once(TestContext& ctx) {
    auto dictionary = TempDictionary{};
    EnglishWords english(dictionary.path());
    ctx.check(english.contains("apple"), "loaded at the first use");
    std::filesystem::remove(dictionary.path());
    ctx.check(english.contains("apple") && !english.contains("rzeka"),
              "the file is not read again");
}

void test_dictionary_threads(TestContext& ctx) {
    const TempDictionary dictionary;
    EnglishWords english(dictionary.path());
    std::atomic<int> wrong{0};
    {
        std::vector<std::jthread> threads;
        for (int i = 0; i < 8; ++i) {
            threads.emplace_back([&] {
                try {
                    if (!english.contains("apple") || english.contains("rzeka")) {
                        ++wrong;
                    }
                } catch (const std::exception&) {
                    ++wrong;
                }
            });
        }
    }
    ctx.check(wrong == 0, "the first use from several threads is safe");
}

// ---------------------------------------------------------------------------
// GET /api/words
// ---------------------------------------------------------------------------

void test_http_words_empty(TestContext& ctx) {
    Api api;
    const auto resp = api.get("/api/words");
    check_status(ctx, resp, 200, "no cards");
    ctx.check(array_of(resp, "cards").empty() && total_of(resp) == 0, "no cards: total 0");
}

void test_http_words_pages(TestContext& ctx) {
    Api api;
    add_numbered(api.db, 105);

    const auto first = api.get("/api/words");
    check_status(ctx, first, 200, "default page");
    const auto cards = fronts_of(array_of(first, "cards"));
    ctx.check(cards.size() == 25 && cards.front() == numbered(0), "default: offset 0, limit 25");
    ctx.check(total_of(first) == 105, "default page: total 105");

    const auto second = api.get("/api/words", "offset=25&limit=25");
    ctx.check(fronts_of(array_of(second, "cards")).front() == numbered(25), "offset=25");

    const auto last = api.get("/api/words", "limit=25&offset=100");
    ctx.check(array_of(last, "cards").size() == 5 && total_of(last) == 105, "last page");

    const auto past = api.get("/api/words", "offset=1000");
    check_status(ctx, past, 200, "offset past the end");
    ctx.check(array_of(past, "cards").empty() && total_of(past) == 105,
              "offset past the end: no cards, total 105");

    ctx.check(array_of(api.get("/api/words", "limit=1000"), "cards").size() == 100,
              "limit is clamped to 100");
    for (const char* query : {"limit=0", "limit=-5"}) {
        ctx.check(array_of(api.get("/api/words", query), "cards").size() == 1,
                  std::string(query) + " is clamped to 1");
    }
}

void test_http_words_card_json(TestContext& ctx) {
    Api api;
    api.db.add_card("apple", "jabłko", "An apple a day.", "manual", kNow);
    const auto page = array_of(api.get("/api/words"), "cards");
    const auto cards = engstud::parse_json(api.get("/api/cards").body);
    ctx.check(cards && cards->as_array() && page.size() == 1 &&
                  to_json_string(page[0]) == to_json_string(cards->as_array()->at(0)),
              "a card looks like in GET /api/cards");
}

void test_http_words_bad_query(TestContext& ctx) {
    Api api;
    for (const char* query : {"offset=abc", "offset=-1", "offset=1.5", "offset=",
                              "offset=99999999999", "limit=abc", "limit="}) {
        check_status(ctx, api.get("/api/words", query), 400, query);
    }
}

// ---------------------------------------------------------------------------
// POST /api/words/check
// ---------------------------------------------------------------------------

void test_http_check(TestContext& ctx) {
    Api api;
    const auto resp =
        api.check(words_body({"River", "rzeka", "apple", "cats", "kot", "apple", "well-known"}));
    check_status(ctx, resp, 200, "check words");
    ctx.check(english_of(resp) == Words{"River", "apple", "cats", "apple", "well-known"},
              "English words in the order and spelling of the request");

    ctx.check(english_of(api.check(words_body({"rzeka"}))).empty(), "no English word");
}

void test_http_check_limits(TestContext& ctx) {
    Api api;
    const auto most = api.check(words_body(Words(500, "apple")));
    check_status(ctx, most, 200, "500 words");
    check_status(ctx, api.check(words_body({std::string(120, 'a')})), 200, "120 bytes");

    const std::vector<std::pair<std::string, std::string>> bodies{
        {"empty body", ""},
        {"body is an array", "[]"},
        {"missing words", "{}"},
        {"words is a string", R"({"words":"apple"})"},
        {"no words", R"({"words":[]})"},
        {"501 words", words_body(Words(501, "apple"))},
        {"a number", R"({"words":["apple",1]})"},
        {"null", R"({"words":[null]})"},
        {"an empty word", R"({"words":["apple",""]})"},
        {"121 bytes", words_body({std::string(121, 'a')})},
    };
    for (const auto& [label, body] : bodies) {
        check_status(ctx, api.check(body), 400, label);
    }
    check_status(ctx, api.check(words_body({"apple"}), "text/plain"), 415, "text/plain");
}

void test_http_check_without_dictionary(TestContext& ctx) {
    Api api(TempDictionary::unique_path());
    ctx.check(english_of(api.check(words_body({"rzeka", "apple"}))) == Words{"rzeka", "apple"},
              "missing dictionary: all words are returned");
}

}  // namespace

int run_test_words() {
    TestContext ctx;
    const auto run = [&ctx](const char* name, void (*test)(TestContext&)) {
        ctx.run_case(name, [&] { test(ctx); });
    };

    run("page of an empty database", test_page_empty);
    run("page order", test_page_order);
    run("page slices", test_page_slices);
    run("page card fields", test_page_card_fields);
    run("page invalid arguments", test_page_invalid);
    run("dictionary words", test_dictionary_words);
    run("dictionary simple forms", test_dictionary_forms);
    run("dictionary hyphens", test_dictionary_hyphens);
    run("dictionary missing", test_dictionary_missing);
    run("dictionary loaded once", test_dictionary_loaded_once);
    run("dictionary from threads", test_dictionary_threads);
    run("HTTP words, no cards", test_http_words_empty);
    run("HTTP words pages", test_http_words_pages);
    run("HTTP words card JSON", test_http_words_card_json);
    run("HTTP words bad query", test_http_words_bad_query);
    run("HTTP check", test_http_check);
    run("HTTP check limits", test_http_check_limits);
    run("HTTP check without a dictionary", test_http_check_without_dictionary);
    return ctx.failed;
}
