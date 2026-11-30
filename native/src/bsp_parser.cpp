#include "engine_api.h"

#include <algorithm>
#include <cctype>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <queue>
#include <unordered_set>

namespace reze::bsp {

namespace {

constexpr int32_t kGoldSrcBspVersion = 30;
constexpr size_t kHeaderLumps = 15;
constexpr size_t kLumpEntities = 0;
constexpr size_t kLumpModels = 14;

struct BspLump {
    int32_t offset = 0;
    int32_t length = 0;
};

struct BspHeader {
    int32_t version = 0;
    BspLump lumps[kHeaderLumps]{};
};

struct BspModel {
    float mins[3]{};
    float maxs[3]{};
    float origin[3]{};
    int32_t headnode[4]{};
    int32_t visleafs = 0;
    int32_t firstface = 0;
    int32_t numfaces = 0;
};

static_assert(sizeof(BspLump) == 8, "GoldSrc BspLump must be 8 bytes");
static_assert(sizeof(BspHeader) == 4 + 15 * 8, "GoldSrc BspHeader must be 124 bytes");
static_assert(sizeof(BspModel) == 64, "GoldSrc dmodel_t must be 64 bytes");

BspMapData g_currentMap{};

std::string ToLower(const std::string& s) {
    std::string out;
    out.reserve(s.size());
    for (unsigned char c : s) {
        out.push_back(static_cast<char>(std::tolower(c)));
    }
    return out;
}

std::string Trim(const std::string& s) {
    size_t start = 0;
    while (start < s.size() && std::isspace(static_cast<unsigned char>(s[start]))) {
        ++start;
    }
    size_t end = s.size();
    while (end > start && std::isspace(static_cast<unsigned char>(s[end - 1]))) {
        --end;
    }
    return s.substr(start, end - start);
}

Vec3 ParseVec3(const std::string& val) {
    Vec3 out{};
    const char* p = val.c_str();
    char* end = nullptr;
    out.x = std::strtof(p, &end);
    if (end && *end != '\0') {
        out.y = std::strtof(end, &end);
        if (end && *end != '\0') {
            out.z = std::strtof(end, nullptr);
        }
    }
    return out;
}

bool IsStandardMultiManagerKey(const std::string& lowerKey) {
    return lowerKey == "classname" ||
           lowerKey == "targetname" ||
           lowerKey == "origin" ||
           lowerKey == "angles" ||
           lowerKey == "angle" ||
           lowerKey == "spawnflags" ||
           lowerKey == "model" ||
           lowerKey == "wait" ||
           lowerKey == "delay" ||
           lowerKey == "killtarget" ||
           lowerKey == "master" ||
           lowerKey == "globalname" ||
           lowerKey == "rendermode" ||
           lowerKey == "renderamt" ||
           lowerKey == "rendercolor" ||
           lowerKey == "renderfx";
}

bool IsPrecededByStageWord(const std::string& lower, size_t numStart) {
    size_t end = numStart;
    while (end > 0) {
        char c = lower[end - 1];
        if (c == ' ' || c == ':' || c == '#' || c == '-' || c == '\t') {
            --end;
        } else {
            break;
        }
    }
    if (end == 0) return false;

    size_t start = end;
    while (start > 0 && std::isalpha(static_cast<unsigned char>(lower[start - 1]))) {
        --start;
    }
    const std::string word = lower.substr(start, end - start);
    return word == "stage" || word == "level" || word == "lvl" ||
           word == "act" || word == "part" || word == "round" || word == "phase";
}

float ExtractDefendSecondsFromText(const std::string& text) {
    if (text.empty()) return 0.0f;

    const std::string lower = ToLower(text);
    const bool hasContext =
        lower.find("hold") != std::string::npos ||
        lower.find("defend") != std::string::npos ||
        lower.find("open") != std::string::npos ||
        lower.find("depart") != std::string::npos ||
        lower.find("leav") != std::string::npos ||
        lower.find("wait") != std::string::npos ||
        lower.find("door") != std::string::npos ||
        lower.find("gate") != std::string::npos ||
        lower.find("lift") != std::string::npos ||
        lower.find("elev") != std::string::npos ||
        lower.find("heli") != std::string::npos ||
        lower.find("chopper") != std::string::npos ||
        lower.find("boat") != std::string::npos ||
        lower.find("train") != std::string::npos ||
        lower.find("nuke") != std::string::npos ||
        lower.find("bridge") != std::string::npos ||
        lower.find("tele") != std::string::npos ||
        lower.find("resist") != std::string::npos ||
        lower.find("survive") != std::string::npos ||
        lower.find("break") != std::string::npos ||
        lower.find("activat") != std::string::npos;

    size_t pos = 0;
    const size_t len = lower.size();
    while (pos < len) {
        if (!std::isdigit(static_cast<unsigned char>(lower[pos]))) {
            ++pos;
            continue;
        }
        const size_t numStart = pos;
        int val = 0;
        bool overflow = false;
        while (pos < len && std::isdigit(static_cast<unsigned char>(lower[pos]))) {
            if (val > 300) {
                overflow = true;
            } else {
                val = val * 10 + (lower[pos] - '0');
            }
            ++pos;
        }
        if (overflow || val < 2 || val > 300) continue;

        size_t after = pos;
        while (after < len && (lower[after] == ' ' || lower[after] == '\t')) {
            ++after;
        }
        if (after < len) {
            if (lower[after] == '%' ||
                (lower[after] == 'h' && after + 1 < len && lower[after + 1] == 'p')) {
                continue;
            }
        }

        bool hasSecUnit = false;
        if (after < len && lower[after] == 's') {
            const size_t next = after + 1;
            if (next >= len || !std::isalpha(static_cast<unsigned char>(lower[next]))) {
                hasSecUnit = true;
            } else if (lower.compare(after, 3, "sec") == 0) {
                hasSecUnit = true;
            }
        }

        if (hasSecUnit) {
            return static_cast<float>(val);
        }
        if (hasContext && !IsPrecededByStageWord(lower, numStart)) {
            return static_cast<float>(val);
        }
    }
    return 0.0f;
}

bool LooksLikeEscapeKeyword(const std::string& text) {
    const std::string lower = ToLower(text);
    return lower.find("escape") != std::string::npos ||
           lower.find("nuke") != std::string::npos ||
           lower.find("heli") != std::string::npos ||
           lower.find("chopper") != std::string::npos ||
           lower.find("boat") != std::string::npos ||
           lower.find("extract") != std::string::npos ||
           lower.find("final") != std::string::npos ||
           lower.find("win") != std::string::npos;
}

std::string CleanLabel(const std::string& in) {
    std::string out;
    out.reserve(std::min<size_t>(in.size(), 96));
    bool prevSpace = true;
    for (unsigned char c : in) {
        if (c == '\r' || c == '\n' || c == '\t') c = ' ';
        if (c == ' ') {
            if (prevSpace) continue;
            prevSpace = true;
        } else {
            prevSpace = false;
        }
        out.push_back(static_cast<char>(c));
        if (out.size() >= 96) break;
    }
    return Trim(out);
}

void ParseEntityLump(const std::string& lumpText,
                     const std::vector<BspModelBounds>& models,
                     std::vector<BspEntityInfo>& outEntities) {
    size_t pos = 0;
    const size_t len = lumpText.size();

    auto skipWsAndComments = [&]() {
        while (pos < len) {
            const char c = lumpText[pos];
            if (c == '\0') {
                pos = len;
                return;
            }
            if (std::isspace(static_cast<unsigned char>(c))) {
                ++pos;
                continue;
            }
            if (c == '/' && pos + 1 < len && lumpText[pos + 1] == '/') {
                pos += 2;
                while (pos < len && lumpText[pos] != '\n') ++pos;
                continue;
            }
            break;
        }
    };

    auto readQuoted = [&](std::string& out) -> bool {
        skipWsAndComments();
        if (pos >= len || lumpText[pos] != '"') return false;
        ++pos;
        const size_t start = pos;
        while (pos < len && lumpText[pos] != '"' && lumpText[pos] != '\0') {
            ++pos;
        }
        out.assign(lumpText, start, pos - start);
        if (pos < len && lumpText[pos] == '"') {
            ++pos;
        }
        return true;
    };

    int bspIdx = 0;
    while (pos < len) {
        skipWsAndComments();
        if (pos >= len) break;
        if (lumpText[pos] != '{') {
            ++pos;
            continue;
        }
        ++pos; // consume '{'

        BspEntityInfo ent{};
        ent.bspIndex = bspIdx++;

        while (pos < len) {
            skipWsAndComments();
            if (pos >= len) break;
            if (lumpText[pos] == '}') {
                ++pos;
                break;
            }
            std::string key;
            std::string val;
            if (!readQuoted(key)) {
                ++pos;
                continue;
            }
            if (!readQuoted(val)) {
                break;
            }

            ent.props[key] = val;
            const std::string lowerKey = ToLower(key);

            if (lowerKey == "classname") {
                ent.classname = val;
            } else if (lowerKey == "targetname") {
                ent.targetname = val;
            } else if (lowerKey == "target") {
                ent.target = val;
            } else if (lowerKey == "message") {
                ent.message = val;
            } else if (lowerKey == "model") {
                ent.model = val;
            } else if (lowerKey == "spawnflags") {
                ent.spawnflags = std::atoi(val.c_str());
            } else if (lowerKey == "wait") {
                ent.wait = std::strtof(val.c_str(), nullptr);
            } else if (lowerKey == "delay") {
                ent.delay = std::strtof(val.c_str(), nullptr);
            } else if (lowerKey == "health") {
                ent.health = std::strtof(val.c_str(), nullptr);
            } else if (lowerKey == "origin") {
                ent.origin = ParseVec3(val);
            }
        }

        // Resolve brush model bounds & world-space centroid from LUMP_MODELS
        if (ent.model.size() >= 2 && ent.model[0] == '*') {
            const int modelIdx = std::atoi(ent.model.c_str() + 1);
            if (modelIdx >= 0 && static_cast<size_t>(modelIdx) < models.size()) {
                const BspModelBounds& m = models[static_cast<size_t>(modelIdx)];
                ent.mins = m.mins;
                ent.maxs = m.maxs;
                ent.hasBrushBounds = true;
                const Vec3 bboxCenter = (ent.mins + ent.maxs) * 0.5f;
                ent.centroid = ent.origin + m.origin + bboxCenter;
            } else {
                ent.centroid = ent.origin;
            }
        } else {
            ent.centroid = ent.origin;
        }

        // Build target dependency outputs
        const std::string lowerCls = ToLower(ent.classname);
        if (!ent.target.empty()) {
            ent.outputs.push_back(BspTargetLink{ent.target, ent.delay});
        }
        // GoldSrc path_track / path_corner fire `message` upon train arrival
        if ((lowerCls == "path_track" || lowerCls == "path_corner") && !ent.message.empty()) {
            ent.outputs.push_back(BspTargetLink{ent.message, 0.0f});
        }
        if (lowerCls == "multi_manager") {
            for (const auto& [k, v] : ent.props) {
                const std::string lk = ToLower(k);
                if (IsStandardMultiManagerKey(lk)) continue;
                std::string cleanTarget = k;
                const size_t hashPos = cleanTarget.find('#');
                if (hashPos != std::string::npos) {
                    cleanTarget.resize(hashPos);
                }
                if (cleanTarget.empty()) continue;
                const float linkDelay = std::max(0.0f, std::strtof(v.c_str(), nullptr));
                ent.outputs.push_back(BspTargetLink{cleanTarget, linkDelay});
            }
        }

        if (!ent.classname.empty()) {
            outEntities.push_back(std::move(ent));
        }
    }
}

void ExtractObjectives(const std::vector<BspEntityInfo>& entities,
                       std::vector<BspObjectiveInfo>& outObjectives) {
    // Index entities by lowercased targetname for fast DAG traversal
    std::unordered_map<std::string, std::vector<size_t>> byTargetName;
    byTargetName.reserve(entities.size());
    for (size_t i = 0; i < entities.size(); ++i) {
        if (!entities[i].targetname.empty()) {
            byTargetName[ToLower(entities[i].targetname)].push_back(i);
        }
    }

    int order = 1;
    for (size_t i = 0; i < entities.size(); ++i) {
        const BspEntityInfo& ent = entities[i];
        const std::string cls = ToLower(ent.classname);

        const bool isButton = (cls == "func_button" || cls == "func_rot_button");
        const bool isTrigger = (cls == "trigger_once" || cls == "trigger_multiple");
        const bool isBreakable = (cls == "func_breakable" && ent.health > 0.0f &&
                                  (!ent.target.empty() || !ent.targetname.empty() || ent.health >= 300.0f));

        if (!isButton && !isTrigger && !isBreakable) {
            continue;
        }
        // Skip triggers with no outgoing links and no targetname/message
        if (isTrigger && ent.outputs.empty() && ent.targetname.empty() && ent.message.empty()) {
            continue;
        }

        float defendSecs = ExtractDefendSecondsFromText(ent.message);
        float maxManagerDelay = 0.0f;
        std::string bestLabel = CleanLabel(ent.message);
        bool isEscape = LooksLikeEscapeKeyword(ent.targetname) ||
                        LooksLikeEscapeKeyword(ent.target) ||
                        LooksLikeEscapeKeyword(ent.message);

        // BFS along outgoing target edges (up to depth 4)
        struct Node {
            size_t idx;
            int depth;
            float accumDelay;
        };
        std::queue<Node> q;
        std::unordered_set<size_t> visited;
        visited.insert(i);
        q.push({i, 0, 0.0f});

        while (!q.empty()) {
            const Node cur = q.front();
            q.pop();
            if (cur.depth >= 4) continue;

            const BspEntityInfo& curEnt = entities[cur.idx];
            const std::string curCls = ToLower(curEnt.classname);

            for (const BspTargetLink& link : curEnt.outputs) {
                const float totalDelay = cur.accumDelay + std::max(0.0f, link.delaySec);
                auto it = byTargetName.find(ToLower(link.target));
                if (it == byTargetName.end()) continue;

                for (size_t nextIdx : it->second) {
                    const BspEntityInfo& nextEnt = entities[nextIdx];
                    const std::string nextCls = ToLower(nextEnt.classname);

                    if (nextCls == "game_text" && !nextEnt.message.empty()) {
                        const float parsed = ExtractDefendSecondsFromText(nextEnt.message);
                        if (parsed > defendSecs) {
                            defendSecs = parsed;
                        }
                        if (bestLabel.empty()) {
                            bestLabel = CleanLabel(nextEnt.message);
                        }
                        if (LooksLikeEscapeKeyword(nextEnt.message)) {
                            isEscape = true;
                        }
                    }

                    if (curCls == "multi_manager" && link.delaySec >= 3.0f && link.delaySec <= 120.0f) {
                        if (nextCls == "func_door" || nextCls == "func_door_rotating" ||
                            nextCls == "func_wall_toggle" || nextCls == "func_breakable" ||
                            nextCls == "func_tracktrain" || nextCls == "trigger_teleport" ||
                            nextCls == "trigger_hurt" || nextCls == "path_track") {
                            if (totalDelay > maxManagerDelay && totalDelay <= 180.0f) {
                                maxManagerDelay = totalDelay;
                            }
                        }
                    }

                    if (nextCls == "trigger_hurt") {
                        auto dmgIt = nextEnt.props.find("dmg");
                        if (dmgIt != nextEnt.props.end() && std::strtof(dmgIt->second.c_str(), nullptr) >= 500.0f) {
                            isEscape = true;
                        }
                    } else if (nextCls == "game_end") {
                        isEscape = true;
                    }

                    if (visited.insert(nextIdx).second) {
                        q.push({nextIdx, cur.depth + 1, totalDelay});
                    }
                }
            }
        }

        if (defendSecs <= 0.0f && maxManagerDelay > 0.0f) {
            defendSecs = maxManagerDelay;
        }

        if (bestLabel.empty()) {
            if (!ent.targetname.empty()) {
                bestLabel = ent.targetname;
            } else if (!ent.target.empty()) {
                bestLabel = ent.target;
            } else {
                bestLabel = ent.classname;
            }
        }

        BspObjectiveInfo obj{};
        obj.bspIndex = ent.bspIndex;
        obj.classname = ent.classname;
        obj.targetname = ent.targetname;
        obj.label = bestLabel;
        obj.position = ent.centroid;
        obj.defendSeconds = defendSecs;
        obj.isEscape = isEscape;
        obj.order = order++;
        outObjectives.push_back(std::move(obj));
    }
}

std::string GetPropLower(const BspEntityInfo& ent, const char* key) {
    for (const auto& [k, v] : ent.props) {
        if (ToLower(k) == key) {
            return v;
        }
    }
    return "";
}

float GetPropFloat(const BspEntityInfo& ent, const char* key, float fallback = 0.0f) {
    const std::string val = GetPropLower(ent, key);
    if (val.empty()) return fallback;
    return std::strtof(val.c_str(), nullptr);
}

void GetEntityWorldBounds(const BspEntityInfo& ent, Vec3& outMin, Vec3& outMax) {
    if (ent.hasBrushBounds) {
        outMin = ent.origin + ent.mins;
        outMax = ent.origin + ent.maxs;
    } else {
        outMin = ent.centroid - Vec3{16.0f, 16.0f, 16.0f};
        outMax = ent.centroid + Vec3{16.0f, 16.0f, 16.0f};
    }
}

bool AabbOverlapXY(const Vec3& aMin, const Vec3& aMax, const Vec3& bMin, const Vec3& bMax, float margin = 0.0f) {
    return (aMax.x + margin >= bMin.x && aMin.x - margin <= bMax.x) &&
           (aMax.y + margin >= bMin.y && aMin.y - margin <= bMax.y);
}

bool AabbOverlap3D(const Vec3& aMin, const Vec3& aMax, const Vec3& bMin, const Vec3& bMax, float margin = 0.0f) {
    return AabbOverlapXY(aMin, aMax, bMin, bMax, margin) &&
           (aMax.z + margin >= bMin.z && aMin.z - margin <= bMax.z);
}

bool ContainsAnyKeyword(const std::string& text, const std::initializer_list<const char*>& words) {
    if (text.empty()) return false;
    const std::string lower = ToLower(text);
    for (const char* w : words) {
        if (lower.find(w) != std::string::npos) return true;
    }
    return false;
}

BspActivationMethod ClassifyActivationMethod(const BspEntityInfo& ent, const std::string& lowerCls) {
    if (lowerCls == "trigger_once" || lowerCls == "trigger_multiple") {
        return BspActivationMethod::Touch;
    }
    if (lowerCls == "func_breakable") {
        return BspActivationMethod::Shoot;
    }
    if (lowerCls == "func_button" || lowerCls == "func_rot_button") {
        // SF_BUTTON_DAMAGE_ACTIVATES (health > 0 or bit 9 = 512) / SF_BUTTON_TOUCH_ONLY (bit 8 = 256)
        if (ent.health > 0.0f || (ent.spawnflags & 512) != 0) {
            return BspActivationMethod::Shoot;
        }
        if ((ent.spawnflags & 256) != 0) {
            return BspActivationMethod::Touch;
        }
        return BspActivationMethod::Use;
    }
    return BspActivationMethod::Trigger;
}

bool IsActionableActivatorClass(const BspEntityInfo& ent, const std::string& lowerCls) {
    if (lowerCls == "func_button" || lowerCls == "func_rot_button" ||
        lowerCls == "trigger_once" || lowerCls == "trigger_multiple") {
        return true;
    }
    if (lowerCls == "func_breakable" && (ent.spawnflags & 1) == 0 && ent.health > 0.0f) {
        return true;
    }
    return false;
}

void ExtractCausalGraph(std::vector<BspEntityInfo>& entities, BspCausalGraph& outCausal) {
    std::unordered_map<std::string, std::vector<size_t>> byTargetName;
    byTargetName.reserve(entities.size());
    std::unordered_map<int, size_t> byBspIndex;
    byBspIndex.reserve(entities.size());

    for (size_t i = 0; i < entities.size(); ++i) {
        byBspIndex[entities[i].bspIndex] = i;
        if (!entities[i].targetname.empty()) {
            byTargetName[ToLower(entities[i].targetname)].push_back(i);
        }
    }

    struct RevEdge {
        size_t sourceIdx = 0;
        float delaySec = 0.0f;
    };
    std::vector<std::vector<RevEdge>> revEdges(entities.size());
    for (size_t u = 0; u < entities.size(); ++u) {
        for (const BspTargetLink& link : entities[u].outputs) {
            auto it = byTargetName.find(ToLower(link.target));
            if (it == byTargetName.end()) continue;
            for (size_t v : it->second) {
                revEdges[v].push_back(RevEdge{u, std::max(0.0f, link.delaySec)});
                auto& revList = entities[v].reverseActivators;
                if (std::find(revList.begin(), revList.end(), entities[u].bspIndex) == revList.end()) {
                    revList.push_back(entities[u].bspIndex);
                }
            }
        }
    }

    auto findActivators = [&](size_t targetIdx) -> std::vector<BspActivatorLink> {
        struct QNode {
            size_t idx;
            int depth;
            int pathHops;
            float delaySec;
        };
        std::queue<QNode> q;
        std::unordered_set<size_t> visited;
        std::unordered_map<int, BspActivatorLink> bestByBsp;

        visited.insert(targetIdx);
        q.push({targetIdx, 0, 0, 0.0f});

        while (!q.empty()) {
            const QNode cur = q.front();
            q.pop();
            if (cur.depth >= 6 || cur.pathHops >= 32) continue;

            for (const RevEdge& re : revEdges[cur.idx]) {
                const size_t u = re.sourceIdx;
                const BspEntityInfo& uEnt = entities[u];
                const std::string uCls = ToLower(uEnt.classname);
                const float totalDelay = cur.delaySec + re.delaySec;
                const bool isPath = (uCls == "path_track" || uCls == "path_corner");
                const int nextDepth = isPath ? cur.depth : (cur.depth + 1);
                const int nextHops = isPath ? (cur.pathHops + 1) : cur.pathHops;

                if (IsActionableActivatorClass(uEnt, uCls)) {
                    BspActivatorLink link{};
                    link.activatorBspIndex = uEnt.bspIndex;
                    link.activatorClassname = uEnt.classname;
                    link.activatorTargetname = uEnt.targetname;
                    link.activatorPos = uEnt.centroid;
                    link.method = ClassifyActivationMethod(uEnt, uCls);
                    link.totalDelaySec = totalDelay;
                    link.waitSec = uEnt.wait;
                    link.depth = std::max(1, nextDepth);

                    auto existing = bestByBsp.find(uEnt.bspIndex);
                    if (existing == bestByBsp.end() ||
                        link.depth < existing->second.depth ||
                        (link.depth == existing->second.depth && link.totalDelaySec < existing->second.totalDelaySec)) {
                        bestByBsp[uEnt.bspIndex] = std::move(link);
                    }
                    continue; // stop at player-actionable activator
                }

                if (visited.insert(u).second) {
                    q.push({u, nextDepth, nextHops, totalDelay});
                }
            }
        }

        std::vector<BspActivatorLink> out;
        out.reserve(bestByBsp.size());
        for (auto& [k, v] : bestByBsp) {
            (void)k;
            out.push_back(std::move(v));
        }
        std::sort(out.begin(), out.end(), [](const BspActivatorLink& a, const BspActivatorLink& b) {
            if (a.depth != b.depth) return a.depth < b.depth;
            if (a.totalDelaySec != b.totalDelaySec) return a.totalDelaySec < b.totalDelaySec;
            return a.activatorBspIndex < b.activatorBspIndex;
        });
        return out;
    };

    struct HurtVolume {
        Vec3 min{};
        Vec3 max{};
        std::string targetname;
        float dmg = 0.0f;
    };
    std::vector<HurtVolume> hurtVolumes;
    for (const auto& ent : entities) {
        if (ToLower(ent.classname) == "trigger_hurt") {
            HurtVolume hv{};
            GetEntityWorldBounds(ent, hv.min, hv.max);
            hv.targetname = ToLower(ent.targetname);
            hv.dmg = GetPropFloat(ent, "dmg", 10.0f);
            hurtVolumes.push_back(std::move(hv));
        }
    }

    // Track bspIndices of causal objects for button target mapping
    std::unordered_set<int> causalTargetBspIndices;

    // 1. Doors & Toggle Walls
    for (size_t i = 0; i < entities.size(); ++i) {
        const auto& ent = entities[i];
        const std::string cls = ToLower(ent.classname);
        if (cls == "func_door" && (ent.spawnflags & (1u << 31)) != 0) {
            continue; // SF_DOOR_ACTUALLY_WATER
        }
        if (cls != "func_door" && cls != "func_door_rotating" && cls != "func_wall_toggle") {
            continue;
        }
        BspDoorInfo door{};
        door.bspIndex = ent.bspIndex;
        door.classname = ent.classname;
        door.targetname = ent.targetname;
        door.model = ent.model;
        door.centroid = ent.centroid;
        GetEntityWorldBounds(ent, door.mins, door.maxs);
        door.startOpen = (ent.spawnflags & 1) != 0;
        door.passable = (ent.spawnflags & 8) != 0;
        door.toggleable = (cls == "func_wall_toggle") || ((ent.spawnflags & 32) != 0) || (ent.wait < 0.0f);
        door.useOnly = (cls != "func_wall_toggle") && ((ent.spawnflags & 256) != 0);
        door.waitSec = ent.wait;
        door.activators = findActivators(i);
        causalTargetBspIndices.insert(door.bspIndex);
        outCausal.doors.push_back(std::move(door));
    }

    // 2. Breakables (Obstacle / DenialBridge / Boss)
    for (size_t i = 0; i < entities.size(); ++i) {
        const auto& ent = entities[i];
        const std::string cls = ToLower(ent.classname);
        if (cls != "func_breakable") continue;
        const bool triggerOnly = (ent.spawnflags & 1) != 0;
        if (ent.health <= 0.0f && !triggerOnly) continue;

        BspBreakableInfo brk{};
        brk.bspIndex = ent.bspIndex;
        brk.targetname = ent.targetname;
        brk.model = ent.model;
        brk.centroid = ent.centroid;
        GetEntityWorldBounds(ent, brk.mins, brk.maxs);
        brk.health = ent.health;
        brk.triggerOnly = triggerOnly;

        const Vec3 size = brk.maxs - brk.mins;
        const bool isBoss =
            ent.health >= 3000.0f ||
            ContainsAnyKeyword(ent.targetname, {"boss", "nemesis", "dragon", "garg", "alien", "tyrant", "titan", "balrog", "sephiroth", "trex", "dino"});

        bool hasHurtBelow = false;
        if (!isBoss && size.z <= 80.0f && std::max(size.x, size.y) >= 72.0f) {
            for (const auto& hv : hurtVolumes) {
                if (AabbOverlapXY(brk.mins, brk.maxs, hv.min, hv.max, 32.0f) &&
                    hv.min.z <= brk.mins.z + 16.0f) {
                    hasHurtBelow = true;
                    break;
                }
            }
        }
        const bool bridgeName = ContainsAnyKeyword(
            ent.targetname, {"bridge", "puente", "plank", "floor", "trap", "trampa", "glass", "catwalk", "walkway", "rope"});

        if (isBoss) {
            brk.kind = BspBreakableKind::Boss;
        } else if (hasHurtBelow || (bridgeName && size.z <= 96.0f && std::max(size.x, size.y) >= 64.0f)) {
            brk.kind = BspBreakableKind::DenialBridge;
        } else {
            brk.kind = BspBreakableKind::Obstacle;
        }

        brk.activators = findActivators(i);
        causalTargetBspIndices.insert(brk.bspIndex);
        outCausal.breakables.push_back(std::move(brk));
    }

    // 3. Vehicles & Elevators (func_tracktrain, func_train, func_plat, func_platrot)
    for (size_t i = 0; i < entities.size(); ++i) {
        const auto& ent = entities[i];
        const std::string cls = ToLower(ent.classname);
        if (cls != "func_tracktrain" && cls != "func_train" && cls != "func_plat" && cls != "func_platrot") {
            continue;
        }

        BspVehicleInfo veh{};
        veh.bspIndex = ent.bspIndex;
        veh.classname = ent.classname;
        veh.targetname = ent.targetname;
        veh.model = ent.model;
        veh.mins = ent.mins;
        veh.maxs = ent.maxs;
        veh.speed = std::max(10.0f, GetPropFloat(ent, "speed", 100.0f));
        veh.boardingOrigin = (ent.origin.lengthSq() > 1.0f) ? ent.origin : ent.centroid;

        if (cls == "func_tracktrain" || cls == "func_train") {
            std::string curTarget = ent.target;
            std::unordered_set<size_t> seenPath;
            for (int hop = 0; hop < 64 && !curTarget.empty(); ++hop) {
                auto it = byTargetName.find(ToLower(curTarget));
                if (it == byTargetName.end() || it->second.empty()) break;

                size_t wpIdx = it->second[0];
                for (size_t cand : it->second) {
                    const std::string cCls = ToLower(entities[cand].classname);
                    if (cCls == "path_track" || cCls == "path_corner") {
                        wpIdx = cand;
                        break;
                    }
                }
                if (!seenPath.insert(wpIdx).second) break;

                const BspEntityInfo& wpEnt = entities[wpIdx];
                const std::string wpCls = ToLower(wpEnt.classname);
                if (wpCls != "path_track" && wpCls != "path_corner") break;

                BspVehicleWaypoint wp{};
                wp.bspIndex = wpEnt.bspIndex;
                wp.targetname = wpEnt.targetname;
                wp.origin = wpEnt.origin;
                wp.speed = GetPropFloat(wpEnt, "speed", veh.speed);
                wp.fireTarget = wpEnt.message;
                wp.isStop = ((wpEnt.spawnflags & 8) != 0) || wpEnt.target.empty();
                veh.waypoints.push_back(std::move(wp));
                curTarget = wpEnt.target;
            }
        } else {
            // func_plat / func_platrot
            const float height = std::max(32.0f, GetPropFloat(ent, "height", std::max(64.0f, ent.maxs.z - ent.mins.z)));
            BspVehicleWaypoint wp0{};
            wp0.bspIndex = ent.bspIndex;
            wp0.targetname = ent.targetname + "_start";
            wp0.origin = veh.boardingOrigin;
            wp0.speed = veh.speed;
            wp0.isStop = true;
            BspVehicleWaypoint wp1{};
            wp1.bspIndex = ent.bspIndex;
            wp1.targetname = ent.targetname + "_top";
            wp1.origin = veh.boardingOrigin + Vec3{0.0f, 0.0f, height};
            wp1.speed = veh.speed;
            wp1.isStop = true;
            veh.waypoints.push_back(std::move(wp0));
            veh.waypoints.push_back(std::move(wp1));
        }

        if (!veh.waypoints.empty()) {
            veh.waypoints.back().isStop = true;
            veh.finalDestination = veh.waypoints.back().origin;
            float dist = veh.boardingOrigin.distTo(veh.waypoints[0].origin);
            for (size_t w = 1; w < veh.waypoints.size(); ++w) {
                dist += veh.waypoints[w - 1].origin.distTo(veh.waypoints[w].origin);
            }
            veh.totalTravelDist = dist;
        } else {
            veh.finalDestination = veh.boardingOrigin;
            veh.totalTravelDist = 0.0f;
        }

        // Compute safe deck bounds relative to vehicle origin (inset + trigger_hurt clipping)
        if (ent.hasBrushBounds) {
            const Vec3 size = ent.maxs - ent.mins;
            const float insetX = std::min(12.0f, std::max(0.0f, size.x * 0.20f));
            const float insetY = std::min(12.0f, std::max(0.0f, size.y * 0.20f));
            veh.safeDeckMins.x = ent.mins.x + insetX;
            veh.safeDeckMaxs.x = ent.maxs.x - insetX;
            veh.safeDeckMins.y = ent.mins.y + insetY;
            veh.safeDeckMaxs.y = ent.maxs.y - insetY;
            if (size.z > 80.0f) {
                // Hollow cabin (helicopter / train): walkable floor near bottom, roof clipped
                veh.safeDeckMins.z = ent.mins.z + 8.0f;
                veh.safeDeckMaxs.z = ent.maxs.z - 16.0f;
            } else {
                // Flat platform / ramp
                veh.safeDeckMins.z = ent.maxs.z - 8.0f;
                veh.safeDeckMaxs.z = ent.maxs.z + 64.0f;
            }

            Vec3 vehWorldMin = veh.boardingOrigin + ent.mins;
            Vec3 vehWorldMax = veh.boardingOrigin + ent.maxs;
            const float midLocalZ = (ent.mins.z + ent.maxs.z) * 0.5f;
            for (const auto& hv : hurtVolumes) {
                const bool overlaps = AabbOverlap3D(vehWorldMin, vehWorldMax, hv.min, hv.max, 24.0f);
                const bool sharesHeliName =
                    ContainsAnyKeyword(hv.targetname, {"heli", "rotor", "blade"}) &&
                    ContainsAnyKeyword(ent.targetname, {"heli", "rescate", "chopper"});
                if (!overlaps && !sharesHeliName) continue;

                const float hurtLocalMinZ = hv.min.z - veh.boardingOrigin.z;
                const float hurtLocalMaxZ = hv.max.z - veh.boardingOrigin.z;
                if (hurtLocalMinZ >= midLocalZ) {
                    veh.safeDeckMaxs.z = std::min(veh.safeDeckMaxs.z, hurtLocalMinZ - 8.0f);
                } else {
                    veh.safeDeckMins.z = std::max(veh.safeDeckMins.z, hurtLocalMaxZ + 8.0f);
                }
            }
            if (veh.safeDeckMaxs.z < veh.safeDeckMins.z + 8.0f) {
                veh.safeDeckMaxs.z = veh.safeDeckMins.z + 8.0f;
            }
        } else {
            veh.safeDeckMins = {-32.0f, -32.0f, 0.0f};
            veh.safeDeckMaxs = {32.0f, 32.0f, 64.0f};
        }

        veh.activators = findActivators(i);

        bool escapeHint =
            veh.totalTravelDist >= 900.0f ||
            LooksLikeEscapeKeyword(ent.targetname) ||
            ContainsAnyKeyword(ent.targetname, {"rescate", "escape", "heli", "boat", "train", "chopper"});
        if (!escapeHint) {
            for (const auto& wp : veh.waypoints) {
                if (LooksLikeEscapeKeyword(wp.fireTarget) || LooksLikeEscapeKeyword(wp.targetname)) {
                    escapeHint = true;
                    break;
                }
            }
        }
        veh.isEscapeVehicle = escapeHint;

        causalTargetBspIndices.insert(veh.bspIndex);
        outCausal.vehicles.push_back(std::move(veh));
    }

    // 4. Zombie Shortcut Teleports (trigger_teleport -> info_teleport_destination)
    for (size_t i = 0; i < entities.size(); ++i) {
        const auto& ent = entities[i];
        if (ToLower(ent.classname) != "trigger_teleport") continue;

        BspTeleportInfo tp{};
        tp.triggerBspIndex = ent.bspIndex;
        tp.targetname = ent.targetname;
        tp.destName = ent.target;
        tp.model = ent.model;
        tp.triggerOrigin = ent.centroid;
        GetEntityWorldBounds(ent, tp.triggerMins, tp.triggerMaxs);
        tp.activators = findActivators(i);
        tp.startsDisabled = ((ent.spawnflags & 2) != 0) || (!ent.targetname.empty() && !tp.activators.empty());

        if (!ent.target.empty()) {
            auto it = byTargetName.find(ToLower(ent.target));
            if (it != byTargetName.end() && !it->second.empty()) {
                size_t destIdx = it->second[0];
                for (size_t cand : it->second) {
                    if (ToLower(entities[cand].classname) == "info_teleport_destination") {
                        destIdx = cand;
                        break;
                    }
                }
                const BspEntityInfo& dest = entities[destIdx];
                tp.destOrigin = dest.origin;
                const std::string anglesStr = GetPropLower(dest, "angles");
                if (!anglesStr.empty()) {
                    tp.destAngles = ParseVec3(anglesStr);
                } else {
                    tp.destAngles.y = GetPropFloat(dest, "angle", 0.0f);
                }
                tp.hasDestination = true;
            }
        }

        causalTargetBspIndices.insert(tp.triggerBspIndex);
        outCausal.teleports.push_back(std::move(tp));
    }

    // 5. Buttons & Progression Triggers (forward causal links)
    for (size_t i = 0; i < entities.size(); ++i) {
        const auto& ent = entities[i];
        const std::string cls = ToLower(ent.classname);
        if (cls != "func_button" && cls != "func_rot_button" &&
            cls != "trigger_once" && cls != "trigger_multiple") {
            continue;
        }
        if ((cls == "trigger_once" || cls == "trigger_multiple") && ent.outputs.empty()) {
            continue;
        }

        BspButtonInfo btn{};
        btn.bspIndex = ent.bspIndex;
        btn.classname = ent.classname;
        btn.targetname = ent.targetname;
        btn.target = ent.target;
        btn.model = ent.model;
        btn.position = ent.centroid;
        GetEntityWorldBounds(ent, btn.mins, btn.maxs);
        btn.method = ClassifyActivationMethod(ent, cls);
        btn.waitSec = ent.wait;
        btn.delaySec = ent.delay;

        std::queue<std::pair<size_t, int>> fq;
        std::unordered_set<size_t> fVisited;
        fVisited.insert(i);
        fq.push({i, 0});
        while (!fq.empty()) {
            const auto [curIdx, depth] = fq.front();
            fq.pop();
            if (depth >= 5) continue;

            for (const BspTargetLink& link : entities[curIdx].outputs) {
                auto it = byTargetName.find(ToLower(link.target));
                if (it == byTargetName.end()) continue;
                for (size_t nxt : it->second) {
                    const int nxtBsp = entities[nxt].bspIndex;
                    if (causalTargetBspIndices.count(nxtBsp) > 0 &&
                        std::find(btn.targetBspIndices.begin(), btn.targetBspIndices.end(), nxtBsp) == btn.targetBspIndices.end()) {
                        btn.targetBspIndices.push_back(nxtBsp);
                    }
                    if (fVisited.insert(nxt).second) {
                        fq.push({nxt, depth + 1});
                    }
                }
            }
        }

        outCausal.buttons.push_back(std::move(btn));
    }
}

} // namespace

BspMapData ParseEntityText(const std::string& entityText,
                           const std::vector<BspModelBounds>& modelBounds,
                           const std::string& mapName) {
    const auto t0 = std::chrono::steady_clock::now();

    BspMapData data{};
    data.mapName = mapName;
    data.bspVersion = kGoldSrcBspVersion;
    ParseEntityLump(entityText, modelBounds, data.entities);
    ExtractObjectives(data.entities, data.objectives);
    ExtractCausalGraph(data.entities, data.causal);
    data.valid = !data.entities.empty();

    const auto t1 = std::chrono::steady_clock::now();
    data.parseTimeMs = std::chrono::duration<double, std::milli>(t1 - t0).count();
    return data;
}

BspMapData ParseFile(const std::string& bspPath, const std::string& mapName) {
    const auto t0 = std::chrono::steady_clock::now();

    BspMapData data{};
    data.mapName = mapName;
    data.bspPath = bspPath;
    data.valid = false;

    std::ifstream file(bspPath, std::ios::binary | std::ios::ate);
    if (!file.is_open()) {
        return data;
    }

    const std::streamoff fileSizeOff = file.tellg();
    if (fileSizeOff < static_cast<std::streamoff>(sizeof(BspHeader))) {
        return data;
    }
    const uint64_t fileSize = static_cast<uint64_t>(fileSizeOff);

    file.seekg(0, std::ios::beg);
    BspHeader header{};
    if (!file.read(reinterpret_cast<char*>(&header), sizeof(header))) {
        return data;
    }

    data.bspVersion = header.version;
    if (header.version != kGoldSrcBspVersion) {
        return data;
    }

    const BspLump& entLump = header.lumps[kLumpEntities];
    const BspLump& mdlLump = header.lumps[kLumpModels];

    if (entLump.offset < 0 || entLump.length < 0 ||
        static_cast<uint64_t>(entLump.offset) + static_cast<uint64_t>(entLump.length) > fileSize) {
        return data;
    }
    if (mdlLump.offset < 0 || mdlLump.length < 0 ||
        static_cast<uint64_t>(mdlLump.offset) + static_cast<uint64_t>(mdlLump.length) > fileSize) {
        return data;
    }

    std::string entityText(static_cast<size_t>(entLump.length), '\0');
    if (entLump.length > 0) {
        file.seekg(entLump.offset, std::ios::beg);
        if (!file.read(entityText.data(), entLump.length)) {
            return data;
        }
    }

    std::vector<BspModelBounds> modelBounds;
    const size_t modelCount = static_cast<size_t>(mdlLump.length) / sizeof(BspModel);
    if (modelCount > 0) {
        std::vector<BspModel> rawModels(modelCount);
        file.seekg(mdlLump.offset, std::ios::beg);
        if (file.read(reinterpret_cast<char*>(rawModels.data()),
                      static_cast<std::streamsize>(modelCount * sizeof(BspModel)))) {
            modelBounds.reserve(modelCount);
            for (const BspModel& m : rawModels) {
                BspModelBounds mb{};
                mb.mins = {m.mins[0], m.mins[1], m.mins[2]};
                mb.maxs = {m.maxs[0], m.maxs[1], m.maxs[2]};
                mb.origin = {m.origin[0], m.origin[1], m.origin[2]};
                modelBounds.push_back(mb);
            }
        }
    }

    data = ParseEntityText(entityText, modelBounds, mapName);
    data.bspPath = bspPath;
    data.valid = true;

    const auto t1 = std::chrono::steady_clock::now();
    data.parseTimeMs = std::chrono::duration<double, std::milli>(t1 - t0).count();
    return data;
}

const BspMapData& LoadForCurrentMap(const std::string& cstrikeDir, const std::string& mapName) {
    std::string path = cstrikeDir;
    if (!path.empty() && path.back() != '/' && path.back() != '\\') {
        path.push_back('/');
    }
    path += "maps/";
    path += mapName;
    path += ".bsp";

    g_currentMap = ParseFile(path, mapName);
    return g_currentMap;
}

void Clear() {
    g_currentMap = BspMapData{};
}

const BspMapData& GetCurrent() {
    return g_currentMap;
}

} // namespace reze::bsp
