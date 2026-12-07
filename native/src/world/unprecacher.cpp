#include "world/unprecacher.h"
#include "world/mini_json.h"

#include <algorithm>
#include <array>
#include <cstdio>
#include <string_view>
#include <unordered_map>
#include <unordered_set>
#include <utility>
#include <vector>

namespace reze::unprecacher {
namespace {

using reze::json::JsonType;
using reze::json::JsonValue;
using reze::json::NormalizeSlashes;

bool StartsWithSoundPrefix(std::string_view s) {
    return s.size() >= 6 && s[5] == '/' &&
           reze::json::EqualsIgnoreCaseAscii(s.substr(0, 5), "sound");
}

std::string StripSoundPrefix(std::string_view s) {
    return StartsWithSoundPrefix(s) ? std::string(s.substr(6)) : std::string(s);
}

std::string NormalizeReplacement(std::string_view raw, AssetKind kind) {
    std::string out = NormalizeSlashes(raw, false);
    if (kind == AssetKind::Sound && StartsWithSoundPrefix(out)) out.erase(0, 6);
    return out;
}

bool IsProtectedAsset(AssetKind kind, std::string_view normPath) {
    if (normPath.empty()) return true;
    const bool isMapBsp = normPath.rfind("maps/", 0) == 0 &&
                          normPath.size() >= 9 &&
                          normPath.compare(normPath.size() - 4, 4, ".bsp") == 0;
    if (kind == AssetKind::Generic) return isMapBsp;
    if (kind != AssetKind::Model) return false;
    if (normPath[0] == '*' || isMapBsp) return true;
    static constexpr std::array<std::string_view, 5> kCriticalModels = {
        "models/player.mdl", "models/w_weaponbox.mdl", "models/v_knife.mdl",
        "sprites/dot.spr", "sprites/laserbeam.spr",
    };
    return std::find(kCriticalModels.begin(), kCriticalModels.end(), normPath) != kCriticalModels.end();
}

struct AssetRules {
    std::vector<std::string> blockPatterns;
    std::unordered_map<std::string, std::string> exactReplaces;
    std::vector<std::pair<std::string, std::string>> wildcardReplaces;

    void Clear() { blockPatterns.clear(); exactReplaces.clear(); wildcardReplaces.clear(); }
    int Count() const { return static_cast<int>(blockPatterns.size() + exactReplaces.size() + wildcardReplaces.size()); }
};

struct RuleSet {
    bool enabled = true;
    bool logActions = false;
    std::array<AssetRules, 3> byKind;

    void Reset() { enabled = true; logActions = false; for (auto& ar : byKind) ar.Clear(); }
    int TotalRules() const {
        int n = 0;
        for (const auto& ar : byKind) n += ar.Count();
        return n;
    }
};

struct UnprecacherState {
    bool dirty = true;
    std::string loadedCstrikeDir;
    std::string loadedMap;
    RuleSet rules;
    std::array<std::unordered_set<std::string>, 3> enginePrecached;
    std::array<uint32_t, 3> blockedCount{};
    std::array<uint32_t, 3> replacedCount{};
    std::unordered_set<std::string> replacementPool;
};

UnprecacherState g_State;

constexpr size_t KindIdx(AssetKind kind) { return static_cast<size_t>(kind); }

const char* KindLabel(AssetKind kind) {
    switch (kind) {
        case AssetKind::Model: return "model";
        case AssetKind::Sound: return "sound";
        case AssetKind::Generic: return "generic";
    }
    return "asset";
}

void ApplyBlockArray(AssetRules& dst, const JsonValue& arr, AssetKind kind) {
    if (arr.type != JsonType::Array) return;
    dst.blockPatterns.clear();
    for (const auto& elem : arr.arrVal) {
        if (elem.type != JsonType::String) continue;
        std::string pat = NormalizeSlashes(elem.strVal, true);
        if (kind == AssetKind::Sound) pat = StripSoundPrefix(pat);
        if (!pat.empty()) dst.blockPatterns.push_back(std::move(pat));
    }
}

void RemoveWildcardReplace(AssetRules& dst, std::string_view key) {
    for (auto it = dst.wildcardReplaces.begin(); it != dst.wildcardReplaces.end();) {
        it = (it->first == key) ? dst.wildcardReplaces.erase(it) : std::next(it);
    }
}

void ApplyReplaceObject(AssetRules& dst, const JsonValue& obj, AssetKind kind) {
    if (obj.type != JsonType::Object) return;
    for (const auto& [rawKey, val] : obj.objVal) {
        if (val.type != JsonType::String) continue;
        std::string key = NormalizeSlashes(rawKey, true);
        if (kind == AssetKind::Sound) key = StripSoundPrefix(key);
        if (key.empty()) continue;

        std::string target = NormalizeReplacement(val.strVal, kind);
        if (target.empty()) {
            dst.exactReplaces.erase(key);
            RemoveWildcardReplace(dst, key);
            continue;
        }
        if (key.find('*') != std::string::npos) {
            bool updated = false;
            for (auto& entry : dst.wildcardReplaces) {
                if (entry.first == key) { entry.second = target; updated = true; break; }
            }
            if (!updated) dst.wildcardReplaces.emplace_back(std::move(key), std::move(target));
        } else {
            dst.exactReplaces[std::move(key)] = std::move(target);
        }
    }
}

void MergePrecacheObject(RuleSet& dst, const JsonValue& obj) {
    if (obj.type != JsonType::Object) return;
    if (const auto* v = obj.Find("enabled"); v && v->type == JsonType::Bool) dst.enabled = v->boolVal;
    if (const auto* v = obj.Find("log_actions"); v && v->type == JsonType::Bool) dst.logActions = v->boolVal;

    struct KindMapping { const char* blockKey; const char* replaceKey; AssetKind kind; };
    static constexpr std::array<KindMapping, 3> kMappings = {{
        {"block_models", "replace_models", AssetKind::Model},
        {"block_sounds", "replace_sounds", AssetKind::Sound},
        {"block_generic", "replace_generic", AssetKind::Generic},
    }};
    for (const auto& m : kMappings) {
        if (const auto* blk = obj.Find(m.blockKey)) ApplyBlockArray(dst.byKind[KindIdx(m.kind)], *blk, m.kind);
        if (const auto* rep = obj.Find(m.replaceKey)) ApplyReplaceObject(dst.byKind[KindIdx(m.kind)], *rep, m.kind);
    }
}

bool LoadLayerFile(const std::filesystem::path& filePath, bool nestedPrecacheKey, RuleSet& dst) {
    JsonValue root;
    bool present = false;
    std::string err;
    if (!reze::json::LoadJsonObjectFile(filePath, root, present, err)) {
        char buf[512];
        std::snprintf(buf, sizeof(buf), "[ReZE Unprecacher] Failed to load '%s': %s",
                      filePath.string().c_str(), err.c_str());
        reze::engine::LogError(buf);
        return false;
    }
    if (!present) return true;

    if (nestedPrecacheKey) {
        if (const JsonValue* sub = root.Find("precache"); sub && sub->type == JsonType::Object) {
            MergePrecacheObject(dst, *sub);
        }
    } else {
        MergePrecacheObject(dst, root);
    }
    return true;
}

bool LoadAllRules(const std::string& cstrikeDir, const std::string& mapName) {
    RuleSet next;
    next.Reset();
    const bool allOk = reze::json::ForEachConfigLayer(
        cstrikeDir, "precache", mapName,
        [&](const std::filesystem::path& filePath, bool nestedPrecacheKey) {
            return LoadLayerFile(filePath, nestedPrecacheKey, next);
        });
    g_State.rules = std::move(next);
    g_State.loadedCstrikeDir = cstrikeDir;
    g_State.loadedMap = reze::json::ToLowerAscii(mapName);
    g_State.dirty = false;
    return allOk;
}

const std::string* FindReplacement(const AssetRules& ar, std::string_view matchKey) {
    if (const auto it = ar.exactReplaces.find(std::string(matchKey)); it != ar.exactReplaces.end()) {
        return &it->second;
    }
    for (const auto& [pat, target] : ar.wildcardReplaces) {
        if (reze::json::GlobMatch(pat, matchKey)) return &target;
    }
    return nullptr;
}

bool MatchesBlock(const AssetRules& ar, std::string_view matchKey) {
    for (const auto& pat : ar.blockPatterns) {
        if (reze::json::GlobMatch(pat, matchKey)) return true;
    }
    return false;
}

} // namespace

void EnsureLoaded(const std::string& cstrikeDir, const std::string& mapName) {
    const std::string mapLower = reze::json::ToLowerAscii(mapName);
    if (!g_State.dirty && g_State.loadedCstrikeDir == cstrikeDir && g_State.loadedMap == mapLower) {
        return;
    }
    (void)LoadAllRules(cstrikeDir, mapName);
}

bool ReloadRules(const std::string& cstrikeDir, const std::string& mapName) {
    g_State.dirty = true;
    return LoadAllRules(cstrikeDir, mapName);
}

void ResetMapTracking() {
    for (auto& set : g_State.enginePrecached) set.clear();
    g_State.blockedCount.fill(0u);
    g_State.replacedCount.fill(0u);
    g_State.replacementPool.clear();
    g_State.dirty = true;
}

Action Evaluate(AssetKind kind,
                const std::string& cstrikeDir,
                const std::string& mapName,
                const char* rawPath,
                const char*& outReplacement) {
    outReplacement = nullptr;
    if (!rawPath || !rawPath[0]) return Action::Allow;

    EnsureLoaded(cstrikeDir, mapName);

    const std::string norm = NormalizeSlashes(rawPath, true);
    if (norm.empty()) return Action::Allow;

    const std::string matchKey = (kind == AssetKind::Sound) ? StripSoundPrefix(norm) : norm;
    if (matchKey.empty()) return Action::Allow;

    const size_t idx = KindIdx(kind);
    if (IsProtectedAsset(kind, norm)) {
        g_State.enginePrecached[idx].insert(matchKey);
        return Action::Allow;
    }

    if (g_State.rules.enabled) {
        const AssetRules& ar = g_State.rules.byKind[idx];
        if (const std::string* rep = FindReplacement(ar, matchKey)) {
            std::string repKey = NormalizeSlashes(*rep, true);
            if (kind == AssetKind::Sound) repKey = StripSoundPrefix(repKey);
            if (!repKey.empty() && repKey != matchKey) {
                const auto [it, inserted] = g_State.replacementPool.insert(*rep);
                (void)inserted;
                outReplacement = it->c_str();
                g_State.enginePrecached[idx].insert(std::move(repKey));
                ++g_State.replacedCount[idx];
                if (g_State.rules.logActions) {
                    char buf[512];
                    std::snprintf(buf, sizeof(buf),
                                  "[ReZE Unprecacher] Replaced %s '%s' -> '%s'.",
                                  KindLabel(kind), rawPath, outReplacement);
                    reze::engine::LogInfo(buf);
                }
                return Action::Replace;
            }
        }

        if (MatchesBlock(ar, matchKey)) {
            ++g_State.blockedCount[idx];
            if (g_State.rules.logActions) {
                char buf[512];
                std::snprintf(buf, sizeof(buf),
                              "[ReZE Unprecacher] Blocked %s '%s'.",
                              KindLabel(kind), rawPath);
                reze::engine::LogInfo(buf);
            }
            return Action::Block;
        }
    }

    g_State.enginePrecached[idx].insert(matchKey);
    return Action::Allow;
}

StatsSnapshot GetStats() {
    StatsSnapshot st;
    st.engineModels = static_cast<int>(g_State.enginePrecached[KindIdx(AssetKind::Model)].size());
    st.engineSounds = static_cast<int>(g_State.enginePrecached[KindIdx(AssetKind::Sound)].size());
    st.engineGeneric = static_cast<int>(g_State.enginePrecached[KindIdx(AssetKind::Generic)].size());
    st.enabled = g_State.rules.enabled;
    st.ruleCount = g_State.rules.TotalRules();
    st.blockedModels = g_State.blockedCount[KindIdx(AssetKind::Model)];
    st.blockedSounds = g_State.blockedCount[KindIdx(AssetKind::Sound)];
    st.blockedGeneric = g_State.blockedCount[KindIdx(AssetKind::Generic)];
    st.replacedModels = g_State.replacedCount[KindIdx(AssetKind::Model)];
    st.replacedSounds = g_State.replacedCount[KindIdx(AssetKind::Sound)];
    st.replacedGeneric = g_State.replacedCount[KindIdx(AssetKind::Generic)];
    return st;
}

} // namespace reze::unprecacher
