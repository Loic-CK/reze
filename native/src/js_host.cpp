#include "engine_api.h"
#include "quickjs.h"

#include <algorithm>
#include <cctype>
#include <chrono>
#include <cstdio>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <sstream>
#include <string>
#include <unordered_map>
#include <vector>

namespace reze::vm_internal {

struct PerfEntry {
    uint64_t calls = 0;
    double totalMs = 0.0;
    double maxMs = 0.0;
};

struct ActiveSample {
    std::string label;
    double startMs = 0.0;
};

// Implemented in js_bindings.cpp
JSModuleDef* RegisterRezeModule(JSContext* ctx, const char* moduleName);
void RegisterPlayerAndEntityClasses(JSRuntime* rt);
JSValue WrapPlayer(JSContext* ctx, int playerId);
JSValue WrapEntity(JSContext* ctx, int entId);
JSValue MakeVec3Object(JSContext* ctx, const Vec3& v);
bool ReadVec3Object(JSContext* ctx, JSValueConst val, Vec3& out);

// Provided by js_host.cpp to js_bindings.cpp
uint64_t AddEventListener(JSContext* ctx, const std::string& eventName, JSValue fn);
bool RemoveEventListenerById(JSContext* ctx, const std::string& eventName, uint64_t listenerId);
bool RemoveEventListenerByFn(JSContext* ctx, const std::string& eventName, JSValueConst fn);
void RegisterJsCommand(JSContext* ctx, const std::string& cmdName, JSValue fn);
uint32_t AddTimer(JSContext* ctx, JSValue fn, double delayMs, bool repeat);
void CancelTimer(JSContext* ctx, uint32_t timerId);
void RegisterMenuCallback(JSContext* ctx, int menuId, JSValue fn);

std::string StateGetJson(const std::string& key, bool& outFound);
void StateSetJson(const std::string& key, const std::string& jsonStr);
bool StateDelete(const std::string& key);
bool StateHas(const std::string& key);
void StateClear();

std::string StorageLoadJson(const std::string& ns, const std::string& key, bool& outFound);
bool StorageSaveJson(const std::string& ns, const std::string& key, const std::string& jsonStr);
bool StorageRemove(const std::string& ns, const std::string& key);

double PerfNowMs();
int PerfBegin(const std::string& label);
double PerfEnd(int token);
std::unordered_map<std::string, PerfEntry> PerfSnapshot();

bool ResolveSafeRelativePath(const std::string& relPath, std::filesystem::path& outFull);
bool ResolveSafeWritePath(const std::string& relPath, std::filesystem::path& outFull);

} // namespace reze::vm_internal

namespace reze {

namespace {

constexpr size_t kVmMemoryLimitBytes = 64u * 1024u * 1024u;
constexpr size_t kVmMaxStackBytes = 1u * 1024u * 1024u;
constexpr double kCallbackWatchdogSec = 0.025;  // 25 ms per event/timer callback (allows durable fsync headroom)
constexpr double kEventDispatchWatchdogSec = 0.080;  // 80 ms aggregate cap across all listeners per event
constexpr double kReloadWatchdogSec = 0.250;    // 250 ms for full module graph init

struct EventListener {
    uint64_t id = 0;
    JSValue fn = JS_UNDEFINED;
};

struct TimerEntry {
    uint32_t id = 0;
    double nextFireSec = 0.0;
    double intervalSec = 0.0;
    bool repeat = false;
    bool cancelled = false;
    JSValue fn = JS_UNDEFINED;
};

struct VmContextState {
    JSContext* ctx = nullptr;
    uint64_t nextListenerId = 1;
    uint32_t nextTimerId = 1;
    std::unordered_map<std::string, std::vector<EventListener>> listeners;
    std::unordered_map<std::string, JSValue> serverCommands;
    std::vector<TimerEntry> timers;
    std::unordered_map<int, JSValue> menuCallbacks;
};

struct WatchdogState {
    bool active = false;
    bool tripped = false;
    double deadlineSec = 0.0;
};

JSRuntime* g_rt = nullptr;
VmContextState* g_active = nullptr;
std::string g_scriptsDir;
vm::VmStats g_stats{};
WatchdogState g_watchdog{};

// Re-entrancy tracking: > 0 while native code is inside a JS dispatch frame
// (JS_Call / pending-job drain). vm::Reload() defers while this is non-zero so
// the live QuickJS context is never freed underneath running JS (UAF).
int g_inJsDispatch = 0;
bool g_reloadPending = false;

struct JsDispatchGuard {
    JsDispatchGuard() { ++g_inJsDispatch; }
    ~JsDispatchGuard() { --g_inJsDispatch; }
};

double g_lastFrameTime = 0.0;

// Persistent hot-reload-safe state store (key -> JSON string)
std::unordered_map<std::string, std::string> g_hotState;

// Disk KV storage (namespace -> key -> JSON string)
bool g_storageLoaded = false;
bool g_storageDirty = false;
double g_lastStorageFlushSec = -1.0;
std::unordered_map<std::string, std::unordered_map<std::string, std::string>> g_storageData;

// Built-in profiler state
int g_nextPerfToken = 1;
std::unordered_map<int, vm_internal::ActiveSample> g_activeSamples;
std::unordered_map<std::string, vm_internal::PerfEntry> g_perfStats;

double NowMonotonicSec() {
    using clock = std::chrono::steady_clock;
    return std::chrono::duration<double>(clock::now().time_since_epoch()).count();
}

std::string ToLowerStr(const std::string& s) {
    std::string out;
    out.reserve(s.size());
    for (unsigned char c : s) {
        out.push_back(static_cast<char>(std::tolower(c)));
    }
    return out;
}

class WatchdogGuard {
public:
    explicit WatchdogGuard(double timeoutSec) {
        prevActive_ = g_watchdog.active;
        prevDeadline_ = g_watchdog.deadlineSec;
        prevTripped_ = g_watchdog.tripped;

        const double newDeadline = NowMonotonicSec() + timeoutSec;
        if (!prevActive_ || newDeadline < g_watchdog.deadlineSec) {
            g_watchdog.deadlineSec = newDeadline;
        }
        g_watchdog.active = true;
        if (!prevActive_) {
            g_watchdog.tripped = false;
        }
    }

    ~WatchdogGuard() {
        const bool trippedNow = g_watchdog.tripped;
        const bool newTrip = trippedNow && !prevTripped_;
        if (newTrip) {
            ++g_stats.watchdogTrips;
        }
        g_watchdog.active = prevActive_;
        g_watchdog.deadlineSec = prevDeadline_;
        // If an outer guard is active and this nested scope tripped,
        // propagate the trip upward instead of silently clearing it.
        g_watchdog.tripped = prevActive_ ? (prevTripped_ || trippedNow) : false;
    }

    bool Tripped() const { return g_watchdog.tripped; }

private:
    bool prevActive_ = false;
    bool prevTripped_ = false;
    double prevDeadline_ = 0.0;
};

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

inline void ClearPendingException(JSContext* ctx) {
    JSValue exc = JS_GetException(ctx);
    JS_FreeValue(ctx, exc);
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
    if (magic == 1) {
        engine::LogError(line.c_str());
    } else {
        engine::ServerPrint(line.c_str());
    }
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

std::filesystem::path NormalizePathForContainment(const std::filesystem::path& p) {
    std::error_code ec;
    auto resolved = std::filesystem::weakly_canonical(p, ec);
    if (ec) {
        return p.lexically_normal();
    }
    return resolved.lexically_normal();
}

bool IsPathInsideDir(const std::filesystem::path& child, const std::filesystem::path& parent) {
    const auto normParent = NormalizePathForContainment(parent);
    const auto normChild = NormalizePathForContainment(child);

    std::vector<std::filesystem::path> pParts;
    std::vector<std::filesystem::path> cParts;
    for (const auto& part : normParent) {
        if (!part.empty() && part != ".") pParts.push_back(part);
    }
    for (const auto& part : normChild) {
        if (part == "..") return false;
        if (!part.empty() && part != ".") cParts.push_back(part);
    }

    if (pParts.empty() || cParts.size() < pParts.size()) return false;
    for (size_t i = 0; i < pParts.size(); ++i) {
        if (cParts[i] != pParts[i]) return false;
    }
    return true;
}

char* ModuleNormalize(JSContext* ctx, const char* baseName, const char* moduleName, void* /*opaque*/) {
    if (!moduleName) return nullptr;
    if (std::strcmp(moduleName, "reze") == 0) {
        return js_strdup(ctx, "reze");
    }

    namespace fs = std::filesystem;
    const fs::path root = fs::path(g_scriptsDir).lexically_normal();
    fs::path resolved;

    if (moduleName[0] == '.') {
        fs::path basePath = (baseName && baseName[0] != '\0') ? fs::path(baseName) : (root / "main.js");
        if (basePath.is_relative()) {
            basePath = root / basePath;
        }
        resolved = (basePath.parent_path() / moduleName).lexically_normal();
    } else if (moduleName[0] == '/') {
        resolved = fs::path(moduleName).lexically_normal();
    } else {
        resolved = (root / moduleName).lexically_normal();
    }

    if (!resolved.has_extension()) {
        resolved += ".js";
    }

    if (!IsPathInsideDir(resolved, root)) {
        JS_ThrowReferenceError(ctx, "Module path escapes scripts directory: %s", moduleName);
        return nullptr;
    }

    const std::string out = resolved.string();
    return js_strdup(ctx, out.c_str());
}

JSModuleDef* ModuleLoader(JSContext* ctx, const char* moduleName, void* /*opaque*/) {
    if (!moduleName) return nullptr;
    if (std::strcmp(moduleName, "reze") == 0) {
        return vm_internal::RegisterRezeModule(ctx, "reze");
    }

    std::ifstream f(moduleName, std::ios::binary);
    if (!f.is_open()) {
        JS_ThrowReferenceError(ctx, "Could not load JS module '%s'", moduleName);
        return nullptr;
    }

    std::ostringstream ss;
    ss << f.rdbuf();
    const std::string source = ss.str();

    JSValue funcVal = JS_Eval(ctx, source.c_str(), source.size(), moduleName,
                              JS_EVAL_TYPE_MODULE | JS_EVAL_FLAG_COMPILE_ONLY);
    if (JS_IsException(funcVal)) {
        return nullptr;
    }

    auto* mod = static_cast<JSModuleDef*>(JS_VALUE_GET_PTR(funcVal));
    JS_FreeValue(ctx, funcVal);
    return mod;
}

// ============================================================================
// Disk Storage Implementation (`<cstrike>/addons/reze/data/storage.json`)
// ============================================================================

std::filesystem::path GetStorageFilePath() {
    namespace fs = std::filesystem;
    std::string cstrike = engine::GetCstrikeDir();
    if (cstrike.empty()) {
        fs::path p(g_scriptsDir);
        return p.parent_path() / "data" / "storage.json";
    }
    return fs::path(cstrike) / "addons" / "reze" / "data" / "storage.json";
}

// Moves a corrupt storage.json aside to `<path>.corrupt.<unix-ts>[.N]` so the
// next flush can start from a clean file instead of re-reading the bad data.
void BackupCorruptStorageFile(const std::filesystem::path& path) {
    namespace fs = std::filesystem;
    const auto ts = std::chrono::duration_cast<std::chrono::seconds>(
                        std::chrono::system_clock::now().time_since_epoch())
                        .count();
    fs::path backupPath = path.string() + ".corrupt." + std::to_string(ts);
    for (int suffix = 1; ; ++suffix) {
        std::error_code ecExists;
        if (!fs::exists(backupPath, ecExists)) break;
        backupPath = path.string() + ".corrupt." + std::to_string(ts) + "." + std::to_string(suffix);
    }

    std::error_code ec;
    fs::rename(path, backupPath, ec);
    if (ec) {
        // rename can fail (e.g. file still held open); fall back to a copy
        std::error_code ec2;
        fs::copy_file(path, backupPath, fs::copy_options::overwrite_existing, ec2);
        if (ec2) {
            const std::string msg = "[ReZE-JS ERROR] storage.json is corrupt and could NOT be backed up from " +
                                    path.string() + " to " + backupPath.string() + ": " + ec2.message() + "\n";
            engine::LogError(msg.c_str());
            return;
        }
    }
    const std::string msg = "[ReZE-JS ERROR] storage.json is corrupt; backed up to " + backupPath.string() +
                            " (continuing with empty storage)\n";
    engine::LogError(msg.c_str());
}

void EnsureStorageLoaded(JSContext* ctx) {
    if (g_storageLoaded || !ctx) return;
    g_storageLoaded = true;

    const auto path = GetStorageFilePath();
    std::string text;
    {
        // Scope the read so the file is closed before any rename/backup below
        // (a still-open ifstream would make fs::rename fail on some platforms).
        std::ifstream f(path, std::ios::binary);
        if (!f.is_open()) return;
        std::ostringstream ss;
        ss << f.rdbuf();
        text = ss.str();
    }
    if (text.empty()) return;

    JSValue root = JS_ParseJSON(ctx, text.c_str(), text.size(), "storage.json");
    if (JS_IsException(root)) {
        ClearPendingException(ctx);
        BackupCorruptStorageFile(path);
        return;
    }

    if (JS_IsObject(root)) {
        JSPropertyEnum* nsProps = nullptr;
        uint32_t nsCount = 0;
        if (JS_GetOwnPropertyNames(ctx, &nsProps, &nsCount, root, JS_GPN_STRING_MASK | JS_GPN_ENUM_ONLY) == 0) {
            for (uint32_t i = 0; i < nsCount; ++i) {
                const char* nsName = JS_AtomToCString(ctx, nsProps[i].atom);
                JSValue nsObj = JS_GetProperty(ctx, root, nsProps[i].atom);
                if (nsName && JS_IsObject(nsObj)) {
                    JSPropertyEnum* kProps = nullptr;
                    uint32_t kCount = 0;
                    if (JS_GetOwnPropertyNames(ctx, &kProps, &kCount, nsObj, JS_GPN_STRING_MASK | JS_GPN_ENUM_ONLY) == 0) {
                        auto& bucket = g_storageData[nsName];
                        for (uint32_t j = 0; j < kCount; ++j) {
                            const char* keyName = JS_AtomToCString(ctx, kProps[j].atom);
                            JSValue val = JS_GetProperty(ctx, nsObj, kProps[j].atom);
                            if (keyName) {
                                JSValue jsonStr = JS_JSONStringify(ctx, val, JS_UNDEFINED, JS_UNDEFINED);
                                if (JS_IsException(jsonStr)) {
                                    ClearPendingException(ctx);
                                } else if (JS_IsString(jsonStr)) {
                                    const char* raw = JS_ToCString(ctx, jsonStr);
                                    if (raw) {
                                        bucket[keyName] = raw;
                                        JS_FreeCString(ctx, raw);
                                    } else {
                                        ClearPendingException(ctx);
                                    }
                                }
                                JS_FreeValue(ctx, jsonStr);
                            }
                            if (keyName) JS_FreeCString(ctx, keyName);
                            JS_FreeValue(ctx, val);
                        }
                        JS_FreePropertyEnum(ctx, kProps, kCount);
                    }
                }
                if (nsName) JS_FreeCString(ctx, nsName);
                JS_FreeValue(ctx, nsObj);
            }
            JS_FreePropertyEnum(ctx, nsProps, nsCount);
        }
    } else {
        // storage.json holds a non-object (array/primitive) — treat as corrupt
        BackupCorruptStorageFile(path);
    }

    JS_FreeValue(ctx, root);
}

std::string EscapeJsonKey(const std::string& s) {
    std::string out;
    out.reserve(s.size() + 4);
    for (unsigned char c : s) {
        switch (c) {
            case '"': out += "\\\""; break;
            case '\\': out += "\\\\"; break;
            case '\n': out += "\\n"; break;
            case '\r': out += "\\r"; break;
            case '\t': out += "\\t"; break;
            default:
                if (c < 0x20) {
                    char buf[8];
                    std::snprintf(buf, sizeof(buf), "\\u%04x", static_cast<unsigned>(c));
                    out += buf;
                } else {
                    out.push_back(static_cast<char>(c));
                }
                break;
        }
    }
    return out;
}

void FlushStorageToDisk(bool force = false) {
    if (!g_storageDirty) return;
    // Throttle non-forced flushes (e.g. the 1Hz frame tick) to at most one disk
    // write per 15s so HLDS frame latency is never blocked on storage I/O.
    // Forced flushes (shutdown / map end / idle GC / round end) always run.
    if (!force && g_lastStorageFlushSec >= 0.0 &&
        (NowMonotonicSec() - g_lastStorageFlushSec) < 15.0) {
        return;
    }
    // NOTE: g_storageDirty is intentionally NOT cleared here — only after the
    // tmp write + rename both succeed, so a failed flush retries cleanly.

    namespace fs = std::filesystem;
    const fs::path path = GetStorageFilePath();
    std::error_code ec;
    fs::create_directories(path.parent_path(), ec);
    ec.clear();

    const fs::path tmpPath = path.string() + ".tmp";
    std::ofstream out(tmpPath, std::ios::binary | std::ios::trunc);
    if (!out.is_open()) {
        const std::string msg = "[ReZE-JS ERROR] Failed to open " + tmpPath.string() +
                                " for storage write; will retry later\n";
        engine::LogError(msg.c_str());
        return;
    }

    out << "{\n";
    bool firstNs = true;
    for (const auto& [ns, kv] : g_storageData) {
        if (!firstNs) out << ",\n";
        firstNs = false;
        out << "  \"" << EscapeJsonKey(ns) << "\": {";
        bool firstKey = true;
        for (const auto& [k, rawJson] : kv) {
            if (!firstKey) out << ",";
            firstKey = false;
            out << "\n    \"" << EscapeJsonKey(k) << "\": " << rawJson;
        }
        if (!kv.empty()) out << "\n  ";
        out << "}";
    }
    out << "\n}\n";
    out.flush();
    // close() itself can fail (ENOSPC on flush), so check the stream state
    // both before and after closing.
    const bool writeOk = out.good();
    out.close();
    if (!writeOk || out.fail()) {
        std::error_code ecRemove;
        fs::remove(tmpPath, ecRemove);
        const std::string msg = "[ReZE-JS ERROR] Failed writing storage to " + tmpPath.string() +
                                "; will retry later\n";
        engine::LogError(msg.c_str());
        return;
    }

    std::error_code renEc;
    fs::rename(tmpPath, path, renEc);
    if (renEc) {
        std::error_code ecRemove;
        fs::remove(tmpPath, ecRemove);
        const std::string msg = "[ReZE-JS ERROR] Failed to rename " + tmpPath.string() + " to " +
                                path.string() + ": " + renEc.message() + "; will retry later\n";
        engine::LogError(msg.c_str());
        return;
    }

    g_storageDirty = false;
    g_lastStorageFlushSec = NowMonotonicSec();
}

// ============================================================================
// Event Dispatch Helpers
// ============================================================================

JSValue JsCancelEvent(JSContext* ctx, JSValueConst thisVal, int /*argc*/, JSValueConst* /*argv*/) {
    JS_SetPropertyStr(ctx, thisVal, "cancelled", JS_TRUE);
    return JS_UNDEFINED;
}

JSValue MakeCancellableObject(JSContext* ctx) {
    JSValue obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, obj, "cancelled", JS_FALSE);
    JS_SetPropertyStr(ctx, obj, "cancel", JS_NewCFunction(ctx, JsCancelEvent, "cancel", 0));
    return obj;
}

bool HasListeners(const VmContextState* state, const char* eventName) {
    if (!state) return false;
    auto it = state->listeners.find(eventName);
    return it != state->listeners.end() && !it->second.empty();
}

void DispatchRaw(VmContextState* state, const char* eventName, int argc, JSValueConst* argv) {
    if (!state || !state->ctx) return;
    auto it = state->listeners.find(eventName);
    if (it == state->listeners.end() || it->second.empty()) return;

    JSContext* ctx = state->ctx;
    // Duplicate listener list so listeners may safely unsubscribe during dispatch
    std::vector<JSValue> fns;
    fns.reserve(it->second.size());
    for (const auto& l : it->second) {
        fns.push_back(JS_DupValue(ctx, l.fn));
    }

    JsDispatchGuard dispatchGuard;
    const double t0 = NowMonotonicSec();
    WatchdogGuard eventWd(kEventDispatchWatchdogSec);
    for (JSValue fn : fns) {
        if (!g_active || g_active->ctx != ctx) break;
        if (eventWd.Tripped()) break; // aggregate per-event budget exhausted
        WatchdogGuard wd(kCallbackWatchdogSec);
        if (wd.Tripped() || eventWd.Tripped()) break; // outer watchdog already tripped
        JSValue ret = JS_Call(ctx, fn, JS_UNDEFINED, argc, argv);
        if (JS_IsException(ret)) {
            ReportException(ctx, eventName);
        }
        JS_FreeValue(ctx, ret);
        if (!wd.Tripped() && !eventWd.Tripped()) {
            DrainPendingJobs(ctx);
        }
        if (eventWd.Tripped()) break;
    }

    for (JSValue fn : fns) {
        JS_FreeValue(ctx, fn);
    }

    const double elapsedMs = (NowMonotonicSec() - t0) * 1000.0;
    ++g_stats.eventsDispatched;
    if (elapsedMs > g_stats.peakEventMs) {
        g_stats.peakEventMs = elapsedMs;
    }
}

HookResult ReadCancelledResult(JSContext* ctx, JSValueConst evObj) {
    JSValue cancelled = JS_GetPropertyStr(ctx, evObj, "cancelled");
    if (JS_IsException(cancelled)) {
        ClearPendingException(ctx);
        JS_FreeValue(ctx, cancelled);
        return HookResult::Continue;
    }
    const int b = JS_ToBool(ctx, cancelled);
    if (b < 0) ClearPendingException(ctx);
    JS_FreeValue(ctx, cancelled);
    return b > 0 ? HookResult::Supercede : HookResult::Continue;
}

void ReadFloatProp(JSContext* ctx, JSValueConst obj, const char* key, float& ioVal) {
    JSValue v = JS_GetPropertyStr(ctx, obj, key);
    if (JS_IsException(v)) {
        ClearPendingException(ctx);
        JS_FreeValue(ctx, v);
        return;
    }
    double d = 0.0;
    if (JS_ToFloat64(ctx, &d, v) == 0) {
        ioVal = static_cast<float>(d);
    } else {
        ClearPendingException(ctx);
    }
    JS_FreeValue(ctx, v);
}

void ReadBoolProp(JSContext* ctx, JSValueConst obj, const char* key, bool& ioVal) {
    JSValue v = JS_GetPropertyStr(ctx, obj, key);
    if (JS_IsException(v)) {
        ClearPendingException(ctx);
        JS_FreeValue(ctx, v);
        return;
    }
    if (!JS_IsUndefined(v)) {
        const int b = JS_ToBool(ctx, v);
        if (b < 0) {
            ClearPendingException(ctx);
        } else {
            ioVal = b != 0;
        }
    }
    JS_FreeValue(ctx, v);
}

void ReadIntProp(JSContext* ctx, JSValueConst obj, const char* key, int& ioVal) {
    JSValue v = JS_GetPropertyStr(ctx, obj, key);
    if (JS_IsException(v)) {
        ClearPendingException(ctx);
        JS_FreeValue(ctx, v);
        return;
    }
    int32_t i = 0;
    if (JS_ToInt32(ctx, &i, v) == 0) {
        ioVal = i;
    } else {
        ClearPendingException(ctx);
    }
    JS_FreeValue(ctx, v);
}

void ReadStringProp(JSContext* ctx, JSValueConst obj, const char* key, std::string& ioVal) {
    JSValue v = JS_GetPropertyStr(ctx, obj, key);
    if (JS_IsException(v)) {
        ClearPendingException(ctx);
        JS_FreeValue(ctx, v);
        return;
    }
    if (JS_IsString(v)) {
        const char* s = JS_ToCString(ctx, v);
        if (s) {
            ioVal = s;
            JS_FreeCString(ctx, s);
        } else {
            ClearPendingException(ctx);
        }
    }
    JS_FreeValue(ctx, v);
}

} // namespace

// ============================================================================
// Internal VM Bridge Functions (called by js_bindings.cpp)
// ============================================================================

namespace vm_internal {

uint64_t AddEventListener(JSContext* ctx, const std::string& eventName, JSValue fn) {
    VmContextState* state = GetCtxState(ctx);
    if (!state) return 0;
    const uint64_t id = state->nextListenerId++;
    state->listeners[eventName].push_back(EventListener{id, JS_DupValue(ctx, fn)});
    return id;
}

bool RemoveEventListenerById(JSContext* ctx, const std::string& eventName, uint64_t listenerId) {
    VmContextState* state = GetCtxState(ctx);
    if (!state) return false;
    auto it = state->listeners.find(eventName);
    if (it == state->listeners.end()) return false;
    auto& vec = it->second;
    for (auto vit = vec.begin(); vit != vec.end(); ++vit) {
        if (vit->id == listenerId) {
            JS_FreeValue(ctx, vit->fn);
            vec.erase(vit);
            return true;
        }
    }
    return false;
}

bool RemoveEventListenerByFn(JSContext* ctx, const std::string& eventName, JSValueConst fn) {
    VmContextState* state = GetCtxState(ctx);
    if (!state) return false;
    auto it = state->listeners.find(eventName);
    if (it == state->listeners.end()) return false;
    auto& vec = it->second;
    bool removed = false;
    for (auto vit = vec.begin(); vit != vec.end();) {
        if (JS_IsStrictEqual(ctx, vit->fn, fn)) {
            JS_FreeValue(ctx, vit->fn);
            vit = vec.erase(vit);
            removed = true;
        } else {
            ++vit;
        }
    }
    return removed;
}

void RegisterJsCommand(JSContext* ctx, const std::string& cmdName, JSValue fn) {
    VmContextState* state = GetCtxState(ctx);
    if (!state || cmdName.empty()) return;

    const std::string lower = ToLowerStr(cmdName);
    auto it = state->serverCommands.find(lower);
    if (it != state->serverCommands.end()) {
        JS_FreeValue(ctx, it->second);
        it->second = JS_DupValue(ctx, fn);
    } else {
        state->serverCommands.emplace(lower, JS_DupValue(ctx, fn));
    }
    engine::RegisterServerCommand(cmdName.c_str());
}

uint32_t AddTimer(JSContext* ctx, JSValue fn, double delayMs, bool repeat) {
    VmContextState* state = GetCtxState(ctx);
    if (!state) return 0;

    const double delaySec = std::max(0.0, delayMs / 1000.0);
    const double nowSec = g_lastFrameTime > 0.0 ? g_lastFrameTime : NowMonotonicSec();

    TimerEntry t{};
    t.id = state->nextTimerId++;
    t.intervalSec = std::max(0.001, delaySec);
    t.nextFireSec = nowSec + delaySec;
    t.repeat = repeat;
    t.cancelled = false;
    t.fn = JS_DupValue(ctx, fn);
    state->timers.push_back(t);
    return t.id;
}

void CancelTimer(JSContext* ctx, uint32_t timerId) {
    VmContextState* state = GetCtxState(ctx);
    if (!state) return;
    for (auto& t : state->timers) {
        if (t.id == timerId) {
            t.cancelled = true;
            break;
        }
    }
}

void RegisterMenuCallback(JSContext* ctx, int menuId, JSValue fn) {
    VmContextState* state = GetCtxState(ctx);
    if (!state || menuId <= 0) return;
    auto it = state->menuCallbacks.find(menuId);
    if (it != state->menuCallbacks.end()) {
        JS_FreeValue(ctx, it->second);
        it->second = JS_DupValue(ctx, fn);
    } else {
        state->menuCallbacks.emplace(menuId, JS_DupValue(ctx, fn));
    }
}

std::string StateGetJson(const std::string& key, bool& outFound) {
    auto it = g_hotState.find(key);
    if (it == g_hotState.end()) {
        outFound = false;
        return {};
    }
    outFound = true;
    return it->second;
}

void StateSetJson(const std::string& key, const std::string& jsonStr) {
    g_hotState[key] = jsonStr;
}

bool StateDelete(const std::string& key) {
    return g_hotState.erase(key) > 0;
}

bool StateHas(const std::string& key) {
    return g_hotState.find(key) != g_hotState.end();
}

void StateClear() {
    g_hotState.clear();
}

std::string StorageLoadJson(const std::string& ns, const std::string& key, bool& outFound) {
    if (g_active && g_active->ctx) {
        EnsureStorageLoaded(g_active->ctx);
    }
    auto nsIt = g_storageData.find(ns);
    if (nsIt == g_storageData.end()) {
        outFound = false;
        return {};
    }
    auto kIt = nsIt->second.find(key);
    if (kIt == nsIt->second.end()) {
        outFound = false;
        return {};
    }
    outFound = true;
    return kIt->second;
}

bool StorageSaveJson(const std::string& ns, const std::string& key, const std::string& jsonStr) {
    if (g_active && g_active->ctx) {
        EnsureStorageLoaded(g_active->ctx);
    }
    g_storageData[ns][key] = jsonStr;
    g_storageDirty = true;
    return true;
}

bool StorageRemove(const std::string& ns, const std::string& key) {
    if (g_active && g_active->ctx) {
        EnsureStorageLoaded(g_active->ctx);
    }
    auto nsIt = g_storageData.find(ns);
    if (nsIt == g_storageData.end()) return false;
    const bool erased = nsIt->second.erase(key) > 0;
    if (erased) {
        if (nsIt->second.empty()) {
            g_storageData.erase(nsIt);
        }
        g_storageDirty = true;
    }
    return erased;
}

double PerfNowMs() {
    return NowMonotonicSec() * 1000.0;
}

int PerfBegin(const std::string& label) {
    const int tok = g_nextPerfToken++;
    g_activeSamples[tok] = ActiveSample{label, PerfNowMs()};
    return tok;
}

double PerfEnd(int token) {
    auto it = g_activeSamples.find(token);
    if (it == g_activeSamples.end()) return 0.0;
    const double elapsed = PerfNowMs() - it->second.startMs;
    auto& entry = g_perfStats[it->second.label];
    ++entry.calls;
    entry.totalMs += elapsed;
    if (elapsed > entry.maxMs) entry.maxMs = elapsed;
    g_activeSamples.erase(it);
    return elapsed;
}

std::unordered_map<std::string, PerfEntry> PerfSnapshot() {
    return g_perfStats;
}

std::filesystem::path GetBaseCstrikePath() {
    namespace fs = std::filesystem;
    std::string baseStr = engine::GetCstrikeDir();
    if (baseStr.empty()) {
        baseStr = fs::path(g_scriptsDir).parent_path().string();
    }
    return fs::path(baseStr);
}

bool ResolveSafeRelativePath(const std::string& relPath, std::filesystem::path& outFull) {
    namespace fs = std::filesystem;
    if (relPath.empty() || relPath.find('\0') != std::string::npos) {
        return false;
    }
    if (relPath[0] == '/' || relPath[0] == '\\' || fs::path(relPath).is_absolute()) {
        return false;
    }
    const fs::path base = GetBaseCstrikePath();
    const fs::path candidate = base / relPath;
    if (!IsPathInsideDir(candidate, base)) {
        return false;
    }
    outFull = NormalizePathForContainment(candidate);
    return true;
}

bool ResolveSafeWritePath(const std::string& relPath, std::filesystem::path& outFull) {
    namespace fs = std::filesystem;
    if (relPath.empty() || relPath.find('\0') != std::string::npos) {
        return false;
    }
    if (relPath[0] == '/' || relPath[0] == '\\' || fs::path(relPath).is_absolute()) {
        return false;
    }
    const fs::path base = GetBaseCstrikePath();
    const fs::path dataRoot = base / "addons" / "reze" / "data";
    const fs::path candidate = base / relPath;
    if (!IsPathInsideDir(candidate, dataRoot)) {
        return false;
    }
    const fs::path normCandidate = NormalizePathForContainment(candidate);
    if (normCandidate == NormalizePathForContainment(dataRoot)) {
        return false;
    }
    outFull = normCandidate;
    return true;
}

} // namespace vm_internal

// ============================================================================
// Public VM Lifecycle (`namespace reze::vm`)
// ============================================================================

namespace vm {

bool Init(const std::string& scriptsDir) {
    if (g_rt) {
        Shutdown();
    }

    g_scriptsDir = scriptsDir;
    g_stats = VmStats{};
    g_stats.scriptsDir = scriptsDir;
    g_lastFrameTime = NowMonotonicSec();
    g_storageLoaded = false;
    g_storageDirty = false;
    g_lastStorageFlushSec = -1.0;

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
    JS_SetModuleLoaderFunc(g_rt, ModuleNormalize, ModuleLoader, nullptr);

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
    FlushStorageToDisk(true);

    if (g_active) {
        DestroyContextState(g_active);
        g_active = nullptr;
    }

    if (g_rt) {
        JS_RunGC(g_rt);
        JS_FreeRuntime(g_rt);
        g_rt = nullptr;
    }

    g_activeSamples.clear();
    g_perfStats.clear();
    g_hotState.clear();
    g_storageData.clear();
    g_storageLoaded = false;
    g_storageDirty = false;
    g_lastStorageFlushSec = -1.0;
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

    auto* candidate = new VmContextState();
    candidate->ctx = JS_NewContext(g_rt);
    if (!candidate->ctx) {
        delete candidate;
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
        g_stats.lastError = err;
        if (outError) *outError = err;
        return false;
    }

    EnsureStorageLoaded(candidate->ctx);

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
            JS_FreeValue(candidate->ctx, evalRes);
            // Execute any top-level promise jobs
            JSContext* jobCtx = nullptr;
            int guard = 0;
            while (guard++ < 1024) {
                const int rc = JS_ExecutePendingJob(g_rt, &jobCtx);
                if (rc == 0) break;
                if (rc < 0) {
                    ok = false;
                    errMsg = FormatJsException(jobCtx ? jobCtx : candidate->ctx);
                    break;
                }
            }
        }
        if (wd.Tripped() && ok) {
            ok = false;
            errMsg = "Script reload exceeded watchdog deadline";
        }
    }

    if (!ok) {
        ++g_stats.exceptionsCaught;
        g_stats.lastError = errMsg;
        if (outError) *outError = errMsg;
        std::string logMsg = "[ReZE-JS ERROR] Reload aborted (previous context preserved): " + errMsg + "\n";
        engine::LogError(logMsg.c_str());
        DestroyContextState(candidate);
        JS_RunGC(g_rt);
        return false;
    }

    // Candidate succeeded! Fire before_reload on old context and swap atomically.
    const bool wasActive = (g_active != nullptr);
    if (g_active) {
        DispatchRaw(g_active, "before_reload", 0, nullptr);
    }

    VmContextState* oldState = g_active;
    g_active = candidate;

    if (oldState) {
        DestroyContextState(oldState);
        JS_RunGC(g_rt);
    }

    if (wasActive) {
        ++g_stats.reloadCount;
    }
    g_stats.lastReloadMs = (NowMonotonicSec() - t0) * 1000.0;
    g_stats.lastError.clear();

    // Notify after_reload on the newly active context
    if (wasActive && HasListeners(g_active, "after_reload")) {
        JSValue arg = JS_NewUint32(g_active->ctx, g_stats.reloadCount);
        DispatchRaw(g_active, "after_reload", 1, &arg);
        JS_FreeValue(g_active->ctx, arg);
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
    g_lastFrameTime = nowSec;

    // 1. Pump due timers safely (callbacks may add or cancel timers)
    if (!g_active->timers.empty()) {
        std::vector<uint32_t> dueIds;
        for (const auto& t : g_active->timers) {
            if (!t.cancelled && nowSec >= t.nextFireSec) {
                dueIds.push_back(t.id);
            }
        }

        JSContext* ctx = g_active->ctx;
        for (uint32_t tid : dueIds) {
            if (!g_active || g_active->ctx != ctx) break; // reloaded mid-callback

            JSValue fnCopy = JS_UNDEFINED;
            for (auto& t : g_active->timers) {
                if (t.id == tid && !t.cancelled) {
                    fnCopy = JS_DupValue(ctx, t.fn);
                    if (t.repeat) {
                        t.nextFireSec = nowSec + t.intervalSec;
                    } else {
                        t.cancelled = true;
                    }
                    break;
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
            for (auto it = vec.begin(); it != vec.end();) {
                if (it->cancelled) {
                    JS_FreeValue(ctx, it->fn);
                    it = vec.erase(it);
                } else {
                    ++it;
                }
            }
        }
    }

    // 2. Drain any residual promise jobs
    if (g_active && g_active->ctx && JS_IsJobPending(g_rt)) {
        JsDispatchGuard dispatchGuard;
        WatchdogGuard wd(kCallbackWatchdogSec);
        DrainPendingJobs(g_active->ctx);
    }
}

void RunIdleGC() {
    FlushStorageToDisk(true);
    if (g_rt) {
        JS_RunGC(g_rt);
    }
}

VmStats GetStats() {
    VmStats s = g_stats;
    s.activeTimers = g_active ? g_active->timers.size() : 0;
    return s;
}

} // namespace vm

// ============================================================================
// Engine -> Script Event Dispatch (`namespace reze::events`)
// ============================================================================

namespace events {

void OnMapStart(const char* mapName) {
    if (!HasListeners(g_active, "map_start")) return;
    JSValue arg = JS_NewString(g_active->ctx, mapName ? mapName : "");
    DispatchRaw(g_active, "map_start", 1, &arg);
    JS_FreeValue(g_active->ctx, arg);
}

void OnMapEnd() {
    FlushStorageToDisk(true);
    if (HasListeners(g_active, "map_end")) {
        DispatchRaw(g_active, "map_end", 0, nullptr);
    }
    vm::RunIdleGC();
}

void OnFrameTick10Hz(double gameTime) {
    if (!HasListeners(g_active, "tick_10hz")) return;
    JSValue arg = JS_NewFloat64(g_active->ctx, gameTime);
    DispatchRaw(g_active, "tick_10hz", 1, &arg);
    JS_FreeValue(g_active->ctx, arg);
}

void OnFrameTick1Hz(double gameTime) {
    FlushStorageToDisk(false);
    if (!HasListeners(g_active, "tick_1hz")) return;
    JSValue arg = JS_NewFloat64(g_active->ctx, gameTime);
    DispatchRaw(g_active, "tick_1hz", 1, &arg);
    JS_FreeValue(g_active->ctx, arg);
}

void OnRoundStartPre(bool completeReset) {
    if (!HasListeners(g_active, "round_start_pre")) return;
    JSContext* ctx = g_active->ctx;
    JSValue ev = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, ev, "completeReset", JS_NewBool(ctx, completeReset));
    DispatchRaw(g_active, "round_start_pre", 1, &ev);
    JS_FreeValue(ctx, ev);
}

void OnRoundStart(bool completeReset) {
    if (!HasListeners(g_active, "round_start")) return;
    JSContext* ctx = g_active->ctx;
    JSValue ev = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, ev, "completeReset", JS_NewBool(ctx, completeReset));
    DispatchRaw(g_active, "round_start", 1, &ev);
    JS_FreeValue(ctx, ev);
}

HookResult OnRoundEnd(WinStatus status, int scenarioEvent, float& ioDelay) {
    FlushStorageToDisk(true);
    if (!HasListeners(g_active, "round_end")) return HookResult::Continue;
    JSContext* ctx = g_active->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "status", JS_NewInt32(ctx, static_cast<int>(status)));
    JS_SetPropertyStr(ctx, ev, "scenarioEvent", JS_NewInt32(ctx, scenarioEvent));
    JS_SetPropertyStr(ctx, ev, "delay", JS_NewFloat64(ctx, ioDelay));
    DispatchRaw(g_active, "round_end", 1, &ev);
    ReadFloatProp(ctx, ev, "delay", ioDelay);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

HookResult OnCheckWinConditions() {
    if (!HasListeners(g_active, "check_win_conditions")) return HookResult::Continue;
    JSContext* ctx = g_active->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    DispatchRaw(g_active, "check_win_conditions", 1, &ev);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

HookResult OnPlayerConnect(int playerId, const char* name, const char* ip) {
    if (!HasListeners(g_active, "player_connect")) return HookResult::Continue;
    JSContext* ctx = g_active->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "playerId", JS_NewInt32(ctx, playerId));
    JS_SetPropertyStr(ctx, ev, "name", JS_NewString(ctx, name ? name : ""));
    JS_SetPropertyStr(ctx, ev, "ip", JS_NewString(ctx, ip ? ip : ""));
    DispatchRaw(g_active, "player_connect", 1, &ev);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

void OnPlayerPutInServer(int playerId) {
    if (!HasListeners(g_active, "player_putinserver")) return;
    JSContext* ctx = g_active->ctx;
    JSValue p = vm_internal::WrapPlayer(ctx, playerId);
    DispatchRaw(g_active, "player_putinserver", 1, &p);
    JS_FreeValue(ctx, p);
}

void OnPlayerDisconnect(int playerId, const char* reason) {
    if (!HasListeners(g_active, "player_disconnect")) return;
    JSContext* ctx = g_active->ctx;
    JSValue ev = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, ev, "playerId", JS_NewInt32(ctx, playerId));
    JS_SetPropertyStr(ctx, ev, "reason", JS_NewString(ctx, reason ? reason : ""));
    DispatchRaw(g_active, "player_disconnect", 1, &ev);
    JS_FreeValue(ctx, ev);
}

void OnPlayerSpawn(int playerId) {
    if (!HasListeners(g_active, "player_spawn")) return;
    JSContext* ctx = g_active->ctx;
    JSValue p = vm_internal::WrapPlayer(ctx, playerId);
    DispatchRaw(g_active, "player_spawn", 1, &p);
    JS_FreeValue(ctx, p);
}

void OnPlayerKilled(int victim, int attacker, int inflictor, int gibMode, bool headshot) {
    if (!HasListeners(g_active, "player_killed")) return;
    JSContext* ctx = g_active->ctx;
    JSValue ev = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, ev, "victim", vm_internal::WrapPlayer(ctx, victim));
    JS_SetPropertyStr(ctx, ev, "attacker",
                      (attacker >= 1 && attacker <= kMaxPlayers) ? vm_internal::WrapPlayer(ctx, attacker) : JS_NULL);
    JS_SetPropertyStr(ctx, ev, "inflictor", JS_NewInt32(ctx, inflictor));
    JS_SetPropertyStr(ctx, ev, "gibMode", JS_NewInt32(ctx, gibMode));
    JS_SetPropertyStr(ctx, ev, "headshot", JS_NewBool(ctx, headshot));
    DispatchRaw(g_active, "player_killed", 1, &ev);
    JS_FreeValue(ctx, ev);
}

HookResult OnPlayerCanRespawn(int playerId, bool& outCanRespawn) {
    if (!HasListeners(g_active, "player_can_respawn")) return HookResult::Continue;
    JSContext* ctx = g_active->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "player", vm_internal::WrapPlayer(ctx, playerId));
    JS_SetPropertyStr(ctx, ev, "canRespawn", JS_NewBool(ctx, outCanRespawn));
    DispatchRaw(g_active, "player_can_respawn", 1, &ev);
    ReadBoolProp(ctx, ev, "canRespawn", outCanRespawn);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

HookResult OnPlayerResetMaxSpeed(int playerId, float& ioMaxSpeed) {
    if (!HasListeners(g_active, "player_reset_maxspeed")) return HookResult::Continue;
    JSContext* ctx = g_active->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "player", vm_internal::WrapPlayer(ctx, playerId));
    JS_SetPropertyStr(ctx, ev, "maxSpeed", JS_NewFloat64(ctx, ioMaxSpeed));
    DispatchRaw(g_active, "player_reset_maxspeed", 1, &ev);
    ReadFloatProp(ctx, ev, "maxSpeed", ioMaxSpeed);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

HookResult OnPlayerTraceAttack(int victim, int attacker, float& ioDamage, Vec3& ioDir, int hitgroup, int damageBits) {
    if (!HasListeners(g_active, "player_trace_attack")) return HookResult::Continue;
    JSContext* ctx = g_active->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "victim", vm_internal::WrapPlayer(ctx, victim));
    JS_SetPropertyStr(ctx, ev, "attacker",
                      (attacker >= 1 && attacker <= kMaxPlayers) ? vm_internal::WrapPlayer(ctx, attacker) : JS_NULL);
    JS_SetPropertyStr(ctx, ev, "damage", JS_NewFloat64(ctx, ioDamage));
    JS_SetPropertyStr(ctx, ev, "dir", vm_internal::MakeVec3Object(ctx, ioDir));
    JS_SetPropertyStr(ctx, ev, "hitgroup", JS_NewInt32(ctx, hitgroup));
    JS_SetPropertyStr(ctx, ev, "damageBits", JS_NewInt32(ctx, damageBits));
    DispatchRaw(g_active, "player_trace_attack", 1, &ev);
    ReadFloatProp(ctx, ev, "damage", ioDamage);
    JSValue dirVal = JS_GetPropertyStr(ctx, ev, "dir");
    vm_internal::ReadVec3Object(ctx, dirVal, ioDir);
    JS_FreeValue(ctx, dirVal);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

HookResult OnPlayerTakeDamage(int victim, int inflictor, int attacker, float& ioDamage, int damageBits, int hitgroup) {
    if (!HasListeners(g_active, "player_take_damage")) return HookResult::Continue;
    JSContext* ctx = g_active->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "victim", vm_internal::WrapPlayer(ctx, victim));
    JS_SetPropertyStr(ctx, ev, "inflictor", JS_NewInt32(ctx, inflictor));
    JS_SetPropertyStr(ctx, ev, "attacker",
                      (attacker >= 1 && attacker <= kMaxPlayers) ? vm_internal::WrapPlayer(ctx, attacker) : JS_NULL);
    JS_SetPropertyStr(ctx, ev, "damage", JS_NewFloat64(ctx, ioDamage));
    JS_SetPropertyStr(ctx, ev, "damageBits", JS_NewInt32(ctx, damageBits));
    JS_SetPropertyStr(ctx, ev, "hitgroup", JS_NewInt32(ctx, hitgroup));
    DispatchRaw(g_active, "player_take_damage", 1, &ev);
    ReadFloatProp(ctx, ev, "damage", ioDamage);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

HookResult OnPlayerTakeDamageImpulse(int victim, int attacker, float& ioKnockbackForce, float& ioVelModifier) {
    if (!HasListeners(g_active, "player_take_damage_impulse")) return HookResult::Continue;
    JSContext* ctx = g_active->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "victim", vm_internal::WrapPlayer(ctx, victim));
    JS_SetPropertyStr(ctx, ev, "attacker",
                      (attacker >= 1 && attacker <= kMaxPlayers) ? vm_internal::WrapPlayer(ctx, attacker) : JS_NULL);
    JS_SetPropertyStr(ctx, ev, "knockbackForce", JS_NewFloat64(ctx, ioKnockbackForce));
    JS_SetPropertyStr(ctx, ev, "velModifier", JS_NewFloat64(ctx, ioVelModifier));
    DispatchRaw(g_active, "player_take_damage_impulse", 1, &ev);
    ReadFloatProp(ctx, ev, "knockbackForce", ioKnockbackForce);
    ReadFloatProp(ctx, ev, "velModifier", ioVelModifier);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

HookResult OnPlayerJumpPre(int playerId, Vec3& ioVelocity, int flags, int oldButtons) {
    if (!HasListeners(g_active, "player_jump_pre")) return HookResult::Continue;
    JSContext* ctx = g_active->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "player", vm_internal::WrapPlayer(ctx, playerId));
    JS_SetPropertyStr(ctx, ev, "velocity", vm_internal::MakeVec3Object(ctx, ioVelocity));
    JS_SetPropertyStr(ctx, ev, "flags", JS_NewInt32(ctx, flags));
    JS_SetPropertyStr(ctx, ev, "oldButtons", JS_NewInt32(ctx, oldButtons));
    DispatchRaw(g_active, "player_jump_pre", 1, &ev);
    JSValue velVal = JS_GetPropertyStr(ctx, ev, "velocity");
    vm_internal::ReadVec3Object(ctx, velVal, ioVelocity);
    JS_FreeValue(ctx, velVal);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

void OnPlayerJumpPost(int playerId, const Vec3& velocity, int flags) {
    if (!HasListeners(g_active, "player_jump_post")) return;
    JSContext* ctx = g_active->ctx;
    JSValue ev = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, ev, "player", vm_internal::WrapPlayer(ctx, playerId));
    JS_SetPropertyStr(ctx, ev, "velocity", vm_internal::MakeVec3Object(ctx, velocity));
    JS_SetPropertyStr(ctx, ev, "flags", JS_NewInt32(ctx, flags));
    DispatchRaw(g_active, "player_jump_post", 1, &ev);
    JS_FreeValue(ctx, ev);
}

HookResult OnWeaponDeploy(int playerId, int weaponEnt, int weaponId, std::string& ioViewModel, std::string& ioWeaponModel) {
    if (!HasListeners(g_active, "weapon_deploy")) return HookResult::Continue;
    JSContext* ctx = g_active->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "player", vm_internal::WrapPlayer(ctx, playerId));
    JS_SetPropertyStr(ctx, ev, "weaponEnt", JS_NewInt32(ctx, weaponEnt));
    JS_SetPropertyStr(ctx, ev, "weaponId", JS_NewInt32(ctx, weaponId));
    JS_SetPropertyStr(ctx, ev, "viewModel", JS_NewString(ctx, ioViewModel.c_str()));
    JS_SetPropertyStr(ctx, ev, "weaponModel", JS_NewString(ctx, ioWeaponModel.c_str()));
    DispatchRaw(g_active, "weapon_deploy", 1, &ev);
    ReadStringProp(ctx, ev, "viewModel", ioViewModel);
    ReadStringProp(ctx, ev, "weaponModel", ioWeaponModel);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

void OnWeaponReload(int playerId, int weaponEnt, int weaponId) {
    if (!HasListeners(g_active, "weapon_reload")) return;
    JSContext* ctx = g_active->ctx;
    JSValue ev = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, ev, "player", vm_internal::WrapPlayer(ctx, playerId));
    JS_SetPropertyStr(ctx, ev, "weaponEnt", JS_NewInt32(ctx, weaponEnt));
    JS_SetPropertyStr(ctx, ev, "weaponId", JS_NewInt32(ctx, weaponId));
    DispatchRaw(g_active, "weapon_reload", 1, &ev);
    JS_FreeValue(ctx, ev);
}

HookResult OnGrenadeThrow(int playerId, int grenadeEnt, GrenadeSlot slot, float& ioFuseTime) {
    if (!HasListeners(g_active, "grenade_throw")) return HookResult::Continue;
    JSContext* ctx = g_active->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "player", vm_internal::WrapPlayer(ctx, playerId));
    JS_SetPropertyStr(ctx, ev, "grenadeEnt", JS_NewInt32(ctx, grenadeEnt));
    JS_SetPropertyStr(ctx, ev, "slot", JS_NewInt32(ctx, static_cast<int>(slot)));
    JS_SetPropertyStr(ctx, ev, "fuseTime", JS_NewFloat64(ctx, ioFuseTime));
    DispatchRaw(g_active, "grenade_throw", 1, &ev);
    ReadFloatProp(ctx, ev, "fuseTime", ioFuseTime);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

HookResult OnGrenadeExplode(int ownerId, int grenadeEnt, GrenadeSlot slot, const Vec3& origin) {
    if (!HasListeners(g_active, "grenade_explode")) return HookResult::Continue;
    JSContext* ctx = g_active->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "owner",
                      (ownerId >= 1 && ownerId <= kMaxPlayers) ? vm_internal::WrapPlayer(ctx, ownerId) : JS_NULL);
    JS_SetPropertyStr(ctx, ev, "grenadeEnt", JS_NewInt32(ctx, grenadeEnt));
    JS_SetPropertyStr(ctx, ev, "slot", JS_NewInt32(ctx, static_cast<int>(slot)));
    JS_SetPropertyStr(ctx, ev, "origin", vm_internal::MakeVec3Object(ctx, origin));
    DispatchRaw(g_active, "grenade_explode", 1, &ev);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

HookResult OnClientCommand(int playerId, const char* cmd, const char* args) {
    if (!HasListeners(g_active, "client_command")) return HookResult::Continue;
    JSContext* ctx = g_active->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "player", vm_internal::WrapPlayer(ctx, playerId));
    JS_SetPropertyStr(ctx, ev, "command", JS_NewString(ctx, cmd ? cmd : ""));
    JS_SetPropertyStr(ctx, ev, "args", JS_NewString(ctx, args ? args : ""));
    DispatchRaw(g_active, "client_command", 1, &ev);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

HookResult OnShowVguiMenu(int playerId, int menuId) {
    if (!HasListeners(g_active, "show_vgui_menu")) return HookResult::Continue;
    JSContext* ctx = g_active->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "player", vm_internal::WrapPlayer(ctx, playerId));
    JS_SetPropertyStr(ctx, ev, "menuId", JS_NewInt32(ctx, menuId));
    DispatchRaw(g_active, "show_vgui_menu", 1, &ev);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

HookResult OnChooseTeam(int playerId, int& ioSlot) {
    if (!HasListeners(g_active, "choose_team")) return HookResult::Continue;
    JSContext* ctx = g_active->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "player", vm_internal::WrapPlayer(ctx, playerId));
    JS_SetPropertyStr(ctx, ev, "slot", JS_NewInt32(ctx, ioSlot));
    DispatchRaw(g_active, "choose_team", 1, &ev);
    ReadIntProp(ctx, ev, "slot", ioSlot);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

HookResult OnHasRestrictItem(int playerId, int itemId, int restType, bool& outRestricted) {
    if (!HasListeners(g_active, "has_restrict_item")) return HookResult::Continue;
    JSContext* ctx = g_active->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "player", vm_internal::WrapPlayer(ctx, playerId));
    JS_SetPropertyStr(ctx, ev, "itemId", JS_NewInt32(ctx, itemId));
    JS_SetPropertyStr(ctx, ev, "restType", JS_NewInt32(ctx, restType));
    JS_SetPropertyStr(ctx, ev, "restricted", JS_NewBool(ctx, outRestricted));
    DispatchRaw(g_active, "has_restrict_item", 1, &ev);
    ReadBoolProp(ctx, ev, "restricted", outRestricted);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

HookResult OnCanHavePlayerItem(int playerId, int itemId, bool& outCanHave) {
    if (!HasListeners(g_active, "can_have_player_item")) return HookResult::Continue;
    JSContext* ctx = g_active->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "player", vm_internal::WrapPlayer(ctx, playerId));
    JS_SetPropertyStr(ctx, ev, "itemId", JS_NewInt32(ctx, itemId));
    JS_SetPropertyStr(ctx, ev, "canHave", JS_NewBool(ctx, outCanHave));
    DispatchRaw(g_active, "can_have_player_item", 1, &ev);
    ReadBoolProp(ctx, ev, "canHave", outCanHave);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

HookResult OnPlayerBlind(int playerId, float untilTime, float holdTime, float fadeTime, int alpha) {
    if (!HasListeners(g_active, "player_blind")) return HookResult::Continue;
    JSContext* ctx = g_active->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "player", vm_internal::WrapPlayer(ctx, playerId));
    JS_SetPropertyStr(ctx, ev, "untilTime", JS_NewFloat64(ctx, untilTime));
    JS_SetPropertyStr(ctx, ev, "holdTime", JS_NewFloat64(ctx, holdTime));
    JS_SetPropertyStr(ctx, ev, "fadeTime", JS_NewFloat64(ctx, fadeTime));
    JS_SetPropertyStr(ctx, ev, "alpha", JS_NewInt32(ctx, alpha));
    DispatchRaw(g_active, "player_blind", 1, &ev);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

void OnMenuResponse(int playerId, int menuId, int itemIndex, const char* itemId) {
    if (!g_active || !g_active->ctx) return;
    JSContext* ctx = g_active->ctx;

    // 1. Fire per-menu onSelect callback if registered
    auto cbIt = g_active->menuCallbacks.find(menuId);
    if (cbIt != g_active->menuCallbacks.end()) {
        JSValue fn = cbIt->second;
        g_active->menuCallbacks.erase(cbIt);

        JSValue args[2] = {
            JS_NewInt32(ctx, itemIndex),
            JS_NewString(ctx, itemId ? itemId : "")
        };
        {
            JsDispatchGuard dispatchGuard;
            WatchdogGuard wd(kCallbackWatchdogSec);
            JSValue ret = JS_Call(ctx, fn, JS_UNDEFINED, 2, args);
            if (JS_IsException(ret)) {
                ReportException(ctx, "menu_onSelect");
            }
            JS_FreeValue(ctx, ret);
            if (!wd.Tripped()) {
                DrainPendingJobs(ctx);
            }
        }
        JS_FreeValue(ctx, args[0]);
        JS_FreeValue(ctx, args[1]);
        JS_FreeValue(ctx, fn);
    }

    // 2. Fire global menu_response listeners
    if (HasListeners(g_active, "menu_response")) {
        JSValue ev = JS_NewObject(ctx);
        JS_SetPropertyStr(ctx, ev, "player", vm_internal::WrapPlayer(ctx, playerId));
        JS_SetPropertyStr(ctx, ev, "menuId", JS_NewInt32(ctx, menuId));
        JS_SetPropertyStr(ctx, ev, "itemIndex", JS_NewInt32(ctx, itemIndex));
        JS_SetPropertyStr(ctx, ev, "itemId", JS_NewString(ctx, itemId ? itemId : ""));
        DispatchRaw(g_active, "menu_response", 1, &ev);
        JS_FreeValue(ctx, ev);
    }
}

void OnMenuClosed(int playerId, int menuId) {
    (void)playerId;
    if (!g_active || !g_active->ctx || menuId <= 0) return;
    auto cbIt = g_active->menuCallbacks.find(menuId);
    if (cbIt != g_active->menuCallbacks.end()) {
        JS_FreeValue(g_active->ctx, cbIt->second);
        g_active->menuCallbacks.erase(cbIt);
    }
}

bool OnServerCommand(const char* cmd, const std::vector<std::string>& args) {
    if (!cmd || !g_active || !g_active->ctx) return false;
    const std::string lower = ToLowerStr(cmd);

    auto it = g_active->serverCommands.find(lower);
    if (it == g_active->serverCommands.end()) {
        return false;
    }

    JSContext* ctx = g_active->ctx;
    JSValue fn = JS_DupValue(ctx, it->second);
    JSValue jsArgs = JS_NewArray(ctx);
    for (size_t i = 0; i < args.size(); ++i) {
        JS_SetPropertyUint32(ctx, jsArgs, static_cast<uint32_t>(i), JS_NewString(ctx, args[i].c_str()));
    }

    {
        JsDispatchGuard dispatchGuard;
        const bool isSelftestCmd = (lower == "reze_standalone_selftest" || lower == "reze_native_selftest");
        const double cmdWatchdogSec = isSelftestCmd ? kReloadWatchdogSec : (kCallbackWatchdogSec * 4.0);
        WatchdogGuard wd(cmdWatchdogSec); // 20ms for diagnostic dumps, 250ms for full selftest suites
        JSValue ret = JS_Call(ctx, fn, JS_UNDEFINED, 1, &jsArgs);
        if (JS_IsException(ret)) {
            ReportException(ctx, cmd);
        }
        JS_FreeValue(ctx, ret);
        if (!wd.Tripped()) {
            DrainPendingJobs(ctx);
        }
    }

    JS_FreeValue(ctx, jsArgs);
    JS_FreeValue(ctx, fn);
    return true;
}

HookResult OnEntityUse(int ent, int caller, int activator, int useType, float value) {
    if (!HasListeners(g_active, "entity_use")) return HookResult::Continue;
    JSContext* ctx = g_active->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "entity", vm_internal::WrapEntity(ctx, ent));
    JS_SetPropertyStr(ctx, ev, "caller", JS_NewInt32(ctx, caller));
    JS_SetPropertyStr(ctx, ev, "activator", JS_NewInt32(ctx, activator));
    JS_SetPropertyStr(ctx, ev, "useType", JS_NewInt32(ctx, useType));
    JS_SetPropertyStr(ctx, ev, "value", JS_NewFloat64(ctx, value));
    DispatchRaw(g_active, "entity_use", 1, &ev);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

HookResult OnEntityTouch(int ent, int other) {
    if (!HasListeners(g_active, "entity_touch")) return HookResult::Continue;
    JSContext* ctx = g_active->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "entity", vm_internal::WrapEntity(ctx, ent));
    JS_SetPropertyStr(ctx, ev, "other", JS_NewInt32(ctx, other));
    DispatchRaw(g_active, "entity_touch", 1, &ev);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

HookResult OnEntityBreakableDamage(int ent, int inflictor, int attacker, float& ioDamage, int damageBits) {
    if (!HasListeners(g_active, "entity_breakable_damage")) return HookResult::Continue;
    JSContext* ctx = g_active->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "entity", vm_internal::WrapEntity(ctx, ent));
    JS_SetPropertyStr(ctx, ev, "inflictor", JS_NewInt32(ctx, inflictor));
    JS_SetPropertyStr(ctx, ev, "attacker",
                      (attacker >= 1 && attacker <= kMaxPlayers) ? vm_internal::WrapPlayer(ctx, attacker) : JS_NULL);
    JS_SetPropertyStr(ctx, ev, "damage", JS_NewFloat64(ctx, ioDamage));
    JS_SetPropertyStr(ctx, ev, "damageBits", JS_NewInt32(ctx, damageBits));
    DispatchRaw(g_active, "entity_breakable_damage", 1, &ev);
    ReadFloatProp(ctx, ev, "damage", ioDamage);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

HookResult OnBossDamage(int ent, int inflictor, int attacker, float& ioDamage, int damageBits) {
    if (!HasListeners(g_active, "boss_damage")) return HookResult::Continue;
    JSContext* ctx = g_active->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "entity", vm_internal::WrapEntity(ctx, ent));
    JS_SetPropertyStr(ctx, ev, "inflictor", JS_NewInt32(ctx, inflictor));
    JS_SetPropertyStr(ctx, ev, "attacker",
                      attacker > 0 ? vm_internal::WrapPlayer(ctx, attacker) : JS_NULL);
    JS_SetPropertyStr(ctx, ev, "damage", JS_NewFloat64(ctx, ioDamage));
    JS_SetPropertyStr(ctx, ev, "damageBits", JS_NewInt32(ctx, damageBits));
    DispatchRaw(g_active, "boss_damage", 1, &ev);
    ReadFloatProp(ctx, ev, "damage", ioDamage);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

void OnEntityBreakableKilled(int ent, int attacker) {
    if (!HasListeners(g_active, "entity_breakable_killed")) return;
    JSContext* ctx = g_active->ctx;
    JSValue ev = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, ev, "entity", vm_internal::WrapEntity(ctx, ent));
    JS_SetPropertyStr(ctx, ev, "attacker",
                      (attacker >= 1 && attacker <= kMaxPlayers) ? vm_internal::WrapPlayer(ctx, attacker) : JS_NULL);
    DispatchRaw(g_active, "entity_breakable_killed", 1, &ev);
    JS_FreeValue(ctx, ev);
}

void OnGameText(int ent, int activator, const char* targetname, const char* message, float holdTime) {
    if (!HasListeners(g_active, "game_text")) return;
    JSContext* ctx = g_active->ctx;
    JSValue ev = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, ev, "entity", vm_internal::WrapEntity(ctx, ent));
    JS_SetPropertyStr(ctx, ev, "activator", JS_NewInt32(ctx, activator));
    JS_SetPropertyStr(ctx, ev, "targetname", JS_NewString(ctx, targetname ? targetname : ""));
    JS_SetPropertyStr(ctx, ev, "message", JS_NewString(ctx, message ? message : ""));
    JS_SetPropertyStr(ctx, ev, "holdTime", JS_NewFloat64(ctx, holdTime));
    DispatchRaw(g_active, "game_text", 1, &ev);
    JS_FreeValue(ctx, ev);
}

void OnLaserHit(int laserId, const char* tag, int playerId, const Vec3& hitPos, const Vec3& velocity, bool ducking) {
    if (!HasListeners(g_active, "laser_hit")) return;
    JSContext* ctx = g_active->ctx;
    JSValue ev = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, ev, "laserId", JS_NewInt32(ctx, laserId));
    JS_SetPropertyStr(ctx, ev, "tag", JS_NewString(ctx, tag ? tag : ""));
    JS_SetPropertyStr(ctx, ev, "player", vm_internal::WrapPlayer(ctx, playerId));
    JS_SetPropertyStr(ctx, ev, "hitPos", vm_internal::MakeVec3Object(ctx, hitPos));
    JS_SetPropertyStr(ctx, ev, "velocity", vm_internal::MakeVec3Object(ctx, velocity));
    JS_SetPropertyStr(ctx, ev, "ducking", JS_NewBool(ctx, ducking));
    DispatchRaw(g_active, "laser_hit", 1, &ev);
    JS_FreeValue(ctx, ev);
}

} // namespace events

} // namespace reze
