#include "engstud/tls_server.h"

#include "engstud/json_util.h"
#include "engstud/study_service.h"
#include "engstud/vocab_generator.h"
#include "engstud/vocab_service.h"

#include <arpa/inet.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <openssl/err.h>
#include <poll.h>
#include <sys/socket.h>
#include <sys/time.h>

#include <algorithm>
#include <array>
#include <cerrno>
#include <charconv>
#include <chrono>
#include <cstdint>
#include <cstring>
#include <fstream>
#include <iostream>
#include <random>
#include <stdexcept>
#include <utility>

namespace engstud {

namespace {

namespace fs = std::filesystem;
using Clock = std::chrono::steady_clock;

constexpr std::size_t kMaxQueuedConnections = 32;
constexpr std::uintmax_t kMaxStaticFileBytes = 16 * 1024 * 1024;
constexpr std::size_t kMaxLookupFronts = 500;
constexpr std::size_t kMaxCheckedWords = 500;
constexpr std::size_t kMaxBulkCards = 100;
constexpr std::size_t kMaxFrontBytes = 120;
constexpr std::size_t kMaxBackBytes = 240;
constexpr std::size_t kMaxExampleBytes = 400;
constexpr std::chrono::milliseconds kPollSlice{200};
constexpr std::chrono::seconds kLlmGateWait{2};
constexpr std::chrono::seconds kDrainTimeout{1};

// ---------------------------------------------------------------------------
// Small text helpers (ASCII only, independent of the process locale)
// ---------------------------------------------------------------------------

std::string to_lower_ascii(std::string_view text) {
    std::string out(text);
    for (char& c : out) {
        if (c >= 'A' && c <= 'Z') {
            c = static_cast<char>(c - 'A' + 'a');
        }
    }
    return out;
}

std::string_view trim_ows(std::string_view text) {
    const auto first = text.find_first_not_of(" \t");
    if (first == std::string_view::npos) {
        return {};
    }
    const auto last = text.find_last_not_of(" \t");
    return text.substr(first, last - first + 1);
}

// Parses the whole text as a decimal number. Rejects signs not allowed by T,
// surrounding spaces, trailing characters, and values that do not fit in T.
template <typename T>
std::optional<T> parse_number(std::string_view text, int base = 10) {
    T value{};
    const char* const end = text.data() + text.size();
    const auto [ptr, ec] = std::from_chars(text.data(), end, value, base);
    if (ec != std::errc{} || ptr != end) {
        return std::nullopt;
    }
    return value;
}

// Returns true for a non-empty "token" as defined by RFC 9110 (methods and header names).
bool is_http_token(std::string_view text) {
    constexpr std::string_view kSymbols = "!#$%&'*+-.^_`|~";
    return !text.empty() && std::all_of(text.begin(), text.end(), [&](char c) {
        return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') ||
               kSymbols.find(c) != std::string_view::npos;
    });
}

// Detects bare CR, bare LF, NUL, and other control bytes (a horizontal tab is allowed).
bool has_control_bytes(std::string_view text) {
    return std::any_of(text.begin(), text.end(), [](char c) {
        const auto byte = static_cast<unsigned char>(c);
        return (byte < 0x20 && c != '\t') || byte == 0x7F;
    });
}

// ---------------------------------------------------------------------------
// HTTP request parsing
// ---------------------------------------------------------------------------

// Parses "METHOD TARGET HTTP/1.x" into req. Returns false if the line is malformed.
bool parse_request_line(std::string_view line, HttpRequest& req) {
    const auto first_space = line.find(' ');
    if (first_space == std::string_view::npos) {
        return false;
    }
    const auto second_space = line.find(' ', first_space + 1);
    if (second_space == std::string_view::npos) {
        return false;
    }

    const auto method = line.substr(0, first_space);
    const auto target = line.substr(first_space + 1, second_space - first_space - 1);
    // A fourth token would end up inside version and fail the comparison below.
    const auto version = line.substr(second_space + 1);

    if (!is_http_token(method) || !target.starts_with('/') || has_control_bytes(target) ||
        target.find('\t') != std::string_view::npos) {
        return false;
    }
    if (version != "HTTP/1.1" && version != "HTTP/1.0") {
        return false;
    }

    const auto question = target.find('?');
    req.method = std::string(method);
    req.path = std::string(target.substr(0, question));
    if (question != std::string_view::npos) {
        req.query = std::string(target.substr(question + 1));
    }
    return true;
}

// Parses one "Name: value" line into headers. Returns false if the line is malformed.
bool parse_header_line(std::string_view line, std::map<std::string, std::string>& headers) {
    const auto colon = line.find(':');
    if (colon == std::string_view::npos) {
        return false;
    }
    // The token check also rejects "Name : value" and obsolete folded lines.
    const auto name = line.substr(0, colon);
    const auto value = trim_ows(line.substr(colon + 1));
    if (!is_http_token(name) || has_control_bytes(value)) {
        return false;
    }

    std::string key = to_lower_ascii(name);
    if (key == "transfer-encoding") {
        return false;
    }
    const auto [it, inserted] = headers.try_emplace(std::move(key), value);
    if (!inserted) {
        if (it->first == "content-length") {
            return false;
        }
        // RFC 9110 allows joining repeated fields into one comma-separated value.
        it->second.append(", ").append(value);
    }
    return true;
}

// ---------------------------------------------------------------------------
// Static files
// ---------------------------------------------------------------------------

// Decodes "%XX" sequences. Returns std::nullopt for malformed or truncated ones.
std::optional<std::string> percent_decode(std::string_view text) {
    std::string out;
    out.reserve(text.size());
    for (std::size_t i = 0; i < text.size(); ++i) {
        if (text[i] != '%') {
            out.push_back(text[i]);
            continue;
        }
        if (text.size() - i < 3) {
            return std::nullopt;
        }
        const auto byte = parse_number<unsigned>(text.substr(i + 1, 2), 16);
        if (!byte) {
            return std::nullopt;
        }
        out.push_back(static_cast<char>(*byte));
        i += 2;
    }
    return out;
}

bool has_nul_or_backslash(std::string_view text) {
    return text.find('\0') != std::string_view::npos || text.find('\\') != std::string_view::npos;
}

// Splits a decoded URL path into components, skipping empty ones and ".".
// Returns std::nullopt if any component is "..".
std::optional<std::vector<std::string>> split_path(std::string_view path) {
    std::vector<std::string> components;
    while (!path.empty()) {
        const auto slash = path.find('/');
        const auto component = path.substr(0, slash);
        if (component == "..") {
            return std::nullopt;
        }
        if (!component.empty() && component != ".") {
            components.emplace_back(component);
        }
        path = (slash == std::string_view::npos) ? std::string_view{} : path.substr(slash + 1);
    }
    return components;
}

// Returns the MIME type for an allowed extension, or an empty view for any other one.
std::string_view mime_type_for(const fs::path& path) {
    static constexpr std::array<std::pair<std::string_view, std::string_view>, 13> kMimeTypes{{
        {".html", "text/html; charset=utf-8"},
        {".js", "text/javascript; charset=utf-8"},
        {".mjs", "text/javascript; charset=utf-8"},
        {".css", "text/css; charset=utf-8"},
        {".json", "application/json; charset=utf-8"},
        {".svg", "image/svg+xml"},
        {".png", "image/png"},
        {".jpg", "image/jpeg"},
        {".jpeg", "image/jpeg"},
        {".webp", "image/webp"},
        {".ico", "image/x-icon"},
        {".woff2", "font/woff2"},
        {".txt", "text/plain; charset=utf-8"},
    }};
    const std::string extension = to_lower_ascii(path.extension().string());
    for (const auto& [allowed, mime] : kMimeTypes) {
        if (extension == allowed) {
            return mime;
        }
    }
    return {};
}

// Resolves symlinks in path and returns the result only if it stays inside canonical_root.
std::optional<fs::path> canonical_inside(const fs::path& canonical_root, const fs::path& path) {
    std::error_code ec;
    fs::path resolved = fs::weakly_canonical(path, ec);
    if (ec) {
        return std::nullopt;
    }
    const fs::path relative = resolved.lexically_relative(canonical_root);
    if (relative.empty() || *relative.begin() == "..") {
        return std::nullopt;
    }
    return resolved;
}

// Returns a match when path is a regular file inside canonical_root with an allowed extension.
// The extension comes from the resolved path, so "a.txt -> .env" is rejected as well.
std::optional<StaticFileMatch> match_regular_file(
    const fs::path& canonical_root,
    const fs::path& path
) {
    auto resolved = canonical_inside(canonical_root, path);
    std::error_code ec;
    if (!resolved || !fs::is_regular_file(*resolved, ec)) {
        return std::nullopt;
    }
    const auto mime = mime_type_for(*resolved);
    if (mime.empty()) {
        return std::nullopt;
    }
    return StaticFileMatch{std::move(*resolved), std::string(mime)};
}

// ---------------------------------------------------------------------------
// REST API
// ---------------------------------------------------------------------------

// Error with an HTTP status; handle_request() turns it into a JSON error response.
class ApiError : public std::runtime_error {
public:
    ApiError(int status_code, const std::string& message)
        : std::runtime_error(message), status_code_(status_code) {}

    int status_code() const noexcept { return status_code_; }

private:
    int status_code_;
};

std::string reason_phrase(int status_code) {
    switch (status_code) {
        case 200: return "OK";
        case 201: return "Created";
        case 400: return "Bad Request";
        case 404: return "Not Found";
        case 405: return "Method Not Allowed";
        case 413: return "Content Too Large";
        case 415: return "Unsupported Media Type";
        case 431: return "Request Header Fields Too Large";
        case 500: return "Internal Server Error";
        case 502: return "Bad Gateway";
        case 503: return "Service Unavailable";
        default: return "Unknown";
    }
}

HttpResponse json_response(int status_code, const JsonValue& value) {
    HttpResponse resp;
    resp.status_code = status_code;
    resp.reason = reason_phrase(status_code);
    resp.body = to_json_string(value);
    return resp;
}

HttpResponse error_response(int status_code, const std::string& message) {
    return json_response(status_code, JsonValue::Object{{"error", JsonValue(message)}});
}

std::int64_t now_utc_sec() {
    const auto since_epoch = std::chrono::system_clock::now().time_since_epoch();
    return std::chrono::duration_cast<std::chrono::seconds>(since_epoch).count();
}

JsonValue to_json(const Card& card) {
    return JsonValue::Object{
        {"id", card.id},
        {"front", card.front},
        {"back", card.back},
        {"example", card.example},
        {"source", card.source},
        {"repetitions", card.repetitions},
        {"interval_days", card.interval_days},
        {"ease_factor", card.ease_factor},
        {"next_review_utc_sec", card.next_review_utc_sec},
    };
}

JsonValue to_json(const ReadingPassage& passage) {
    return JsonValue::Object{
        {"id", passage.id},
        {"title", passage.title},
        {"level", passage.level},
        {"body", passage.body},
        {"created_at_utc_sec", passage.created_at_utc_sec},
    };
}

template <typename T>
JsonValue to_json_array(const std::vector<T>& items) {
    JsonValue::Array array;
    array.reserve(items.size());
    for (const auto& item : items) {
        array.push_back(to_json(item));
    }
    return array;
}

// Returns the raw value of the first "name=value" pair in query.
std::optional<std::string_view> query_param(std::string_view query, std::string_view name) {
    while (!query.empty()) {
        const auto ampersand = query.find('&');
        const auto pair = query.substr(0, ampersand);
        const auto equals = pair.find('=');
        if (equals != std::string_view::npos && pair.substr(0, equals) == name) {
            return pair.substr(equals + 1);
        }
        query = (ampersand == std::string_view::npos) ? std::string_view{}
                                                      : query.substr(ampersand + 1);
    }
    return std::nullopt;
}

// Reads "limit" from query and clamps it to [1, max]. A non-numeric value is a 400 error.
int parse_limit(std::string_view query, int default_limit, int max_limit) {
    const auto raw = query_param(query, "limit");
    if (!raw) {
        return default_limit;
    }
    const auto value = parse_number<int>(*raw);
    if (!value) {
        throw ApiError(400, "limit must be an integer");
    }
    return std::clamp(*value, 1, max_limit);
}

// Reads "offset" from query, 0 when it is missing. A non-numeric or negative value is a 400 error.
int parse_offset(std::string_view query) {
    const auto raw = query_param(query, "offset");
    if (!raw) {
        return 0;
    }
    const auto value = parse_number<int>(*raw);
    if (!value || *value < 0) {
        throw ApiError(400, "offset must be a non-negative integer");
    }
    return *value;
}

// Returns true if the media type is application/json, ignoring case and parameters.
// Browsers send this type across origins only after a CORS preflight, which this server never
// approves, so requiring it stops other websites from posting to the API.
bool has_json_content_type(const HttpRequest& req) {
    const auto it = req.headers.find("content-type");
    if (it == req.headers.end()) {
        return false;
    }
    const std::string_view value = it->second;
    return to_lower_ascii(trim_ows(value.substr(0, value.find(';')))) == "application/json";
}

JsonValue parse_object_body(const HttpRequest& req) {
    auto json = parse_json(req.body);
    if (!json || !json->is_object()) {
        throw ApiError(400, "request body must be a JSON object");
    }
    return std::move(*json);
}

// Returns the field, or nullptr when it is missing or null. value must be a JSON object.
const JsonValue* find_field(const JsonValue& value, std::string_view key) {
    const auto* object = value.as_object();
    if (!object) {
        return nullptr;
    }
    const auto it = object->find(key);
    return (it == object->end() || it->second.is_null()) ? nullptr : &it->second;
}

std::string optional_string(const JsonValue& json, std::string_view key) {
    const auto* field = find_field(json, key);
    if (!field) {
        return {};
    }
    auto text = field->as_string();
    if (!text) {
        throw ApiError(400, std::string(key) + " must be a string");
    }
    return std::move(*text);
}

std::string required_string(const JsonValue& json, std::string_view key) {
    auto text = optional_string(json, key);
    if (text.find_first_not_of(" \t\r\n") == std::string::npos) {
        throw ApiError(400, std::string(key) + " is required and must not be blank");
    }
    return text;
}

std::int64_t required_int(const JsonValue& json, std::string_view key) {
    const auto value = json.get_int(key);
    if (!value) {
        throw ApiError(400, std::string(key) + " is required and must be an integer");
    }
    return *value;
}

// Returns the array stored under key, which must have between 1 and max_items elements.
// The reference points into json, so json must outlive it.
const JsonValue::Array& required_array(
    const JsonValue& json,
    std::string_view key,
    std::size_t max_items
) {
    const auto* field = find_field(json, key);
    const auto* items = field ? field->as_array() : nullptr;
    if (!items || items->empty() || items->size() > max_items) {
        throw ApiError(400, std::string(key) + " must be an array of 1 to " +
                                std::to_string(max_items) + " elements");
    }
    return *items;
}

void check_max_bytes(std::string_view text, std::string_view key, std::size_t max_bytes) {
    if (text.size() > max_bytes) {
        throw ApiError(400, std::string(key) + " must not be longer than " +
                                std::to_string(max_bytes) + " bytes");
    }
}

JsonValue to_json_strings(const std::vector<std::string>& texts) {
    return JsonValue::Array(texts.begin(), texts.end());
}

HttpResponse get_cards(const HttpRequest& req, Database& db) {
    const bool only_due = query_param(req.query, "due") == "1";
    const int limit = parse_limit(req.query, 50, 200);
    return json_response(200, to_json_array(db.list_cards(only_due, now_utc_sec(), limit)));
}

// GET /api/words?offset=0&limit=25 -> 200 {"total":120,"cards":[...]}, one page of all cards in
// the order of Database::list_cards_page(); each card looks like in GET /api/cards.
// limit is 25 by default and clamped to 1..100 like in parse_limit(); offset is 0 by default.
// An offset past the end gives an empty list. A non-numeric limit or offset, or a negative
// offset, is a 400 error.
HttpResponse get_words(const HttpRequest& req, Database& db) {
    const int offset = parse_offset(req.query);
    const int limit = parse_limit(req.query, 25, 100);
    const auto page = db.list_cards_page(offset, limit);
    return json_response(200, JsonValue::Object{
        {"total", page.total},
        {"cards", to_json_array(page.cards)},
    });
}

// POST /api/words/check {"words":[...]} -> 200 {"english":[...]}: the words that
// EnglishWords::contains() accepts, with the spelling, order and repetitions of the request.
// words must hold 1 to 500 non-empty strings of at most 120 bytes each, otherwise 400.
HttpResponse post_words_check(const HttpRequest& req, EnglishWords& english_words) {
    const auto json = parse_object_body(req);
    std::vector<std::string> words;
    for (const auto& item : required_array(json, "words", kMaxCheckedWords)) {
        auto word = item.as_string();
        if (!word || word->empty()) {
            throw ApiError(400, "words must contain only non-empty strings");
        }
        check_max_bytes(*word, "word", kMaxFrontBytes);
        words.push_back(std::move(*word));
    }

    std::erase_if(words, [&english_words](const std::string& word) {
        return !english_words.contains(word);
    });
    return json_response(200, JsonValue::Object{{"english", to_json_strings(words)}});
}

HttpResponse post_card(const HttpRequest& req, Database& db) {
    const auto json = parse_object_body(req);
    const auto front = required_string(json, "front");
    const auto back = required_string(json, "back");
    const auto example = optional_string(json, "example");
    const auto source = optional_string(json, "source");

    const auto id = db.add_card(front, back, example, source, now_utc_sec());
    const auto card = db.get_card(id);
    if (!card) {
        throw std::runtime_error("created card could not be read back");
    }
    return json_response(201, to_json(*card));
}

HttpResponse post_cards_lookup(const HttpRequest& req, Database& db) {
    const auto json = parse_object_body(req);
    std::vector<std::string> fronts;
    for (const auto& item : required_array(json, "fronts", kMaxLookupFronts)) {
        auto front = item.as_string();
        if (!front) {
            throw ApiError(400, "fronts must contain only strings");
        }
        fronts.push_back(std::move(*front));
    }
    return json_response(200, JsonValue::Object{
        {"known", to_json_strings(db.find_known_fronts(fronts))},
    });
}

// Reads one element of the "cards" array. A card without its own source gets default_source.
NewCard parse_new_card(const JsonValue& json, const std::string& default_source) {
    NewCard card;
    card.front = required_string(json, "front");
    card.back = required_string(json, "back");
    card.example = optional_string(json, "example");
    card.source = optional_string(json, "source");
    check_max_bytes(card.front, "front", kMaxFrontBytes);
    check_max_bytes(card.back, "back", kMaxBackBytes);
    check_max_bytes(card.example, "example", kMaxExampleBytes);
    if (card.source.empty()) {
        card.source = default_source;
    }
    return card;
}

HttpResponse post_cards_bulk(const HttpRequest& req, Database& db) {
    const auto json = parse_object_body(req);
    const auto default_source = optional_string(json, "source");
    // All cards are validated before the first one is saved.
    std::vector<NewCard> cards;
    for (const auto& item : required_array(json, "cards", kMaxBulkCards)) {
        cards.push_back(parse_new_card(item, default_source));
    }

    const auto result = db.add_cards(cards, now_utc_sec());
    return json_response(200, JsonValue::Object{
        {"created", result.created},
        {"skipped", to_json_strings(result.skipped_fronts)},
    });
}

HttpResponse post_card_review(const HttpRequest& req, Database& db) {
    const auto json = parse_object_body(req);
    const auto card_id = required_int(json, "cardId");
    const auto quality = required_int(json, "quality");
    // Checked before the cast so a huge value cannot be truncated into the valid range.
    if (quality < 0 || quality > 5) {
        throw ApiError(400, "quality must be between 0 and 5");
    }

    const auto card = db.review_card(card_id, static_cast<int>(quality), now_utc_sec());
    if (!card) {
        throw ApiError(404, "card not found");
    }
    return json_response(200, to_json(*card));
}

HttpResponse post_card_delete(const HttpRequest& req, Database& db) {
    const auto json = parse_object_body(req);
    if (!db.delete_card(required_int(json, "cardId"))) {
        throw ApiError(404, "card not found");
    }
    return json_response(200, JsonValue::Object{{"deleted", true}});
}

HttpResponse get_readings(const HttpRequest& req, Database& db) {
    return json_response(200, to_json_array(db.list_readings(parse_limit(req.query, 20, 50))));
}

HttpResponse post_reading(const HttpRequest& req, Database& db) {
    const auto json = parse_object_body(req);
    ReadingPassage passage;
    passage.title = required_string(json, "title");
    passage.level = optional_string(json, "level");
    passage.body = required_string(json, "body");
    passage.created_at_utc_sec = now_utc_sec();
    passage.id =
        db.add_reading(passage.title, passage.level, passage.body, passage.created_at_utc_sec);
    return json_response(201, to_json(passage));
}

// Sends one request to the model while holding the gate and returns a response with non-blank
// content. Throws ApiError 503 when the model is busy and 502 when the model call fails.
LlmResponse ask_llm(
    ILlmClient& llm,
    std::counting_semaphore<1>& gate,
    const std::vector<ChatMessage>& messages,
    const LlmOptions& options
) {
    const SemaphoreTryGuard guard(gate, kLlmGateWait);
    if (!guard) {
        throw ApiError(503, "the language model is busy, try again in a moment");
    }

    LlmResponse response;
    try {
        response = llm.chat(messages, options);
    } catch (const std::exception& ex) {
        std::cerr << "LLM request failed: " << ex.what() << '\n';
        throw ApiError(502, "the language model request failed");
    }
    if (response.content.find_first_not_of(" \t\r\n") == std::string::npos) {
        throw ApiError(502, "the language model returned an empty response");
    }
    return response;
}

std::vector<ChatMessage> parse_history(const JsonValue& json) {
    std::vector<ChatMessage> history;
    const auto* field = find_field(json, "history");
    if (!field) {
        return history;
    }
    const auto* items = field->as_array();
    if (!items) {
        throw ApiError(400, "history must be an array");
    }
    history.reserve(items->size());
    for (const auto& item : *items) {
        auto role = item.get_string("role");
        auto content = item.get_string("content");
        if (!role || !content) {
            throw ApiError(400, "history items must have string fields role and content");
        }
        history.push_back({std::move(*role), std::move(*content)});
    }
    return history;
}

HttpResponse post_tutor_chat(
    const HttpRequest& req,
    ILlmClient& llm,
    std::counting_semaphore<1>& gate,
    std::size_t context_window
) {
    const auto json = parse_object_body(req);
    const auto message = required_string(json, "message");
    const auto history = parse_history(json);

    // Built before taking the gate, so an invalid request never waits for the model.
    const LlmOptions options;
    const auto prompt = build_tutor_prompt(
        history, message, context_window, static_cast<std::size_t>(options.max_tokens));

    const auto response = ask_llm(llm, gate, prompt, options);
    const auto reply = parse_tutor_output(response.content);
    // A reply stopped by the token limit is half a JSON object, not something to show as text.
    if (!reply.parsed_structured && response.finish_reason == "length") {
        throw ApiError(502, "the reply was cut off, try a shorter message");
    }
    return json_response(200, JsonValue::Object{
        {"reply_en", reply.reply_en},
        {"correction_pl", reply.correction_pl},
        {"corrected_sentence", reply.corrected_sentence},
        {"parsed_structured", reply.parsed_structured},
    });
}

// A random topic keeps questions varied despite the low sampling temperature.
std::vector<ChatMessage> build_quiz_prompt() {
    static constexpr std::array<std::string_view, 10> kTopics{
        "present simple vs present continuous",
        "past simple vs present perfect",
        "first and second conditional",
        "articles (a, an, the, no article)",
        "prepositions of time and place",
        "modal verbs",
        "passive voice",
        "reported speech",
        "comparatives and superlatives",
        "gerund vs infinitive",
    };
    std::random_device random;
    const auto topic = kTopics[random() % kTopics.size()];

    return {
        {"system",
         "You write English grammar quizzes for a Polish learner. Reply with one JSON object "
         "only, without Markdown, using exactly these keys: \"prompt\" (an English sentence with "
         "a gap or a question), \"options\" (an array of 4 different strings), \"correct_index\" "
         "(an integer from 0 to 3), \"explanation_pl\" (a short explanation in Polish)."},
        {"user", "Write one multiple-choice question at level B1. Topic: " + std::string(topic) + "."},
    };
}

// Validates the question generated by the model. Throws ApiError 502 if it is unusable.
GrammarQuestion parse_quiz_output(std::string_view raw_output) {
    const ApiError invalid(502, "the language model returned an invalid question");
    const auto json = extract_first_json_object(raw_output);
    if (!json) {
        throw invalid;
    }
    const auto prompt = json->get_string("prompt");
    const auto correct_index = json->get_int("correct_index");
    const auto* options_field = find_field(*json, "options");
    const auto* options = options_field ? options_field->as_array() : nullptr;
    if (!prompt || prompt->empty() || !correct_index || !options || options->size() < 2) {
        throw invalid;
    }
    if (*correct_index < 0 || *correct_index >= static_cast<std::int64_t>(options->size())) {
        throw invalid;
    }

    GrammarQuestion question;
    question.prompt = *prompt;
    question.correct_index = static_cast<int>(*correct_index);
    question.explanation_pl = json->get_string("explanation_pl").value_or("");
    for (const auto& option : *options) {
        auto text = option.as_string();
        if (!text || text->empty()) {
            throw invalid;
        }
        question.options.push_back(std::move(*text));
    }
    return question;
}

HttpResponse post_grammar_quiz(ILlmClient& llm, std::counting_semaphore<1>& gate) {
    const auto response = ask_llm(llm, gate, build_quiz_prompt(), LlmOptions{});
    const auto question = parse_quiz_output(response.content);
    return json_response(200, JsonValue::Object{
        {"prompt", question.prompt},
        {"options", JsonValue::Array(question.options.begin(), question.options.end())},
        {"correct_index", question.correct_index},
        {"explanation_pl", question.explanation_pl},
    });
}

HttpResponse post_vocab_translate(
    const HttpRequest& req,
    ILlmClient& llm,
    std::counting_semaphore<1>& gate,
    std::size_t context_window
) {
    const auto json = parse_object_body(req);
    std::vector<TranslationItem> items;
    for (const auto& item : required_array(json, "items", kMaxTranslationItems)) {
        items.push_back({required_string(item, "word"), optional_string(item, "context")});
    }

    // Built before taking the gate, so an invalid request never waits for the model.
    // This also rejects words that are too long.
    const LlmOptions options{.max_tokens = 768};
    const auto prompt = build_translation_prompt(
        items, context_window, static_cast<std::size_t>(options.max_tokens));

    const auto response = ask_llm(llm, gate, prompt, options);
    const auto backs = parse_translation_output(response.content, items.size());
    JsonValue::Array translations;
    for (std::size_t i = 0; i < items.size(); ++i) {
        if (backs[i]) {
            translations.push_back(JsonValue::Object{{"word", items[i].word}, {"back", *backs[i]}});
        }
    }
    if (translations.empty()) {
        throw ApiError(502, "the language model returned no usable translations");
    }
    return json_response(200, JsonValue::Object{{"translations", std::move(translations)}});
}

HttpResponse post_vocab_generate(
    const HttpRequest& req,
    Database& db,
    ILlmClient& llm,
    std::counting_semaphore<1>& gate,
    std::size_t context_window
) {
    const auto json = parse_object_body(req);
    const auto level = required_string(json, "level");
    const auto count = required_int(json, "count");
    if (count < 1 || count > static_cast<std::int64_t>(kGeneratedWordsPerCall)) {
        throw ApiError(400, "count must be between 1 and " +
                                std::to_string(kGeneratedWordsPerCall));
    }

    const auto raw_topic = optional_string(json, "topic");
    check_max_bytes(raw_topic, "topic", kMaxTopicBytes);
    // has_control_bytes() lets a tab through, as HTTP headers may contain it.
    if (has_control_bytes(raw_topic) || raw_topic.find('\t') != std::string::npos) {
        throw ApiError(400, "topic must not contain control characters");
    }
    std::string topic(trim_ows(raw_topic));
    if (topic.empty()) {
        topic = pick_random_topic();
    }

    std::vector<std::string> rejected;
    if (const auto* field = find_field(json, "avoid")) {
        // Not required_array(), because an empty list is allowed here.
        constexpr std::size_t kMaxRejectedWords = 50;
        const auto* items = field->as_array();
        if (!items || items->size() > kMaxRejectedWords) {
            throw ApiError(400, "avoid must be an array of at most " +
                                    std::to_string(kMaxRejectedWords) + " strings");
        }
        for (const auto& item : *items) {
            auto word = item.as_string();
            if (!word || word->empty()) {
                throw ApiError(400, "avoid must contain only non-empty strings");
            }
            check_max_bytes(*word, "avoided word", kMaxGeneratedWordBytes);
            rejected.push_back(std::move(*word));
        }
    }

    // The database is locked only inside each call, never while the model is working.
    const auto stored = db.list_cards(false, now_utc_sec(), 5000);
    const auto avoid = build_avoid_list(rejected, stored);
    // A higher temperature than usual, so that repeated requests give different words.
    const LlmOptions options{.max_tokens = kGenerationMaxTokens, .temperature = 0.8};
    const auto prompt = build_generation_prompt(
        level, topic, avoid, context_window, static_cast<std::size_t>(options.max_tokens));

    const auto response = ask_llm(llm, gate, prompt, options);
    const auto cards = parse_generated_cards(response.content);
    if (cards.empty()) {
        throw ApiError(502, response.finish_reason == "length"
                                ? "the list of words was cut off, try again"
                                : "the language model returned no usable words");
    }

    std::vector<std::string> fronts;
    for (const auto& card : cards) {
        fronts.push_back(card.front);
    }
    auto skipped = db.find_known_fronts(fronts);
    const auto selected = select_new_cards(cards, skipped, static_cast<std::size_t>(count));
    const auto result = db.add_cards(selected, now_utc_sec());

    // Another request may have saved some of these words in the meantime.
    JsonValue::Array created;
    for (const auto& card :
         select_new_cards(selected, result.skipped_fronts, selected.size())) {
        created.push_back(JsonValue::Object{
            {"front", card.front},
            {"back", card.back},
            {"example", card.example},
        });
    }
    skipped.insert(skipped.end(), result.skipped_fronts.begin(), result.skipped_fronts.end());
    return json_response(200, JsonValue::Object{
        {"created", std::move(created)},
        {"skipped", to_json_strings(skipped)},
    });
}

HttpResponse get_static_file(const std::string& static_dir, const std::string& url_path) {
    const auto match = resolve_static_path(static_dir, url_path);
    if (!match) {
        throw ApiError(404, "not found");
    }
    const auto size = fs::file_size(match->file_path);
    if (size > kMaxStaticFileBytes) {
        throw std::runtime_error("static file is too large: " + match->file_path.string());
    }

    HttpResponse resp;
    resp.content_type = match->mime_type;
    resp.body.resize(static_cast<std::size_t>(size));
    std::ifstream file(match->file_path, std::ios::binary);
    if (!file.read(resp.body.data(), static_cast<std::streamsize>(resp.body.size()))) {
        throw std::runtime_error("cannot read static file: " + match->file_path.string());
    }
    return resp;
}

// ---------------------------------------------------------------------------
// Sockets and TLS
// ---------------------------------------------------------------------------

[[noreturn]] void throw_errno(const std::string& action) {
    const int error = errno;
    throw std::runtime_error(action + ": " + std::strerror(error));
}

[[noreturn]] void throw_openssl(const std::string& action) {
    std::array<char, 256> message{};
    ERR_error_string_n(ERR_get_error(), message.data(), message.size());
    ERR_clear_error();
    throw std::runtime_error(action + ": " + message.data());
}

SslCtxPtr make_ssl_ctx(const ServerConfig& config) {
    SslCtxPtr ctx(SSL_CTX_new(TLS_server_method()));
    if (!ctx) {
        throw_openssl("cannot create TLS context");
    }
    if (SSL_CTX_set_min_proto_version(ctx.get(), TLS1_2_VERSION) != 1) {
        throw_openssl("cannot set minimum TLS version");
    }
    if (SSL_CTX_use_certificate_chain_file(ctx.get(), config.cert_path.c_str()) != 1) {
        throw_openssl("cannot load certificate " + config.cert_path);
    }
    if (SSL_CTX_use_PrivateKey_file(ctx.get(), config.key_path.c_str(), SSL_FILETYPE_PEM) != 1) {
        throw_openssl("cannot load private key " + config.key_path);
    }
    if (SSL_CTX_check_private_key(ctx.get()) != 1) {
        throw_openssl("private key does not match the certificate");
    }
    // Lets SSL_write_ex report progress record by record instead of only at the very end.
    SSL_CTX_set_mode(ctx.get(), SSL_MODE_ENABLE_PARTIAL_WRITE);
    return ctx;
}

bool set_nonblocking(int fd) {
    const int flags = ::fcntl(fd, F_GETFL, 0);
    return flags >= 0 && ::fcntl(fd, F_SETFL, flags | O_NONBLOCK) == 0;
}

Fd make_listener(const ServerConfig& config) {
    sockaddr_in address{};
    address.sin_family = AF_INET;
    address.sin_port = htons(config.port);
    if (::inet_pton(AF_INET, config.bind_host.c_str(), &address.sin_addr) != 1) {
        throw std::runtime_error("bind_host is not an IPv4 address: " + config.bind_host);
    }

    Fd listener(::socket(AF_INET, SOCK_STREAM, 0));
    if (!listener) {
        throw_errno("cannot create listening socket");
    }
    const int enabled = 1;
    if (::setsockopt(listener.get(), SOL_SOCKET, SO_REUSEADDR, &enabled, sizeof(enabled)) != 0) {
        throw_errno("cannot set SO_REUSEADDR");
    }
    // Non-blocking, because a client may disconnect between poll() and accept().
    if (!set_nonblocking(listener.get())) {
        throw_errno("cannot make listening socket non-blocking");
    }
    if (::bind(listener.get(), reinterpret_cast<const sockaddr*>(&address), sizeof(address)) != 0) {
        throw_errno("cannot bind " + config.bind_host + ":" + std::to_string(config.port));
    }
    if (::listen(listener.get(), SOMAXCONN) != 0) {
        throw_errno("cannot listen");
    }
    return listener;
}

bool configure_client_socket(int fd, int timeout_sec) {
#ifdef SO_NOSIGPIPE
    const int enabled = 1;
    if (::setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &enabled, sizeof(enabled)) != 0) {
        return false;
    }
#endif
    // Backstop only: the socket is non-blocking and run_tls_io() enforces the real limits.
    timeval timeout{};
    timeout.tv_sec = timeout_sec;
    return ::setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, sizeof(timeout)) == 0 &&
           ::setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &timeout, sizeof(timeout)) == 0 &&
           set_nonblocking(fd);
}

// Everything one connection needs to bound its socket operations.
struct TlsIo {
    SSL* ssl;
    int fd;
    const std::atomic<bool>& stop_requested;
    std::chrono::seconds idle_timeout;
    Clock::time_point deadline;
};

// Waits until fd reports one of events. Returns false on timeout, error, or server shutdown.
// Waiting in short slices lets a worker notice stop() without a wake-up pipe.
bool wait_for_socket(
    int fd,
    short events,
    Clock::time_point limit,
    const std::atomic<bool>& stop_requested
) {
    while (!stop_requested.load()) {
        const auto left = std::chrono::ceil<std::chrono::milliseconds>(limit - Clock::now());
        if (left.count() <= 0) {
            return false;
        }
        pollfd entry{fd, events, 0};
        const int ready = ::poll(&entry, 1, static_cast<int>(std::min(left, kPollSlice).count()));
        if (ready > 0) {
            return true;
        }
        if (ready < 0 && errno != EINTR) {
            return false;
        }
    }
    return false;
}

// Repeats a non-blocking OpenSSL operation (returning 1 on success) until it finishes.
// Returns false when the peer closed the connection, a limit expired, or TLS failed.
template <typename Operation>
bool run_tls_io(const TlsIo& io, Operation operation) {
    while (Clock::now() < io.deadline) {
        // SSL_get_error() inspects the thread's error queue, so stale entries must go first.
        ERR_clear_error();
        const int result = operation();
        if (result == 1) {
            return true;
        }
        short events = 0;
        switch (SSL_get_error(io.ssl, result)) {
            case SSL_ERROR_WANT_READ: events = POLLIN; break;
            case SSL_ERROR_WANT_WRITE: events = POLLOUT; break;
            default: return false;
        }
        const auto limit = std::min(io.deadline, Clock::now() + io.idle_timeout);
        if (!wait_for_socket(io.fd, events, limit, io.stop_requested)) {
            return false;
        }
    }
    return false;
}

// Reads until a full request arrives or parsing fails. Returns std::nullopt if the
// connection ended first.
std::optional<HttpParseResult> read_request(const TlsIo& io, const ServerConfig& config) {
    std::string buffer;
    std::array<char, 16384> chunk{};
    while (true) {
        std::size_t received = 0;
        const bool ok = run_tls_io(io, [&] {
            return SSL_read_ex(io.ssl, chunk.data(), chunk.size(), &received);
        });
        if (!ok) {
            return std::nullopt;
        }
        buffer.append(chunk.data(), received);
        auto parsed = parse_http_request(buffer, config.max_header_bytes, config.max_body_bytes);
        if (parsed.status != HttpParseStatus::Incomplete) {
            return parsed;
        }
    }
}

bool write_all(const TlsIo& io, std::string_view data) {
    while (!data.empty()) {
        std::size_t written = 0;
        const bool ok = run_tls_io(io, [&] {
            return SSL_write_ex(io.ssl, data.data(), data.size(), &written);
        });
        if (!ok) {
            return false;
        }
        data.remove_prefix(written);
    }
    return true;
}

// Closing a socket with unread input sends RST, which can destroy a response still in flight.
// After rejecting a request early, discard the rest of the input for a short time first.
void drain_input(const TlsIo& io) {
    ::shutdown(io.fd, SHUT_WR);
    std::array<char, 16384> discard{};
    const auto limit = Clock::now() + kDrainTimeout;
    while (wait_for_socket(io.fd, POLLIN, limit, io.stop_requested)) {
        const auto received = ::recv(io.fd, discard.data(), discard.size(), 0);
        if (received == 0 || (received < 0 && errno != EAGAIN && errno != EINTR)) {
            return;
        }
    }
}

HttpResponse parse_error_response(HttpParseStatus status) {
    switch (status) {
        case HttpParseStatus::HeaderTooLarge: return error_response(431, "request headers are too large");
        case HttpParseStatus::BodyTooLarge: return error_response(413, "request body is too large");
        default: return error_response(400, "malformed HTTP request");
    }
}

// Handles one connection: TLS handshake, one request, one response, close.
void serve_connection(
    TlsServer& server,
    SSL_CTX* ctx,
    const ServerConfig& config,
    const std::atomic<bool>& stop_requested,
    const Fd& client
) {
    const SslPtr ssl(SSL_new(ctx));
    if (!ssl || SSL_set_fd(ssl.get(), client.get()) != 1) {
        throw_openssl("cannot create TLS session");
    }

    const std::chrono::seconds request_timeout(config.request_timeout_sec);
    TlsIo io{
        ssl.get(),
        client.get(),
        stop_requested,
        std::chrono::seconds(config.socket_timeout_sec),
        Clock::now() + request_timeout,
    };

    if (!run_tls_io(io, [&] { return SSL_accept(io.ssl); })) {
        return;
    }
    const auto parsed = read_request(io, config);
    if (!parsed) {
        return;
    }

    const bool complete = parsed->status == HttpParseStatus::Complete;
    const auto response =
        complete ? server.handle_request(parsed->request) : parse_error_response(parsed->status);

    // The model may take longer than the read deadline, so writing gets its own one.
    io.deadline = Clock::now() + request_timeout;
    if (!write_all(io, serialize_http_response(response))) {
        return;
    }
    ERR_clear_error();
    SSL_shutdown(io.ssl);
    if (!complete) {
        drain_input(io);
    }
}

}  // namespace

HttpParseResult parse_http_request(
    std::string_view raw,
    std::size_t max_header_bytes,
    std::size_t max_body_bytes
) {
    constexpr std::string_view kTerminator = "\r\n\r\n";
    constexpr std::string_view kLineEnd = "\r\n";

    const auto header_end = raw.find(kTerminator);
    if (header_end == std::string_view::npos) {
        const bool too_large = raw.size() > max_header_bytes;
        return {too_large ? HttpParseStatus::HeaderTooLarge : HttpParseStatus::Incomplete, {}};
    }
    const std::size_t body_start = header_end + kTerminator.size();
    if (body_start > max_header_bytes) {
        return {HttpParseStatus::HeaderTooLarge, {}};
    }

    HttpRequest req;
    std::string_view head = raw.substr(0, header_end);
    const auto request_line_end = head.find(kLineEnd);
    if (!parse_request_line(head.substr(0, request_line_end), req)) {
        return {HttpParseStatus::Malformed, {}};
    }
    auto line_end = request_line_end;
    while (line_end != std::string_view::npos) {
        head.remove_prefix(line_end + kLineEnd.size());
        line_end = head.find(kLineEnd);
        if (!parse_header_line(head.substr(0, line_end), req.headers)) {
            return {HttpParseStatus::Malformed, {}};
        }
    }

    std::size_t content_length = 0;
    if (const auto it = req.headers.find("content-length"); it != req.headers.end()) {
        const auto value = parse_number<std::size_t>(it->second);
        if (!value) {
            return {HttpParseStatus::Malformed, {}};
        }
        content_length = *value;
    }
    if (content_length > max_body_bytes) {
        return {HttpParseStatus::BodyTooLarge, {}};
    }
    if (raw.size() - body_start < content_length) {
        return {HttpParseStatus::Incomplete, {}};
    }
    req.body = std::string(raw.substr(body_start, content_length));
    return {HttpParseStatus::Complete, std::move(req)};
}

std::string serialize_http_response(const HttpResponse& resp) {
    std::string out = "HTTP/1.1 " + std::to_string(resp.status_code) + " " + resp.reason +
                      "\r\nContent-Type: " + resp.content_type +
                      "\r\nContent-Length: " + std::to_string(resp.body.size()) +
                      "\r\nX-Content-Type-Options: nosniff"
                      "\r\nX-Frame-Options: DENY"
                      "\r\nConnection: close\r\n\r\n";
    out += resp.body;
    return out;
}

std::optional<StaticFileMatch> resolve_static_path(
    const std::filesystem::path& static_root,
    std::string_view url_path
) {
    url_path = url_path.substr(0, url_path.find('?'));
    if (!url_path.starts_with('/') || has_nul_or_backslash(url_path)) {
        return std::nullopt;
    }
    const auto decoded = percent_decode(url_path);
    if (!decoded || has_nul_or_backslash(*decoded)) {
        return std::nullopt;
    }

    auto components = split_path(*decoded);
    if (!components) {
        return std::nullopt;
    }
    if (components->empty()) {
        components->emplace_back("index.html");
    }
    if (components->front() == "api") {
        return std::nullopt;
    }

    std::error_code ec;
    const fs::path root = fs::canonical(static_root, ec);
    if (ec || !fs::is_directory(root, ec)) {
        return std::nullopt;
    }
    fs::path requested = root;
    for (const auto& component : *components) {
        requested /= component;
    }

    const auto target = canonical_inside(root, requested);
    if (!target) {
        return std::nullopt;
    }
    if (fs::status(*target, ec).type() != fs::file_type::not_found) {
        return match_regular_file(root, *target);
    }
    // A dot anywhere in the last component means a missing asset (this also covers "/.env").
    if (components->back().find('.') != std::string::npos) {
        return std::nullopt;
    }
    return match_regular_file(root, root / "index.html");
}

TlsServer::TlsServer(ServerConfig config, Database& db, ILlmClient& llm)
    : config_(std::move(config)), db_(db), llm_(llm) {}

TlsServer::~TlsServer() {
    stop();
}

HttpResponse TlsServer::handle_request(const HttpRequest& req) {
    try {
        const bool is_get = req.method == "GET";
        const bool is_post = req.method == "POST";

        if (req.path != "/api" && !req.path.starts_with("/api/")) {
            if (!is_get) {
                throw ApiError(405, "method not allowed");
            }
            return get_static_file(config_.static_dir, req.path);
        }

        if (is_post && !has_json_content_type(req)) {
            throw ApiError(415, "Content-Type must be application/json");
        }

        if (is_get && req.path == "/api/health") {
            return json_response(200, JsonValue::Object{
                {"ok", true},
                {"llm_available", llm_.is_available()},
            });
        }
        if (is_get && req.path == "/api/cards") {
            return get_cards(req, db_);
        }
        if (is_post && req.path == "/api/cards") {
            return post_card(req, db_);
        }
        if (is_post && req.path == "/api/cards/review") {
            return post_card_review(req, db_);
        }
        if (is_post && req.path == "/api/cards/delete") {
            return post_card_delete(req, db_);
        }
        if (is_post && req.path == "/api/cards/lookup") {
            return post_cards_lookup(req, db_);
        }
        if (is_post && req.path == "/api/cards/bulk") {
            return post_cards_bulk(req, db_);
        }
        if (is_get && req.path == "/api/words") {
            return get_words(req, db_);
        }
        if (is_post && req.path == "/api/words/check") {
            return post_words_check(req, english_words_);
        }
        if (is_post && req.path == "/api/vocab/translate") {
            return post_vocab_translate(req, llm_, llm_gate_, config_.context_window);
        }
        if (is_post && req.path == "/api/vocab/generate") {
            return post_vocab_generate(req, db_, llm_, llm_gate_, config_.context_window);
        }
        if (is_post && req.path == "/api/tutor/chat") {
            return post_tutor_chat(req, llm_, llm_gate_, config_.context_window);
        }
        if (is_post && req.path == "/api/quiz/grammar") {
            return post_grammar_quiz(llm_, llm_gate_);
        }
        if (is_get && req.path == "/api/reading") {
            return get_readings(req, db_);
        }
        if (is_post && req.path == "/api/reading") {
            return post_reading(req, db_);
        }
        throw ApiError(404, "not found");
    } catch (const ApiError& ex) {
        return error_response(ex.status_code(), ex.what());
    } catch (const std::invalid_argument& ex) {
        // Input rejected by Database or study_service.
        return error_response(400, ex.what());
    } catch (const std::exception& ex) {
        // Details may contain local paths or SQL, so they go to the log only.
        std::cerr << "Request failed: " << ex.what() << '\n';
        return error_response(500, "internal server error");
    }
}

void TlsServer::start() {
    if (running_.exchange(true)) {
        throw std::logic_error("TlsServer::start: server is already running");
    }

    // Stops and joins the workers on every exit path, including exceptions.
    struct ShutdownGuard {
        TlsServer& server;
        ~ShutdownGuard() {
            server.stop();
            server.workers_.clear();
            server.conn_queue_.clear();
        }
    };
    const ShutdownGuard shutdown_guard{*this};

    ssl_ctx_ = make_ssl_ctx(config_);
    const Fd listener = make_listener(config_);

    const auto worker_loop = [this] {
        while (true) {
            Fd client;
            {
                std::unique_lock lock(queue_mutex_);
                queue_cv_.wait(lock, [this] {
                    return stop_requested_.load() || !conn_queue_.empty();
                });
                if (stop_requested_.load()) {
                    return;
                }
                client = std::move(conn_queue_.front());
                conn_queue_.pop_front();
            }
            // An exception leaving a thread would terminate the whole process.
            try {
                serve_connection(*this, ssl_ctx_.get(), config_, stop_requested_, client);
            } catch (const std::exception& ex) {
                std::cerr << "Connection failed: " << ex.what() << '\n';
            }
        }
    };
    const std::size_t worker_count = std::max<std::size_t>(config_.worker_threads, 1);
    workers_.reserve(worker_count);
    for (std::size_t i = 0; i < worker_count; ++i) {
        workers_.emplace_back(worker_loop);
    }

    std::cout << "Listening on https://" << config_.bind_host << ':' << config_.port << std::endl;

    while (!stop_requested_.load()) {
        pollfd entry{listener.get(), POLLIN, 0};
        const int ready = ::poll(&entry, 1, static_cast<int>(kPollSlice.count()));
        if (ready < 0 && errno != EINTR) {
            throw_errno("cannot poll listening socket");
        }
        if (ready <= 0) {
            continue;
        }

        Fd client(::accept(listener.get(), nullptr, nullptr));
        if (!client) {
            if (errno != EINTR && errno != EAGAIN && errno != ECONNABORTED) {
                // For example EMFILE: wait for a free descriptor instead of spinning.
                std::cerr << "accept failed: " << std::strerror(errno) << '\n';
                std::this_thread::sleep_for(kPollSlice);
            }
            continue;
        }
        if (!configure_client_socket(client.get(), config_.socket_timeout_sec)) {
            continue;
        }

        {
            const std::lock_guard lock(queue_mutex_);
            if (conn_queue_.size() >= kMaxQueuedConnections) {
                continue;  // The Fd destructor closes the rejected connection.
            }
            conn_queue_.push_back(std::move(client));
        }
        queue_cv_.notify_one();
    }
}

void TlsServer::stop() {
    {
        // Without the lock, a worker between its predicate check and going to sleep
        // would miss the notification and never wake up.
        const std::lock_guard lock(queue_mutex_);
        stop_requested_.store(true);
        running_.store(false);
    }
    queue_cv_.notify_all();
}

}  // namespace engstud
