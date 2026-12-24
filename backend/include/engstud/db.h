#pragma once

#include "engstud/study_service.h"

#include <sqlite3.h>

#include <cstdint>
#include <memory>
#include <mutex>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <vector>

namespace engstud {

// RAII deleters for SQLite3 C handles.
struct SqliteDbDeleter {
    void operator()(sqlite3* db) const noexcept {
        if (db) {
            sqlite3_close(db);
        }
    }
};

struct SqliteStmtDeleter {
    void operator()(sqlite3_stmt* stmt) const noexcept {
        if (stmt) {
            sqlite3_finalize(stmt);
        }
    }
};

using SqliteDbPtr = std::unique_ptr<sqlite3, SqliteDbDeleter>;
using SqliteStmtPtr = std::unique_ptr<sqlite3_stmt, SqliteStmtDeleter>;

// Outcome of Database::add_cards().
struct BulkInsertResult {
    // Number of cards inserted by this call.
    int created = 0;
    // Fronts of the cards skipped as duplicates, in the order and spelling of the input.
    std::vector<std::string> skipped_fronts;
};

// One page of the stored flashcards, returned by Database::list_cards_page().
struct CardPage {
    std::vector<Card> cards;
    // Number of all stored cards, not only of those on this page.
    std::int64_t total = 0;
};

// Thread-safe SQLite3 repository for flashcards, SM-2 review history, and reading passages.
// Holds a single connection protected by a mutex; callers must never hold this lock
// while waiting for an LLM request.
class Database {
public:
    // Opens db_path (or ":memory:"), enables WAL (for file DBs), busy_timeout=5000,
    // foreign_keys=ON, and runs idempotent schema initialization.
    // Throws std::runtime_error if sqlite3_threadsafe() == 0 or any SQLite call fails.
    explicit Database(const std::string& db_path);

    ~Database() = default;

    Database(const Database&) = delete;
    Database& operator=(const Database&) = delete;
    Database(Database&&) = delete;
    Database& operator=(Database&&) = delete;

    // Inserts a new flashcard using bound parameters and returns its assigned row id.
    // Throws std::invalid_argument if front or back is empty.
    std::int64_t add_card(
        std::string_view front,
        std::string_view back,
        std::string_view example,
        std::string_view source,
        std::int64_t now_utc_sec
    );

    // Inserts all cards under one mutex lock and inside one SQLite transaction. New cards are
    // due at now_utc_sec, like the ones created by add_card().
    // Skips a card when its front equals the front of a stored card or of an earlier card in
    // the same batch. The comparison ignores ASCII letter case only ("Apple" == "apple", but
    // "Żaba" != "żaba"). Fronts are compared and stored as given, without trimming.
    // Never modifies a stored card, so its text and SM-2 progress stay untouched.
    // Returns {0, {}} for an empty batch.
    // Throws std::invalid_argument if any front or back is blank (empty or whitespace only),
    // and std::runtime_error if SQLite fails. After any exception no card of the batch is saved.
    BulkInsertResult add_cards(std::span<const NewCard> cards, std::int64_t now_utc_sec);

    // Returns those elements of fronts that already exist as a card front, in the order and
    // spelling of the caller. Uses the same comparison as add_cards(): exact text except for
    // ASCII letter case, with no wildcards. An element is returned once even if several stored
    // cards share that front. Returns an empty vector for empty input.
    // Throws std::runtime_error if SQLite fails.
    std::vector<std::string> find_known_fronts(std::span<const std::string> fronts);

    // Deletes the card with id together with its review history, in one transaction.
    // Returns false if no such card exists. Throws std::runtime_error if SQLite fails; then
    // nothing is deleted.
    bool delete_card(std::int64_t id);

    // Returns the card with id, or std::nullopt if no such card exists.
    std::optional<Card> get_card(std::int64_t id);

    // Lists up to limit cards ordered by next_review_utc_sec ASC, id ASC.
    // When only_due is true, returns only cards with next_review_utc_sec <= now_utc_sec.
    // Throws std::invalid_argument if limit <= 0 (SQLite treats negative LIMIT as unbounded).
    std::vector<Card> list_cards(bool only_due, std::int64_t now_utc_sec, int limit = 50);

    // Returns at most limit cards, after skipping the first offset ones, together with the number
    // of all cards. Ordered by front ignoring ASCII letter case (COLLATE NOCASE), then by id.
    // An offset at or past the end gives no cards and the correct total. Both values are read
    // under one mutex lock, so they belong to the same state of the table.
    // Throws std::invalid_argument if offset < 0 or limit <= 0, and std::runtime_error if
    // SQLite fails.
    CardPage list_cards_page(int offset, int limit);

    // Atomically reads the card, computes the next SM-2 state, updates cards, and inserts
    // a review_history entry under one mutex lock and inside one SQLite transaction.
    // Returns the updated Card, or std::nullopt if card_id does not exist.
    // Throws std::invalid_argument if quality is outside [0, 5].
    std::optional<Card> review_card(
        std::int64_t card_id,
        int quality,
        std::int64_t reviewed_at_utc_sec
    );

    // Updates card SM-2 fields and inserts a review_history entry atomically in a transaction.
    // Throws std::invalid_argument if quality is outside [0, 5].
    // Throws std::runtime_error if card_id does not exist or the transaction fails.
    void record_review(
        std::int64_t card_id,
        int quality,
        const Sm2Result& updated,
        std::int64_t reviewed_at_utc_sec
    );

    // Returns the number of recorded review_history entries for card_id.
    int review_count_for_card(std::int64_t card_id);

    // Inserts a reading passage and returns its assigned row id.
    // Throws std::invalid_argument if title or body is empty.
    std::int64_t add_reading(
        std::string_view title,
        std::string_view level,
        std::string_view body,
        std::int64_t created_at_utc_sec
    );

    // Lists up to limit reading passages ordered by created_at_utc_sec DESC, id DESC.
    // Throws std::invalid_argument if limit <= 0 (SQLite treats negative LIMIT as unbounded).
    std::vector<ReadingPassage> list_readings(int limit = 20);

private:
    std::mutex mutex_;
    SqliteDbPtr db_;
};

}  // namespace engstud
