#pragma once

#include <exception>
#include <functional>
#include <iostream>
#include <string_view>

namespace engstud::test {

// Minimal assertion tracker shared by all test files (no external framework needed).
struct TestContext {
    int passed = 0;
    int failed = 0;

    void check(bool condition, std::string_view label) {
        if (condition) {
            ++passed;
        } else {
            ++failed;
            std::cerr << "FAIL: " << label << '\n';
        }
    }

    // Runs fn and records any uncaught exception as a single FAIL instead of aborting.
    void run_case(std::string_view name, const std::function<void()>& fn) {
        try {
            fn();
        } catch (const std::exception& ex) {
            ++failed;
            std::cerr << "FAIL: " << name << " (exception: " << ex.what() << ")\n";
        } catch (...) {
            ++failed;
            std::cerr << "FAIL: " << name << " (unknown exception)\n";
        }
    }

    // Runs fn expecting an exception of type ExceptionType.
    template <typename ExceptionType>
    void expect_throw(std::string_view label, const std::function<void()>& fn) {
        try {
            fn();
            ++failed;
            std::cerr << "FAIL: " << label << " (expected exception, none thrown)\n";
        } catch (const ExceptionType&) {
            ++passed;
        } catch (const std::exception& ex) {
            ++failed;
            std::cerr << "FAIL: " << label << " (unexpected exception: " << ex.what() << ")\n";
        }
    }
};

}  // namespace engstud::test

// Each suite returns the number of failed checks (0 means all checks passed).
int run_test_json_util();
int run_test_study_service();
int run_test_db(const char* db_path);
int run_test_gemma_client();
int run_test_static_path();
int run_test_vocab_service();
int run_test_cards_bulk();
int run_test_vocab_api();
int run_test_vocab_generator();
int run_test_card_delete();
int run_test_words();

// POST routes under /api must reject a Content-Type other than application/json with 415.
// Prints each failed check and throws std::runtime_error when at least one failed.
void test_api_content_type();

// A tutor reply cut off by the token limit must give 502; plain text stays a 200 answer.
// Prints each failed check and throws std::runtime_error when at least one failed.
void test_tutor_truncated_reply();
