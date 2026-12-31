#include "js/host_internal.h"

#include <chrono>
#include <cctype>
#include <cerrno>
#include <cstdlib>
#include <cstdio>
#include <cstring>
#include <fstream>
#include <sstream>
#include <string>
#include <unordered_map>
#include <vector>

namespace reze {

namespace {

constexpr size_t kVmMemoryLimitBytes = 64u * 1024u * 1024u;
constexpr size_t kVmMaxStackBytes = 1u * 1024u * 1024u;

struct WatchdogState {
    bool active = false;
    bool tripped = false;
    double deadlineSec = 0.0;
};

JSRuntime* g_rt = nullptr;
js_host::VmContextState* g_active = nullptr;
std::string g_scriptsDir;
vm::VmStats g_stats{};
WatchdogState g_watchdog{};
int g_inJsDispatch = 0;
bool g_reloadPending = false;
uint64_t g_nextContextGeneration = 1;

double ReadWatchdogScale() {
    static const double scale = [] {
        const char* raw = std::getenv("REZE_JS_WATCHDOG_SCALE");
        if (!raw || !*raw) return 1.0;

        char* end = nullptr;
        errno = 0;
        const long value = std::strtol(raw, &end, 10);
        if (errno || !end || *end != '\0' || value < 1 || value > 16) {
            engine::LogError(
                "[ReZE Native] Ignoring invalid REZE_JS_WATCHDOG_SCALE; expected integer 1..16.");
            return 1.0;
        }
        if (value > 1) {
            char message[128];
            std::snprintf(message, sizeof(message),
                          "[ReZE Native] Development JS watchdog scale active: %ldx.", value);
            engine::LogInfo(message);
        }
        return static_cast<double>(value);
    }();
    return scale;
}

} // namespace

namespace js_host {

double GetWatchdogScale() {
    return ReadWatchdogScale();
}

double NowMonotonicSec() {
    using clock = std::chrono::steady_clock;
    return std::chrono::duration<double>(clock::now().time_since_epoch()).count();
}

std::string ToLowerStr(const std::string& s) {
    return reze::util::ToLower(s);
}


int WatchdogInterruptHandler(JSContext* /*ctx*/, void* opaque) {
    auto* wd = static_cast<WatchdogState*>(opaque);
    if (!wd || !wd->active) return 0;
    if (NowMonotonicSec() > wd->deadlineSec) {
        wd->tripped = true;
        return 1;
    }
    return 0;
}

VmContextState* GetCtxState(JSContext* ctx) {
    return static_cast<VmContextState*>(JS_GetContextOpaque(ctx));
}

void ClearPendingException(JSContext* ctx) {
    reze::vm_internal::ClearPendingException(ctx);
}

std::string FormatJsException(JSContext* ctx) {
    JSValue exc = JS_GetException(ctx);
    std::string out;

    const char* msg = JS_ToCString(ctx, exc);
    if (msg) {
        out = msg;
        JS_FreeCString(ctx, msg);
    } else {
        out = "<unknown JS exception>";
        ClearPendingException(ctx);
    }

    if (JS_IsError(exc) || JS_IsObject(exc)) {
        JSValue stack = JS_GetPropertyStr(ctx, exc, "stack");
        if (JS_IsException(stack)) {
            ClearPendingException(ctx);
        } else if (!JS_IsUndefined(stack) && !JS_IsNull(stack)) {
            const char* stackStr = JS_ToCString(ctx, stack);
            if (stackStr && stackStr[0] != '\0') {
                out += "\n";
                out += stackStr;
            }
            if (stackStr) {
                JS_FreeCString(ctx, stackStr);
            } else {
                ClearPendingException(ctx);
            }
        }
        JS_FreeValue(ctx, stack);
    }

    JS_FreeValue(ctx, exc);
    return out;
}

void ReportException(JSContext* ctx, const char* contextTag) {
    ++g_stats.exceptionsCaught;
    const std::string err = FormatJsException(ctx);
    g_stats.lastError = err;
    std::string line = std::string("[ReZE-JS ERROR] (") + contextTag + ") " + err + "\n";
    engine::LogError(line.c_str());
}

void DrainPendingJobs(JSContext* ctx) {
    if (!g_rt) return;
    JSContext* jobCtx = nullptr;
    int guard = 0;
    while (guard++ < 1024) {
        const int rc = JS_ExecutePendingJob(g_rt, &jobCtx);
        if (rc == 0) break;
        if (rc < 0) {
            ReportException(jobCtx ? jobCtx : ctx, "promise_job");
            break;
        }
    }
}

void DestroyContextState(VmContextState* state) {
    if (!state) return;
    JSContext* ctx = state->ctx;

    if (ctx) {
        pbkdf2::CancelContextJobs(state);
        for (const int entityId : state->ownedEntities) {
            if (!engine::IsValidEntity(entityId)) continue;
            if (engine::IsBossEntity(entityId)) {
                engine::DestroyBossEntity(entityId);
            } else {
                engine::RemoveEntity(entityId);
            }
        }
        state->ownedEntities.clear();

        for (auto& [name, vec] : state->listeners) {
            for (auto& l : vec) {
                JS_FreeValue(ctx, l.fn);
            }
        }
        state->listeners.clear();

        for (auto& [cmd, fn] : state->serverCommands) {
            JS_FreeValue(ctx, fn);
        }
        state->serverCommands.clear();

        for (auto& t : state->timers) {
            JS_FreeValue(ctx, t.fn);
        }
        state->timers.clear();

        for (auto& [mid, fn] : state->menuCallbacks) {
            JS_FreeValue(ctx, fn);
        }
        state->menuCallbacks.clear();

        if (!JS_IsUndefined(state->ezActionHandler)) {
            JS_FreeValue(ctx, state->ezActionHandler);
            state->ezActionHandler = JS_UNDEFINED;
        }
        if (!JS_IsUndefined(state->ezRegistryHandler)) {
            JS_FreeValue(ctx, state->ezRegistryHandler);
            state->ezRegistryHandler = JS_UNDEFINED;
        }
        dispatch::FreeCancelPrototype(state);

        JS_SetContextOpaque(ctx, nullptr);
        JS_FreeContext(ctx);
        state->ctx = nullptr;
    }

    delete state;
}

// Console helpers attached to globalThis.console
JSValue JsConsolePrint(JSContext* ctx, JSValueConst /*thisVal*/, int argc, JSValueConst* argv, int magic) {
    std::string line;
    for (int i = 0; i < argc; ++i) {
        if (i > 0) line.push_back(' ');
        const char* s = JS_ToCString(ctx, argv[i]);
        if (s) {
            line += s;
            JS_FreeCString(ctx, s);
        } else {
            ClearPendingException(ctx);
        }
    }
    line.push_back('\n');
    EmitJsOutput(ctx, magic == 1 ? JsOutputKind::LogError : JsOutputKind::ServerPrint, line);
    return JS_UNDEFINED;
}

void InstallConsole(JSContext* ctx) {
    JSValue global = JS_GetGlobalObject(ctx);
    JSValue consoleObj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, consoleObj, "log",
                      JS_NewCFunctionMagic(ctx, JsConsolePrint, "log", 1, JS_CFUNC_generic_magic, 0));
    JS_SetPropertyStr(ctx, consoleObj, "info",
                      JS_NewCFunctionMagic(ctx, JsConsolePrint, "info", 1, JS_CFUNC_generic_magic, 0));
    JS_SetPropertyStr(ctx, consoleObj, "warn",
                      JS_NewCFunctionMagic(ctx, JsConsolePrint, "warn", 1, JS_CFUNC_generic_magic, 1));
    JS_SetPropertyStr(ctx, consoleObj, "error",
                      JS_NewCFunctionMagic(ctx, JsConsolePrint, "error", 1, JS_CFUNC_generic_magic, 1));
    JS_SetPropertyStr(ctx, global, "console", consoleObj);
    JS_FreeValue(ctx, global);
}


WatchdogGuard::WatchdogGuard(double timeoutSec) {
    prevActive_ = g_watchdog.active;
    prevDeadline_ = g_watchdog.deadlineSec;
    prevTripped_ = g_watchdog.tripped;

    const double newDeadline = NowMonotonicSec() + timeoutSec * ReadWatchdogScale();
    if (!prevActive_ || newDeadline < g_watchdog.deadlineSec) {
        g_watchdog.deadlineSec = newDeadline;
    }
    g_watchdog.active = true;
    if (!prevActive_) {
        g_watchdog.tripped = false;
    }
}

WatchdogGuard::~WatchdogGuard() {
    const bool trippedNow = g_watchdog.tripped;
    const bool newTrip = trippedNow && !prevTripped_;
    if (newTrip) {
        ++g_stats.watchdogTrips;
    }
    g_watchdog.active = prevActive_;
    g_watchdog.deadlineSec = prevDeadline_;
    g_watchdog.tripped = prevActive_ ? (prevTripped_ || trippedNow) : false;
}

bool WatchdogGuard::Tripped() const {
    return g_watchdog.tripped;
}

void WatchdogGuard::Expire() {
    g_watchdog.deadlineSec = NowMonotonicSec() - 1.0;
}

JsDispatchGuard::JsDispatchGuard() {
    ++g_inJsDispatch;
}

JsDispatchGuard::~JsDispatchGuard() {
    --g_inJsDispatch;
}


VmContextState* ActiveContextState() {
    return g_active;
}

JSRuntime* ActiveRuntime() {
    return g_rt;
}

int JsDispatchDepth() {
    return g_inJsDispatch;
}

void RecordEventDispatch(double elapsedMs) {
    ++g_stats.eventsDispatched;
    if (elapsedMs > g_stats.peakEventMs) {
        g_stats.peakEventMs = elapsedMs;
    }
}

void ResetDispatchPeak() {
    g_stats.peakEventMs = 0.0;
}

} // namespace js_host

namespace vm {

using namespace js_host;

bool Init(const std::string& scriptsDir) {
    if (g_rt) {
        Shutdown();
    }

    g_scriptsDir = scriptsDir;
    g_stats = VmStats{};
    g_stats.scriptsDir = scriptsDir;
    storage::Initialize(g_scriptsDir);

    g_rt = JS_NewRuntime();
    if (!g_rt) {
        g_stats.lastError = "JS_NewRuntime() failed";
        engine::LogError("[ReZE-JS ERROR] JS_NewRuntime() failed\n");
        return false;
    }

    JS_SetRuntimeInfo(g_rt, "ReZE Native QuickJS-ng");
    JS_SetMemoryLimit(g_rt, kVmMemoryLimitBytes);
    JS_SetMaxStackSize(g_rt, kVmMaxStackBytes);
    JS_SetInterruptHandler(g_rt, WatchdogInterruptHandler, &g_watchdog);
    modules::Initialize(g_rt, g_scriptsDir);

    vm_internal::RegisterPlayerAndEntityClasses(g_rt);

    g_stats.initialized = true;

    std::string err;
    if (!Reload(&err)) {
        std::string msg = "[ReZE-JS ERROR] Initial script load failed: " + err + "\n";
        engine::LogError(msg.c_str());
        return false;
    }

    return true;
}

void Shutdown() {
    pbkdf2::ShutdownWorker();
    storage::Flush(true);
    storage::ShutdownWorker();
    vm_internal::ShutdownFileWriter();

    if (g_active) {
        DestroyContextState(g_active);
        g_active = nullptr;
    }

    if (g_rt) {
        JS_RunGC(g_rt);
        JS_FreeRuntime(g_rt);
        g_rt = nullptr;
    }

    profiler::ClearForShutdown();
    vm_internal::RollbackReloadTransaction();
    vm_internal::StateClear();
    storage::ClearForShutdown();
    modules::ClearForShutdown();
    g_stats.initialized = false;
    g_stats.activeTimers = 0;
    g_reloadPending = false;
    g_inJsDispatch = 0;
}

bool Reload(std::string* outError) {
    if (!g_rt) {
        if (outError) *outError = "VM runtime not initialized";
        return false;
    }

    if (g_inJsDispatch > 0) {
        g_reloadPending = true;
        engine::LogInfo("[ReZE Native] Deferring QuickJS-ng reload until end of current JS dispatch frame.");
        return true;
    }

    const double t0 = NowMonotonicSec();
    namespace fs = std::filesystem;
    const fs::path mainPath = (fs::path(g_scriptsDir) / "main.js").lexically_normal();

    std::ifstream file(mainPath, std::ios::binary);
    if (!file.is_open()) {
        const std::string err = "Entrypoint script not found: " + mainPath.string();
        g_stats.lastError = err;
        if (outError) *outError = err;
        return false;
    }

    std::ostringstream ss;
    ss << file.rdbuf();
    const std::string source = ss.str();

    const bool wasActive = (g_active != nullptr);
    if (wasActive) {
        dispatch::DispatchRaw(g_active, "prepare_reload", 0, nullptr);
        if (JS_IsJobPending(g_rt)) {
            // Drain live active-context jobs before creating/evaluating candidate
            // so the shared g_rt job queue belongs strictly to candidate during eval.
            WatchdogGuard drainWd(kCallbackWatchdogSec);
            DrainPendingJobs(g_active->ctx);
            if (JS_IsJobPending(g_rt)) {
                const std::string err = "Cannot reload while active context has pending promise jobs";
                g_stats.lastError = err;
                if (outError) *outError = err;
                engine::LogError(("[ReZE-JS ERROR] Reload aborted (previous context preserved): " + err + "\n").c_str());
                return false;
            }
        }
        vm_internal::BeginReloadTransaction();
        storage::BeginReloadTransaction();
    }

    auto* candidate = new VmContextState();
    candidate->generation = g_nextContextGeneration++;
    candidate->ctx = JS_NewContext(g_rt);
    if (!candidate->ctx) {
        delete candidate;
        storage::RollbackReloadTransaction();
        vm_internal::RollbackReloadTransaction();
        const std::string err = "JS_NewContext() failed";
        g_stats.lastError = err;
        if (outError) *outError = err;
        return false;
    }

    JS_SetContextOpaque(candidate->ctx, candidate);
    InstallConsole(candidate->ctx);

    if (!vm_internal::RegisterRezeModule(candidate->ctx, "reze")) {
        const std::string err = "Failed to register built-in 'reze' ES module";
        DestroyContextState(candidate);
        storage::RollbackReloadTransaction();
        vm_internal::RollbackReloadTransaction();
        g_stats.lastError = err;
        if (outError) *outError = err;
        return false;
    }

    storage::EnsureLoaded(candidate->ctx);

    bool ok = true;
    std::string errMsg;
    {
        WatchdogGuard wd(kReloadWatchdogSec);
        const std::string fname = mainPath.string();
        JSValue evalRes = JS_Eval(candidate->ctx, source.c_str(), source.size(),
                                  fname.c_str(), JS_EVAL_TYPE_MODULE);
        if (JS_IsException(evalRes)) {
            ok = false;
            errMsg = FormatJsException(candidate->ctx);
        } else {
            JSContext* jobCtx = nullptr;
            bool drained = false;
            for (int guard = 0; guard < 1024; ++guard) {
                const int rc = JS_ExecutePendingJob(g_rt, &jobCtx);
                if (rc == 0) {
                    drained = true;
                    break;
                }
                if (rc < 0) {
                    ok = false;
                    errMsg = FormatJsException(jobCtx ? jobCtx : candidate->ctx);
                    break;
                }
            }
            if (ok && !drained) {
                ok = false;
                errMsg = "Script reload exceeded pending-job limit";
            }
            if (ok && JS_IsPromise(evalRes)) {
                const auto promiseState = JS_PromiseState(candidate->ctx, evalRes);
                if (promiseState == JS_PROMISE_REJECTED) {
                    JS_Throw(candidate->ctx, JS_PromiseResult(candidate->ctx, evalRes));
                    errMsg = FormatJsException(candidate->ctx);
                    ok = false;
                    JS_PromiseMarkAsHandled(candidate->ctx, evalRes);
                } else if (promiseState == JS_PROMISE_PENDING) {
                    ok = false;
                    errMsg = "Script reload module promise remained pending";
                } else if (promiseState == JS_PROMISE_NOT_A_PROMISE) {
                    ok = false;
                    errMsg = "Script reload returned an invalid module promise";
                }
            }
            JS_FreeValue(candidate->ctx, evalRes);
        }
        if (wd.Tripped() && ok) {
            ok = false;
            errMsg = "Script reload exceeded watchdog deadline";
        }
        if (!ok && JS_GetPendingJobContext(g_rt) == candidate->ctx) {
            // JS_FreeContext does not remove rt->job_list entries for the freed
            // context. Because g_active's queue was drained empty before eval,
            // only candidate jobs exist here; expire the watchdog and flush them
            // before DestroyContextState frees candidate->ctx.
            wd.Expire();
            while (JS_GetPendingJobContext(g_rt) == candidate->ctx) {
                JSContext* discardedCtx = nullptr;
                if (JS_ExecutePendingJob(g_rt, &discardedCtx) < 0) {
                    ClearPendingException(discardedCtx ? discardedCtx : candidate->ctx);
                }
            }
        }
    }

    if (!ok) {
        ++g_stats.exceptionsCaught;
        g_stats.lastError = errMsg;
        if (outError) *outError = errMsg;
        std::string logMsg = "[ReZE-JS ERROR] Reload aborted (previous context preserved): " + errMsg + "\n";
        engine::LogError(logMsg.c_str());
        storage::RollbackReloadTransaction();
        vm_internal::RollbackReloadTransaction();
        DestroyContextState(candidate);
        JS_RunGC(g_rt);
        return false;
    }

    if (wasActive) {
        dispatch::DispatchRaw(g_active, "before_reload", 0, nullptr);
    }

    VmContextState* oldState = g_active;
    g_active = candidate;

    if (oldState) {
        DestroyContextState(oldState);
        JS_RunGC(g_rt);
        // Deterministic policy for process-global native transient actors: the
        // boss_motor / laser_engine registries survive the JS context swap, so
        // instances created by the destroyed old context are dropped here and
        // can never fire into the fresh context. The new context re-registers
        // live actors during module evaluation / after_reload (bosses.js and
        // lasers.js re-spawn from their persisted zone configs on map_start /
        // zone reload).
        boss_motor::ClearAll();
        lasers::ClearAll();
    }

    if (wasActive) {
        // Commit right after the irreversible context swap and oldState teardown:
        // once oldState is destroyed there is no context to roll back to, so
        // after_reload runs as a post-commit notification on the new context.
        storage::CommitReloadTransaction();
        vm_internal::CommitReloadTransaction();
        ++g_stats.reloadCount;
    }
    g_stats.lastReloadMs = (NowMonotonicSec() - t0) * 1000.0;
    g_stats.lastError.clear();
    FlushJsOutput(candidate);

    // Notify after_reload on the newly active context (post-commit)
    if (wasActive && dispatch::HasListeners(g_active, "after_reload")) {
        const auto excBefore = g_stats.exceptionsCaught;
        const auto wdBefore = g_stats.watchdogTrips;
        JSValue arg = JS_NewUint32(g_active->ctx, g_stats.reloadCount);
        dispatch::DispatchRaw(g_active, "after_reload", 1, &arg);
        JS_FreeValue(g_active->ctx, arg);
        if (g_stats.exceptionsCaught > excBefore || g_stats.watchdogTrips > wdBefore) {
            engine::LogError("[ReZE-JS ERROR] after_reload listener failed after reload commit\n");
        }
    }

    return true;
}

void PumpFrame(double gameTime) {
    if (g_reloadPending && g_inJsDispatch == 0) {
        g_reloadPending = false;
        std::string reloadErr;
        if (!Reload(&reloadErr)) {
            engine::LogError(("[ReZE Native] Deferred reload failed: " + reloadErr).c_str());
        }
    }

    if (!g_active || !g_active->ctx) return;

    const double nowSec = NowMonotonicSec();

    // 1. Pump due timers safely (callbacks may add or cancel timers)
    if (!g_active->timers.empty()) {
        std::vector<size_t> dueIndices;
        for (size_t i = 0; i < g_active->timers.size(); ++i) {
            const auto& t = g_active->timers[i];
            if (!t.cancelled && nowSec >= t.nextFireSec) {
                dueIndices.push_back(i);
            }
        }

        JSContext* ctx = g_active->ctx;
        const double timersT0 = NowMonotonicSec();
        for (const size_t index : dueIndices) {
            if (!g_active || g_active->ctx != ctx) break; // reloaded mid-callback

            JSValue fnCopy = JS_UNDEFINED;
            auto& timer = g_active->timers[index];
            if (!timer.cancelled) {
                fnCopy = JS_DupValue(ctx, timer.fn);
                if (timer.repeat) {
                    timer.nextFireSec = nowSec + timer.intervalSec;
                } else {
                    timer.cancelled = true;
                }
            }

            if (!JS_IsUndefined(fnCopy)) {
                JsDispatchGuard dispatchGuard;
                WatchdogGuard wd(kCallbackWatchdogSec);
                JSValue ret = JS_Call(ctx, fnCopy, JS_UNDEFINED, 0, nullptr);
                if (JS_IsException(ret)) {
                    ReportException(ctx, "timer");
                }
                JS_FreeValue(ctx, ret);
                JS_FreeValue(ctx, fnCopy);
                if (!wd.Tripped()) {
                    DrainPendingJobs(ctx);
                }
            }
        }

        // Prune cancelled timers
        if (g_active && g_active->ctx == ctx) {
            auto& vec = g_active->timers;
            size_t liveCount = 0;
            for (size_t i = 0; i < vec.size(); ++i) {
                if (vec[i].cancelled) {
                    JS_FreeValue(ctx, vec[i].fn);
                } else {
                    if (liveCount != i) {
                        vec[liveCount] = vec[i];
                    }
                    ++liveCount;
                }
            }
            vec.resize(liveCount);
        }

        // PumpFrame runs outside any DispatchRaw, so timer time is attributed
        // directly to the current frame's JS accumulator — but only when at
        // least one timer actually fired.
        if (!dueIndices.empty()) {
            const double timersMs = (NowMonotonicSec() - timersT0) * 1000.0;
            profiler::RecordEvent("timer", timersMs, dueIndices.size(), true);
        }
    }

    // 2. Resolve completed async PBKDF2 jobs
    if (g_active && g_active->ctx) {
        pbkdf2::DrainCompleted(g_active);
    }

    // 3. Drain any residual promise jobs
    if (g_active && g_active->ctx && JS_IsJobPending(g_rt)) {
        JsDispatchGuard dispatchGuard;
        WatchdogGuard wd(kCallbackWatchdogSec);
        const double jobsT0 = NowMonotonicSec();
        DrainPendingJobs(g_active->ctx);
        const double jobsMs = (NowMonotonicSec() - jobsT0) * 1000.0;
        profiler::RecordEvent("jobs", jobsMs, 0, true);
    }
}

void RunIdleGC() {
    storage::Flush(true);
    vm_internal::DrainFileWriter();
    if (g_rt) {
        JS_RunGC(g_rt);
    }
}

VmStats GetStats() {
    VmStats s = g_stats;
    s.activeTimers = g_active ? g_active->timers.size() : 0;
    return s;
}


} // namespace reze::vm

} // namespace reze
