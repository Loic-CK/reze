#include "js/host_internal.h"

#include <array>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <sstream>
#include <string>

namespace reze::js_host::modules {

struct ModuleState {
    std::string scriptsDir;
};

ModuleState& GetModuleState() {
    static ModuleState state;
    return state;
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
    const fs::path root = fs::path(GetModuleState().scriptsDir).lexically_normal();
    fs::path resolved;

    if (std::strcmp(moduleName, "reze/sdk") == 0) {
        resolved = (root / "sdk" / "index.js").lexically_normal();
    } else if (moduleName[0] == '.') {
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

void Initialize(JSRuntime* rt, const std::string& scriptsDir) {
    GetModuleState().scriptsDir = scriptsDir;
    JS_SetModuleLoaderFunc(rt, ModuleNormalize, ModuleLoader, &GetModuleState());
}

void ClearForShutdown() {
    GetModuleState().scriptsDir.clear();
}

} // namespace reze::js_host::modules

namespace reze::vm_internal {

using namespace js_host::modules;

std::filesystem::path GetBaseCstrikePath() {
    namespace fs = std::filesystem;
    std::string baseStr = engine::GetCstrikeDir();
    if (baseStr.empty()) {
        baseStr = fs::path(js_host::modules::GetModuleState().scriptsDir).parent_path().string();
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
    // Reject symlinks BELOW dataRoot before weakly_canonical (below) silently
    // dereferences them. symlink_status is lstat-like, so a dangling final
    // symlink is caught too; components that do not exist yet (new files) are
    // allowed. Components at or above dataRoot are operator deployment state
    // and may legitimately be symlinks (e.g. Docker externalises the HLDS
    // state tree), so the symlink check only starts once the walk reaches
    // dataRoot itself.
    {
        fs::path walked = base;
        bool belowDataRoot = false;
        for (const auto& part : fs::path(relPath)) {
            if (part == "..") return false;
            walked /= part;
            if (!belowDataRoot) {
                if (IsPathInsideDir(walked, dataRoot)) belowDataRoot = true;
                continue;
            }
            std::error_code sec;
            const fs::file_status st = fs::symlink_status(walked, sec);
            // Hard stat errors (e.g. EACCES) mean we cannot verify safety.
            // Missing components (ENOENT/ENOTDIR) report not_found and are
            // allowed: they are new files/dirs under a verified root.
            if (sec && st.type() != fs::file_type::not_found) return false;
            if (st.type() == fs::file_type::symlink) return false;
        }
    }
    const fs::path normCandidate = NormalizePathForContainment(candidate);
    if (normCandidate == NormalizePathForContainment(dataRoot)) {
        return false;
    }
    outFull = normCandidate;
    return true;
}

bool ResolveSafeListPath(const std::string& relPath, std::filesystem::path& outFull) {
    namespace fs = std::filesystem;
    if (relPath.empty() || relPath.find('\0') != std::string::npos) {
        return false;
    }
    if (relPath[0] == '/' || relPath[0] == '\\' || fs::path(relPath).is_absolute()) {
        return false;
    }
    const fs::path base = GetBaseCstrikePath();
    const fs::path candidate = base / relPath;
    const std::array<fs::path, 4> allowedRoots = {
        base / "addons" / "reze" / "data",
        base / "addons" / "reze" / "scripts",
        base / "addons" / "reze" / "configs",
        base / "addons" / "amxmodx" / "configs" / "reze",
    };
    bool allowed = false;
    for (const auto& root : allowedRoots) {
        if (IsPathInsideDir(candidate, root)) {
            allowed = true;
            break;
        }
    }
    if (!allowed) {
        return false;
    }
    outFull = NormalizePathForContainment(candidate);
    return true;
}

} // namespace reze::vm_internal
