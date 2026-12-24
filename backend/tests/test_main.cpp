#include "tests.h"

#include <exception>
#include <iostream>

int main(int argc, char* argv[]) {
    const char* db_path = (argc > 1) ? argv[1] : ":memory:";
    (void)db_path;

    int total_failures = 0;

    // All 5 backend unit test suites enabled in Commit 2 (implementation).
    total_failures += run_test_json_util();
    total_failures += run_test_study_service();
    total_failures += run_test_db(db_path);
    total_failures += run_test_gemma_client();
    total_failures += run_test_static_path();

    // Vocabulary import (disabled in Commit 1; will be enabled in Commit 2):
    // total_failures += run_test_vocab_service();
    // total_failures += run_test_cards_bulk();
    // total_failures += run_test_vocab_api();
    (void)&run_test_vocab_service;
    (void)&run_test_cards_bulk;
    (void)&run_test_vocab_api;

    // Vocabulary generator (disabled in Commit 1; will be enabled in Commit 2):
    // total_failures += run_test_vocab_generator();
    (void)&run_test_vocab_generator;

    // Reports failed checks by throwing instead of returning a count.
    try {
        test_api_content_type();
    } catch (const std::exception& ex) {
        std::cerr << "FAIL: " << ex.what() << '\n';
        ++total_failures;
    }

    try {
        test_tutor_truncated_reply();
    } catch (const std::exception& ex) {
        std::cerr << "FAIL: " << ex.what() << '\n';
        ++total_failures;
    }

    if (total_failures == 0) {
        std::cout << "ALL TESTS OK (failures: 0)\n";
        return 0;
    }

    std::cerr << "TESTS FAILED (failures: " << total_failures << ")\n";
    return 1;
}
