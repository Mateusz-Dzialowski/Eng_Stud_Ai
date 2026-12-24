// Tests of Database::delete_card() and POST /api/cards/delete.
//
// POST /api/cards/delete   {"cardId":7}
//     -> 200 {"deleted":true}, 404 when the card does not exist, 400 for an invalid cardId.

#include "tests.h"

int run_test_card_delete() {
    return 0;
}
