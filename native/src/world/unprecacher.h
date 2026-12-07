#pragma once

#include "../engine_api.h"

#include <cstdint>
#include <string>

namespace reze::unprecacher {

enum class AssetKind {
    Model = 0,
    Sound = 1,
    Generic = 2,
};

enum class Action {
    Allow = 0,
    Block = 1,
    Replace = 2,
};

struct StatsSnapshot {
    int engineModels = 0;
    int engineSounds = 0;
    int engineGeneric = 0;
    bool enabled = true;
    int ruleCount = 0;
    uint32_t blockedModels = 0;
    uint32_t blockedSounds = 0;
    uint32_t blockedGeneric = 0;
    uint32_t replacedModels = 0;
    uint32_t replacedSounds = 0;
    uint32_t replacedGeneric = 0;
};

/// Evaluates an engine precache request against the cascading unprecacher
/// rules, lazily loading config layers for `(cstrikeDir, mapName)` when dirty
/// or on map transitions. For Action::Replace, `*outReplacement` remains valid
/// for the active map lifetime.
Action Evaluate(AssetKind kind,
                const std::string& cstrikeDir,
                const std::string& mapName,
                const char* rawPath,
                const char*& outReplacement);

/// Ensures rules are loaded from disk for `(cstrikeDir, mapName)`.
void EnsureLoaded(const std::string& cstrikeDir, const std::string& mapName);

/// Forces rule reload from disk for `(cstrikeDir, mapName)`. Returns true when
/// all existing rule files parsed cleanly.
bool ReloadRules(const std::string& cstrikeDir, const std::string& mapName);

/// Clears per-map engine precache tracking and marks rules dirty for next map.
void ResetMapTracking();

/// Returns current engine-wide precache counts and unprecacher counters.
StatsSnapshot GetStats();

} // namespace reze::unprecacher
