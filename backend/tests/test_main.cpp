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

    // Vocabulary import:
    total_failures += run_test_vocab_service();
    total_failures += run_test_cards_bulk();
    total_failures += run_test_vocab_api();

    // Vocabulary generator:
    total_failures += run_test_vocab_generator();

    // Deleting cards:
    total_failures += run_test_card_delete();

    // Word list pages and the English word check (skeleton only): enabled with the
    // implementation commit.
    (void)&run_test_words;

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
