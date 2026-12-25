#pragma once

#include "trace_types.h"
#include <atomic>
#include <string>

namespace reze::bot_brain::trace_ring {

struct alignas(64) TraceSlot { uint8_t bytes[64]; };
static_assert(sizeof(TraceSlot) == 64 && alignof(TraceSlot) == 64);

template<typename T, size_t Capacity>
class SpscRing {
    static_assert(Capacity && !(Capacity & (Capacity - 1)) && Capacity <= (1u << 31));
    static_assert(std::atomic<uint32_t>::is_always_lock_free);
    alignas(64) std::atomic<uint32_t> head_{0};
    alignas(64) uint32_t tailCached_{0};
    alignas(64) std::atomic<uint32_t> tail_{0};
    alignas(64) uint32_t headCached_{0};
    alignas(64) T slots_[Capacity];
public:
    bool TryPush(const T& item) noexcept {
        const auto head = head_.load(std::memory_order_relaxed);
        if (head - tailCached_ == Capacity) {
            tailCached_ = tail_.load(std::memory_order_acquire);
            if (head - tailCached_ == Capacity) return false;
        }
        slots_[head & (Capacity - 1)] = item;
        head_.store(head + 1, std::memory_order_release);
        return true;
    }

    bool TryPop(T& item) noexcept {
        const auto tail = tail_.load(std::memory_order_relaxed);
        if (tail == headCached_) {
            headCached_ = head_.load(std::memory_order_acquire);
            if (tail == headCached_) return false;
        }
        item = slots_[tail & (Capacity - 1)];
        tail_.store(tail + 1, std::memory_order_release);
        return true;
    }
};

// Lifecycle, stats and pushes belong to the same producer (game) thread.
struct Stats {
    bool active = false;
    uint64_t written = 0, dropped = 0;
    std::string path;
};
bool Start(const std::string& cstrikeDir, const std::string& mapName, uint32_t bspChecksum,
           uint32_t seed = 0, std::string* err = nullptr, uint32_t navHash = 0);
bool StartFile(const std::string& path, const std::string& mapName, uint32_t bspChecksum,
               uint32_t seed, std::string* err = nullptr, uint32_t navHash = 0);
bool Stop(std::string* path = nullptr, uint64_t* written = nullptr, uint64_t* dropped = nullptr);
bool IsActive() noexcept;
bool PushState(const BotStateFrame64& frame) noexcept;
bool PushEvent(const BotEventRecord64& event) noexcept;
Stats GetStats();
} // namespace reze::bot_brain::trace_ring
