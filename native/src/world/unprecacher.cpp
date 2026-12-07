#include "world/unprecacher.h"

#include <array>
#include <cctype>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <sstream>
#include <string_view>
#include <unordered_map>
#include <unordered_set>
#include <utility>
#include <vector>

namespace reze::unprecacher {
namespace {

constexpr int kMaxJsonDepth = 64;

enum class JsonType {
    Null,
    Bool,
    Number,
    String,
    Array,
    Object,
};

struct JsonValue {
    JsonType type = JsonType::Null;
    bool boolVal = false;
    std::string strVal;
    std::vector<JsonValue> arrVal;
    std::vector<std::pair<std::string, JsonValue>> objVal;

    const JsonValue* Find(std::string_view key) const {
        for (const auto& [k, v] : objVal) {
            if (k == key) return &v;
        }
        return nullptr;
    }
};

void AppendUtf8(uint32_t cp, std::string& out) {
    if (cp <= 0x7Fu) {
        out.push_back(static_cast<char>(cp));
    } else if (cp <= 0x7FFu) {
        out.push_back(static_cast<char>(0xC0u | (cp >> 6)));
        out.push_back(static_cast<char>(0x80u | (cp & 0x3Fu)));
    } else if (cp <= 0xFFFFu) {
        out.push_back(static_cast<char>(0xE0u | (cp >> 12)));
        out.push_back(static_cast<char>(0x80u | ((cp >> 6) & 0x3Fu)));
        out.push_back(static_cast<char>(0x80u | (cp & 0x3Fu)));
    } else if (cp <= 0x10FFFFu) {
        out.push_back(static_cast<char>(0xF0u | (cp >> 18)));
        out.push_back(static_cast<char>(0x80u | ((cp >> 12) & 0x3Fu)));
        out.push_back(static_cast<char>(0x80u | ((cp >> 6) & 0x3Fu)));
        out.push_back(static_cast<char>(0x80u | (cp & 0x3Fu)));
    }
}

class JsonParser {
public:
    explicit JsonParser(std::string_view src) : src_(src) {
        if (src_.size() >= 3 &&
            static_cast<unsigned char>(src_[0]) == 0xEF &&
            static_cast<unsigned char>(src_[1]) == 0xBB &&
            static_cast<unsigned char>(src_[2]) == 0xBF) {
            pos_ = 3;
        }
    }

    bool ParseRoot(JsonValue& out, std::string& err) {
        SkipWs();
        if (!ParseValue(out, 0, err)) return false;
        SkipWs();
        return (pos_ == src_.size()) || Fail(err, "trailing characters after JSON root");
    }

private:
    std::string_view src_;
    size_t pos_ = 0;

    static bool Fail(std::string& err, const char* msg) {
        err = msg;
        return false;
    }

    void SkipWs() {
        while (pos_ < src_.size()) {
            const char c = src_[pos_];
            if (c != ' ' && c != '\t' && c != '\r' && c != '\n') break;
            ++pos_;
        }
    }

    bool MatchLiteral(std::string_view lit) {
        if (src_.substr(pos_, lit.size()) != lit) return false;
        pos_ += lit.size();
        return true;
    }

    bool ConsumeDigits() {
        const size_t start = pos_;
        while (pos_ < src_.size() && std::isdigit(static_cast<unsigned char>(src_[pos_]))) {
            ++pos_;
        }
        return pos_ > start;
    }

    bool ParseHex4(uint32_t& out) {
        if (pos_ + 4 > src_.size()) return false;
        uint32_t val = 0;
        for (int i = 0; i < 4; ++i) {
            const char c = src_[pos_++];
            val <<= 4;
            if (c >= '0' && c <= '9') val |= static_cast<uint32_t>(c - '0');
            else if (c >= 'a' && c <= 'f') val |= static_cast<uint32_t>(c - 'a' + 10);
            else if (c >= 'A' && c <= 'F') val |= static_cast<uint32_t>(c - 'A' + 10);
            else return false;
        }
        out = val;
        return true;
    }

    bool ParseString(std::string& out, std::string& err) {
        if (pos_ >= src_.size() || src_[pos_] != '"') return Fail(err, "expected string");
        ++pos_;
        out.clear();
        while (pos_ < src_.size()) {
            const unsigned char uc = static_cast<unsigned char>(src_[pos_++]);
            if (uc == '"') return true;
            if (uc < 0x20u) return Fail(err, "unescaped control char in string");
            if (uc != '\\') {
                out.push_back(static_cast<char>(uc));
                continue;
            }
            if (pos_ >= src_.size()) return Fail(err, "unterminated escape in string");
            const char esc = src_[pos_++];
            switch (esc) {
                case '"': out.push_back('"'); break;
                case '\\': out.push_back('\\'); break;
                case '/': out.push_back('/'); break;
                case 'b': out.push_back('\b'); break;
                case 'f': out.push_back('\f'); break;
                case 'n': out.push_back('\n'); break;
                case 'r': out.push_back('\r'); break;
                case 't': out.push_back('\t'); break;
                case 'u': {
                    uint32_t cp = 0;
                    if (!ParseHex4(cp)) return Fail(err, "invalid \\u escape");
                    if (cp >= 0xD800u && cp <= 0xDBFFu && src_.substr(pos_, 2) == "\\u") {
                        const size_t saved = pos_;
                        pos_ += 2;
                        uint32_t low = 0;
                        if (ParseHex4(low) && low >= 0xDC00u && low <= 0xDFFFu) {
                            cp = 0x10000u + (((cp - 0xD800u) << 10) | (low - 0xDC00u));
                        } else {
                            pos_ = saved;
                        }
                    }
                    AppendUtf8(cp, out);
                    break;
                }
                default: return Fail(err, "unknown escape sequence");
            }
        }
        return Fail(err, "unterminated string");
    }

    bool ParseNumber(std::string& err) {
        if (pos_ < src_.size() && src_[pos_] == '-') ++pos_;
        if (pos_ >= src_.size()) return Fail(err, "invalid number");
        if (src_[pos_] == '0') {
            ++pos_;
        } else if (src_[pos_] >= '1' && src_[pos_] <= '9') {
            ConsumeDigits();
        } else {
            return Fail(err, "invalid number");
        }
        if (pos_ < src_.size() && src_[pos_] == '.') {
            ++pos_;
            if (!ConsumeDigits()) return Fail(err, "invalid fraction in number");
        }
        if (pos_ < src_.size() && (src_[pos_] == 'e' || src_[pos_] == 'E')) {
            ++pos_;
            if (pos_ < src_.size() && (src_[pos_] == '+' || src_[pos_] == '-')) ++pos_;
            if (!ConsumeDigits()) return Fail(err, "invalid exponent in number");
        }
        return true;
    }

    bool ParseArray(JsonValue& out, int depth, std::string& err) {
        if (depth >= kMaxJsonDepth) return Fail(err, "JSON max nesting depth exceeded");
        ++pos_;
        out.type = JsonType::Array;
        out.arrVal.clear();
        SkipWs();
        if (pos_ < src_.size() && src_[pos_] == ']') { ++pos_; return true; }
        while (pos_ < src_.size()) {
            JsonValue elem;
            if (!ParseValue(elem, depth + 1, err)) return false;
            out.arrVal.push_back(std::move(elem));
            SkipWs();
            if (pos_ < src_.size() && src_[pos_] == ',') { ++pos_; SkipWs(); continue; }
            if (pos_ < src_.size() && src_[pos_] == ']') { ++pos_; return true; }
            return Fail(err, "expected ',' or ']' in array");
        }
        return Fail(err, "unterminated array");
    }

    bool ParseObject(JsonValue& out, int depth, std::string& err) {
        if (depth >= kMaxJsonDepth) return Fail(err, "JSON max nesting depth exceeded");
        ++pos_;
        out.type = JsonType::Object;
        out.objVal.clear();
        SkipWs();
        if (pos_ < src_.size() && src_[pos_] == '}') { ++pos_; return true; }
        while (pos_ < src_.size()) {
            std::string key;
            if (!ParseString(key, err)) return false;
            SkipWs();
            if (pos_ >= src_.size() || src_[pos_] != ':') return Fail(err, "expected ':' after object key");
            ++pos_;
            JsonValue val;
            if (!ParseValue(val, depth + 1, err)) return false;
            out.objVal.emplace_back(std::move(key), std::move(val));
            SkipWs();
            if (pos_ < src_.size() && src_[pos_] == ',') { ++pos_; SkipWs(); continue; }
            if (pos_ < src_.size() && src_[pos_] == '}') { ++pos_; return true; }
            return Fail(err, "expected ',' or '}' in object");
        }
        return Fail(err, "unterminated object");
    }

    bool ParseValue(JsonValue& out, int depth, std::string& err) {
        SkipWs();
        if (pos_ >= src_.size()) return Fail(err, "unexpected end of JSON");
        const char c = src_[pos_];
        if (c == '{') return ParseObject(out, depth, err);
        if (c == '[') return ParseArray(out, depth, err);
        if (c == '"') { out.type = JsonType::String; return ParseString(out.strVal, err); }
        if (MatchLiteral("true")) { out.type = JsonType::Bool; out.boolVal = true; return true; }
        if (MatchLiteral("false")) { out.type = JsonType::Bool; out.boolVal = false; return true; }
        if (MatchLiteral("null")) { out.type = JsonType::Null; return true; }
        if (c == '-' || (c >= '0' && c <= '9')) { out.type = JsonType::Number; return ParseNumber(err); }
        return Fail(err, "unexpected token in JSON");
    }
};

std::string NormalizeSlashes(std::string_view raw, bool lowercase) {
    std::string out;
    out.reserve(raw.size());
    for (unsigned char c : raw) {
        if (c == '\\') out.push_back('/');
        else out.push_back(lowercase ? static_cast<char>(std::tolower(c)) : static_cast<char>(c));
    }
    while (out.size() >= 2 && out[0] == '.' && out[1] == '/') out.erase(0, 2);
    return out;
}

bool StartsWithSoundPrefix(std::string_view s) {
    if (s.size() < 6 || s[5] != '/') return false;
    static constexpr char kSound[6] = "sound";
    for (size_t i = 0; i < 5; ++i) {
        if (std::tolower(static_cast<unsigned char>(s[i])) != kSound[i]) return false;
    }
    return true;
}

std::string StripSoundPrefix(std::string_view s) {
    return StartsWithSoundPrefix(s) ? std::string(s.substr(6)) : std::string(s);
}

std::string NormalizeReplacement(std::string_view raw, AssetKind kind) {
    std::string out = NormalizeSlashes(raw, false);
    if (kind == AssetKind::Sound && StartsWithSoundPrefix(out)) out.erase(0, 6);
    return out;
}

bool WildcardMatch(std::string_view pat, std::string_view str) {
    size_t p = 0, s = 0, starIdx = std::string_view::npos, matchIdx = 0;
    while (s < str.size()) {
        if (p < pat.size() && pat[p] == str[s]) {
            ++p;
            ++s;
        } else if (p < pat.size() && pat[p] == '*') {
            starIdx = p++;
            matchIdx = s;
        } else if (starIdx != std::string_view::npos) {
            p = starIdx + 1;
            s = ++matchIdx;
        } else {
            return false;
        }
    }
    while (p < pat.size() && pat[p] == '*') ++p;
    return p == pat.size();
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
    std::error_code ec;
    if (!std::filesystem::is_regular_file(filePath, ec)) return true;
    std::ifstream in(filePath, std::ios::binary);
    if (!in.is_open()) return true;
    std::ostringstream ss;
    ss << in.rdbuf();
    const std::string raw = ss.str();
    if (raw.find_first_not_of(" \t\r\n") == std::string::npos) return true;

    JsonValue root;
    std::string err;
    JsonParser parser(raw);
    if (!parser.ParseRoot(root, err)) {
        char buf[512];
        std::snprintf(buf, sizeof(buf), "[ReZE Unprecacher] Failed to parse '%s': %s",
                      filePath.string().c_str(), err.c_str());
        reze::engine::LogError(buf);
        return false;
    }
    if (root.type != JsonType::Object) {
        char buf[512];
        std::snprintf(buf, sizeof(buf), "[ReZE Unprecacher] Top-level JSON in '%s' must be an object.",
                      filePath.string().c_str());
        reze::engine::LogError(buf);
        return false;
    }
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
    bool allOk = true;
    if (!cstrikeDir.empty()) {
        const std::filesystem::path baseDir(cstrikeDir);
        const std::array<std::filesystem::path, 2> cfgDirs = {
            baseDir / "addons" / "amxmodx" / "configs" / "reze",
            baseDir / "addons" / "reze" / "configs",
        };
        for (const auto& dir : cfgDirs) {
            allOk = LoadLayerFile(dir / "precache.json", false, next) && allOk;
            allOk = LoadLayerFile(dir / "precache.local.json", false, next) && allOk;
        }
        const std::string mapLower = reze::util::ToLower(mapName);
        const size_t underPos = mapLower.find('_');
        const std::string prefix = (underPos != std::string::npos && underPos > 0) ? mapLower.substr(0, underPos) : "";
        if (!prefix.empty()) {
            for (const auto& dir : cfgDirs) {
                allOk = LoadLayerFile(dir / "maps" / "prefixes" / (prefix + ".json"), true, next) && allOk;
                allOk = LoadLayerFile(dir / "maps" / "prefixes" / (prefix + "_.json"), true, next) && allOk;
            }
        }
        if (!mapLower.empty()) {
            for (const auto& dir : cfgDirs) {
                allOk = LoadLayerFile(dir / "maps" / (mapLower + ".json"), true, next) && allOk;
                allOk = LoadLayerFile(dir / "maps" / (mapLower + ".local.json"), true, next) && allOk;
            }
        }
    }
    g_State.rules = std::move(next);
    g_State.loadedCstrikeDir = cstrikeDir;
    g_State.loadedMap = reze::util::ToLower(mapName);
    g_State.dirty = false;
    return allOk;
}

const std::string* FindReplacement(const AssetRules& ar, std::string_view matchKey) {
    if (const auto it = ar.exactReplaces.find(std::string(matchKey)); it != ar.exactReplaces.end()) {
        return &it->second;
    }
    for (const auto& [pat, target] : ar.wildcardReplaces) {
        if (WildcardMatch(pat, matchKey)) return &target;
    }
    return nullptr;
}

bool MatchesBlock(const AssetRules& ar, std::string_view matchKey) {
    for (const auto& pat : ar.blockPatterns) {
        if (WildcardMatch(pat, matchKey)) return true;
    }
    return false;
}

} // namespace

void EnsureLoaded(const std::string& cstrikeDir, const std::string& mapName) {
    const std::string mapLower = reze::util::ToLower(mapName);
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
