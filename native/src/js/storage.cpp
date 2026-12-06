#include "js/host_internal.h"

#include <chrono>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <sstream>
#include <string>
#include <unordered_map>

namespace reze::js_host::storage {

namespace {

std::string g_scriptsDir;
bool g_storageLoaded = false;
bool g_storageDirty = false;
double g_lastStorageFlushSec = -1.0;
std::unordered_map<std::string, std::unordered_map<std::string, std::string>> g_storageData;
bool g_reloadTransactionActive = false;
bool g_storageDirtySnapshot = false;
double g_lastStorageFlushSnapshot = -1.0;
std::unordered_map<std::string, std::unordered_map<std::string, std::string>> g_storageSnapshot;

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

using reze::vm_internal::EscapeJsonKey;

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
    }
    return erased;
}

} // namespace

void Initialize(const std::string& scriptsDir) {
    g_scriptsDir = scriptsDir;
    g_storageLoaded = false;
    g_storageDirty = false;
    g_lastStorageFlushSec = -1.0;
}

void EnsureLoaded(JSContext* ctx) {
    EnsureStorageLoaded(ctx);
}

void Flush(bool force) {
    FlushStorageToDisk(force);
}

void ClearForShutdown() {
    g_storageSnapshot.clear();
    g_reloadTransactionActive = false;
    g_storageData.clear();
    g_storageLoaded = false;
    g_storageDirty = false;
    g_lastStorageFlushSec = -1.0;
}

void BeginReloadTransaction() {
    g_reloadTransactionActive = true;
    g_storageSnapshot = g_storageData;
    g_storageDirtySnapshot = g_storageDirty;
    g_lastStorageFlushSnapshot = g_lastStorageFlushSec;
}

void CommitReloadTransaction() {
    g_reloadTransactionActive = false;
    g_storageSnapshot.clear();
}

void RollbackReloadTransaction() {
    if (!g_reloadTransactionActive) return;
    g_storageData = std::move(g_storageSnapshot);
    g_storageDirty = g_storageDirtySnapshot;
    g_lastStorageFlushSec = g_lastStorageFlushSnapshot;
    g_reloadTransactionActive = false;
}

std::string BridgeLoadJson(const std::string& ns, const std::string& key, bool& outFound) {
    return LoadJson(ns, key, outFound);
}

bool BridgeSaveJson(const std::string& ns, const std::string& key, const std::string& jsonStr) {
    return SaveJson(ns, key, jsonStr);
}

bool BridgeRemoveJson(const std::string& ns, const std::string& key) {
    return RemoveJson(ns, key);
}

} // namespace reze::js_host::storage

namespace reze::vm_internal {

std::string StorageLoadJson(const std::string& ns, const std::string& key, bool& outFound) {
    return js_host::storage::BridgeLoadJson(ns, key, outFound);
}

bool StorageSaveJson(const std::string& ns, const std::string& key, const std::string& jsonStr) {
    return js_host::storage::BridgeSaveJson(ns, key, jsonStr);
}

bool StorageRemove(const std::string& ns, const std::string& key) {
    return js_host::storage::BridgeRemoveJson(ns, key);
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
