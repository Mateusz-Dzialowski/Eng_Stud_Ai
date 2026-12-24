#include "engstud/db.h"
#include "tests.h"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <optional>
#include <stdexcept>
#include <string>
#include <vector>

namespace {

// Returns true if the vector contains a card with the given id.
bool contains_card_id(const std::vector<engstud::Card>& cards, std::int64_t id) {
    return std::any_of(cards.begin(), cards.end(), [id](const engstud::Card& card) {
        return card.id == id;
    });
}

// Verifies ascending (next_review_utc_sec, id) ordering across all listed cards.
bool is_cards_sorted(const std::vector<engstud::Card>& cards) {
    for (std::size_t i = 1; i < cards.size(); ++i) {
        const auto& prev = cards[i - 1];
        const auto& curr = cards[i];
        if (prev.next_review_utc_sec > curr.next_review_utc_sec) {
            return false;
        }
        if (prev.next_review_utc_sec == curr.next_review_utc_sec && prev.id >= curr.id) {
            return false;
        }
    }
    return true;
}

// Verifies descending (created_at_utc_sec, id) ordering across all listed readings.
bool is_readings_sorted(const std::vector<engstud::ReadingPassage>& readings) {
    for (std::size_t i = 1; i < readings.size(); ++i) {
        const auto& prev = readings[i - 1];
        const auto& curr = readings[i];
        if (prev.created_at_utc_sec < curr.created_at_utc_sec) {
            return false;
        }
        if (prev.created_at_utc_sec == curr.created_at_utc_sec && prev.id <= curr.id) {
            return false;
        }
    }
    return true;
}

}  // namespace

int run_test_db(const char* db_path) {
    engstud::test::TestContext ctx;
    const std::string path = (db_path != nullptr && db_path[0] != '\0') ? db_path : ":memory:";
    const bool is_memory = (path == ":memory:");

    ctx.run_case("db_open_and_reopen_idempotent_schema", [&]() {
        std::int64_t persisted_id = 0;
        {
            engstud::Database db(path);
            persisted_id = db.add_card(
                "resilient",
                "odporny",
                "The database schema should survive reopening.",
                "test-reopen",
                1'700'000'000
            );
            ctx.check(persisted_id > 0, "first open returns positive card id");
        }

        // Reopening the same path must initialize schema idempotently without error.
        engstud::Database reopened(path);
        const auto existing_cards = reopened.list_cards(false, 2'000'000'000, 100);
        const auto existing_readings = reopened.list_readings(20);
        (void)existing_readings;

        if (!is_memory) {
            const auto loaded = reopened.get_card(persisted_id);
            ctx.check(loaded.has_value(), "reopened file db retains inserted card");
            if (loaded.has_value()) {
                ctx.check(loaded->front == "resilient", "reopened card front matches");
                ctx.check(loaded->back == "odporny", "reopened card back matches");
            }
            ctx.check(!existing_cards.empty(), "reopened file db lists at least one card");
        }
    });

    ctx.run_case("db_add_and_get_card_utf8_and_validation", [&]() {
        engstud::Database db(path);

        const std::string front = "ubiquitous";
        const std::string back = "wszechobecny, zażółć gęślą jaźń";
        const std::string example = "Smartphones are ubiquitous — przykład z ąęćłńóśźż.";
        const std::string source = "lekcja-01: słownictwo";
        constexpr std::int64_t now_sec = 1'700'000'100;

        const std::int64_t id = db.add_card(front, back, example, source, now_sec);
        ctx.check(id > 0, "add_card returns positive row id");

        const std::optional<engstud::Card> loaded = db.get_card(id);
        ctx.check(loaded.has_value(), "get_card finds inserted card");
        if (loaded.has_value()) {
            ctx.check(loaded->id == id, "card id round-trip");
            ctx.check(loaded->front == front, "card front round-trip");
            ctx.check(loaded->back == back, "card UTF-8 back round-trip");
            ctx.check(loaded->example == example, "card UTF-8 example round-trip");
            ctx.check(loaded->source == source, "card UTF-8 source round-trip");
            ctx.check(loaded->repetitions == 0, "initial repetitions is 0");
            ctx.check(loaded->interval_days == 0, "initial interval_days is 0");
            ctx.check(std::abs(loaded->ease_factor - 2.5) < 1e-9, "initial ease_factor is 2.5");
            ctx.check(loaded->next_review_utc_sec == now_sec, "initial next_review_utc_sec matches");
        }

        // Optional example and source may be empty when front and back are non-empty.
        const std::int64_t minimal_id = db.add_card("concise", "zwięzły", "", "", now_sec);
        ctx.check(minimal_id > 0, "add_card allows empty example and source");

        ctx.expect_throw<std::invalid_argument>("add_card rejects empty front", [&]() {
            db.add_card("", "tłumaczenie", "example", "source", now_sec);
        });
        ctx.expect_throw<std::invalid_argument>("add_card rejects empty back", [&]() {
            db.add_card("word", "", "example", "source", now_sec);
        });

        const auto missing = db.get_card(999'999'999'999LL);
        ctx.check(!missing.has_value(), "get_card returns nullopt for missing id");
    });

    ctx.run_case("db_add_card_sql_injection_safety", [&]() {
        engstud::Database db(path);

        const std::string sqli_front = "'; DROP TABLE cards; --";
        const std::string sqli_back = "bezpieczny'); DELETE FROM review_history; --";
        const std::string sqli_example = "\" OR 1=1; --";
        const std::string sqli_source = "'; UPDATE cards SET ease_factor = 0; --";

        const std::int64_t id =
            db.add_card(sqli_front, sqli_back, sqli_example, sqli_source, 1'700'000'200);
        ctx.check(id > 0, "SQL injection payload inserted safely");

        const auto loaded = db.get_card(id);
        ctx.check(loaded.has_value(), "cards table intact and row retrievable after SQLi payload");
        if (loaded.has_value()) {
            ctx.check(loaded->front == sqli_front, "SQLi front stored literally");
            ctx.check(loaded->back == sqli_back, "SQLi back stored literally");
            ctx.check(loaded->example == sqli_example, "SQLi example stored literally");
            ctx.check(loaded->source == sqli_source, "SQLi source stored literally");
        }
    });

    ctx.run_case("db_list_cards_due_filtering_and_limit", [&]() {
        engstud::Database db(path);

        constexpr std::int64_t query_now = 2'000;
        const auto all_before = db.list_cards(false, query_now, 100'000);
        const auto due_before = db.list_cards(true, query_now, 100'000);

        const std::int64_t id_due_early =
            db.add_card("due-early", "pilna-1", "Due before cutoff.", "test-list", 1'000);
        const std::int64_t id_due_exact =
            db.add_card("due-exact", "pilna-2", "Due right at cutoff.", "test-list", query_now);
        const std::int64_t id_future =
            db.add_card("future-card", "przyszła", "Due after cutoff.", "test-list", 5'000);

        const int due_limit = static_cast<int>(due_before.size()) + 16;
        const auto due_after = db.list_cards(true, query_now, due_limit);
        ctx.check(
            due_after.size() == due_before.size() + 2,
            "only_due=true adds exactly the two due cards"
        );
        ctx.check(contains_card_id(due_after, id_due_early), "only_due=true includes early due card");
        ctx.check(
            contains_card_id(due_after, id_due_exact),
            "only_due=true includes card due exactly at now_utc_sec"
        );
        ctx.check(!contains_card_id(due_after, id_future), "only_due=true excludes future card");
        ctx.check(is_cards_sorted(due_after), "only_due=true results sorted by next_review ASC, id ASC");
        for (const auto& card : due_after) {
            ctx.check(
                card.next_review_utc_sec <= query_now,
                "every due card has next_review_utc_sec <= now_utc_sec"
            );
        }

        const int all_limit = static_cast<int>(all_before.size()) + 16;
        const auto all_after = db.list_cards(false, query_now, all_limit);
        ctx.check(
            all_after.size() == all_before.size() + 3,
            "only_due=false includes due and future cards"
        );
        ctx.check(contains_card_id(all_after, id_due_early), "only_due=false includes early due card");
        ctx.check(contains_card_id(all_after, id_due_exact), "only_due=false includes exact due card");
        ctx.check(contains_card_id(all_after, id_future), "only_due=false includes future card");
        ctx.check(is_cards_sorted(all_after), "only_due=false results sorted by next_review ASC, id ASC");

        const auto limited_due = db.list_cards(true, query_now, 1);
        ctx.check(limited_due.size() == 1, "list_cards(only_due=true, limit=1) respects limit");

        const auto limited_all = db.list_cards(false, query_now, 2);
        ctx.check(limited_all.size() == 2, "list_cards(only_due=false, limit=2) respects limit");

        ctx.expect_throw<std::invalid_argument>("list_cards rejects limit == 0", [&]() {
            (void)db.list_cards(false, query_now, 0);
        });
        ctx.expect_throw<std::invalid_argument>("list_cards rejects limit == -1", [&]() {
            (void)db.list_cards(false, query_now, -1);
        });
    });

    ctx.run_case("db_record_review_atomic_and_validation", [&]() {
        engstud::Database db(path);

        const std::int64_t card_id = db.add_card(
            "ephemeral",
            "ulotny",
            "Fame is often ephemeral.",
            "test-review",
            1'000
        );
        ctx.check(db.review_count_for_card(card_id) == 0, "new card starts with 0 reviews");

        const engstud::Sm2Result step1{1, 1, 2.6, 87'400};
        db.record_review(card_id, 5, step1, 1'000);
        ctx.check(db.review_count_for_card(card_id) == 1, "review_count increments to 1");

        const auto after1 = db.get_card(card_id);
        ctx.check(after1.has_value(), "reviewed card exists after step 1");
        if (after1.has_value()) {
            ctx.check(after1->repetitions == 1, "step 1 repetitions updated");
            ctx.check(after1->interval_days == 1, "step 1 interval_days updated");
            ctx.check(std::abs(after1->ease_factor - 2.6) < 1e-9, "step 1 ease_factor updated");
            ctx.check(after1->next_review_utc_sec == 87'400, "step 1 next_review_utc_sec updated");
        }

        const engstud::Sm2Result step2{2, 6, 2.7, 605'800};
        db.record_review(card_id, 4, step2, 87'400);
        ctx.check(db.review_count_for_card(card_id) == 2, "review_count increments to 2");

        const auto after2 = db.get_card(card_id);
        ctx.check(after2.has_value(), "reviewed card exists after step 2");
        if (after2.has_value()) {
            ctx.check(after2->repetitions == 2, "step 2 repetitions updated");
            ctx.check(after2->interval_days == 6, "step 2 interval_days updated");
            ctx.check(std::abs(after2->ease_factor - 2.7) < 1e-9, "step 2 ease_factor updated");
            ctx.check(after2->next_review_utc_sec == 605'800, "step 2 next_review_utc_sec updated");
        }

        const engstud::Sm2Result step3{0, 1, 2.5, 692'200};
        db.record_review(card_id, 0, step3, 605'800);
        ctx.check(db.review_count_for_card(card_id) == 3, "quality 0 accepted and increments count");

        ctx.expect_throw<std::invalid_argument>("record_review rejects quality < 0", [&]() {
            db.record_review(card_id, -1, step2, 700'000);
        });
        ctx.expect_throw<std::invalid_argument>("record_review rejects quality > 5", [&]() {
            db.record_review(card_id, 6, step2, 700'000);
        });
        ctx.check(
            db.review_count_for_card(card_id) == 3,
            "invalid quality does not insert review_history row"
        );

        constexpr std::int64_t missing_id = 999'999'999'999LL;
        ctx.check(db.review_count_for_card(missing_id) == 0, "missing card starts with 0 reviews");
        ctx.expect_throw<std::runtime_error>("record_review throws on non-existent card_id", [&]() {
            db.record_review(missing_id, 4, step1, 1'000);
        });
        ctx.check(
            db.review_count_for_card(missing_id) == 0,
            "failed record_review on missing card leaves no stray review_history rows"
        );

        // Atomic review_card: read -> compute_sm2 -> update -> review_history under one lock.
        const std::int64_t atomic_id = db.add_card("lucid", "przejrzysty", "A lucid explanation.", "test-atomic", 10'000);
        const auto reviewed = db.review_card(atomic_id, 4, 10'000);
        ctx.check(reviewed.has_value(), "review_card returns updated card for existing id");
        if (reviewed.has_value()) {
            ctx.check(reviewed->repetitions == 1, "review_card increments repetitions");
            ctx.check(reviewed->interval_days == 1, "review_card sets interval_days == 1");
            ctx.check(reviewed->next_review_utc_sec == 10'000 + 86'400, "review_card updates next_review");
        }
        ctx.check(db.review_count_for_card(atomic_id) == 1, "review_card inserts history entry");

        const auto missing_review = db.review_card(missing_id, 4, 10'000);
        ctx.check(!missing_review.has_value(), "review_card returns nullopt for missing card_id");
        ctx.expect_throw<std::invalid_argument>("review_card rejects quality < 0", [&]() {
            (void)db.review_card(atomic_id, -1, 10'000);
        });
        ctx.expect_throw<std::invalid_argument>("review_card rejects quality > 5", [&]() {
            (void)db.review_card(atomic_id, 6, 10'000);
        });
    });

    ctx.run_case("db_add_and_list_readings_ordering_and_validation", [&]() {
        engstud::Database db(path);

        const auto before = db.list_readings(100'000);
        std::int64_t base_ts = 1'700'000'000;
        if (!before.empty()) {
            base_ts = std::max(base_ts, before.front().created_at_utc_sec + 100);
        }

        const std::int64_t r1 = db.add_reading(
            "Morning Walk",
            "B1",
            "First passage with Polish note: żółć.",
            base_ts + 10
        );
        const std::int64_t r2 = db.add_reading(
            "Evening News",
            "B2",
            "Breaking news from Łódź and Gdańsk.",
            base_ts + 20
        );
        const std::int64_t r3 = db.add_reading(
            "Tie Timestamp Reading",
            "A2",
            "Inserted after r2 with identical timestamp.",
            base_ts + 20
        );

        ctx.check(r1 > 0 && r2 > r1 && r3 > r2, "add_reading assigns increasing positive ids");

        const auto all_after = db.list_readings(static_cast<int>(before.size()) + 10);
        ctx.check(all_after.size() == before.size() + 3, "list_readings returns newly added rows");
        ctx.check(is_readings_sorted(all_after), "list_readings ordered by created_at DESC, id DESC");

        const auto top3 = db.list_readings(3);
        ctx.check(top3.size() == 3, "list_readings(3) returns 3 items");
        if (top3.size() == 3) {
            ctx.check(top3[0].id == r3, "newest tie-breaking reading comes first (id DESC)");
            ctx.check(top3[0].title == "Tie Timestamp Reading", "reading 0 title matches");
            ctx.check(top3[0].level == "A2", "reading 0 level matches");
            ctx.check(
                top3[0].body == "Inserted after r2 with identical timestamp.",
                "reading 0 body matches"
            );
            ctx.check(top3[0].created_at_utc_sec == base_ts + 20, "reading 0 timestamp matches");

            ctx.check(top3[1].id == r2, "second newest reading comes second");
            ctx.check(top3[1].title == "Evening News", "reading 1 title matches");
            ctx.check(top3[1].body == "Breaking news from Łódź and Gdańsk.", "reading 1 UTF-8 body");

            ctx.check(top3[2].id == r1, "older reading comes third");
            ctx.check(top3[2].title == "Morning Walk", "reading 2 title matches");
            ctx.check(top3[2].created_at_utc_sec == base_ts + 10, "reading 2 timestamp matches");
        }

        const auto top1 = db.list_readings(1);
        ctx.check(top1.size() == 1, "list_readings(1) respects limit");
        if (!top1.empty()) {
            ctx.check(top1[0].id == r3, "list_readings(1) returns the latest reading");
        }

        ctx.expect_throw<std::invalid_argument>("add_reading rejects empty title", [&]() {
            db.add_reading("", "B1", "Non-empty body.", base_ts + 30);
        });
        ctx.expect_throw<std::invalid_argument>("add_reading rejects empty body", [&]() {
            db.add_reading("Non-empty title", "B1", "", base_ts + 30);
        });
        ctx.expect_throw<std::invalid_argument>("list_readings rejects limit == 0", [&]() {
            (void)db.list_readings(0);
        });
        ctx.expect_throw<std::invalid_argument>("list_readings rejects limit == -1", [&]() {
            (void)db.list_readings(-1);
        });
    });

    return ctx.failed;
}
