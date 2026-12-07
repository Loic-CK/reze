#pragma once

#include "../engine_api.h"

#include <string>

namespace reze::stripper {

/// Ensures cascading Stripper rules are loaded from disk for `(cstrikeDir, mapName)`.
void EnsureLoaded(const std::string& cstrikeDir, const std::string& mapName);

/// Forces rule reload from disk for `(cstrikeDir, mapName)`. Returns true when
/// all existing rule files parsed cleanly.
bool ReloadRules(const std::string& cstrikeDir, const std::string& mapName);

/// Clears active-map patched lump state and marks rules dirty for the next map.
void ResetMapState();

/// Applies cascading Stripper rules (`filter` -> `modify` -> `add`) to `rawEntities`.
/// Returns a mutable pointer to the persistent patched lump buffer when at least one
/// mutation occurred and Stripper is enabled; otherwise returns `nullptr` so the
/// engine keeps `mod->entities` untouched.
char* ApplyToEntityLump(const std::string& cstrikeDir,
                        const std::string& mapName,
                        const char* rawEntities);

/// Returns the active map's patched BSP entity lump text if `ApplyToEntityLump`
/// mutated `mapName`, or `nullptr` otherwise.
const std::string* GetPatchedEntityLump(const std::string& mapName);

/// Returns current Stripper rule and active-map mutation stats.
reze::engine::StripperStats GetStats();

} // namespace reze::stripper
