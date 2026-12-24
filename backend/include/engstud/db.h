#pragma once

#include "engstud/study_service.h"

#include <sqlite3.h>

#include <cstdint>
#include <memory>
#include <mutex>
#include <optional>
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

    // Returns the card with id, or std::nullopt if no such card exists.
    std::optional<Card> get_card(std::int64_t id);

    // Lists up to limit cards ordered by next_review_utc_sec ASC, id ASC.
    // When only_due is true, returns only cards with next_review_utc_sec <= now_utc_sec.
    // Throws std::invalid_argument if limit <= 0 (SQLite treats negative LIMIT as unbounded).
    std::vector<Card> list_cards(bool only_due, std::int64_t now_utc_sec, int limit = 50);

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
