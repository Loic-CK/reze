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
                     const std::vector<BspModel>& models,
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
                const BspModel& m = models[static_cast<size_t>(modelIdx)];
                ent.mins = {m.mins[0], m.mins[1], m.mins[2]};
                ent.maxs = {m.maxs[0], m.maxs[1], m.maxs[2]};
                ent.hasBrushBounds = true;
                const Vec3 bboxCenter = (ent.mins + ent.maxs) * 0.5f;
                const Vec3 modelOrigin = {m.origin[0], m.origin[1], m.origin[2]};
                ent.centroid = ent.origin + modelOrigin + bboxCenter;
            } else {
                ent.centroid = ent.origin;
            }
        } else {
            ent.centroid = ent.origin;
        }

        // Build target dependency outputs
        if (!ent.target.empty()) {
            ent.outputs.push_back(BspTargetLink{ent.target, ent.delay});
        }
        if (ToLower(ent.classname) == "multi_manager") {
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

} // namespace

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

    std::vector<BspModel> models;
    const size_t modelCount = static_cast<size_t>(mdlLump.length) / sizeof(BspModel);
    if (modelCount > 0) {
        models.resize(modelCount);
        file.seekg(mdlLump.offset, std::ios::beg);
        if (!file.read(reinterpret_cast<char*>(models.data()),
                       static_cast<std::streamsize>(modelCount * sizeof(BspModel)))) {
            models.clear();
        }
    }

    ParseEntityLump(entityText, models, data.entities);
    ExtractObjectives(data.entities, data.objectives);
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
