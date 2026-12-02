#pragma once

#include "../engine_api.h"

#include <cstdlib>
#include <string>
#include <vector>

namespace reze::bsp::detail {

inline Vec3 ParseVec3(const std::string& val) {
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

inline bool LooksLikeEscapeKeyword(const std::string& text) {
    const std::string lower = reze::util::ToLower(text);
    return lower.find("escape") != std::string::npos ||
           lower.find("nuke") != std::string::npos ||
           lower.find("heli") != std::string::npos ||
           lower.find("chopper") != std::string::npos ||
           lower.find("boat") != std::string::npos ||
           lower.find("extract") != std::string::npos ||
           lower.find("final") != std::string::npos ||
           lower.find("win") != std::string::npos;
}

void ParseEntityLump(const std::string& lumpText,
                     const std::vector<BspModelBounds>& models,
                     std::vector<BspEntityInfo>& outEntities);

void ExtractObjectives(const std::vector<BspEntityInfo>& entities,
                       std::vector<BspObjectiveInfo>& outObjectives);

void ExtractCausalGraph(std::vector<BspEntityInfo>& entities,
                        BspCausalGraph& outCausal);

} // namespace reze::bsp::detail
