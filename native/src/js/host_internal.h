#pragma once

#include "engine_api.h"
#include "quickjs.h"

#include <cstddef>
#include <cstdint>
#include <filesystem>
#include <functional>
#include <string>
#include <string_view>
#include <unordered_map>
#include <unordered_set>
#include <vector>

namespace reze::vm_internal {

struct PerfEntry {
    uint64_t calls = 0;
    double totalMs = 0.0;
    double maxMs = 0.0;
    double p95Ms = 0.0;
    double p99Ms = 0.0;
};

JSModuleDef* RegisterRezeModule(JSContext* ctx, const char* moduleName);
void RegisterPlayerAndEntityClasses(JSRuntime* rt);
JSValue WrapPlayer(JSContext* ctx, int playerId);
JSValue WrapEntity(JSContext* ctx, int entId);
JSValue MakeVec3Object(JSContext* ctx, const Vec3& v);
bool ReadVec3Object(JSContext* ctx, JSValueConst val, Vec3& out);
bool ReadStrictVec3Object(JSContext* ctx, JSValueConst val, Vec3& out);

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
bool IsReloadCandidate(JSContext* ctx);
bool IsReloadCandidateForeignEntity(JSContext* ctx, int entityId);
JSValue RejectReloadCandidateMutation(JSContext* ctx, const char* operation);
void RecordFileMutation(const std::filesystem::path& path);
void BeginReloadTransaction();
void CommitReloadTransaction();
void RollbackReloadTransaction();
void RecordCvarMutation(const std::string& name);

std::string StorageLoadJson(const std::string& ns, const std::string& key, bool& outFound);
bool StorageSaveJson(const std::string& ns, const std::string& key, const std::string& jsonStr);
bool StorageRemove(const std::string& ns, const std::string& key);
void OwnEntity(JSContext* ctx, int entityId);
void ReleaseOwnedEntity(JSContext* ctx, int entityId);
std::string EscapeJsonKey(const std::string& s);
void ClearPendingException(JSContext* ctx);

double PerfNowMs();
int PerfBegin(const std::string& label);
double PerfEnd(int token);
std::unordered_map<std::string, PerfEntry> PerfSnapshot();
void PerfReset();
std::string PerfReportJson();
std::string BuildPerfReportJson(const char* tag);
std::string BuildPerfSummaryJson(const char* tag);
std::string BucketsJson();
std::vector<std::string> BuildPerfEventLines();
std::vector<std::string> BuildPerfProbeLines();

bool ResolveSafeRelativePath(const std::string& relPath, std::filesystem::path& outFull);
bool ResolveSafeWritePath(const std::string& relPath, std::filesystem::path& outFull);
bool ResolveSafeListPath(const std::string& relPath, std::filesystem::path& outFull);

} // namespace reze::vm_internal

namespace reze::js_host {

inline constexpr double kCallbackWatchdogSec = 0.025;
inline constexpr double kEventDispatchWatchdogSec = 0.080;
inline constexpr double kReloadWatchdogSec = 0.500;
inline constexpr double kSelftestWatchdogSec = 10.0;

double GetWatchdogScale();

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

enum class JsOutputKind {
    ServerPrint,
    LogInfo,
    LogError,
};

struct PendingJsOutput {
    JsOutputKind kind = JsOutputKind::ServerPrint;
    std::string message;
};

struct TransparentStringHash {
    using is_transparent = void;

    size_t operator()(std::string_view sv) const noexcept {
        return std::hash<std::string_view>{}(sv);
    }
    size_t operator()(const std::string& s) const noexcept {
        return std::hash<std::string_view>{}(s);
    }
    size_t operator()(const char* s) const noexcept {
        return std::hash<std::string_view>{}(s ? std::string_view(s) : std::string_view{});
    }
};

struct VmContextState {
    JSContext* ctx = nullptr;
    uint64_t generation = 0;
    uint64_t nextListenerId = 1;
    uint32_t nextTimerId = 1;
    std::unordered_map<std::string, std::vector<EventListener>,
                       TransparentStringHash, std::equal_to<>> listeners;
    std::unordered_map<std::string, JSValue> serverCommands;
    std::vector<TimerEntry> timers;
    std::unordered_map<int, JSValue> menuCallbacks;
    std::unordered_set<int> ownedEntities;
    std::vector<PendingJsOutput> pendingOutput;
    JSValue ezActionHandler = JS_UNDEFINED;
    JSValue ezRegistryHandler = JS_UNDEFINED;
    JSValue cancelProto = JS_UNDEFINED;
};

class WatchdogGuard {
public:
    explicit WatchdogGuard(double timeoutSec);
    ~WatchdogGuard();

    WatchdogGuard(const WatchdogGuard&) = delete;
    WatchdogGuard& operator=(const WatchdogGuard&) = delete;

    bool Tripped() const;
    void Expire();

private:
    bool prevActive_ = false;
    bool prevTripped_ = false;
    double prevDeadline_ = 0.0;
};

class JsDispatchGuard {
public:
    JsDispatchGuard();
    ~JsDispatchGuard();

    JsDispatchGuard(const JsDispatchGuard&) = delete;
    JsDispatchGuard& operator=(const JsDispatchGuard&) = delete;
};

double NowMonotonicSec();
std::string ToLowerStr(const std::string& value);
void ClearPendingException(JSContext* ctx);
std::string FormatJsException(JSContext* ctx);
void ReportException(JSContext* ctx, const char* contextTag);
void DrainPendingJobs(JSContext* ctx);
void DestroyContextState(VmContextState* state);
void EmitJsOutput(JSContext* ctx, JsOutputKind kind, const std::string& message);
void FlushJsOutput(VmContextState* state);

VmContextState* GetCtxState(JSContext* ctx);
VmContextState* ActiveContextState();
JSRuntime* ActiveRuntime();
int JsDispatchDepth();
void RecordEventDispatch(double elapsedMs);
void ResetDispatchPeak();

namespace modules {

void Initialize(JSRuntime* rt, const std::string& scriptsDir);
void ClearForShutdown();

} // namespace modules

namespace storage {

void Initialize(const std::string& scriptsDir);
void EnsureLoaded(JSContext* ctx);
void Flush(bool force = false);
void ShutdownWorker();
void ClearForShutdown();
void BeginReloadTransaction();
void CommitReloadTransaction();
void RollbackReloadTransaction();

} // namespace storage

namespace pbkdf2 {

JSValue EnqueueAsync(JSContext* ctx, std::string password, std::string salt, int iterations);
void CancelContextJobs(VmContextState* state);
void DrainCompleted(VmContextState* state);
void ShutdownWorker();

} // namespace pbkdf2

namespace profiler {

void RecordEvent(const char* eventName, double elapsedMs, size_t listenerCount,
                 bool attributeToFrame);
void ClearForShutdown();

} // namespace profiler

namespace dispatch {

const std::vector<EventListener>* FindListeners(const VmContextState* state,
                                                std::string_view eventName);
bool HasListeners(const VmContextState* state, const char* eventName);
void DispatchResolved(VmContextState* state, const char* eventName,
                      const std::vector<EventListener>& listeners,
                      int argc, JSValueConst* argv);
void DispatchRaw(VmContextState* state, const char* eventName, int argc, JSValueConst* argv);
JSValue MakeCancellableObject(JSContext* ctx);
void FreeCancelPrototype(VmContextState* state);
HookResult ReadCancelledResult(JSContext* ctx, JSValueConst evObj);
void ReadFloatProp(JSContext* ctx, JSValueConst obj, const char* key, float& ioVal);
void ReadBoolProp(JSContext* ctx, JSValueConst obj, const char* key, bool& ioVal);
void ReadIntProp(JSContext* ctx, JSValueConst obj, const char* key, int& ioVal);
void ReadStringProp(JSContext* ctx, JSValueConst obj, const char* key, std::string& ioVal);

} // namespace dispatch

} // namespace reze::js_host
