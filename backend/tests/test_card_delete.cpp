// Tests of Database::delete_card() and POST /api/cards/delete.
//
// POST /api/cards/delete   {"cardId":7}
//     -> 200 {"deleted":true}, 404 when the card does not exist, 400 for an invalid cardId.

#include "engstud/db.h"
#include "engstud/json_util.h"
#include "engstud/tls_server.h"
#include "tests.h"

#include <sqlite3.h>

#include <cstddef>
#include <cstdint>
#include <filesystem>
#include <optional>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

namespace {

using engstud::Database;
using engstud::HttpResponse;
using engstud::test::TestContext;

const std::string kDeletePath = "/api/cards/delete";
constexpr std::int64_t kNow = 1'800'000'000;

// The model is never needed to delete a card.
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

// A server with its own empty in-memory database.
struct Api {
    Database db{":memory:"};
    UnusedLlmClient llm;
    engstud::TlsServer server{engstud::ServerConfig{}, db, llm};

    // content_type == std::nullopt means that the header is missing.
    HttpResponse post_delete(
        const std::string& body,
        const std::optional<std::string>& content_type = "application/json"
    ) {
        engstud::HttpRequest req;
        req.method = "POST";
        req.path = kDeletePath;
        if (content_type) {
            req.headers["content-type"] = *content_type;
        }
        req.body = body;
        return server.handle_request(req);
    }
};

std::int64_t add_card(Database& db, const std::string& front) {
    return db.add_card(front, "back of " + front, "", "manual", kNow);
}

std::string delete_body(std::int64_t id) {
    return "{\"cardId\":" + std::to_string(id) + "}";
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

void test_delete_existing(TestContext& ctx) {
    Database db(":memory:");
    const auto id = add_card(db, "apple");

    ctx.check(db.delete_card(id), "delete_card returns true for a stored card");
    ctx.check(!db.get_card(id).has_value(), "the deleted card cannot be read");
    ctx.check(db.list_cards(false, kNow).empty(), "the deleted card is not listed");
}

void test_delete_missing(TestContext& ctx) {
    Database db(":memory:");
    const auto id = add_card(db, "apple");

    ctx.check(!db.delete_card(id + 1), "delete_card returns false for an unknown id");
    ctx.check(db.get_card(id).has_value(), "an unknown id deletes nothing");
    ctx.check(db.delete_card(id), "the first delete returns true");
    ctx.check(!db.delete_card(id), "the second delete returns false");
}

void test_other_cards_untouched(TestContext& ctx) {
    Database db(":memory:");
    const auto doomed = add_card(db, "apple");
    const auto kept = add_card(db, "pear");
    (void)db.review_card(doomed, 4, kNow);
    const auto before = db.review_card(kept, 5, kNow);
    if (!before) {
        throw std::runtime_error("setup: review failed");
    }

    ctx.check(db.delete_card(doomed), "delete one of two cards");

    const auto after = db.get_card(kept);
    ctx.check(after.has_value(), "the other card stays");
    ctx.check(
        after && after->front == before->front && after->back == before->back &&
            after->repetitions == before->repetitions &&
            after->interval_days == before->interval_days &&
            after->ease_factor == before->ease_factor &&
            after->next_review_utc_sec == before->next_review_utc_sec,
        "the other card keeps its text and progress"
    );
    ctx.check(db.review_count_for_card(kept) == 1, "the other card keeps its history");
}

void test_history_removed(TestContext& ctx) {
    Database db(":memory:");
    const auto id = add_card(db, "apple");
    (void)db.review_card(id, 4, kNow);
    (void)db.review_card(id, 5, kNow + 100);
    ctx.check(db.review_count_for_card(id) == 2, "setup: two reviews recorded");

    ctx.check(db.delete_card(id), "delete a reviewed card");
    ctx.check(db.review_count_for_card(id) == 0, "the review history is deleted too");
}

void test_add_again(TestContext& ctx) {
    Database db(":memory:");
    const auto old_id = add_card(db, "apple");
    (void)db.review_card(old_id, 5, kNow);
    ctx.check(db.delete_card(old_id), "delete before adding again");

    const std::vector<std::string> fronts{"apple"};
    ctx.check(db.find_known_fronts(fronts).empty(), "a deleted word is not known any more");

    const std::vector<engstud::NewCard> cards{{"apple", "jabłko", "", "import"}};
    const auto result = db.add_cards(cards, kNow);
    ctx.check(result.created == 1, "the same word can be added again");

    const auto listed = db.list_cards(false, kNow);
    ctx.check(
        listed.size() == 1 && listed.front().id != old_id && listed.front().repetitions == 0,
        "the new card has a new id and no old progress"
    );
    ctx.check(
        listed.size() == 1 && db.review_count_for_card(listed.front().id) == 0,
        "the new card has no old history"
    );
}

// A trigger makes SQLite refuse to delete the card row, so the whole deletion must fail.
void test_failed_delete_keeps_everything(TestContext& ctx) {
    const auto path = std::filesystem::temp_directory_path() / "engstud_test_card_delete.db";
    const auto remove_files = [&path] {
        for (const char* suffix : {"", "-wal", "-shm"}) {
            std::filesystem::remove(path.string() + suffix);
        }
    };
    remove_files();
    {
        Database db(path.string());
        const auto id = add_card(db, "apple");
        (void)db.review_card(id, 4, kNow);
        {
            sqlite3* raw = nullptr;
            const int opened = sqlite3_open(path.c_str(), &raw);
            const engstud::SqliteDbPtr other(raw);
            if (opened != SQLITE_OK ||
                sqlite3_exec(
                    other.get(),
                    "CREATE TRIGGER block_delete BEFORE DELETE ON cards "
                    "BEGIN SELECT RAISE(ABORT, 'blocked'); END;",
                    nullptr, nullptr, nullptr
                ) != SQLITE_OK) {
                throw std::runtime_error("setup: cannot create the trigger");
            }
        }

        // std::logic_error of an unimplemented method is not a std::runtime_error.
        ctx.expect_throw<std::runtime_error>("a failed delete throws", [&db, id] {
            (void)db.delete_card(id);
        });
        ctx.check(db.get_card(id).has_value(), "the card stays after a failed delete");
        ctx.check(db.review_count_for_card(id) == 1, "the history stays after a failed delete");
    }
    remove_files();
}

void test_http_delete(TestContext& ctx) {
    Api api;
    const auto id = add_card(api.db, "apple");
    const auto kept = add_card(api.db, "pear");

    const auto resp = api.post_delete(delete_body(id));
    check_status(ctx, resp, 200, "delete a stored card");
    const auto json = engstud::parse_json(resp.body);
    ctx.check(
        json && json->get_bool("deleted") == std::optional<bool>(true),
        "the answer is {\"deleted\":true}"
    );
    ctx.check(!api.db.get_card(id).has_value(), "the card is gone after the request");
    ctx.check(api.db.get_card(kept).has_value(), "the other card stays after the request");

    check_status(ctx, api.post_delete(delete_body(id)), 404, "delete the same card again");
}

void test_http_missing_card(TestContext& ctx) {
    Api api;
    check_status(ctx, api.post_delete(delete_body(12345)), 404, "delete an unknown card");
}

void test_http_bad_request(TestContext& ctx) {
    Api api;
    const auto id = add_card(api.db, "apple");
    const std::string text_id = "{\"cardId\":\"" + std::to_string(id) + "\"}";

    const std::vector<std::pair<std::string, std::string>> bodies{
        {"empty body", ""},
        {"body is an array", "[]"},
        {"missing cardId", "{}"},
        {"null cardId", R"({"cardId":null})"},
        {"string cardId", text_id},
        {"fractional cardId", R"({"cardId":1.5})"},
        {"boolean cardId", R"({"cardId":true})"},
    };
    for (const auto& [label, body] : bodies) {
        check_status(ctx, api.post_delete(body), 400, label);
    }
    ctx.check(api.db.get_card(id).has_value(), "a rejected request deletes nothing");
}

void test_http_content_type(TestContext& ctx) {
    Api api;
    const auto id = add_card(api.db, "apple");

    check_status(ctx, api.post_delete(delete_body(id), "text/plain"), 415, "text/plain");
    check_status(ctx, api.post_delete(delete_body(id), std::nullopt), 415, "no Content-Type");
    ctx.check(api.db.get_card(id).has_value(), "a wrong Content-Type deletes nothing");
}

}  // namespace

int run_test_card_delete() {
    TestContext ctx;
    ctx.run_case("delete an existing card", [&] { test_delete_existing(ctx); });
    ctx.run_case("delete a missing card", [&] { test_delete_missing(ctx); });
    ctx.run_case("other cards are untouched", [&] { test_other_cards_untouched(ctx); });
    ctx.run_case("review history is removed", [&] { test_history_removed(ctx); });
    ctx.run_case("add the same word again", [&] { test_add_again(ctx); });
    ctx.run_case("a failed delete keeps everything", [&] {
        test_failed_delete_keeps_everything(ctx);
    });
    ctx.run_case("HTTP delete", [&] { test_http_delete(ctx); });
    ctx.run_case("HTTP missing card", [&] { test_http_missing_card(ctx); });
    ctx.run_case("HTTP bad request", [&] { test_http_bad_request(ctx); });
    ctx.run_case("HTTP content type", [&] { test_http_content_type(ctx); });
    return ctx.failed;
}
