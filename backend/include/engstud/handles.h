#pragma once

#include <chrono>
#include <semaphore>
#include <unistd.h>
#include <utility>

namespace engstud {

// Move-only RAII wrapper for a POSIX file descriptor (socket, pipe, etc.).
// Closes the descriptor automatically when destroyed so early returns cannot leak it.
class Fd {
public:
    Fd() noexcept = default;

    explicit Fd(int fd) noexcept : fd_(fd) {}

    ~Fd() {
        reset();
    }

    Fd(const Fd&) = delete;
    Fd& operator=(const Fd&) = delete;

    Fd(Fd&& other) noexcept : fd_(std::exchange(other.fd_, -1)) {}

    Fd& operator=(Fd&& other) noexcept {
        if (this != &other) {
            reset(std::exchange(other.fd_, -1));
        }
        return *this;
    }

    // Returns the underlying descriptor without transferring ownership.
    int get() const noexcept {
        return fd_;
    }

    // Returns true when the wrapper owns a non-negative descriptor.
    bool valid() const noexcept {
        return fd_ >= 0;
    }

    explicit operator bool() const noexcept {
        return valid();
    }

    // Releases ownership and returns the descriptor to the caller.
    int release() noexcept {
        return std::exchange(fd_, -1);
    }

    // Closes any currently owned descriptor and takes ownership of new_fd.
    void reset(int new_fd = -1) noexcept {
        if (fd_ >= 0) {
            ::close(fd_);
        }
        fd_ = new_fd;
    }

private:
    int fd_ = -1;
};

// RAII guard for std::counting_semaphore<1> using a bounded wait.
// Releases the semaphore automatically on scope exit (including when exceptions are thrown),
// preventing a failed LLM request from permanently stalling subsequent requests.
class SemaphoreTryGuard {
public:
    template <typename Rep, typename Period>
    SemaphoreTryGuard(
        std::counting_semaphore<1>& sem,
        std::chrono::duration<Rep, Period> timeout
    ) noexcept
        : sem_(sem), acquired_(sem.try_acquire_for(timeout)) {}

    ~SemaphoreTryGuard() {
        if (acquired_) {
            sem_.release();
        }
    }

    SemaphoreTryGuard(const SemaphoreTryGuard&) = delete;
    SemaphoreTryGuard& operator=(const SemaphoreTryGuard&) = delete;
    SemaphoreTryGuard(SemaphoreTryGuard&&) = delete;
    SemaphoreTryGuard& operator=(SemaphoreTryGuard&&) = delete;

    bool acquired() const noexcept {
        return acquired_;
    }

    explicit operator bool() const noexcept {
        return acquired_;
    }

private:
    std::counting_semaphore<1>& sem_;
    bool acquired_ = false;
};

}  // namespace engstud
