#pragma once

#include <cstddef>
#include <cstdint>
#include <cstdlib>
#include <string>

namespace engstud {

// Resolves the Docker Desktop Unix socket path from ENGSTUD_DOCKER_SOCK or $HOME
// so no username is hard-coded in the repository.
inline std::string default_docker_socket_path() {
    if (const char* override_path = std::getenv("ENGSTUD_DOCKER_SOCK");
        override_path != nullptr && override_path[0] != '\0') {
        return override_path;
    }
    if (const char* home = std::getenv("HOME"); home != nullptr && home[0] != '\0') {
        return std::string(home) + "/.docker/run/docker.sock";
    }
    return "/var/run/docker.sock";
}

// Runtime configuration for the EngStud_https server and local LLM client.
// Paths and endpoints live here rather than being hard-coded so Docker updates
// (for example, changes to the experimental /exp/... prefix) stay easy to adjust.
struct ServerConfig {
    std::string bind_host = "0.0.0.0";
    std::uint16_t port = 8443;
    std::string cert_path = "certs/server.crt";
    std::string key_path = "certs/server.key";
    std::string static_dir = "frontend/dist";
    std::string db_path = "data/engstud.db";
    // One English word per line; see EnglishWords. A missing file turns the word check off.
    std::string dictionary_path = "/usr/share/dict/words";
    std::string docker_socket_path = default_docker_socket_path();
    std::string llm_endpoint = "http://localhost/exp/vDD4.40/engines/v1/chat/completions";
    std::string llm_model = "docker.io/ai/gemma4:4B";
    std::size_t worker_threads = 4;
    int socket_timeout_sec = 15;
    int request_timeout_sec = 30;
    std::size_t max_header_bytes = 16384;
    std::size_t max_body_bytes = 65536;
    std::size_t context_window = 4096;
};

}  // namespace engstud
