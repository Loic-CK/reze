#pragma once

#include "../engine_api.h"

#include <string>
#include <vector>

namespace reze::bsp::detail {

void ParseEntityLump(const std::string& lumpText,
                     const std::vector<BspModelBounds>& models,
                     std::vector<BspEntityInfo>& outEntities);

void ExtractObjectives(const std::vector<BspEntityInfo>& entities,
                       std::vector<BspObjectiveInfo>& outObjectives);

void ExtractCausalGraph(std::vector<BspEntityInfo>& entities,
                        BspCausalGraph& outCausal);

} // namespace reze::bsp::detail
