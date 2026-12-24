#include "engstud/db.h"

#include <filesystem>
#include <limits>
#include <stdexcept>
#include <string>
#include <utility>

namespace engstud {
namespace {

using SqliteErrMsgPtr = std::unique_ptr<char, decltype(&sqlite3_free)>;

void exec_sql(sqlite3* db, const char* sql) {
    char* raw_err = nullptr;
    const int rc = sqlite3_exec(db, sql, nullptr, nullptr, &raw_err);
    SqliteErrMsgPtr err(raw_err, &sqlite3_free);
    if (rc != SQLITE_OK) {
        std::string msg = "SQLite error: ";
        if (err) {
            msg += err.get();
        } else {
            msg += sqlite3_errmsg(db);
        }
        throw std::runtime_error(msg);
    }
}

class TransactionGuard {
public:
    explicit TransactionGuard(sqlite3* db) : db_(db) {
        exec_sql(db_, "BEGIN IMMEDIATE;");
    }

    ~TransactionGuard() {
        if (active_ && db_ != nullptr) {
            sqlite3_exec(db_, "ROLLBACK;", nullptr, nullptr, nullptr);
        }
    }

    TransactionGuard(const TransactionGuard&) = delete;
    TransactionGuard& operator=(const TransactionGuard&) = delete;

    void commit() {
        exec_sql(db_, "COMMIT;");
        active_ = false;
    }

    void rollback() {
        if (active_ && db_ != nullptr) {
            exec_sql(db_, "ROLLBACK;");
            active_ = false;
        }
    }

private:
    sqlite3* db_ = nullptr;
    bool active_ = true;
};

SqliteStmtPtr prepare_stmt(sqlite3* db, std::string_view sql) {
    if (sql.size() > static_cast<std::size_t>(std::numeric_limits<int>::max())) {
        throw std::invalid_argument("SQL statement exceeds maximum length");
    }
    sqlite3_stmt* raw_stmt = nullptr;
    const int rc = sqlite3_prepare_v2(
        db,
        sql.data(),
        static_cast<int>(sql.size()),
        &raw_stmt,
        nullptr
    );
    SqliteStmtPtr stmt(raw_stmt);
    if (rc != SQLITE_OK) {
        throw std::runtime_error(std::string("sqlite3_prepare_v2 failed: ") + sqlite3_errmsg(db));
    }
    return stmt;
}

void bind_text(sqlite3* db, sqlite3_stmt* stmt, int index, std::string_view value) {
    if (value.size() > static_cast<std::size_t>(std::numeric_limits<int>::max())) {
        throw std::invalid_argument("Text parameter exceeds SQLite length limit");
    }
    // Pass non-null pointer for empty string_view so SQLite binds '' instead of NULL.
    const char* ptr = value.empty() ? "" : value.data();
    const int rc = sqlite3_bind_text(
        stmt,
        index,
        ptr,
        static_cast<int>(value.size()),
        SQLITE_TRANSIENT
    );
    if (rc != SQLITE_OK) {
        throw std::runtime_error(std::string("sqlite3_bind_text failed: ") + sqlite3_errmsg(db));
    }
}

void bind_int64(sqlite3* db, sqlite3_stmt* stmt, int index, std::int64_t value) {
    if (sqlite3_bind_int64(stmt, index, value) != SQLITE_OK) {
        throw std::runtime_error(std::string("sqlite3_bind_int64 failed: ") + sqlite3_errmsg(db));
    }
}

void bind_int(sqlite3* db, sqlite3_stmt* stmt, int index, int value) {
    if (sqlite3_bind_int(stmt, index, value) != SQLITE_OK) {
        throw std::runtime_error(std::string("sqlite3_bind_int failed: ") + sqlite3_errmsg(db));
    }
}

void bind_double(sqlite3* db, sqlite3_stmt* stmt, int index, double value) {
    if (sqlite3_bind_double(stmt, index, value) != SQLITE_OK) {
        throw std::runtime_error(std::string("sqlite3_bind_double failed: ") + sqlite3_errmsg(db));
    }
}

// Makes a finished statement ready to run again with new parameters.
void reset_stmt(sqlite3* db, sqlite3_stmt* stmt) {
    if (sqlite3_reset(stmt) != SQLITE_OK) {
        throw std::runtime_error(std::string("sqlite3_reset failed: ") + sqlite3_errmsg(db));
    }
}

bool is_blank(std::string_view text) noexcept {
    return text.find_first_not_of(" \t\r\n\v\f") == std::string_view::npos;
}

std::string read_text(sqlite3_stmt* stmt, int col) {
    const auto* ptr = reinterpret_cast<const char*>(sqlite3_column_text(stmt, col));
    const int bytes = sqlite3_column_bytes(stmt, col);
    if (ptr == nullptr || bytes <= 0) {
        return {};
    }
    return std::string(ptr, static_cast<std::size_t>(bytes));
}

Card read_card(sqlite3_stmt* stmt) {
    Card card;
    card.id = sqlite3_column_int64(stmt, 0);
    card.front = read_text(stmt, 1);
    card.back = read_text(stmt, 2);
    card.example = read_text(stmt, 3);
    card.source = read_text(stmt, 4);
    card.repetitions = sqlite3_column_int(stmt, 5);
    card.interval_days = sqlite3_column_int(stmt, 6);
    card.ease_factor = sqlite3_column_double(stmt, 7);
    card.next_review_utc_sec = sqlite3_column_int64(stmt, 8);
    return card;
}

ReadingPassage read_reading(sqlite3_stmt* stmt) {
    ReadingPassage passage;
    passage.id = sqlite3_column_int64(stmt, 0);
    passage.title = read_text(stmt, 1);
    passage.level = read_text(stmt, 2);
    passage.body = read_text(stmt, 3);
    passage.created_at_utc_sec = sqlite3_column_int64(stmt, 4);
    return passage;
}

std::optional<Card> select_card_unlocked(sqlite3* db, std::int64_t id) {
    constexpr std::string_view kSql =
        "SELECT id, front, back, example, source, repetitions, interval_days, "
        "ease_factor, next_review_utc_sec "
        "FROM cards WHERE id = ?;";
    SqliteStmtPtr stmt = prepare_stmt(db, kSql);
    bind_int64(db, stmt.get(), 1, id);

    const int rc = sqlite3_step(stmt.get());
    if (rc == SQLITE_ROW) {
        return read_card(stmt.get());
    }
    if (rc == SQLITE_DONE) {
        return std::nullopt;
    }
    throw std::runtime_error(std::string("select card failed: ") + sqlite3_errmsg(db));
}

void apply_review_unlocked(
    sqlite3* db,
    std::int64_t card_id,
    int quality,
    const Sm2Result& updated,
    std::int64_t reviewed_at_utc_sec
) {
    constexpr std::string_view kUpdateSql =
        "UPDATE cards "
        "SET repetitions = ?, interval_days = ?, ease_factor = ?, next_review_utc_sec = ? "
        "WHERE id = ?;";
    {
        SqliteStmtPtr stmt = prepare_stmt(db, kUpdateSql);
        bind_int(db, stmt.get(), 1, updated.repetitions);
        bind_int(db, stmt.get(), 2, updated.interval_days);
        bind_double(db, stmt.get(), 3, updated.ease_factor);
        bind_int64(db, stmt.get(), 4, updated.next_review_utc_sec);
        bind_int64(db, stmt.get(), 5, card_id);

        if (sqlite3_step(stmt.get()) != SQLITE_DONE) {
            throw std::runtime_error(std::string("update card failed: ") + sqlite3_errmsg(db));
        }
        if (sqlite3_changes(db) != 1) {
            throw std::runtime_error("card not found");
        }
    }

    constexpr std::string_view kHistorySql =
        "INSERT INTO review_history "
        "(card_id, quality, reviewed_at_utc_sec, new_repetitions, new_interval_days, "
        "new_ease_factor, next_review_utc_sec) "
        "VALUES (?, ?, ?, ?, ?, ?, ?);";
    {
        SqliteStmtPtr stmt = prepare_stmt(db, kHistorySql);
        bind_int64(db, stmt.get(), 1, card_id);
        bind_int(db, stmt.get(), 2, quality);
        bind_int64(db, stmt.get(), 3, reviewed_at_utc_sec);
        bind_int(db, stmt.get(), 4, updated.repetitions);
        bind_int(db, stmt.get(), 5, updated.interval_days);
        bind_double(db, stmt.get(), 6, updated.ease_factor);
        bind_int64(db, stmt.get(), 7, updated.next_review_utc_sec);

        if (sqlite3_step(stmt.get()) != SQLITE_DONE) {
            throw std::runtime_error(
                std::string("insert review_history failed: ") + sqlite3_errmsg(db)
            );
        }
    }
}

void init_schema(sqlite3* db) {
    exec_sql(
        db,
        "CREATE TABLE IF NOT EXISTS cards ("
        "id INTEGER PRIMARY KEY AUTOINCREMENT, "
        "front TEXT NOT NULL, "
        "back TEXT NOT NULL, "
        "example TEXT NOT NULL DEFAULT '', "
        "source TEXT NOT NULL DEFAULT '', "
        "repetitions INTEGER NOT NULL DEFAULT 0, "
        "interval_days INTEGER NOT NULL DEFAULT 0, "
        "ease_factor REAL NOT NULL DEFAULT 2.5, "
        "next_review_utc_sec INTEGER NOT NULL"
        ");"
    );
    exec_sql(
        db,
        "CREATE TABLE IF NOT EXISTS review_history ("
        "id INTEGER PRIMARY KEY AUTOINCREMENT, "
        "card_id INTEGER NOT NULL REFERENCES cards(id) ON DELETE CASCADE, "
        "quality INTEGER NOT NULL, "
        "reviewed_at_utc_sec INTEGER NOT NULL, "
        "new_repetitions INTEGER NOT NULL, "
        "new_interval_days INTEGER NOT NULL, "
        "new_ease_factor REAL NOT NULL, "
        "next_review_utc_sec INTEGER NOT NULL"
        ");"
    );
    exec_sql(
        db,
        "CREATE TABLE IF NOT EXISTS readings ("
        "id INTEGER PRIMARY KEY AUTOINCREMENT, "
        "title TEXT NOT NULL, "
        "level TEXT NOT NULL DEFAULT '', "
        "body TEXT NOT NULL, "
        "created_at_utc_sec INTEGER NOT NULL"
        ");"
    );
    // Not UNIQUE, because older databases may already contain duplicated fronts.
    exec_sql(
        db,
        "CREATE INDEX IF NOT EXISTS idx_cards_front_nocase ON cards(front COLLATE NOCASE);"
    );
}

}  // namespace

Database::Database(const std::string& db_path) {
    if (sqlite3_threadsafe() == 0) {
        throw std::runtime_error("SQLite library was built without thread-safety support");
    }

    const bool is_memory = (db_path == ":memory:");
    if (!is_memory) {
        const std::filesystem::path fs_path(db_path);
        if (fs_path.has_parent_path()) {
            std::filesystem::create_directories(fs_path.parent_path());
        }
    }

    sqlite3* raw_db = nullptr;
    const int rc = sqlite3_open_v2(
        db_path.c_str(),
        &raw_db,
        SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE,
        nullptr
    );
    SqliteDbPtr opened_db(raw_db);
    if (rc != SQLITE_OK) {
        const std::string err =
            opened_db ? sqlite3_errmsg(opened_db.get()) : sqlite3_errstr(rc);
        throw std::runtime_error("Failed to open SQLite database: " + err);
    }

    exec_sql(opened_db.get(), "PRAGMA busy_timeout=5000;");
    exec_sql(opened_db.get(), "PRAGMA foreign_keys=ON;");
    if (!is_memory) {
        exec_sql(opened_db.get(), "PRAGMA journal_mode=WAL;");
    }

    init_schema(opened_db.get());
    db_ = std::move(opened_db);
}

std::int64_t Database::add_card(
    std::string_view front,
    std::string_view back,
    std::string_view example,
    std::string_view source,
    std::int64_t now_utc_sec
) {
    if (front.empty() || back.empty()) {
        throw std::invalid_argument("Card front and back must not be empty");
    }

    std::lock_guard<std::mutex> lock(mutex_);
    constexpr std::string_view kSql =
        "INSERT INTO cards (front, back, example, source, next_review_utc_sec) "
        "VALUES (?, ?, ?, ?, ?);";
    SqliteStmtPtr stmt = prepare_stmt(db_.get(), kSql);
    bind_text(db_.get(), stmt.get(), 1, front);
    bind_text(db_.get(), stmt.get(), 2, back);
    bind_text(db_.get(), stmt.get(), 3, example);
    bind_text(db_.get(), stmt.get(), 4, source);
    bind_int64(db_.get(), stmt.get(), 5, now_utc_sec);

    if (sqlite3_step(stmt.get()) != SQLITE_DONE) {
        throw std::runtime_error(std::string("insert card failed: ") + sqlite3_errmsg(db_.get()));
    }
    return sqlite3_last_insert_rowid(db_.get());
}

BulkInsertResult Database::add_cards(std::span<const NewCard> cards, std::int64_t now_utc_sec) {
    for (const auto& card : cards) {
        if (is_blank(card.front) || is_blank(card.back)) {
            throw std::invalid_argument("Card front and back must not be blank");
        }
    }

    BulkInsertResult result;
    if (cards.empty()) {
        return result;
    }

    std::lock_guard<std::mutex> lock(mutex_);
    TransactionGuard tx(db_.get());
    // Rows inserted earlier in this transaction are visible to NOT EXISTS, so one condition
    // covers both stored cards and duplicates inside the batch.
    constexpr std::string_view kSql =
        "INSERT INTO cards (front, back, example, source, next_review_utc_sec) "
        "SELECT ?1, ?2, ?3, ?4, ?5 "
        "WHERE NOT EXISTS (SELECT 1 FROM cards WHERE front = ?1 COLLATE NOCASE);";
    SqliteStmtPtr stmt = prepare_stmt(db_.get(), kSql);
    for (const auto& card : cards) {
        bind_text(db_.get(), stmt.get(), 1, card.front);
        bind_text(db_.get(), stmt.get(), 2, card.back);
        bind_text(db_.get(), stmt.get(), 3, card.example);
        bind_text(db_.get(), stmt.get(), 4, card.source);
        bind_int64(db_.get(), stmt.get(), 5, now_utc_sec);

        if (sqlite3_step(stmt.get()) != SQLITE_DONE) {
            throw std::runtime_error(
                std::string("bulk insert card failed: ") + sqlite3_errmsg(db_.get())
            );
        }
        if (sqlite3_changes(db_.get()) == 1) {
            ++result.created;
        } else {
            result.skipped_fronts.push_back(card.front);
        }
        reset_stmt(db_.get(), stmt.get());
    }
    tx.commit();
    return result;
}

std::vector<std::string> Database::find_known_fronts(std::span<const std::string> fronts) {
    std::vector<std::string> known;
    if (fronts.empty()) {
        return known;
    }

    std::lock_guard<std::mutex> lock(mutex_);
    constexpr std::string_view kSql =
        "SELECT 1 FROM cards WHERE front = ?1 COLLATE NOCASE LIMIT 1;";
    SqliteStmtPtr stmt = prepare_stmt(db_.get(), kSql);
    for (const auto& front : fronts) {
        bind_text(db_.get(), stmt.get(), 1, front);
        const int rc = sqlite3_step(stmt.get());
        if (rc == SQLITE_ROW) {
            known.push_back(front);
        } else if (rc != SQLITE_DONE) {
            throw std::runtime_error(
                std::string("find known fronts failed: ") + sqlite3_errmsg(db_.get())
            );
        }
        reset_stmt(db_.get(), stmt.get());
    }
    return known;
}

bool Database::delete_card(std::int64_t id) {
    std::lock_guard<std::mutex> lock(mutex_);
    // One statement is one transaction, and it includes the ON DELETE CASCADE that removes
    // the review history (foreign_keys=ON). So either both are deleted or nothing is.
    constexpr std::string_view kSql = "DELETE FROM cards WHERE id = ?;";
    SqliteStmtPtr stmt = prepare_stmt(db_.get(), kSql);
    bind_int64(db_.get(), stmt.get(), 1, id);

    if (sqlite3_step(stmt.get()) != SQLITE_DONE) {
        throw std::runtime_error(std::string("delete card failed: ") + sqlite3_errmsg(db_.get()));
    }
    // Counts only the rows of "cards", not the rows removed by the cascade.
    return sqlite3_changes(db_.get()) == 1;
}

std::optional<Card> Database::get_card(std::int64_t id) {
    std::lock_guard<std::mutex> lock(mutex_);
    return select_card_unlocked(db_.get(), id);
}

std::vector<Card> Database::list_cards(bool only_due, std::int64_t now_utc_sec, int limit) {
    if (limit <= 0) {
        throw std::invalid_argument("limit must be positive");
    }

    std::lock_guard<std::mutex> lock(mutex_);
    SqliteStmtPtr stmt;
    if (only_due) {
        constexpr std::string_view kDueSql =
            "SELECT id, front, back, example, source, repetitions, interval_days, "
            "ease_factor, next_review_utc_sec "
            "FROM cards WHERE next_review_utc_sec <= ? "
            "ORDER BY next_review_utc_sec ASC, id ASC LIMIT ?;";
        stmt = prepare_stmt(db_.get(), kDueSql);
        bind_int64(db_.get(), stmt.get(), 1, now_utc_sec);
        bind_int(db_.get(), stmt.get(), 2, limit);
    } else {
        constexpr std::string_view kAllSql =
            "SELECT id, front, back, example, source, repetitions, interval_days, "
            "ease_factor, next_review_utc_sec "
            "FROM cards "
            "ORDER BY next_review_utc_sec ASC, id ASC LIMIT ?;";
        stmt = prepare_stmt(db_.get(), kAllSql);
        bind_int(db_.get(), stmt.get(), 1, limit);
    }

    std::vector<Card> cards;
    int rc = SQLITE_OK;
    while ((rc = sqlite3_step(stmt.get())) == SQLITE_ROW) {
        cards.push_back(read_card(stmt.get()));
    }
    if (rc != SQLITE_DONE) {
        throw std::runtime_error(std::string("list cards failed: ") + sqlite3_errmsg(db_.get()));
    }
    return cards;
}

CardPage Database::list_cards_page(int offset, int limit) {
    if (offset < 0) {
        throw std::invalid_argument("offset must not be negative");
    }
    if (limit <= 0) {
        throw std::invalid_argument("limit must be positive");
    }

    std::lock_guard<std::mutex> lock(mutex_);
    CardPage page;

    constexpr std::string_view kCountSql = "SELECT COUNT(*) FROM cards;";
    SqliteStmtPtr count = prepare_stmt(db_.get(), kCountSql);
    if (sqlite3_step(count.get()) != SQLITE_ROW) {
        throw std::runtime_error(std::string("count cards failed: ") + sqlite3_errmsg(db_.get()));
    }
    page.total = sqlite3_column_int64(count.get(), 0);

    constexpr std::string_view kPageSql =
        "SELECT id, front, back, example, source, repetitions, interval_days, "
        "ease_factor, next_review_utc_sec "
        "FROM cards "
        "ORDER BY front COLLATE NOCASE, id LIMIT ? OFFSET ?;";
    SqliteStmtPtr stmt = prepare_stmt(db_.get(), kPageSql);
    bind_int(db_.get(), stmt.get(), 1, limit);
    bind_int(db_.get(), stmt.get(), 2, offset);

    int rc = SQLITE_OK;
    while ((rc = sqlite3_step(stmt.get())) == SQLITE_ROW) {
        page.cards.push_back(read_card(stmt.get()));
    }
    if (rc != SQLITE_DONE) {
        throw std::runtime_error(std::string("list cards page failed: ") +
                                 sqlite3_errmsg(db_.get()));
    }
    return page;
}

std::optional<Card> Database::review_card(
    std::int64_t card_id,
    int quality,
    std::int64_t reviewed_at_utc_sec
) {
    if (quality < 0 || quality > 5) {
        throw std::invalid_argument("quality must be in [0, 5]");
    }

    std::lock_guard<std::mutex> lock(mutex_);
    TransactionGuard tx(db_.get());

    std::optional<Card> card = select_card_unlocked(db_.get(), card_id);
    if (!card.has_value()) {
        tx.rollback();
        return std::nullopt;
    }

    const Sm2Result updated = compute_sm2(
        card->repetitions,
        card->interval_days,
        card->ease_factor,
        quality,
        reviewed_at_utc_sec
    );
    apply_review_unlocked(db_.get(), card_id, quality, updated, reviewed_at_utc_sec);
    tx.commit();

    card->repetitions = updated.repetitions;
    card->interval_days = updated.interval_days;
    card->ease_factor = updated.ease_factor;
    card->next_review_utc_sec = updated.next_review_utc_sec;
    return card;
}

void Database::record_review(
    std::int64_t card_id,
    int quality,
    const Sm2Result& updated,
    std::int64_t reviewed_at_utc_sec
) {
    if (quality < 0 || quality > 5) {
        throw std::invalid_argument("quality must be in [0, 5]");
    }

    std::lock_guard<std::mutex> lock(mutex_);
    TransactionGuard tx(db_.get());
    apply_review_unlocked(db_.get(), card_id, quality, updated, reviewed_at_utc_sec);
    tx.commit();
}

int Database::review_count_for_card(std::int64_t card_id) {
    std::lock_guard<std::mutex> lock(mutex_);
    constexpr std::string_view kSql =
        "SELECT COUNT(*) FROM review_history WHERE card_id = ?;";
    SqliteStmtPtr stmt = prepare_stmt(db_.get(), kSql);
    bind_int64(db_.get(), stmt.get(), 1, card_id);

    if (sqlite3_step(stmt.get()) != SQLITE_ROW) {
        throw std::runtime_error(
            std::string("review_count_for_card failed: ") + sqlite3_errmsg(db_.get())
        );
    }
    return sqlite3_column_int(stmt.get(), 0);
}

std::int64_t Database::add_reading(
    std::string_view title,
    std::string_view level,
    std::string_view body,
    std::int64_t created_at_utc_sec
) {
    if (title.empty() || body.empty()) {
        throw std::invalid_argument("Reading title and body must not be empty");
    }

    std::lock_guard<std::mutex> lock(mutex_);
    constexpr std::string_view kSql =
        "INSERT INTO readings (title, level, body, created_at_utc_sec) "
        "VALUES (?, ?, ?, ?);";
    SqliteStmtPtr stmt = prepare_stmt(db_.get(), kSql);
    bind_text(db_.get(), stmt.get(), 1, title);
    bind_text(db_.get(), stmt.get(), 2, level);
    bind_text(db_.get(), stmt.get(), 3, body);
    bind_int64(db_.get(), stmt.get(), 4, created_at_utc_sec);

    if (sqlite3_step(stmt.get()) != SQLITE_DONE) {
        throw std::runtime_error(std::string("insert reading failed: ") + sqlite3_errmsg(db_.get()));
    }
    return sqlite3_last_insert_rowid(db_.get());
}

std::vector<ReadingPassage> Database::list_readings(int limit) {
    if (limit <= 0) {
        throw std::invalid_argument("limit must be positive");
    }

    std::lock_guard<std::mutex> lock(mutex_);
    constexpr std::string_view kSql =
        "SELECT id, title, level, body, created_at_utc_sec "
        "FROM readings "
        "ORDER BY created_at_utc_sec DESC, id DESC LIMIT ?;";
    SqliteStmtPtr stmt = prepare_stmt(db_.get(), kSql);
    bind_int(db_.get(), stmt.get(), 1, limit);

    std::vector<ReadingPassage> readings;
    int rc = SQLITE_OK;
    while ((rc = sqlite3_step(stmt.get())) == SQLITE_ROW) {
        readings.push_back(read_reading(stmt.get()));
    }
    if (rc != SQLITE_DONE) {
        throw std::runtime_error(std::string("list readings failed: ") + sqlite3_errmsg(db_.get()));
    }
    return readings;
}

}  // namespace engstud
