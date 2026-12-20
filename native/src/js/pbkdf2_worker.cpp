#include "js_bindings/internal.h"

#include <algorithm>
#include <atomic>
#include <condition_variable>
#include <cstddef>
#include <cstdint>
#include <deque>
#include <exception>
#include <mutex>
#include <string>
#include <thread>
#include <unordered_map>
#include <utility>
#include <vector>

namespace reze::js_host::pbkdf2 {

namespace {

inline constexpr size_t kMaxPendingJobs = 32;

struct HashJob {
    uint64_t id = 0;
    VmContextState* owner = nullptr;
    uint64_t ownerGeneration = 0;
    std::string password;
    std::string salt;
    int iterations = 200000;
};

struct CompletedJob {
    uint64_t id = 0;
    VmContextState* owner = nullptr;
    uint64_t ownerGeneration = 0;
    std::string hash;
    std::string error;
};

struct PendingPromise {
    VmContextState* owner = nullptr;
    uint64_t ownerGeneration = 0;
    JSValue resolve = JS_UNDEFINED;
    JSValue reject = JS_UNDEFINED;
};

// Background PBKDF2-HMAC-SHA-256 worker state. The worker thread touches only
// HashJob/CompletedJob value fields, pure HashPasswordPbkdf2Hex math, and the
// mutex-guarded members below — never JSContext, VmContextState pointers, or
// main-thread globals. `thread` is declared last so it is destroyed first, and
// ~WorkerState() stops and joins it on process exit even when PT_NEVER skips
// Meta_Detach().
struct WorkerState {
    std::mutex mutex;
    std::condition_variable cv;
    std::deque<HashJob> queue;
    std::vector<CompletedJob> completed;
    bool inFlight = false;
    bool stop = false;
    std::thread thread;

    ~WorkerState() noexcept {
        std::thread toJoin;
        {
            std::lock_guard<std::mutex> lock(mutex);
            stop = true;
            queue.clear();
            cv.notify_all();
            if (thread.joinable()) {
                toJoin = std::move(thread);
            }
        }
        if (toJoin.joinable()) {
            toJoin.join();
        }
    }
};

WorkerState g_worker;
std::atomic<bool> g_hasCompleted{false};

// Main-thread-only tracking of unresolved promise callbacks keyed by job id.
uint64_t g_nextJobId = 1;
std::unordered_map<uint64_t, PendingPromise> g_pendingPromises;

void WipeString(std::string& s) noexcept {
    volatile char* p = s.empty() ? nullptr : &s[0];
    for (size_t i = 0; i < s.size(); ++i) {
        p[i] = '\0';
    }
    s.clear();
}

void RejectCapability(JSContext* ctx, JSValue resolvingFuncs[2], const char* reason) {
    JSValue errVal = JS_NewString(ctx, reason);
    JSValue callRes = JS_Call(ctx, resolvingFuncs[1], JS_UNDEFINED, 1, &errVal);
    if (JS_IsException(callRes)) {
        ClearPendingException(ctx);
    }
    JS_FreeValue(ctx, callRes);
    JS_FreeValue(ctx, errVal);
    JS_FreeValue(ctx, resolvingFuncs[0]);
    JS_FreeValue(ctx, resolvingFuncs[1]);
}

void WorkerLoop() {
    for (;;) {
        HashJob job;
        {
            std::unique_lock<std::mutex> lock(g_worker.mutex);
            g_worker.cv.wait(lock, [] { return g_worker.stop || !g_worker.queue.empty(); });
            if (g_worker.stop && g_worker.queue.empty()) {
                return;
            }
            if (g_worker.queue.empty()) {
                continue;
            }
            job = std::move(g_worker.queue.front());
            g_worker.queue.pop_front();
            g_worker.inFlight = true;
        }

        CompletedJob done;
        done.id = job.id;
        done.owner = job.owner;
        done.ownerGeneration = job.ownerGeneration;
        try {
            done.hash = vm_internal::HashPasswordPbkdf2Hex(job.password, job.salt, job.iterations);
        } catch (const std::exception& e) {
            done.error = std::string("pbkdf2_worker_error: ") + e.what();
        } catch (...) {
            done.error = "pbkdf2_worker_error";
        }
        WipeString(job.password);

        {
            std::lock_guard<std::mutex> lock(g_worker.mutex);
            g_worker.inFlight = false;
            if (!g_worker.stop) {
                g_worker.completed.push_back(std::move(done));
                g_hasCompleted.store(true, std::memory_order_release);
            }
        }
        g_worker.cv.notify_all();
    }
}

void FreePromiseValues(JSContext* ctx, PendingPromise& pending) {
    JS_FreeValue(ctx, pending.resolve);
    JS_FreeValue(ctx, pending.reject);
    pending.resolve = JS_UNDEFINED;
    pending.reject = JS_UNDEFINED;
}

} // namespace

JSValue EnqueueAsync(JSContext* ctx, std::string password, std::string salt, int iterations) {
    JSValue resolvingFuncs[2] = {JS_UNDEFINED, JS_UNDEFINED};
    JSValue promise = JS_NewPromiseCapability(ctx, resolvingFuncs);
    if (JS_IsException(promise)) {
        return promise;
    }

    VmContextState* state = GetCtxState(ctx);
    if (!state || !state->ctx) {
        WipeString(password);
        RejectCapability(ctx, resolvingFuncs, "pbkdf2_unavailable");
        return promise;
    }

    const uint64_t jobId = g_nextJobId++;
    bool queueFull = false;
    bool spawnFailed = false;
    {
        std::lock_guard<std::mutex> lock(g_worker.mutex);
        const size_t pendingCount = g_worker.queue.size() + (g_worker.inFlight ? 1u : 0u);
        if (pendingCount >= kMaxPendingJobs) {
            queueFull = true;
        } else {
            if (!g_worker.thread.joinable()) {
                g_worker.stop = false;
                try {
                    g_worker.thread = std::thread(WorkerLoop);
                } catch (...) {
                    spawnFailed = true;
                }
            }
            if (!spawnFailed) {
                g_worker.queue.push_back(HashJob{
                    jobId,
                    state,
                    state->generation,
                    std::move(password),
                    std::move(salt),
                    iterations,
                });
            }
        }
    }

    if (queueFull) {
        WipeString(password);
        RejectCapability(ctx, resolvingFuncs, "pbkdf2_queue_full");
        return promise;
    }
    if (spawnFailed) {
        WipeString(password);
        RejectCapability(ctx, resolvingFuncs, "pbkdf2_worker_start_failed");
        return promise;
    }

    g_pendingPromises.emplace(jobId, PendingPromise{
        state,
        state->generation,
        resolvingFuncs[0],
        resolvingFuncs[1],
    });
    g_worker.cv.notify_one();
    return promise;
}

void CancelContextJobs(VmContextState* state) {
    if (!state) return;

    const uint64_t gen = state->generation;
    for (auto it = g_pendingPromises.begin(); it != g_pendingPromises.end();) {
        if (it->second.owner == state && it->second.ownerGeneration == gen) {
            if (state->ctx) {
                FreePromiseValues(state->ctx, it->second);
            }
            it = g_pendingPromises.erase(it);
        } else {
            ++it;
        }
    }

    std::lock_guard<std::mutex> lock(g_worker.mutex);
    for (auto it = g_worker.queue.begin(); it != g_worker.queue.end();) {
        if (it->owner == state && it->ownerGeneration == gen) {
            WipeString(it->password);
            it = g_worker.queue.erase(it);
        } else {
            ++it;
        }
    }
    auto endIt = std::remove_if(g_worker.completed.begin(), g_worker.completed.end(),
                                [state, gen](const CompletedJob& job) {
                                    return job.owner == state && job.ownerGeneration == gen;
                                });
    g_worker.completed.erase(endIt, g_worker.completed.end());
    g_hasCompleted.store(!g_worker.completed.empty(), std::memory_order_release);
}

void DrainCompleted(VmContextState* state) {
    if (!state || !state->ctx) return;
    if (!g_hasCompleted.load(std::memory_order_acquire)) return;

    std::vector<CompletedJob> done;
    {
        std::lock_guard<std::mutex> lock(g_worker.mutex);
        if (g_worker.completed.empty()) {
            g_hasCompleted.store(false, std::memory_order_release);
            return;
        }
        done.swap(g_worker.completed);
        g_hasCompleted.store(false, std::memory_order_release);
    }

    JsDispatchGuard dispatchGuard;
    WatchdogGuard wd(kCallbackWatchdogSec);
    JSContext* ctx = state->ctx;

    size_t idx = 0;
    for (; idx < done.size(); ++idx) {
        if (ActiveContextState() != state || state->ctx != ctx) {
            break;
        }
        auto& job = done[idx];
        auto it = g_pendingPromises.find(job.id);
        if (it == g_pendingPromises.end()) {
            continue; // cancelled (e.g. context reload/destroy while in flight)
        }
        if (it->second.owner != state || it->second.ownerGeneration != state->generation) {
            continue;
        }

        PendingPromise pending = it->second;
        g_pendingPromises.erase(it);

        const bool ok = job.error.empty();
        JSValue fn = ok ? pending.resolve : pending.reject;
        const std::string& valStr = ok ? job.hash : job.error;
        JSValue arg = JS_NewStringLen(ctx, valStr.data(), valStr.size());
        JSValue callRes = JS_Call(ctx, fn, JS_UNDEFINED, 1, &arg);
        if (JS_IsException(callRes)) {
            ReportException(ctx, "pbkdf2_async");
        }
        JS_FreeValue(ctx, callRes);
        JS_FreeValue(ctx, arg);
        FreePromiseValues(ctx, pending);

        if (wd.Tripped()) {
            ++idx;
            break;
        }
    }

    if (idx < done.size()) {
        std::lock_guard<std::mutex> lock(g_worker.mutex);
        for (size_t i = idx; i < done.size(); ++i) {
            g_worker.completed.push_back(std::move(done[i]));
        }
        g_hasCompleted.store(!g_worker.completed.empty(), std::memory_order_release);
    }

    if (ActiveContextState() == state && state->ctx == ctx && !wd.Tripped()) {
        DrainPendingJobs(ctx);
    }
}

void ShutdownWorker() {
    std::thread toJoin;
    {
        std::lock_guard<std::mutex> lock(g_worker.mutex);
        g_worker.stop = true;
        for (auto& job : g_worker.queue) {
            WipeString(job.password);
        }
        g_worker.queue.clear();
        g_worker.completed.clear();
        g_hasCompleted.store(false, std::memory_order_release);
        g_worker.cv.notify_all();
        if (g_worker.thread.joinable()) {
            toJoin = std::move(g_worker.thread);
        }
    }
    if (toJoin.joinable()) {
        toJoin.join();
    }
}

} // namespace reze::js_host::pbkdf2
