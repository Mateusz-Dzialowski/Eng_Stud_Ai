cmake_minimum_required(VERSION 3.25)
project(engstud_https LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

# Prevent CMake from picking up libraries from Miniconda instead of macOS SDK / Homebrew.
list(APPEND CMAKE_IGNORE_PREFIX_PATH "/opt/homebrew/Caskroom/miniconda/base")

find_package(PkgConfig REQUIRED)
pkg_check_modules(OPENSSL REQUIRED IMPORTED_TARGET openssl)
pkg_check_modules(JSONC REQUIRED IMPORTED_TARGET json-c)

find_package(SQLite3 REQUIRED)
find_package(CURL REQUIRED)
find_package(Threads REQUIRED)

add_library(engstud_core STATIC
    backend/src/json_util.cpp
    backend/src/study_service.cpp
    backend/src/vocab_service.cpp
    backend/src/vocab_generator.cpp
    backend/src/db.cpp
    backend/src/english_words.cpp
    backend/src/gemma_client.cpp
    backend/src/tls_server.cpp
)

target_include_directories(engstud_core PUBLIC
    ${CMAKE_CURRENT_SOURCE_DIR}/backend/include
)

target_compile_options(engstud_core PUBLIC
    -Wall
    -Wextra
    -Wpedantic
)

if(TARGET SQLite3::SQLite3)
    set(ENGSTUD_SQLITE_TARGET SQLite3::SQLite3)
else()
    set(ENGSTUD_SQLITE_TARGET SQLite::SQLite3)
endif()

target_link_libraries(engstud_core PUBLIC
    PkgConfig::OPENSSL
    PkgConfig::JSONC
    ${ENGSTUD_SQLITE_TARGET}
    CURL::libcurl
    Threads::Threads
)

add_executable(engstud_server
    backend/src/main.cpp
)
target_link_libraries(engstud_server PRIVATE engstud_core)

add_executable(engstud_tests
    backend/tests/test_main.cpp
    backend/tests/test_json_util.cpp
    backend/tests/test_study_service.cpp
    backend/tests/test_vocab_service.cpp
    backend/tests/test_vocab_generator.cpp
    backend/tests/test_db.cpp
    backend/tests/test_cards_bulk.cpp
    backend/tests/test_card_delete.cpp
    backend/tests/test_gemma_client.cpp
    backend/tests/test_static_path.cpp
    backend/tests/test_vocab_api.cpp
    backend/tests/test_words.cpp
)
target_include_directories(engstud_tests PRIVATE
    ${CMAKE_CURRENT_SOURCE_DIR}/backend/tests
)
target_link_libraries(engstud_tests PRIVATE engstud_core)
