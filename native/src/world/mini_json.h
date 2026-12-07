#pragma once

#include <array>
#include <filesystem>
#include <functional>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace reze::json {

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

    /// Returns the last value matching `key` in this object, or nullptr.
    const JsonValue* Find(std::string_view key) const;
};

/// Parses a UTF-8 JSON document (with optional UTF-8 BOM) into `out`.
bool ParseJson(std::string_view src, JsonValue& out, std::string& err);

/// Returns an ASCII-lowercased copy of `s`.
std::string ToLowerAscii(std::string_view s);

/// ASCII case-insensitive equality check without allocating.
bool EqualsIgnoreCaseAscii(std::string_view a, std::string_view b);

/// Normalizes backslashes to forward slashes and strips leading `./` segments.
std::string NormalizeSlashes(std::string_view raw, bool lowercase);

/// Case-sensitive `*` glob wildcard match.
bool GlobMatch(std::string_view pattern, std::string_view text);

/// Case-insensitive `*` glob wildcard match.
bool GlobMatchCaseInsensitive(std::string_view pattern, std::string_view text);

/// Reads an existing regular file as UTF-8/binary text; returns false if missing or unreadable.
bool ReadFileText(const std::filesystem::path& filePath, std::string& outText);

/// Reads and parses a JSON file whose root value must be an object.
/// Missing or whitespace-only files succeed with `outPresent = false`.
bool LoadJsonObjectFile(const std::filesystem::path& filePath,
                        JsonValue& outRoot,
                        bool& outPresent,
                        std::string& outErr);

/// Extracts the map prefix before the first `_` in lowercased `mapName` (e.g. `ze_foo` -> `ze`).
std::string ExtractMapPrefix(std::string_view mapName);

/// Returns candidate ReZE config roots in canonical overlay order.
std::array<std::filesystem::path, 2> GetConfigDirs(const std::filesystem::path& cstrikeDir);

/// Visits cascading config layers for `(cstrikeDir, domain, mapName)` in `core/config.js` order:
///   1. `<dir>/<domain>.json`
///   2. `<dir>/<domain>.local.json`
///   3. `<dir>/maps/prefixes/<prefix>.json` & `<prefix>_.json` (`nested = true`)
///   4. `<dir>/maps/<mapName>.json` (`nested = true`)
///   5. `<dir>/maps/<mapName>.local.json` (`nested = true`)
bool ForEachConfigLayer(
    const std::string& cstrikeDir,
    std::string_view domain,
    std::string_view mapName,
    const std::function<bool(const std::filesystem::path& filePath, bool nestedDomainKey)>& visitor);

} // namespace reze::json
