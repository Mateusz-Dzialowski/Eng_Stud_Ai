#include "engstud/config.h"
#include "engstud/db.h"
#include "engstud/gemma_client.h"
#include "engstud/tls_server.h"

#include <curl/curl.h>

#include <atomic>
#include <charconv>
#include <chrono>
#include <csignal>
#include <cstdint>
#include <filesystem>
#include <iostream>
#include <map>
#include <stdexcept>
#include <string>
#include <string_view>
#include <system_error>
#include <thread>

namespace {

// The only state touched by the signal handler. It must be lock-free, because a handler
// can interrupt a thread at any point, including while that thread holds a lock.
std::atomic<std::sig_atomic_t> g_shutdown_signal{0};
static_assert(std::atomic<std::sig_atomic_t>::is_always_lock_free);

extern "C" void handle_shutdown_signal(int) {
    g_shutdown_signal.store(1);
}

// Initializes libcurl once for the whole process and cleans it up on scope exit.
class CurlGlobal {
public:
    CurlGlobal() {
        if (curl_global_init(CURL_GLOBAL_DEFAULT) != CURLE_OK) {
            throw std::runtime_error("cannot initialize libcurl");
        }
    }
    ~CurlGlobal() { curl_global_cleanup(); }

    CurlGlobal(const CurlGlobal&) = delete;
    CurlGlobal& operator=(const CurlGlobal&) = delete;
};

constexpr std::string_view kUsage =
    "Usage: engstud_server [--option value]...\n"
    "  --host <ipv4>          address to bind\n"
    "  --port <1-65535>       HTTPS port\n"
    "  --cert <file>          TLS certificate chain (PEM)\n"
    "  --key <file>           TLS private key (PEM)\n"
    "  --static-dir <dir>     frontend build directory\n"
    "  --db <file>            SQLite database file\n"
    "  --llm-endpoint <url>   chat completions URL\n"
    "  --llm-model <name>     model name\n"
    "  --help                 show this text\n";

std::uint16_t parse_port(std::string_view text) {
    std::uint16_t port = 0;
    const char* const end = text.data() + text.size();
    const auto [ptr, ec] = std::from_chars(text.data(), end, port);
    if (ec != std::errc{} || ptr != end || port == 0) {
        throw std::invalid_argument("--port must be a number from 1 to 65535");
    }
    return port;
}

// Applies "--option value" pairs on top of the defaults from ServerConfig.
// Throws std::invalid_argument for unknown options and missing values.
engstud::ServerConfig parse_arguments(int argc, char* argv[]) {
    engstud::ServerConfig config;
    const std::map<std::string_view, std::string*> text_options{
        {"--host", &config.bind_host},
        {"--cert", &config.cert_path},
        {"--key", &config.key_path},
        {"--static-dir", &config.static_dir},
        {"--db", &config.db_path},
        {"--llm-endpoint", &config.llm_endpoint},
        {"--llm-model", &config.llm_model},
    };

    for (int i = 1; i < argc; i += 2) {
        const std::string_view option = argv[i];
        const auto it = text_options.find(option);
        if (it == text_options.end() && option != "--port") {
            throw std::invalid_argument("unknown option: " + std::string(option));
        }
        if (i + 1 >= argc) {
            throw std::invalid_argument("missing value for " + std::string(option));
        }
        const std::string_view value = argv[i + 1];
        if (it != text_options.end()) {
            *it->second = std::string(value);
        } else {
            config.port = parse_port(value);
        }
    }
    return config;
}

void run_server(const engstud::ServerConfig& config) {
    // Must be created before any thread and destroyed after the last libcurl user.
    const CurlGlobal curl_global;

    // SQLite creates the database file but not its directory (data/ is not in git).
    const auto db_dir = std::filesystem::path(config.db_path).parent_path();
    if (!db_dir.empty()) {
        std::filesystem::create_directories(db_dir);
    }

    engstud::Database db(config.db_path);
    engstud::GemmaClient llm(config.docker_socket_path, config.llm_endpoint, config.llm_model);
    engstud::TlsServer server(config, db, llm);

    // Turns the signal flag into a normal stop() call. Declared after server, so its
    // destructor ends and joins the thread before the server is destroyed.
    const std::jthread watcher([&server](std::stop_token stop_token) {
        while (!stop_token.stop_requested()) {
            if (g_shutdown_signal.load() != 0) {
                // A second Ctrl+C ends the process at once if a model request is still running.
                std::signal(SIGINT, SIG_DFL);
                std::signal(SIGTERM, SIG_DFL);
                std::cout << "Shutting down..." << std::endl;
                server.stop();
                return;
            }
            std::this_thread::sleep_for(std::chrono::milliseconds(100));
        }
    });

    server.start();
}

}  // namespace

int main(int argc, char* argv[]) {
    // Ignore SIGPIPE so closed mobile sockets return errors instead of killing the process.
    std::signal(SIGPIPE, SIG_IGN);
    std::signal(SIGINT, handle_shutdown_signal);
    std::signal(SIGTERM, handle_shutdown_signal);

    if (argc == 2 && std::string_view(argv[1]) == "--help") {
        std::cout << kUsage;
        return 0;
    }

    try {
        run_server(parse_arguments(argc, argv));
    } catch (const std::invalid_argument& ex) {
        std::cerr << "Invalid argument: " << ex.what() << '\n' << kUsage;
        return 2;
    } catch (const std::exception& ex) {
        std::cerr << "Server error: " << ex.what() << '\n';
        return 1;
    }
    return 0;
}
