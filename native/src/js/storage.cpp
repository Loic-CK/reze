#include "js/host_internal.h"

#include <fcntl.h>
#include <unistd.h>

#include <algorithm>
#include <cerrno>
#include <chrono>
#include <condition_variable>
#include <cstdio>
#include <exception>
#include <filesystem>
#include <fstream>
#include <mutex>
#include <optional>
#include <sstream>
#include <string>
#include <thread>
#include <unordered_map>
#include <utility>

namespace reze::js_host::storage {

namespace {

std::string g_scriptsDir;
bool g_storageLoaded = false;
bool g_storageDirty = false;
uint64_t g_dataVersion = 0;
double g_lastStorageFlushSec = -1.0;
std::unordered_map<std::string, std::unordered_map<std::string, std::string>> g_storageData;
bool g_reloadTransactionActive = false;
bool g_storageDirtySnapshot = false;
uint64_t g_dataVersionSnapshot = 0;
uint64_t g_succeededSnapshot = 0;
double g_lastStorageFlushSnapshot = -1.0;
std::unordered_map<std::string, std::unordered_map<std::string, std::string>> g_storageSnapshot;

struct WriteJob {
    std::filesystem::path path;
    std::string payload;
    uint64_t version = 0;
};

// Background writer state for non-forced flushes. The worker thread touches
// only WriteJob values, POSIX/filesystem I/O, and the mutex-guarded fields
// below — never JSContext, engine::*, or main-thread storage globals.
// `thread` is declared last so it is destroyed first, and ~WriterState()
// stops and joins it on process exit even when PT_NEVER skips Meta_Detach().
struct WriterState {
    std::mutex mutex;
    std::condition_variable cv;
    std::optional<WriteJob> pendingJob;
    bool stop = false;
    bool inFlight = false;
    uint64_t succeededVersion = 0;
    std::string pendingWorkerError;
    std::thread thread;

    ~WriterState() noexcept {
        std::thread toJoin;
        {
            std::lock_guard<std::mutex> lock(mutex);
            stop = true;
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

WriterState g_writer;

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

    // JS_IsObject is true for arrays too: a corrupted top-level JSON array
    // must be backed up and reset, not parsed as bogus namespaces.
    if (JS_IsObject(root) && !JS_IsArray(root)) {
        JSPropertyEnum* nsProps = nullptr;
        uint32_t nsCount = 0;
        if (JS_GetOwnPropertyNames(ctx, &nsProps, &nsCount, root, JS_GPN_STRING_MASK | JS_GPN_ENUM_ONLY) == 0) {
            for (uint32_t i = 0; i < nsCount; ++i) {
                const char* nsName = JS_AtomToCString(ctx, nsProps[i].atom);
                JSValue nsObj = JS_GetProperty(ctx, root, nsProps[i].atom);
                if (nsName && JS_IsObject(nsObj) && !JS_IsArray(nsObj)) {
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

using reze::vm_internal::EscapeJsonKey;

bool WritePayloadAtomic(const std::filesystem::path& path, const std::string& payload,
                        std::string& outError) {
    namespace fs = std::filesystem;
    std::error_code ec;
    const fs::path parent = path.parent_path();
    if (!parent.empty()) {
        fs::create_directories(parent, ec);
    }

    const fs::path tmpPath = path.string() + ".tmp";
    // O_NOFOLLOW: never write through a symlinked .tmp; 0600: storage can hold
    // sensitive per-player data.
    const int fd = ::open(tmpPath.c_str(), O_WRONLY | O_CREAT | O_TRUNC | O_NOFOLLOW, 0600);
    if (fd < 0) {
        outError = "[ReZE-JS ERROR] Failed to open " + tmpPath.string() +
                   " for storage write; will retry later\n";
        return false;
    }

    const char* data = payload.data();
    size_t remaining = payload.size();
    bool writeOk = true;
    while (remaining > 0) {
        const ssize_t n = ::write(fd, data, remaining);
        if (n < 0) {
            if (errno == EINTR) continue;
            writeOk = false;
            break;
        }
        if (n == 0) {
            writeOk = false;
            break;
        }
        data += n;
        remaining -= static_cast<size_t>(n);
    }
    // Crash durability: fsync the file contents before the rename commits.
    if (::fsync(fd) != 0) writeOk = false;
    if (::close(fd) != 0) writeOk = false;
    if (!writeOk) {
        std::error_code ecRemove;
        fs::remove(tmpPath, ecRemove);
        outError = "[ReZE-JS ERROR] Failed writing storage to " + tmpPath.string() +
                   "; will retry later\n";
        return false;
    }

    std::error_code renEc;
    fs::rename(tmpPath, path, renEc);
    if (renEc) {
        std::error_code ecRemove;
        fs::remove(tmpPath, ecRemove);
        outError = "[ReZE-JS ERROR] Failed to rename " + tmpPath.string() + " to " +
                   path.string() + ": " + renEc.message() + "; will retry later\n";
        return false;
    }

    // Persist the directory entry created by the rename so the new file
    // survives a power loss immediately after the flush.
    const fs::path dirPath = parent.empty() ? fs::path(".") : parent;
#ifdef O_DIRECTORY
    const int dfd = ::open(dirPath.c_str(), O_RDONLY | O_DIRECTORY);
#else
    const int dfd = ::open(dirPath.c_str(), O_RDONLY);
#endif
    if (dfd >= 0) {
        ::fsync(dfd);
        ::close(dfd);
    }
    return true;
}

void RecordWorkerErrorLocked(const std::string& msg) {
    if (msg.empty()) return;
    if (g_writer.pendingWorkerError.empty()) {
        g_writer.pendingWorkerError = msg;
    } else if (g_writer.pendingWorkerError.size() < 2048) {
        g_writer.pendingWorkerError += msg;
    }
}

void StorageWriterLoop() {
    for (;;) {
        WriteJob job;
        {
            std::unique_lock<std::mutex> lock(g_writer.mutex);
            g_writer.cv.wait(lock, [] { return g_writer.stop || g_writer.pendingJob.has_value(); });
            if (!g_writer.pendingJob.has_value()) {
                return;
            }
            job = std::move(*g_writer.pendingJob);
            g_writer.pendingJob.reset();
            g_writer.inFlight = true;
        }

        std::string err;
        bool ok = false;
        try {
            ok = WritePayloadAtomic(job.path, job.payload, err);
        } catch (const std::exception& e) {
            ok = false;
            err = std::string("[ReZE-JS ERROR] Background storage write threw: ") + e.what() +
                  "; will retry later\n";
        } catch (...) {
            ok = false;
            err = "[ReZE-JS ERROR] Background storage write threw unknown exception; will retry later\n";
        }

        {
            std::lock_guard<std::mutex> lock(g_writer.mutex);
            if (ok && job.version > g_writer.succeededVersion) {
                g_writer.succeededVersion = job.version;
            } else if (!ok) {
                RecordWorkerErrorLocked(err);
            }
            g_writer.inFlight = false;
        }
        g_writer.cv.notify_all();
    }
}

void ReapWorkerStatus() {
    std::string err;
    uint64_t succeeded = 0;
    {
        std::lock_guard<std::mutex> lock(g_writer.mutex);
        err = std::move(g_writer.pendingWorkerError);
        g_writer.pendingWorkerError.clear();
        succeeded = g_writer.succeededVersion;
    }
    if (!err.empty()) {
        engine::LogError(err.c_str());
    }
    if (g_storageDirty && succeeded >= g_dataVersion) {
        g_storageDirty = false;
    }
}

void WaitForWorkerIdle(bool dropPending) {
    std::unique_lock<std::mutex> lock(g_writer.mutex);
    if (dropPending) {
        g_writer.pendingJob.reset();
    }
    g_writer.cv.wait(lock, [] { return !g_writer.inFlight && !g_writer.pendingJob.has_value(); });
}

std::string SerializeStoragePayload() {
    std::string payload;
    payload.reserve(g_storageData.size() * 128u + 16u);
    payload += "{\n";
    bool firstNs = true;
    for (const auto& [ns, kv] : g_storageData) {
        if (!firstNs) payload += ",\n";
        firstNs = false;
        payload += "  \"";
        payload += EscapeJsonKey(ns);
        payload += "\": {";
        bool firstKey = true;
        for (const auto& [k, rawJson] : kv) {
            if (!firstKey) payload += ",";
            firstKey = false;
            payload += "\n    \"";
            payload += EscapeJsonKey(k);
            payload += "\": ";
            payload += rawJson;
        }
        if (!kv.empty()) payload += "\n  ";
        payload += "}";
    }
    payload += "\n}\n";
    return payload;
}

void FlushStorageToDisk(bool force = false) {
    // Non-forced flushes (e.g. the 1Hz frame tick) are throttled to at most one
    // write per 15s; JSON is serialized on the main thread and all disk I/O
    // (create_directories/open/write/fsync/close/rename/dir fsync) runs on the
    // dedicated background writer thread via a single coalescing slot.
    // Forced flushes (shutdown / map end / idle GC / round end) drain any
    // in-flight write and persist synchronously on the main thread so ordering
    // and durability are strictly preserved.
    if (force) {
        WaitForWorkerIdle(/*dropPending=*/true);
    }

    ReapWorkerStatus();
    if (!g_storageDirty) return;

    if (!force) {
        if (g_reloadTransactionActive) return;
        if (g_lastStorageFlushSec >= 0.0 &&
            (NowMonotonicSec() - g_lastStorageFlushSec) < 15.0) {
            return;
        }
        WriteJob job{GetStorageFilePath(), SerializeStoragePayload(), g_dataVersion};
        std::string spawnErr;
        {
            std::lock_guard<std::mutex> lock(g_writer.mutex);
            if (!g_writer.thread.joinable()) {
                g_writer.stop = false;
                try {
                    g_writer.thread = std::thread(StorageWriterLoop);
                } catch (const std::exception& e) {
                    spawnErr = std::string("[ReZE-JS ERROR] Failed to start storage writer thread: ") +
                               e.what() + "; will retry later\n";
                }
            }
            if (spawnErr.empty()) {
                // Single-slot coalescing: newest snapshot replaces any queued one.
                g_writer.pendingJob = std::move(job);
            }
        }
        if (!spawnErr.empty()) {
            engine::LogError(spawnErr.c_str());
            g_lastStorageFlushSec = NowMonotonicSec();
            return;
        }
        g_writer.cv.notify_one();
        // g_storageDirty stays true until ReapWorkerStatus confirms success for g_dataVersion.
        g_lastStorageFlushSec = NowMonotonicSec();
        return;
    }

    const std::filesystem::path path = GetStorageFilePath();
    const std::string payload = SerializeStoragePayload();
    std::string err;
    if (!WritePayloadAtomic(path, payload, err)) {
        engine::LogError(err.c_str());
        return;
    }

    {
        std::lock_guard<std::mutex> lock(g_writer.mutex);
        if (g_dataVersion > g_writer.succeededVersion) {
            g_writer.succeededVersion = g_dataVersion;
        }
    }
    g_storageDirty = false;
    g_lastStorageFlushSec = NowMonotonicSec();
}

std::string LoadJson(const std::string& ns, const std::string& key, bool& outFound) {
    auto* active = ActiveContextState();
    if (active && active->ctx) {
        EnsureStorageLoaded(active->ctx);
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

bool SaveJson(const std::string& ns, const std::string& key, const std::string& jsonStr) {
    auto* active = ActiveContextState();
    if (active && active->ctx) {
        EnsureStorageLoaded(active->ctx);
    }
    g_storageData[ns][key] = jsonStr;
    g_storageDirty = true;
    ++g_dataVersion;
    return true;
}

bool RemoveJson(const std::string& ns, const std::string& key) {
    auto* active = ActiveContextState();
    if (active && active->ctx) {
        EnsureStorageLoaded(active->ctx);
    }
    auto nsIt = g_storageData.find(ns);
    if (nsIt == g_storageData.end()) return false;
    const bool erased = nsIt->second.erase(key) > 0;
    if (erased) {
        if (nsIt->second.empty()) {
            g_storageData.erase(nsIt);
        }
        g_storageDirty = true;
        ++g_dataVersion;
    }
    return erased;
}

} // namespace

void Initialize(const std::string& scriptsDir) {
    ShutdownWorker();
    g_scriptsDir = scriptsDir;
    g_storageLoaded = false;
    g_storageDirty = false;
    g_dataVersion = 0;
    g_lastStorageFlushSec = -1.0;
    g_reloadTransactionActive = false;
    g_storageSnapshot.clear();
    {
        std::lock_guard<std::mutex> lock(g_writer.mutex);
        g_writer.pendingJob.reset();
        g_writer.stop = false;
        g_writer.succeededVersion = 0;
        g_writer.pendingWorkerError.clear();
    }
}

void EnsureLoaded(JSContext* ctx) {
    EnsureStorageLoaded(ctx);
}

void Flush(bool force) {
    FlushStorageToDisk(force);
}

void ShutdownWorker() {
    std::thread toJoin;
    {
        std::lock_guard<std::mutex> lock(g_writer.mutex);
        g_writer.stop = true;
        g_writer.cv.notify_all();
        if (g_writer.thread.joinable()) {
            toJoin = std::move(g_writer.thread);
        }
    }
    if (toJoin.joinable()) {
        toJoin.join();
    }
    ReapWorkerStatus();
}

void ClearForShutdown() {
    ShutdownWorker();
    g_storageSnapshot.clear();
    g_reloadTransactionActive = false;
    g_storageData.clear();
    g_storageLoaded = false;
    g_storageDirty = false;
    g_dataVersion = 0;
    g_lastStorageFlushSec = -1.0;
    {
        std::lock_guard<std::mutex> lock(g_writer.mutex);
        g_writer.pendingJob.reset();
        g_writer.stop = false;
        g_writer.succeededVersion = 0;
        g_writer.pendingWorkerError.clear();
    }
}

void BeginReloadTransaction() {
    // Drop any queued async write and wait for any in-flight write before
    // capturing the rollback snapshot so reload boundaries are strictly ordered.
    WaitForWorkerIdle(/*dropPending=*/true);
    ReapWorkerStatus();
    g_reloadTransactionActive = true;
    g_storageSnapshot = g_storageData;
    g_storageDirtySnapshot = g_storageDirty;
    g_dataVersionSnapshot = g_dataVersion;
    g_lastStorageFlushSnapshot = g_lastStorageFlushSec;
    {
        std::lock_guard<std::mutex> lock(g_writer.mutex);
        g_succeededSnapshot = g_writer.succeededVersion;
    }
}

void CommitReloadTransaction() {
    g_reloadTransactionActive = false;
    g_storageSnapshot.clear();
}

void RollbackReloadTransaction() {
    if (!g_reloadTransactionActive) return;
    g_storageData = std::move(g_storageSnapshot);
    g_lastStorageFlushSec = g_lastStorageFlushSnapshot;
    uint64_t succeeded = 0;
    {
        std::lock_guard<std::mutex> lock(g_writer.mutex);
        succeeded = g_writer.succeededVersion;
    }
    // If a forced write persisted uncommitted candidate mutations, mark dirty
    // with a strictly newer version so the restored snapshot overwrites disk.
    if (g_dataVersion != g_dataVersionSnapshot && succeeded > g_succeededSnapshot) {
        g_dataVersion = std::max(g_dataVersion, succeeded) + 1;
        g_storageDirty = true;
    } else {
        g_dataVersion = g_dataVersionSnapshot;
        g_storageDirty = g_storageDirtySnapshot;
    }
    g_reloadTransactionActive = false;
}

} // namespace reze::js_host::storage

namespace reze::vm_internal {

std::string StorageLoadJson(const std::string& ns, const std::string& key, bool& outFound) {
    return js_host::storage::LoadJson(ns, key, outFound);
}

bool StorageSaveJson(const std::string& ns, const std::string& key, const std::string& jsonStr) {
    return js_host::storage::SaveJson(ns, key, jsonStr);
}

bool StorageRemove(const std::string& ns, const std::string& key) {
    return js_host::storage::RemoveJson(ns, key);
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

} // namespace reze::vm_internal
