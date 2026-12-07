#include "engine_api.h"
#include "world/bsp_parser_internal.h"
#include "world/stripper.h"

#include <chrono>
#include <cstdint>
#include <fstream>
#include <string>
#include <vector>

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

} // namespace

BspMapData ParseEntityText(const std::string& entityText,
                           const std::vector<BspModelBounds>& modelBounds,
                           const std::string& mapName) {
    const auto t0 = std::chrono::steady_clock::now();

    BspMapData data{};
    data.mapName = mapName;
    data.bspVersion = kGoldSrcBspVersion;
    detail::ParseEntityLump(entityText, modelBounds, data.entities);
    detail::ExtractObjectives(data.entities, data.objectives);
    detail::ExtractCausalGraph(data.entities, data.causal);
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

    std::string entityText;
    if (const std::string* patchedEntities = reze::stripper::GetPatchedEntityLump(mapName)) {
        entityText = *patchedEntities;
    } else {
        entityText.assign(static_cast<size_t>(entLump.length), '\0');
        if (entLump.length > 0) {
            file.seekg(entLump.offset, std::ios::beg);
            if (!file.read(entityText.data(), entLump.length)) {
                return data;
            }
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
