#include "world/stripper.h"
#include "world/mini_json.h"

#include <cctype>
#include <cstdio>
#include <filesystem>
#include <string_view>
#include <utility>
#include <vector>

namespace reze::stripper {
namespace {

using reze::json::EqualsIgnoreCaseAscii;
using reze::json::GlobMatchCaseInsensitive;
using reze::json::JsonType;
using reze::json::JsonValue;
using reze::json::ToLowerAscii;

struct EntityKv {
    std::string key;
    std::string value;
};

struct EntityBlock {
    std::vector<EntityKv> kvs;
};

using MatchCriteria = std::vector<EntityKv>;

struct ModifyRule {
    MatchCriteria match;
    std::vector<std::string> deletes;
    std::vector<EntityKv> replaces;
    std::vector<EntityKv> inserts;
};

struct RuleSet {
    bool enabled = true;
    bool logActions = false;
    std::vector<MatchCriteria> filters;
    std::vector<ModifyRule> modifies;
    std::vector<std::vector<EntityKv>> adds;

    void Reset() {
        enabled = true;
        logActions = false;
        filters.clear();
        modifies.clear();
        adds.clear();
    }
};

struct StripperState {
    bool dirty = true;
    std::string loadedCstrikeDir;
    std::string loadedMap;
    RuleSet rules;
    bool patched = false;
    std::string activeMap;
    std::string patchedLump;
    uint32_t filteredCount = 0;
    uint32_t modifiedCount = 0;
    uint32_t addedCount = 0;
};

StripperState g_State;

std::string SanitizeEntityToken(std::string_view raw) {
    std::string out;
    out.reserve(raw.size());
    for (char c : raw) {
        if (c == '"' || c == '\r' || c == '\n' || c == '\0') continue;
        out.push_back(c);
    }
    return out;
}

std::string_view FindEntityValue(const EntityBlock& ent, std::string_view key) {
    for (const auto& kv : ent.kvs) {
        if (EqualsIgnoreCaseAscii(kv.key, key)) {
            return kv.value;
        }
    }
    return {};
}

bool ParseMatchObject(const JsonValue& obj, MatchCriteria& out) {
    out.clear();
    if (obj.type != JsonType::Object || obj.objVal.empty()) return false;
    out.reserve(obj.objVal.size());
    for (const auto& [key, val] : obj.objVal) {
        if (key.empty() || val.type != JsonType::String) {
            out.clear();
            return false;
        }
        out.push_back({key, val.strVal});
    }
    return !out.empty();
}

void AppendFilterArray(RuleSet& dst, const JsonValue& arr) {
    if (arr.type != JsonType::Array) return;
    for (const auto& elem : arr.arrVal) {
        MatchCriteria criteria;
        if (ParseMatchObject(elem, criteria)) {
            dst.filters.push_back(std::move(criteria));
        }
    }
}

void AppendModifyArray(RuleSet& dst, const JsonValue& arr) {
    if (arr.type != JsonType::Array) return;
    for (const auto& elem : arr.arrVal) {
        if (elem.type != JsonType::Object) continue;
        const JsonValue* matchVal = elem.Find("match");
        if (!matchVal) continue;

        ModifyRule rule;
        if (!ParseMatchObject(*matchVal, rule.match)) continue;

        if (const JsonValue* delVal = elem.Find("delete"); delVal && delVal->type == JsonType::Array) {
            for (const auto& d : delVal->arrVal) {
                if (d.type != JsonType::String) continue;
                std::string cleanKey = SanitizeEntityToken(d.strVal);
                if (!cleanKey.empty() && !EqualsIgnoreCaseAscii(cleanKey, "classname")) {
                    rule.deletes.push_back(std::move(cleanKey));
                }
            }
        }

        if (const JsonValue* repVal = elem.Find("replace"); repVal && repVal->type == JsonType::Object) {
            for (const auto& [k, v] : repVal->objVal) {
                if (v.type != JsonType::String) continue;
                std::string cleanKey = SanitizeEntityToken(k);
                std::string cleanVal = SanitizeEntityToken(v.strVal);
                if (cleanKey.empty()) continue;
                if (EqualsIgnoreCaseAscii(cleanKey, "classname") && cleanVal.empty()) continue;
                rule.replaces.push_back({std::move(cleanKey), std::move(cleanVal)});
            }
        }

        if (const JsonValue* insVal = elem.Find("insert"); insVal && insVal->type == JsonType::Object) {
            for (const auto& [k, v] : insVal->objVal) {
                if (v.type != JsonType::String) continue;
                std::string cleanKey = SanitizeEntityToken(k);
                std::string cleanVal = SanitizeEntityToken(v.strVal);
                if (cleanKey.empty()) continue;
                rule.inserts.push_back({std::move(cleanKey), std::move(cleanVal)});
            }
        }

        dst.modifies.push_back(std::move(rule));
    }
}

void AppendAddArray(RuleSet& dst, const JsonValue& arr) {
    if (arr.type != JsonType::Array) return;
    for (const auto& elem : arr.arrVal) {
        if (elem.type != JsonType::Object) continue;
        std::vector<EntityKv> kvs;
        kvs.reserve(elem.objVal.size());
        std::string classname;
        for (const auto& [k, v] : elem.objVal) {
            if (v.type != JsonType::String) continue;
            std::string cleanKey = SanitizeEntityToken(k);
            std::string cleanVal = SanitizeEntityToken(v.strVal);
            if (cleanKey.empty()) continue;
            if (EqualsIgnoreCaseAscii(cleanKey, "classname")) {
                classname = cleanVal;
            }
            kvs.push_back({std::move(cleanKey), std::move(cleanVal)});
        }
        if (classname.empty() || EqualsIgnoreCaseAscii(classname, "worldspawn")) {
            continue;
        }
        dst.adds.push_back(std::move(kvs));
    }
}

void MergeStripperObject(RuleSet& dst, const JsonValue& obj) {
    if (obj.type != JsonType::Object) return;
    if (const auto* v = obj.Find("enabled"); v && v->type == JsonType::Bool) {
        dst.enabled = v->boolVal;
    }
    if (const auto* v = obj.Find("log_actions"); v && v->type == JsonType::Bool) {
        dst.logActions = v->boolVal;
    }
    if (const auto* flt = obj.Find("filter")) AppendFilterArray(dst, *flt);
    if (const auto* mod = obj.Find("modify")) AppendModifyArray(dst, *mod);
    if (const auto* add = obj.Find("add")) AppendAddArray(dst, *add);
}

bool LoadLayerFile(const std::filesystem::path& filePath, bool nestedStripperKey, RuleSet& dst) {
    JsonValue root;
    bool present = false;
    std::string err;
    if (!reze::json::LoadJsonObjectFile(filePath, root, present, err)) {
        char buf[512];
        std::snprintf(buf, sizeof(buf), "[ReZE Stripper] Failed to load '%s': %s",
                      filePath.string().c_str(), err.c_str());
        reze::engine::LogError(buf);
        return false;
    }
    if (!present) return true;

    if (nestedStripperKey) {
        if (const JsonValue* sub = root.Find("stripper"); sub && sub->type == JsonType::Object) {
            MergeStripperObject(dst, *sub);
        }
    } else {
        MergeStripperObject(dst, root);
    }
    return true;
}

bool LoadAllRules(const std::string& cstrikeDir, const std::string& mapName) {
    RuleSet next;
    next.Reset();
    const bool allOk = reze::json::ForEachConfigLayer(
        cstrikeDir, "stripper", mapName,
        [&](const std::filesystem::path& filePath, bool nestedStripperKey) {
            return LoadLayerFile(filePath, nestedStripperKey, next);
        });
    g_State.rules = std::move(next);
    g_State.loadedCstrikeDir = cstrikeDir;
    g_State.loadedMap = ToLowerAscii(mapName);
    g_State.dirty = false;
    return allOk;
}

bool ParseRawEntityLump(std::string_view lump, std::vector<EntityBlock>& outEntities) {
    outEntities.clear();
    size_t pos = 0;
    const size_t len = lump.size();

    auto skipWsAndComments = [&]() {
        while (pos < len) {
            const char c = lump[pos];
            if (c == '\0') {
                pos = len;
                return;
            }
            if (std::isspace(static_cast<unsigned char>(c))) {
                ++pos;
                continue;
            }
            if (c == '/' && pos + 1 < len && lump[pos + 1] == '/') {
                pos += 2;
                while (pos < len && lump[pos] != '\n') ++pos;
                continue;
            }
            break;
        }
    };

    auto readQuoted = [&](std::string& out) -> bool {
        skipWsAndComments();
        if (pos >= len || lump[pos] != '"') return false;
        ++pos;
        const size_t start = pos;
        while (pos < len && lump[pos] != '"' && lump[pos] != '\0') {
            ++pos;
        }
        if (pos >= len || lump[pos] != '"') return false;
        out.assign(lump.substr(start, pos - start));
        ++pos;
        return true;
    };

    while (pos < len) {
        skipWsAndComments();
        if (pos >= len) break;
        if (lump[pos] != '{') {
            return false;
        }
        ++pos;

        EntityBlock ent;
        bool closed = false;
        while (pos < len) {
            skipWsAndComments();
            if (pos >= len) break;
            if (lump[pos] == '}') {
                ++pos;
                closed = true;
                break;
            }
            std::string key;
            std::string val;
            if (!readQuoted(key)) return false;
            if (!readQuoted(val)) return false;
            ent.kvs.push_back({std::move(key), std::move(val)});
        }
        if (!closed) return false;
        outEntities.push_back(std::move(ent));
    }
    return true;
}

bool IsProtectedFilterEntity(const EntityBlock& ent) {
    for (const auto& kv : ent.kvs) {
        if (EqualsIgnoreCaseAscii(kv.key, "classname") &&
            (EqualsIgnoreCaseAscii(kv.value, "worldspawn") ||
             EqualsIgnoreCaseAscii(kv.value, "player"))) {
            return true;
        }
    }
    return false;
}

bool MatchesEntity(const EntityBlock& ent, const MatchCriteria& criteria) {
    if (criteria.empty()) return false;
    for (const auto& crit : criteria) {
        bool matchedAnyKv = false;
        for (const auto& kv : ent.kvs) {
            if (EqualsIgnoreCaseAscii(kv.key, crit.key) &&
                GlobMatchCaseInsensitive(crit.value, kv.value)) {
                matchedAnyKv = true;
                break;
            }
        }
        if (!matchedAnyKv) return false;
    }
    return true;
}

bool ApplyModifyRule(EntityBlock& ent, const ModifyRule& rule) {
    bool mutated = false;

    if (!rule.deletes.empty()) {
        for (auto it = ent.kvs.begin(); it != ent.kvs.end();) {
            bool shouldDelete = false;
            if (!EqualsIgnoreCaseAscii(it->key, "classname")) {
                for (const auto& delKey : rule.deletes) {
                    if (EqualsIgnoreCaseAscii(it->key, delKey)) {
                        shouldDelete = true;
                        break;
                    }
                }
            }
            if (shouldDelete) {
                it = ent.kvs.erase(it);
                mutated = true;
            } else {
                ++it;
            }
        }
    }

    for (const auto& rep : rule.replaces) {
        const std::string cleanKey = SanitizeEntityToken(rep.key);
        const std::string cleanVal = SanitizeEntityToken(rep.value);
        if (cleanKey.empty()) continue;
        if (EqualsIgnoreCaseAscii(cleanKey, "classname") && cleanVal.empty()) continue;

        bool found = false;
        for (auto& kv : ent.kvs) {
            if (EqualsIgnoreCaseAscii(kv.key, cleanKey)) {
                found = true;
                if (kv.value != cleanVal) {
                    kv.value = cleanVal;
                    mutated = true;
                }
            }
        }
        if (!found) {
            ent.kvs.push_back({cleanKey, cleanVal});
            mutated = true;
        }
    }

    for (const auto& ins : rule.inserts) {
        const std::string cleanKey = SanitizeEntityToken(ins.key);
        const std::string cleanVal = SanitizeEntityToken(ins.value);
        if (cleanKey.empty()) continue;
        ent.kvs.push_back({cleanKey, cleanVal});
        mutated = true;
    }

    return mutated;
}

std::string SerializeEntityLump(const std::vector<EntityBlock>& entities, size_t hintBytes) {
    std::string out;
    out.reserve(hintBytes + 256);
    for (const auto& ent : entities) {
        out.append("{\n");
        for (const auto& kv : ent.kvs) {
            const std::string cleanKey = SanitizeEntityToken(kv.key);
            if (cleanKey.empty()) continue;
            const std::string cleanVal = SanitizeEntityToken(kv.value);
            out.push_back('"');
            out.append(cleanKey);
            out.append("\" \"");
            out.append(cleanVal);
            out.append("\"\n");
        }
        out.append("}\n");
    }
    return out;
}

void LogEntityAction(const char* verb, size_t idx, const EntityBlock& ent) {
    if (!g_State.rules.logActions) return;
    const std::string cls(FindEntityValue(ent, "classname"));
    const std::string tname(FindEntityValue(ent, "targetname"));
    char buf[512];
    if (idx != static_cast<size_t>(-1)) {
        std::snprintf(buf, sizeof(buf),
                      "[ReZE Stripper] %s entity #%zu (classname='%s', targetname='%s').",
                      verb, idx, cls.c_str(), tname.c_str());
    } else {
        std::snprintf(buf, sizeof(buf),
                      "[ReZE Stripper] %s entity (classname='%s', targetname='%s').",
                      verb, cls.c_str(), tname.c_str());
    }
    reze::engine::LogInfo(buf);
}

} // namespace

void EnsureLoaded(const std::string& cstrikeDir, const std::string& mapName) {
    const std::string mapLower = ToLowerAscii(mapName);
    if (!g_State.dirty && g_State.loadedCstrikeDir == cstrikeDir && g_State.loadedMap == mapLower) {
        return;
    }
    (void)LoadAllRules(cstrikeDir, mapName);
}

bool ReloadRules(const std::string& cstrikeDir, const std::string& mapName) {
    g_State.dirty = true;
    return LoadAllRules(cstrikeDir, mapName);
}

void ResetMapState() {
    g_State.patched = false;
    g_State.activeMap.clear();
    g_State.patchedLump.clear();
    g_State.filteredCount = 0;
    g_State.modifiedCount = 0;
    g_State.addedCount = 0;
    g_State.loadedMap.clear();
    g_State.dirty = true;
}

char* ApplyToEntityLump(const std::string& cstrikeDir,
                        const std::string& mapName,
                        const char* rawEntities) {
    g_State.patched = false;
    g_State.activeMap = mapName;
    g_State.patchedLump.clear();
    g_State.filteredCount = 0;
    g_State.modifiedCount = 0;
    g_State.addedCount = 0;

    EnsureLoaded(cstrikeDir, mapName);

    if (!rawEntities || !g_State.rules.enabled) {
        return nullptr;
    }
    if (g_State.rules.filters.empty() &&
        g_State.rules.modifies.empty() &&
        g_State.rules.adds.empty()) {
        return nullptr;
    }

    const std::string_view rawView(rawEntities);
    std::vector<EntityBlock> entities;
    if (!ParseRawEntityLump(rawView, entities)) {
        char buf[256];
        std::snprintf(buf, sizeof(buf),
                      "[ReZE Stripper] Failed to parse raw BSP entity lump for '%s'; skipping patch.",
                      mapName.c_str());
        reze::engine::LogError(buf);
        return nullptr;
    }

    std::vector<EntityBlock> surviving;
    surviving.reserve(entities.size() + g_State.rules.adds.size());

    for (size_t i = 0; i < entities.size(); ++i) {
        EntityBlock& ent = entities[i];
        bool filtered = false;
        if (!g_State.rules.filters.empty() && !IsProtectedFilterEntity(ent)) {
            for (const auto& criteria : g_State.rules.filters) {
                if (MatchesEntity(ent, criteria)) {
                    filtered = true;
                    break;
                }
            }
        }
        if (filtered) {
            ++g_State.filteredCount;
            LogEntityAction("Filtered", i, ent);
            continue;
        }
        surviving.push_back(std::move(ent));
    }

    for (size_t i = 0; i < surviving.size(); ++i) {
        EntityBlock& ent = surviving[i];
        bool entMutated = false;
        for (const auto& rule : g_State.rules.modifies) {
            if (MatchesEntity(ent, rule.match)) {
                if (ApplyModifyRule(ent, rule)) {
                    entMutated = true;
                }
            }
        }
        if (entMutated) {
            ++g_State.modifiedCount;
            LogEntityAction("Modified", i, ent);
        }
    }

    for (const auto& addKvs : g_State.rules.adds) {
        EntityBlock added;
        added.kvs = addKvs;
        const std::string_view cls = FindEntityValue(added, "classname");
        if (cls.empty() || EqualsIgnoreCaseAscii(cls, "worldspawn")) {
            continue;
        }
        ++g_State.addedCount;
        LogEntityAction("Added", static_cast<size_t>(-1), added);
        surviving.push_back(std::move(added));
    }

    if (g_State.filteredCount == 0 &&
        g_State.modifiedCount == 0 &&
        g_State.addedCount == 0) {
        return nullptr;
    }

    g_State.patchedLump = SerializeEntityLump(surviving, rawView.size());
    g_State.patched = true;
    return g_State.patchedLump.data();
}

const std::string* GetPatchedEntityLump(const std::string& mapName) {
    if (!g_State.patched || g_State.activeMap.empty()) return nullptr;
    if (!EqualsIgnoreCaseAscii(g_State.activeMap, mapName)) return nullptr;
    return &g_State.patchedLump;
}

reze::engine::StripperStats GetStats() {
    reze::engine::StripperStats st;
    st.enabled = g_State.rules.enabled;
    st.patched = g_State.patched;
    st.mapName = !g_State.activeMap.empty() ? g_State.activeMap : g_State.loadedMap;
    st.filterRules = static_cast<int>(g_State.rules.filters.size());
    st.modifyRules = static_cast<int>(g_State.rules.modifies.size());
    st.addRules = static_cast<int>(g_State.rules.adds.size());
    st.filteredCount = g_State.filteredCount;
    st.modifiedCount = g_State.modifiedCount;
    st.addedCount = g_State.addedCount;
    return st;
}

} // namespace reze::stripper
