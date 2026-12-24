#pragma once

#include "ghost_types.h"
#include <string>
#include <string_view>

namespace reze::bot_brain::demo_recorder {

bool IsSafeMapName(std::string_view name);
bool Start(const std::string& cstrikeDir, const std::string& mapName, uint32_t bspChecksum,
           int targetPlayerId = 0);
void Sample(double now, const NavMeshData* nav);
void RecordEvent(double now, DemoEventType type, int32_t entityId, uint16_t polyRef,
                 Vec3 pos, std::string_view targetname);
bool Stop(bool saveToDisk, std::string* outSavedPath = nullptr, uint32_t* outSamples = nullptr);
void Reset();
bool IsRecording();
uint32_t SampleCount();

} // namespace reze::bot_brain::demo_recorder
