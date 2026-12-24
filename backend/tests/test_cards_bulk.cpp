// Unit tests for Database::add_cards() and Database::find_known_fronts().
//
// Every case opens its own ":memory:" database, so repeated runs of the whole test program on
// one database file cannot change the results.

#include "engstud/db.h"
#include "tests.h"

#include <cmath>
#include <cstdint>
#include <stdexcept>
#include <string>
#include <vector>

namespace {

using engstud::NewCard;
using engstud::test::TestContext;
using Fronts = std::vector<std::string>;

constexpr std::int64_t kNow = 1'700'000'000;

NewCard make_card(
    const std::string& front,
    const std::string& back,
    const std::string& example = "",
    const std::string& source = ""
) {
    return NewCard{front, back, example, source};
}

// Lists all cards; new cards share the same due time, so they come in insertion order.
std::vector<engstud::Card> all_cards(engstud::Database& db) {
    return db.list_cards(false, 0, 1000);
}

void test_add_cards_stores_content(TestContext& ctx) {
    ctx.run_case("add_cards stores all fields", [&] {
        engstud::Database db(":memory:");
        const std::vector<NewCard> batch{
            make_card("turtle", "żółw", "Zażółć gęślą jaźń — a turtle.", "książka: rozdział 1"),
            make_card("river", "rzeka"),
        };
        const auto result = db.add_cards(batch, kNow);
        ctx.check(result.created == 2, "add_cards: created 2");
        ctx.check(result.skipped_fronts.empty(), "add_cards: nothing skipped");

        const auto cards = all_cards(db);
        ctx.check(cards.size() == 2, "add_cards: 2 cards stored");
        if (cards.size() != 2) {
            return;
        }
        ctx.check(cards[0].front == "turtle", "add_cards: front");
        ctx.check(cards[0].back == "żółw", "add_cards: UTF-8 back");
        ctx.check(cards[0].example == batch[0].example, "add_cards: UTF-8 example");
        ctx.check(cards[0].source == batch[0].source, "add_cards: UTF-8 source");
        ctx.check(cards[1].front == "river" && cards[1].back == "rzeka", "add_cards: second card");
        ctx.check(cards[1].example.empty() && cards[1].source.empty(),
                  "add_cards: empty example and source are allowed");
        for (const auto& card : cards) {
            ctx.check(card.repetitions == 0 && card.interval_days == 0,
                      "add_cards: new card has no review progress");
            ctx.check(std::abs(card.ease_factor - 2.5) < 1e-9, "add_cards: default ease factor");
            ctx.check(card.next_review_utc_sec == kNow, "add_cards: new card is due now");
        }
    });

    ctx.run_case("add_cards with an empty batch", [&] {
        engstud::Database db(":memory:");
        const auto result = db.add_cards(std::vector<NewCard>{}, kNow);
        ctx.check(result.created == 0 && result.skipped_fronts.empty(), "empty batch: {0, {}}");
        ctx.check(all_cards(db).empty(), "empty batch: nothing stored");
    });
}

void test_add_cards_duplicates(TestContext& ctx) {
    ctx.run_case("add_cards skips duplicates of stored cards", [&] {
        engstud::Database db(":memory:");
        db.add_card("Apple", "jabłko", "", "", kNow);

        const std::vector<NewCard> batch{
            make_card("apple", "inne tłumaczenie"),
            make_card("river", "rzeka"),
            make_card("APPLE", "jeszcze inne"),
        };
        const auto result = db.add_cards(batch, kNow);
        ctx.check(result.created == 1, "stored duplicate: created 1");
        ctx.check(result.skipped_fronts == Fronts{"apple", "APPLE"},
                  "stored duplicate: skipped in the order and spelling of the batch");
        ctx.check(all_cards(db).size() == 2, "stored duplicate: 2 cards in total");
    });

    ctx.run_case("add_cards skips duplicates inside the batch", [&] {
        engstud::Database db(":memory:");
        const std::vector<NewCard> batch{
            make_card("Apple", "pierwsze"),
            make_card("apple", "drugie"),
        };
        const auto result = db.add_cards(batch, kNow);
        ctx.check(result.created == 1, "batch duplicate: created 1");
        ctx.check(result.skipped_fronts == Fronts{"apple"}, "batch duplicate: skipped the second");

        const auto cards = all_cards(db);
        ctx.check(cards.size() == 1 && cards[0].front == "Apple" && cards[0].back == "pierwsze",
                  "batch duplicate: the first card wins");
    });

    ctx.run_case("add_cards folds the case of ASCII letters only", [&] {
        engstud::Database db(":memory:");
        const std::vector<NewCard> batch{make_card("Żaba", "frog"), make_card("żaba", "frog")};
        ctx.check(db.add_cards(batch, kNow).created == 2, "non-ASCII case difference is distinct");
    });

    ctx.run_case("add_cards imported twice", [&] {
        engstud::Database db(":memory:");
        const std::vector<NewCard> batch{make_card("apple", "jabłko"), make_card("river", "rzeka")};
        ctx.check(db.add_cards(batch, kNow).created == 2, "first import: created 2");

        const auto again = db.add_cards(batch, kNow + 60);
        ctx.check(again.created == 0, "second import: created 0");
        ctx.check(again.skipped_fronts == Fronts{"apple", "river"}, "second import: all skipped");
        ctx.check(all_cards(db).size() == 2, "second import: still 2 cards");
    });
}

void test_add_cards_keeps_progress(TestContext& ctx) {
    ctx.run_case("add_cards keeps SM-2 progress of stored cards", [&] {
        engstud::Database db(":memory:");
        const auto id = db.add_card("apple", "jabłko", "An apple a day.", "manual", kNow);
        db.review_card(id, 5, kNow);
        const auto before = db.review_card(id, 4, kNow + 86'400);
        ctx.check(before.has_value(), "progress: card reviewed");
        if (!before) {
            return;
        }

        const std::vector<NewCard> batch{make_card("Apple", "nowe", "New example.", "import")};
        ctx.check(db.add_cards(batch, kNow + 100'000).created == 0, "progress: created 0");

        const auto after = db.get_card(id);
        ctx.check(after.has_value(), "progress: card still exists");
        if (!after) {
            return;
        }
        ctx.check(after->front == "apple" && after->back == "jabłko" &&
                      after->example == "An apple a day." && after->source == "manual",
                  "progress: text unchanged");
        ctx.check(after->repetitions == 2 && after->interval_days == before->interval_days,
                  "progress: repetitions and interval unchanged");
        ctx.check(std::abs(after->ease_factor - before->ease_factor) < 1e-9,
                  "progress: ease factor unchanged");
        ctx.check(after->next_review_utc_sec == before->next_review_utc_sec,
                  "progress: next review unchanged");
        ctx.check(db.review_count_for_card(id) == 2, "progress: review history unchanged");
    });
}

void test_add_cards_rolls_back(TestContext& ctx) {
    const std::vector<NewCard> invalid_cards{
        make_card("", "tłumaczenie"),
        make_card(" \t\n", "tłumaczenie"),
        make_card("word", ""),
        make_card("word", "   "),
    };
    for (const auto& invalid : invalid_cards) {
        const std::string label =
            "add_cards rejects front '" + invalid.front + "' with back '" + invalid.back + "'";
        ctx.run_case(label, [&] {
            engstud::Database db(":memory:");
            const std::vector<NewCard> batch{
                make_card("apple", "jabłko"),
                invalid,
                make_card("river", "rzeka"),
            };
            ctx.expect_throw<std::invalid_argument>(label, [&] { db.add_cards(batch, kNow); });
            ctx.check(all_cards(db).empty(), label + ": 0 cards saved");

            // A transaction left open would make the next one fail.
            const std::vector<NewCard> valid{make_card("apple", "jabłko")};
            ctx.check(db.add_cards(valid, kNow).created == 1, label + ": database is still usable");
        });
    }
}

void test_find_known_fronts(TestContext& ctx) {
    ctx.run_case("find_known_fronts keeps order and spelling", [&] {
        engstud::Database db(":memory:");
        db.add_card("apple", "jabłko", "", "", kNow);
        db.add_card("River", "rzeka", "", "", kNow);
        db.add_card("żółw", "turtle", "", "", kNow);

        const Fronts asked{"żółw", "cloud", "RIVER", "Apple", "ŻÓŁW"};
        ctx.check(db.find_known_fronts(asked) == Fronts{"żółw", "RIVER", "Apple"},
                  "known fronts: order and spelling of the caller, ASCII case ignored");
        ctx.check(db.find_known_fronts(Fronts{"cloud"}).empty(), "known fronts: no match");
        ctx.check(db.find_known_fronts(Fronts{}).empty(), "known fronts: empty input");
        ctx.check(all_cards(db).size() == 3, "known fronts: nothing is inserted");
    });

    ctx.run_case("find_known_fronts with the same front stored twice", [&] {
        engstud::Database db(":memory:");
        // add_card() does not check for duplicates, so older databases may contain them.
        db.add_card("apple", "jabłko", "", "", kNow);
        db.add_card("Apple", "jabłko", "", "", kNow);
        ctx.check(db.find_known_fronts(Fronts{"apple"}) == Fronts{"apple"},
                  "front stored twice is returned once");
    });

    ctx.run_case("find_known_fronts treats input as plain text", [&] {
        engstud::Database db(":memory:");
        const std::string stored_payload = "'; DROP TABLE cards; --";
        db.add_card("apple", "jabłko", "", "", kNow);
        db.add_card(stored_payload, "tekst", "", "", kNow);

        const Fronts asked{"' OR 1=1 --", "x') OR ('1'='1", stored_payload, "%", "appl_", "app"};
        ctx.check(db.find_known_fronts(asked) == Fronts{stored_payload},
                  "SQL injection strings and wildcards match only the same text");
        ctx.check(all_cards(db).size() == 2, "SQL injection strings leave the table intact");
    });
}

}  // namespace

int run_test_cards_bulk() {
    TestContext ctx;

    test_add_cards_stores_content(ctx);
    test_add_cards_duplicates(ctx);
    test_add_cards_keeps_progress(ctx);
    test_add_cards_rolls_back(ctx);
    test_find_known_fronts(ctx);

    return ctx.failed;
}
