// Tests of vocab_generator.h and of its endpoint, sent directly to TlsServer::handle_request().
//
// POST /api/vocab/generate   Content-Type: application/json
// {"level":"B1","topic":"travel","count":10,"avoid":["luggage"]}
//     -> 200 {"created":[{"front":"...","back":"...","example":"..."}],"skipped":["..."]}
//
// level: required, exactly A1, A2, B1, B2 or C1.
// topic: optional, up to 80 UTF-8 bytes, no control characters. Missing or empty: the server
//     picks a random one.
// count: required integer 1..10.
// avoid: optional, up to 50 strings, each one non-empty and up to 40 bytes.
//
// created holds at most count cards, only those really saved (source "gemma"). skipped holds the
// words of the model answer that already have a card.
// 200 also when all words were known. 400: invalid field, the model is not called.
// 415: wrong Content-Type. 502: the model failed or returned no valid card (with a separate
// message for finish_reason "length"). 503: the model was busy for more than 2 seconds.
// The database must not stay locked while the server waits for the model.

#include "engstud/json_util.h"
#include "engstud/tls_server.h"
#include "engstud/vocab_generator.h"
#include "tests.h"

#include <atomic>
#include <chrono>
#include <cstddef>
#include <cstdint>
#include <functional>
#include <future>
#include <optional>
#include <semaphore>
#include <stdexcept>
#include <string>
#include <string_view>
#include <thread>
#include <utility>
#include <vector>

namespace {

using engstud::Card;
using engstud::HttpResponse;
using engstud::JsonValue;
using engstud::NewCard;
using engstud::test::TestContext;
using Strings = std::vector<std::string>;

const std::string kPath = "/api/vocab/generate";
const std::string kValidBody = R"({"level":"B1","topic":"travel","count":10})";

const std::string kApple = R"({"word":"apple","pl":"jabłko","example":"I eat an apple."})";
const std::string kRiver = R"({"word":"river","pl":"rzeka","example":"The river is long."})";
const std::string kCloud = R"({"word":"cloud","pl":"chmura","example":"A dark cloud came."})";

// ---------------------------------------------------------------------------------------------
// Helpers

std::string repeat(std::string_view text, std::size_t count) {
    std::string out;
    for (std::size_t i = 0; i < count; ++i) {
        out += text;
    }
    return out;
}

bool contains(std::string_view text, std::string_view part) {
    return text.find(part) != std::string_view::npos;
}

// Returns a word of size bytes that differs from the words with another index below 676.
std::string make_word(std::size_t index, std::size_t size) {
    std::string word(size, 'x');
    word[0] = static_cast<char>('a' + index / 26);
    word[1] = static_cast<char>('a' + index % 26);
    return word;
}

Strings make_words(std::size_t count, std::size_t size) {
    Strings words;
    for (std::size_t i = 0; i < count; ++i) {
        words.push_back(make_word(i, size));
    }
    return words;
}

Card make_stored(std::int64_t id, const std::string& front) {
    Card card;
    card.id = id;
    card.front = front;
    card.back = "tekst";
    return card;
}

std::string make_line(
    const std::string& word,
    const std::string& pl,
    const std::string& example = "An example."
) {
    return engstud::to_json_string(JsonValue::Object{
        {"word", JsonValue(word)},
        {"pl", JsonValue(pl)},
        {"example", JsonValue(example)},
    });
}

Strings fronts_of(const std::vector<NewCard>& cards) {
    Strings fronts;
    for (const auto& card : cards) {
        fronts.push_back(card.front);
    }
    return fronts;
}

std::string join_content(const std::vector<engstud::ChatMessage>& messages) {
    std::string text;
    for (const auto& message : messages) {
        text += message.content + "\n";
    }
    return text;
}

// ---------------------------------------------------------------------------------------------
// Prompt

void test_prompt(TestContext& ctx) {
    ctx.run_case("prompt content", [&] {
        const Strings avoid{"luggage", "passport"};
        const auto messages = engstud::build_generation_prompt("C1", "space travel", avoid);
        ctx.check(messages.size() == 2 && messages[0].role == "system" &&
                      messages[1].role == "user",
                  "prompt: one system and one user message");
        const std::string text = join_content(messages);
        ctx.check(contains(text, "C1"), "prompt: contains the level");
        ctx.check(contains(text, "space travel"), "prompt: contains the topic");
        ctx.check(contains(text, "luggage") && contains(text, "passport"),
                  "prompt: contains the avoided words");
    });

    for (const std::string level : {"", "C2", "b1", "B1 "}) {
        ctx.expect_throw<std::invalid_argument>("prompt rejects level '" + level + "'", [&] {
            (void)engstud::build_generation_prompt(level, "travel", {});
        });
    }
    for (const std::string topic : {"", " \t\n"}) {
        ctx.expect_throw<std::invalid_argument>("prompt rejects a blank topic", [&] {
            (void)engstud::build_generation_prompt("B1", topic, {});
        });
    }

    for (const std::string& topic : {std::string(80, 't'), repeat("ł", 40)}) {
        ctx.run_case("prompt accepts a topic of 80 bytes", [&] {
            const auto messages = engstud::build_generation_prompt("B1", topic, {});
            ctx.check(contains(join_content(messages), topic), "topic of 80 bytes: is present");
        });
    }
    for (const std::string& topic : {std::string(81, 't'), repeat("ł", 40) + "a"}) {
        ctx.expect_throw<std::invalid_argument>("prompt rejects a topic of 81 bytes", [&] {
            (void)engstud::build_generation_prompt("B1", topic, {});
        });
    }

    ctx.expect_throw<std::invalid_argument>("prompt rejects a too small window", [] {
        // 85% of 1200 is 1020, less than the 1024 tokens reserved for the answer.
        (void)engstud::build_generation_prompt("B1", "travel", {}, 1200);
    });

    ctx.run_case("largest prompt fits", [&] {
        const auto avoid = engstud::build_avoid_list(make_words(100, 40), {});
        const auto messages = engstud::build_generation_prompt("B1", repeat("ł", 40), avoid);
        std::size_t tokens = 1024;
        for (const auto& message : messages) {
            tokens += engstud::estimate_tokens(message.content);
        }
        ctx.check(tokens <= 4096 * 85 / 100, "largest prompt: fits in 85% of the window");
        ctx.check(!avoid.empty() && contains(join_content(messages), avoid.back()),
                  "largest prompt: contains the last avoided word");
    });
}

// ---------------------------------------------------------------------------------------------
// Avoid list

void test_avoid_list(TestContext& ctx) {
    ctx.run_case("avoid list order", [&] {
        const Strings rejected{"zebra", "bread"};
        const std::vector<Card> stored{
            make_stored(2, "middle"), make_stored(3, "newest"), make_stored(1, "oldest")};
        ctx.check(engstud::build_avoid_list(rejected, stored) ==
                      Strings{"zebra", "bread", "newest", "middle", "oldest"},
                  "avoid list: rejected words, then cards from the newest");
    });

    ctx.run_case("avoid list byte limit", [&] {
        // 35 words of 40 bytes with separators take 1468 bytes, the next separator takes 2 more.
        Strings words = make_words(35, 40);
        words.push_back(make_word(35, 30));
        ctx.check(engstud::build_avoid_list(words, {}) == words, "avoid list: 1500 bytes fit");

        const Strings fitting(words.begin(), words.end() - 1);
        words.back() = make_word(35, 31);
        words.push_back("cat");
        ctx.check(engstud::build_avoid_list(words, {}) == fitting,
                  "avoid list: stops before the word that gives 1501 bytes");
    });

    ctx.run_case("avoid list filters", [&] {
        const Strings rejected{"Apple"};
        const std::vector<Card> stored{
            make_stored(4, "apple"),
            make_stored(3, "I have been looking forward to this trip."),  // 41 bytes
            make_stored(2, "river"),
            make_stored(1, "RIVER"),
        };
        ctx.check(engstud::build_avoid_list(rejected, stored) == Strings{"Apple", "river"},
                  "avoid list: without long sentences and repeats");
    });

    ctx.run_case("avoid list without words", [&] {
        ctx.check(engstud::build_avoid_list({}, {}).empty(), "avoid list: empty");
    });
}

// ---------------------------------------------------------------------------------------------
// Parser

void test_parser_formats(TestContext& ctx) {
    const std::vector<std::pair<std::string, std::string>> outputs{
        {"one object per line", kApple + "\n" + kRiver},
        {"JSON array", "[" + kApple + ",\n" + kRiver + "]"},
        {"wrapping object", R"({"cards":[)" + kApple + "," + kRiver + "]}"},
        {"Markdown fence", "```json\n" + kApple + "\n" + kRiver + "\n```"},
        {"text around", "Here you go:\n" + kApple + "\n" + kRiver + "\nEnjoy!"},
        {"cut off last line", kApple + "\n" + kRiver + "\n" + R"({"word":"cloud","pl":"chm)"},
        {"cut off array", "[" + kApple + "," + kRiver + R"(,{"word":"clo)"},
        {"repeated word", kApple + "\n" + kRiver + "\n" + kApple},
    };
    for (const auto& output : outputs) {
        const std::string label = "parser, " + output.first;
        ctx.run_case(label, [&] {
            const auto cards = engstud::parse_generated_cards(output.second);
            ctx.check(fronts_of(cards) == Strings{"apple", "river"}, label + ": two cards");
        });
    }

    ctx.run_case("parser fields", [&] {
        const auto cards = engstud::parse_generated_cards(
            R"({"word":" to go ","pl":" iść ","example":" I go home. "})"
        );
        ctx.check(cards.size() == 1 && cards[0].front == "go" && cards[0].back == "iść" &&
                      cards[0].example == "I go home." && cards[0].source == "gemma",
                  "parser: trimmed fields, no leading 'to ', source gemma");
    });

    for (const std::string output : {"", "Sorry, I cannot help.", R"({"a":{}})"}) {
        ctx.run_case("parser without cards: " + output, [&] {
            ctx.check(engstud::parse_generated_cards(output).empty(), "parser: no cards");
        });
    }
}

void test_parser_validation(TestContext& ctx) {
    const std::vector<std::pair<std::string, std::string>> invalid_objects{
        {"missing word", R"({"pl":"tekst","example":"Text."})"},
        {"missing pl", R"({"word":"stone","example":"Text."})"},
        {"missing example", R"({"word":"stone","pl":"tekst"})"},
        {"number as pl", R"({"word":"stone","pl":5,"example":"Text."})"},
        {"null as example", R"({"word":"stone","pl":"tekst","example":null})"},
        {"word of 41 bytes", make_line(std::string(41, 'w'), "tekst")},
        {"pl of 121 bytes", make_line("stone", std::string(121, 'p'))},
        {"example of 241 bytes", make_line("stone", "tekst", std::string(241, 'e'))},
        {"Polish letters in word", make_line("żółw", "turtle")},
        {"pl equal to word", make_line("Stone", "stone")},
    };
    for (const auto& invalid : invalid_objects) {
        const std::string label = "parser drops " + invalid.first;
        ctx.run_case(label, [&] {
            // The invalid object stands between valid ones, which must be kept.
            const auto cards =
                engstud::parse_generated_cards(kApple + "\n" + invalid.second + "\n" + kRiver);
            ctx.check(fronts_of(cards) == Strings{"apple", "river"}, label);
        });
    }

    ctx.run_case("parser accepts fields at the limits", [&] {
        const auto cards = engstud::parse_generated_cards(
            make_line(std::string(40, 'w'), std::string(120, 'p'), std::string(240, 'e'))
        );
        ctx.check(cards.size() == 1, "parser: keeps 40/120/240 bytes");
    });
}

// ---------------------------------------------------------------------------------------------
// Selection

void test_select(TestContext& ctx) {
    ctx.run_case("select new cards", [&] {
        const std::vector<NewCard> cards{
            {"Zebra", "zebra", "", "gemma"},
            {"river", "rzeka", "", "gemma"},
            {"cloud", "chmura", "", "gemma"},
            {"apple", "jabłko", "", "gemma"},
        };
        const Strings known{"river"};
        const auto fronts = [&](std::size_t max_count) {
            return fronts_of(engstud::select_new_cards(cards, known, max_count));
        };
        ctx.check(fronts(10) == Strings{"Zebra", "cloud", "apple"}, "select: keeps the order");
        ctx.check(fronts(2) == Strings{"Zebra", "cloud"}, "select: known cards do not count");
        ctx.check(fronts(0).empty(), "select: max_count 0");
    });
}

// ---------------------------------------------------------------------------------------------
// API

// Returns a fixed answer and remembers the last prompt.
class FakeLlmClient final : public engstud::ILlmClient {
public:
    std::string content = kApple;
    std::string finish_reason = "stop";
    bool throw_next = false;
    int calls = 0;
    std::string last_prompt;
    // Runs inside chat(), if set.
    std::function<void()> on_chat;

    engstud::LlmResponse chat(
        const std::vector<engstud::ChatMessage>& messages,
        const engstud::LlmOptions&
    ) override {
        ++calls;
        last_prompt = join_content(messages);
        if (on_chat) {
            on_chat();
        }
        if (throw_next) {
            throw_next = false;
            throw std::runtime_error("simulated LLM timeout");
        }
        engstud::LlmResponse resp;
        resp.content = content;
        resp.finish_reason = finish_reason;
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
        resp.content = kApple;
        resp.finish_reason = "stop";
        return resp;
    }

    bool is_available() override { return true; }
};

// Sends one POST. content_type == std::nullopt means that the header is missing.
HttpResponse send_post(
    engstud::TlsServer& server,
    const std::string& body,
    const std::optional<std::string>& content_type = "application/json"
) {
    engstud::HttpRequest req;
    req.method = "POST";
    req.path = kPath;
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

    HttpResponse post(const std::string& body) { return send_post(server, body); }
    std::vector<Card> cards() { return db.list_cards(false, 0, 1000); }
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

std::string read_error(const HttpResponse& resp) {
    const auto json = engstud::parse_json(resp.body);
    return json ? json->get_string("error").value_or("") : "";
}

// Reads an array from the response: its strings, or the "front" fields of its objects.
// Anything else gives std::nullopt, so it is never mistaken for an empty array.
std::optional<Strings> read_words(const HttpResponse& resp, std::string_view key) {
    const auto json = engstud::parse_json(resp.body);
    const auto* object = json ? json->as_object() : nullptr;
    if (!object) {
        return std::nullopt;
    }
    const auto it = object->find(key);
    const auto* array = it == object->end() ? nullptr : it->second.as_array();
    if (!array) {
        return std::nullopt;
    }
    Strings words;
    for (const auto& item : *array) {
        auto word = item.is_object() ? item.get_string("front") : item.as_string();
        if (!word) {
            return std::nullopt;
        }
        words.push_back(std::move(*word));
    }
    return words;
}

std::string make_topic_body(const std::string& topic) {
    return engstud::to_json_string(JsonValue::Object{
        {"level", JsonValue("B1")},
        {"topic", JsonValue(topic)},
        {"count", JsonValue(10)},
    });
}

std::string make_avoid_body(const Strings& avoid) {
    return engstud::to_json_string(JsonValue::Object{
        {"level", JsonValue("B1")},
        {"topic", JsonValue("travel")},
        {"count", JsonValue(10)},
        {"avoid", JsonValue(JsonValue::Array(avoid.begin(), avoid.end()))},
    });
}

// Returns count valid lines with different words.
std::string make_output(std::size_t count) {
    std::string output;
    for (const auto& word : make_words(count, 5)) {
        output += make_line(word, "tekst") + "\n";
    }
    return output;
}

void test_api_success(TestContext& ctx) {
    ctx.run_case("generate saves cards", [&] {
        Api api;
        api.db.add_card("suitcase", "walizka", "", "", 0);
        api.llm.content = kApple + "\n" + kCloud;
        const auto resp =
            api.post(R"({"level":"B2","topic":"travel","count":10,"avoid":["luggage"]})");
        check_status(ctx, resp, 200, "generate");
        ctx.check(engstud::parse_json(resp.body).has_value() &&
                      contains(resp.body, "jabłko") && contains(resp.body, "I eat an apple."),
                  "generate: the answer has the meaning and the example");
        ctx.check(read_words(resp, "created") == Strings{"apple", "cloud"}, "generate: created");
        ctx.check(read_words(resp, "skipped") == Strings{}, "generate: skipped is []");
        ctx.check(api.llm.calls == 1, "generate: one model call");
        const std::string& prompt = api.llm.last_prompt;
        ctx.check(contains(prompt, "B2") && contains(prompt, "travel"),
                  "generate: the prompt has the level and the topic");
        ctx.check(contains(prompt, "luggage") && contains(prompt, "suitcase"),
                  "generate: the prompt has avoided words and stored cards");

        const auto cards = api.cards();
        ctx.check(cards.size() == 3, "generate: 2 new cards in the database");
        bool found = false;
        for (const auto& card : cards) {
            found = found || (card.front == "apple" && card.back == "jabłko" &&
                              card.example == "I eat an apple." && card.source == "gemma");
        }
        ctx.check(found, "generate: all fields are stored, source is gemma");
    });

    const std::vector<std::pair<std::string, std::string>> accepted_bodies{
        {"level A1", R"({"level":"A1","topic":"travel","count":10})"},
        {"level C1", R"({"level":"C1","topic":"travel","count":10})"},
        {"missing topic", R"({"level":"B1","count":10})"},
        {"empty topic", make_topic_body("")},
        {"topic of 80 bytes", make_topic_body(std::string(80, 't'))},
        {"topic of 40 letters and 80 bytes", make_topic_body(repeat("ł", 40))},
        {"50 avoided words of 40 bytes", make_avoid_body(make_words(50, 40))},
    };
    for (const auto& accepted : accepted_bodies) {
        const std::string label = "generate, " + accepted.first;
        ctx.run_case(label, [&] {
            Api api;
            check_status(ctx, api.post(accepted.second), 200, label);
            ctx.check(api.cards().size() == 1, label + ": the card is saved");
        });
    }

    for (const std::size_t count : {1U, 3U, 10U}) {
        const std::string label = "generate, count " + std::to_string(count);
        ctx.run_case(label, [&] {
            Api api;
            api.llm.content = make_output(10);
            const auto resp = api.post(
                R"({"level":"B1","topic":"travel","count":)" + std::to_string(count) + "}"
            );
            check_status(ctx, resp, 200, label);
            ctx.check(read_words(resp, "created") == make_words(count, 5),
                      label + ": the first words of the answer");
            ctx.check(api.cards().size() == count, label + ": saves exactly count cards");
        });
    }
}

void test_api_known_words(TestContext& ctx) {
    ctx.run_case("generate with a known word", [&] {
        Api api;
        const auto id = api.db.add_card("River", "moja rzeka", "Mój przykład.", "manual", 0);
        const auto before = api.db.review_card(id, 5, 1000);
        api.llm.content = kApple + "\n" + kRiver + "\n" + kCloud;

        const auto resp = api.post(kValidBody);
        check_status(ctx, resp, 200, "known word");
        ctx.check(read_words(resp, "created") == Strings{"apple", "cloud"}, "known word: created");
        ctx.check(read_words(resp, "skipped") == Strings{"river"}, "known word: skipped");
        ctx.check(api.cards().size() == 3, "known word: 3 cards in total");

        const auto after = api.db.get_card(id);
        ctx.check(before && after && after->front == "River" && after->back == "moja rzeka" &&
                      after->example == "Mój przykład." && after->source == "manual" &&
                      after->repetitions == before->repetitions &&
                      after->interval_days == before->interval_days &&
                      after->ease_factor == before->ease_factor &&
                      after->next_review_utc_sec == before->next_review_utc_sec,
                  "known word: the stored card and its SM-2 progress are unchanged");
    });

    ctx.run_case("generate with all words known", [&] {
        Api api;
        api.db.add_card("apple", "jabłko", "", "", 0);
        api.db.add_card("river", "rzeka", "", "", 0);
        api.llm.content = kApple + "\n" + kRiver;
        const auto resp = api.post(kValidBody);
        check_status(ctx, resp, 200, "all known");
        ctx.check(read_words(resp, "created") == Strings{}, "all known: created is []");
        ctx.check(read_words(resp, "skipped") == Strings{"apple", "river"}, "all known: skipped");
        ctx.check(api.cards().size() == 2, "all known: nothing is saved");
    });
}

void test_api_rejected(TestContext& ctx) {
    const std::vector<std::pair<std::string, std::string>> rejected_bodies{
        {"missing level", R"({"topic":"travel","count":10})"},
        {"level C2", R"({"level":"C2","topic":"travel","count":10})"},
        {"level in lower case", R"({"level":"b1","topic":"travel","count":10})"},
        {"missing count", R"({"level":"B1","topic":"travel"})"},
        {"count 0", R"({"level":"B1","topic":"travel","count":0})"},
        {"count 11", R"({"level":"B1","topic":"travel","count":11})"},
        {"count as text", R"({"level":"B1","topic":"travel","count":"5"})"},
        {"fractional count", R"({"level":"B1","topic":"travel","count":2.5})"},
        {"topic of 81 bytes", make_topic_body(std::string(81, 't'))},
        {"topic of 41 letters and 81 bytes", make_topic_body(repeat("ł", 40) + "a")},
        {"control character in topic", make_topic_body("tra\nvel")},
        {"51 avoided words", make_avoid_body(make_words(51, 5))},
        {"avoided word of 41 bytes", make_avoid_body({"apple", std::string(41, 'w')})},
        {"empty avoided word", make_avoid_body({"apple", ""})},
        {"avoid as text", R"({"level":"B1","count":10,"avoid":"apple"})"},
        {"number as avoided word", R"({"level":"B1","count":10,"avoid":["apple",5]})"},
    };
    for (const auto& rejected : rejected_bodies) {
        const std::string label = "generate rejects " + rejected.first;
        ctx.run_case(label, [&] {
            Api api;
            const auto resp = api.post(rejected.second);
            check_status(ctx, resp, 400, label);
            ctx.check(!read_error(resp).empty(), label + ": has an error message");
            ctx.check(api.llm.calls == 0, label + ": model is not called");
            ctx.check(api.cards().empty(), label + ": nothing is saved");
        });
    }

    // The server already answers 415 before routing, so the control request is the check that
    // fails until the endpoint exists.
    ctx.run_case("generate requires JSON Content-Type", [&] {
        Api control;
        check_status(ctx, control.post(kValidBody), 200, "generate with JSON Content-Type");
        const std::vector<std::optional<std::string>> rejected_types{std::nullopt, "text/plain"};
        for (const auto& type : rejected_types) {
            const std::string label = "generate with Content-Type " + type.value_or("(missing)");
            Api api;
            check_status(ctx, send_post(api.server, kValidBody, type), 415, label);
            ctx.check(api.llm.calls == 0 && api.cards().empty(), label + ": has no effect");
        }
    });
}

void test_api_model_errors(TestContext& ctx) {
    const std::vector<std::pair<std::string, std::string>> unusable_outputs{
        {"empty output", ""},
        {"plain text", "I cannot do that."},
        {"no valid card", make_line("żółw", "turtle")},
    };
    for (const auto& output : unusable_outputs) {
        const std::string label = "generate, model returns " + output.first;
        ctx.run_case(label, [&] {
            Api api;
            api.llm.content = output.second;
            check_status(ctx, api.post(kValidBody), 502, label);
            ctx.check(api.llm.calls == 1, label + ": model is called once");
            ctx.check(api.cards().empty(), label + ": nothing is saved");
        });
    }

    ctx.run_case("generate, output cut off by the token limit", [&] {
        Api api;
        api.llm.content = R"({"word":"cloud","pl":"chm)";
        const auto invalid = api.post(kValidBody);
        api.llm.finish_reason = "length";
        const auto cut_off = api.post(kValidBody);
        check_status(ctx, cut_off, 502, "cut off without a valid card");
        ctx.check(read_error(cut_off) != read_error(invalid),
                  "cut off without a valid card: has its own error message");

        api.llm.content = kApple + "\n" + api.llm.content;
        const auto resp = api.post(kValidBody);
        check_status(ctx, resp, 200, "cut off after a valid card");
        ctx.check(read_words(resp, "created") == Strings{"apple"},
                  "cut off after a valid card: it is saved");
    });

    ctx.run_case("generate, model call fails", [&] {
        Api api;
        api.llm.throw_next = true;
        check_status(ctx, api.post(kValidBody), 502, "model call fails");
        check_status(ctx, api.post(kValidBody), 200, "request after a failed call");
    });
}

// Takes about 2 seconds once implemented: the server waits that long for a busy model.
void test_api_busy(TestContext& ctx) {
    ctx.run_case("generate while the model is busy", [&] {
        engstud::Database db(":memory:");
        BlockingLlmClient llm;
        engstud::TlsServer server(engstud::ServerConfig{}, db, llm);

        HttpResponse first;
        HttpResponse second;
        bool model_started = false;
        {
            // The thread is joined at the end of this block, before the results are read.
            const std::jthread first_request([&] { first = send_post(server, kValidBody); });
            model_started = llm.entered.try_acquire_for(std::chrono::seconds(2));
            if (model_started) {
                second = send_post(server, kValidBody);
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

void test_api_database_not_locked(TestContext& ctx) {
    ctx.run_case("generate leaves the database unlocked", [&] {
        Api api;
        // Declared outside the callback: the destructor of a std::async future waits for its
        // thread. Inside chat() that would hang forever if the server held the database lock.
        std::future<void> query;
        bool finished_in_time = false;
        api.llm.on_chat = [&] {
            query = std::async(std::launch::async, [&] { (void)api.cards(); });
            finished_in_time =
                query.wait_for(std::chrono::seconds(2)) == std::future_status::ready;
        };
        check_status(ctx, api.post(kValidBody), 200, "database during a model call");
        ctx.check(finished_in_time, "database during a model call: another thread can read it");
    });
}

// ---------------------------------------------------------------------------------------------
// Review fixes

void test_review_fixes(TestContext& ctx) {
    const std::vector<std::pair<std::string, std::string>> prefixed{
        {"To run", "run"},
        {"TO run", "run"},
        {"tO run", "run"},
        {"Tokyo", "Tokyo"},
        {"tomato", "tomato"},
    };
    for (const auto& word : prefixed) {
        const std::string label = "parser, leading 'to' in: " + word.first;
        ctx.run_case(label, [&] {
            const auto cards = engstud::parse_generated_cards(make_line(word.first, "tekst"));
            ctx.check(fronts_of(cards) == Strings{word.second}, label);
        });
    }

    for (const std::string word : {"--", "'", "- '", "To --"}) {
        const std::string label = "parser drops a word without letters: " + word;
        ctx.run_case(label, [&] {
            ctx.check(
                engstud::parse_generated_cards(make_line(word, "tekst")).empty(), label
            );
        });
    }

    for (const std::string word : {"well-known", "I"}) {
        const std::string label = "parser keeps a word with letters: " + word;
        ctx.run_case(label, [&] {
            const auto cards = engstud::parse_generated_cards(make_line(word, "tekst"));
            ctx.check(fronts_of(cards) == Strings{word}, label);
        });
    }
}

}  // namespace

int run_test_vocab_generator() {
    TestContext ctx;

    test_prompt(ctx);
    test_avoid_list(ctx);
    test_parser_formats(ctx);
    test_parser_validation(ctx);
    test_select(ctx);
    test_api_success(ctx);
    test_api_known_words(ctx);
    test_api_rejected(ctx);
    test_api_model_errors(ctx);
    test_api_busy(ctx);
    test_api_database_not_locked(ctx);
    (void)&test_review_fixes;  // Enabled together with the fixes.

    return ctx.failed;
}
