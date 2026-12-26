// ReZE Native — offline host unit tests for the SDK-free world/parser modules:
// mini_json, bsp_entity_parser, bsp_causal, stripper, and unprecacher.
//
// These modules depend only on native/src/engine_api.h (zero HLSDK/QuickJS),
// so they compile and run on the host without a server. Driven by
// tests/test_native_world_cpp.py (compiled with g++ -std=c++20, preferring
// -m32 to mirror the shipped 32-bit plugin's int semantics).

#include "world/mini_json.h"
#include "world/bsp_parser_internal.h"
#include "world/stripper.h"
#include "world/unprecacher.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <string>
#include <vector>

namespace fs = std::filesystem;

// The world modules report diagnostics through reze::engine::LogInfo/LogError,
// which the server build implements on top of MetaUtil. Provide no-op stubs
// so the offline test binary links without the bridge layer.
namespace reze::engine {
void LogInfo(const char* /*msg*/) {}
void LogError(const char* /*msg*/) {}
}

namespace {

int g_checks = 0;
int g_failures = 0;
std::vector<fs::path> g_tempRoots;

#define CHECK(cond)                                                          \
    do {                                                                     \
        ++g_checks;                                                          \
        if (!(cond)) {                                                       \
            std::fprintf(stderr, "CHECK failed: %s (%s:%d)\n",               \
                         #cond, __FILE__, __LINE__);                         \
            ++g_failures;                                                    \
        }                                                                    \
    } while (0)

using reze::json::JsonType;
using reze::json::JsonValue;
using reze::json::ParseJson;

bool Near(float a, float b) { return std::fabs(a - b) < 1e-3f; }

fs::path MakeTempCstrike(const std::string& tag) {
    fs::path base = fs::temp_directory_path() / ("reze_native_world_test_" + tag);
    std::error_code ec;
    fs::remove_all(base, ec);
    fs::create_directories(base / "cstrike" / "addons" / "amxmodx" / "configs" / "reze");
    g_tempRoots.push_back(base);
    return base / "cstrike";
}

void WriteTextFile(const fs::path& path, const std::string& content) {
    std::ofstream out(path, std::ios::binary);
    out << content;
}

// ---------------------------------------------------------------------------
// mini_json: valid nested parsing, string escapes, malformed rejection,
// nesting-depth cap, and the glob/normalize helpers the rule engines rely on.
// ---------------------------------------------------------------------------
void TestMiniJson() {
    const std::string doc =
        "{\"name\": \"ze_jp4\", \"flags\": [1, 2.5, -3], "
        "\"dup\": {\"k\": 1, \"k\": 2}, "
        "\"nested\": {\"a\": {\"b\": [true, false, null]}, "
        "\"esc\": \"tab\\there\\nquote\\\"back\\\\slash \\u0041\\u00e9\\uD83D\\uDE00\"}}";
    JsonValue root;
    std::string err;
    CHECK(ParseJson(doc, root, err));
    CHECK(err.empty());
    CHECK(root.type == JsonType::Object);

    const JsonValue* name = root.Find("name");
    CHECK(name != nullptr && name->type == JsonType::String && name->strVal == "ze_jp4");
    const JsonValue* flags = root.Find("flags");
    CHECK(flags != nullptr && flags->type == JsonType::Array && flags->arrVal.size() == 3);
    CHECK(flags->arrVal[0].type == JsonType::Number);
    CHECK(flags->arrVal[1].type == JsonType::Number);
    CHECK(flags->arrVal[2].type == JsonType::Number);

    // Duplicate keys: Find returns the last occurrence.
    const JsonValue* dup = root.Find("dup");
    CHECK(dup != nullptr && dup->Find("k") != nullptr && dup->Find("k")->type == JsonType::Number);

    const JsonValue* nested = root.Find("nested");
    CHECK(nested != nullptr);
    const JsonValue* b = nested->Find("a")->Find("b");
    CHECK(b != nullptr && b->type == JsonType::Array && b->arrVal.size() == 3);
    CHECK(b->arrVal[0].type == JsonType::Bool && b->arrVal[0].boolVal);
    CHECK(b->arrVal[1].type == JsonType::Bool && !b->arrVal[1].boolVal);
    CHECK(b->arrVal[2].type == JsonType::Null);

    // Escapes: \t \n \" \\ plus BMP, Latin-1 supplement, and surrogate-pair \u.
    const JsonValue* esc = nested->Find("esc");
    const std::string expectedEsc =
        "tab\there\nquote\"back\\slash A\xC3\xA9\xF0\x9F\x98\x80";
    CHECK(esc != nullptr && esc->strVal == expectedEsc);

    // UTF-8 BOM is tolerated.
    JsonValue bomRoot;
    CHECK(ParseJson("\xEF\xBB\xBF{\"ok\": true}", bomRoot, err));
    CHECK(bomRoot.Find("ok") != nullptr && bomRoot.Find("ok")->boolVal);

    // Malformed JSON must be rejected with a non-empty error message.
    const char* malformed[] = {
        "",                          // empty input
        "{",                         // unterminated object
        "{\"a\": }",                 // missing value
        "[1,]",                      // trailing comma
        "{\"a\" \"b\"}",             // missing colon
        "{\"a\": \"unterminated}",   // unterminated string
        "tru",                       // bad literal
        "{} trailing",               // trailing characters
        "[1 2]",                     // missing comma in array
        "{a: 1}",                    // unquoted key
        "{\"a\": 0x10}",             // hex literal
        "[01]",                      // leading zero
        "{\"a\": \"\\q\"}",          // unknown escape
    };
    for (const char* bad : malformed) {
        JsonValue out;
        std::string badErr;
        CHECK(!ParseJson(bad, out, badErr));
        CHECK(!badErr.empty());
    }

    // Nesting depth cap: 64 levels parse, the 65th is rejected.
    auto nestedArrays = [](int depth) {
        return std::string(static_cast<size_t>(depth), '[') +
               std::string(static_cast<size_t>(depth), ']');
    };
    JsonValue deep;
    CHECK(ParseJson(nestedArrays(64), deep, err));
    CHECK(!ParseJson(nestedArrays(65), deep, err));
    CHECK(err.find("depth") != std::string::npos);

    // Helper utilities used by the stripper/unprecacher rule engines.
    CHECK(reze::json::GlobMatch("func_*", "func_door"));
    CHECK(!reze::json::GlobMatch("func_*", "FUNC_door"));
    CHECK(reze::json::GlobMatchCaseInsensitive("func_*", "FUNC_door"));
    CHECK(reze::json::GlobMatch("*secret*", "a_secret_b"));
    CHECK(!reze::json::GlobMatch("*.mdl", "a.mdl.txt"));
    CHECK(reze::json::NormalizeSlashes(".\\Models\\A.MDL", true) == "models/a.mdl");
    CHECK(reze::json::ExtractMapPrefix("ze_jurassic4") == "ze");
    CHECK(reze::json::ExtractMapPrefix("nomap").empty());
    CHECK(reze::json::ExtractMapPrefix("_ze").empty());
}

// ---------------------------------------------------------------------------
// bsp_entity_parser: 64-bit spawnflags folding (SF_DOOR_ACTUALLY_WATER bit 31
// without saturating low bits), strict "*<N>" brush-model index resolution,
// and bsp_causal trigger/button -> door edge extraction.
// ---------------------------------------------------------------------------
void TestBspEntityParsing() {
    std::vector<reze::BspModelBounds> models(2);
    models[0].mins = {-8.0f, -8.0f, 0.0f};
    models[0].maxs = {8.0f, 8.0f, 64.0f};
    models[1].mins = {-32.0f, -16.0f, -24.0f};
    models[1].maxs = {32.0f, 16.0f, 24.0f};
    models[1].origin = {100.0f, 0.0f, 0.0f};

    const std::string lump =
        "// comment line\n"
        "{ \"classname\" \"func_door\" \"targetname\" \"door_water\" "
        "\"spawnflags\" \"2147483648\" \"model\" \"*1\" \"origin\" \"100 200 50\" }\n"
        "{ \"classname\" \"func_door\" \"targetname\" \"door_combo\" "
        "\"spawnflags\" \"2147483651\" }\n"
        "{ \"classname\" \"func_static\" \"model\" \"*foo\" \"origin\" \"10 20 30\" }\n"
        "{ \"classname\" \"func_static\" \"model\" \"*-1\" \"origin\" \"0 0 0\" }\n"
        "{ \"classname\" \"func_static\" \"model\" \"*1x\" \"origin\" \"5 5 5\" }\n"
        "{ \"classname\" \"func_static\" \"model\" \"*0\" \"origin\" \"7 7 7\" }\n";

    std::vector<reze::BspEntityInfo> ents;
    reze::bsp::detail::ParseEntityLump(lump, models, ents);
    CHECK(ents.size() == 6);

    // SF_DOOR_ACTUALLY_WATER ("2147483648" = 1u << 31): parsed as 64-bit then
    // folded through uint32_t. A 32-bit atoi would saturate to INT_MAX
    // (0x7FFFFFFF), losing bit 31 and faking the low bits; the fold keeps
    // bit 31 set with all low bits clear.
    const reze::BspEntityInfo& waterDoor = ents[0];
    CHECK(waterDoor.spawnflags == static_cast<int>(0x80000000u));
    CHECK((waterDoor.spawnflags & (1u << 31)) != 0);
    CHECK((waterDoor.spawnflags & 0x7FFFFFFF) == 0);

    // Combined flags keep both bit 31 and the low bits (2147483648 + 3).
    const reze::BspEntityInfo& comboDoor = ents[1];
    CHECK((comboDoor.spawnflags & (1u << 31)) != 0);
    CHECK((comboDoor.spawnflags & 0x7FFFFFFF) == 3);

    // Valid "*1" resolves brush bounds and the world-space centroid.
    CHECK(waterDoor.hasBrushBounds);
    CHECK(Near(waterDoor.mins.x, -32.0f) && Near(waterDoor.mins.z, -24.0f));
    CHECK(Near(waterDoor.maxs.x, 32.0f) && Near(waterDoor.maxs.y, 16.0f));
    // centroid = origin + model origin + bbox center = (100,200,50)+(100,0,0)+(0,0,0)
    CHECK(Near(waterDoor.centroid.x, 200.0f));
    CHECK(Near(waterDoor.centroid.y, 200.0f));
    CHECK(Near(waterDoor.centroid.z, 50.0f));

    // Strict index parse: "*foo", "*-1", and "*1x" must NOT fall back to
    // models[0] the way atoi-based parsing would.
    for (size_t i = 2; i <= 4; ++i) {
        CHECK(!ents[i].hasBrushBounds);
        CHECK(Near(ents[i].centroid.x, ents[i].origin.x));
        CHECK(Near(ents[i].centroid.y, ents[i].origin.y));
        CHECK(Near(ents[i].centroid.z, ents[i].origin.z));
    }

    // "*0" is valid and resolves to models[0].
    CHECK(ents[5].hasBrushBounds);
    CHECK(Near(ents[5].maxs.z, 64.0f));
}

void TestBspCausalGraph() {
    const std::string lump =
        "{ \"classname\" \"trigger_once\" \"target\" \"door_main\" \"origin\" \"0 0 0\" }\n"
        "{ \"classname\" \"func_door\" \"targetname\" \"door_main\" "
        "\"model\" \"*1\" \"origin\" \"64 0 0\" }\n"
        "{ \"classname\" \"func_button\" \"target\" \"door_main\" \"origin\" \"128 0 0\" }\n"
        "{ \"classname\" \"func_door\" \"targetname\" \"door_water2\" "
        "\"spawnflags\" \"2147483648\" }\n";

    std::vector<reze::BspEntityInfo> ents;
    std::vector<reze::BspModelBounds> models(1);
    reze::bsp::detail::ParseEntityLump(lump, models, ents);
    CHECK(ents.size() == 4);

    reze::BspCausalGraph causal;
    reze::bsp::detail::ExtractCausalGraph(ents, causal);

    // SF_DOOR_ACTUALLY_WATER doors are excluded from the causal graph.
    CHECK(causal.doors.size() == 1);
    CHECK(causal.doors[0].targetname == "door_main");

    // Reverse edges: the trigger_once (Touch) and func_button (Use) both
    // activate the door, sorted by depth then bspIndex.
    const auto& activators = causal.doors[0].activators;
    CHECK(activators.size() == 2);
    if (activators.size() == 2) {
        CHECK(activators[0].activatorClassname == "trigger_once");
        CHECK(activators[0].method == reze::BspActivationMethod::Touch);
        CHECK(activators[1].activatorClassname == "func_button");
        CHECK(activators[1].method == reze::BspActivationMethod::Use);
    }

    // Forward edges: the button/trigger target the causal door (bspIndex 1).
    CHECK(causal.buttons.size() == 2); // trigger_once (has outputs) + func_button
    for (const auto& btn : causal.buttons) {
        const bool found = std::find(btn.targetBspIndices.begin(),
                                     btn.targetBspIndices.end(), 1) != btn.targetBspIndices.end();
        CHECK(found);
    }
}

void TestBspUseDoorLever() {
    const std::string lump =
        "{ \"classname\" \"func_door_rotating\" \"target\" \"wrota\" "
        "\"spawnflags\" \"402\" \"origin\" \"0 0 0\" }\n"
        "{ \"classname\" \"func_door_rotating\" \"targetname\" \"wrota\" "
        "\"spawnflags\" \"0\" \"origin\" \"128 0 0\" }\n"
        "{ \"classname\" \"func_door\" \"targetname\" \"door_plain_use\" "
        "\"spawnflags\" \"288\" \"origin\" \"256 0 0\" }\n";

    std::vector<reze::BspEntityInfo> ents;
    std::vector<reze::BspModelBounds> models(1);
    reze::bsp::detail::ParseEntityLump(lump, models, ents);
    CHECK(ents.size() == 3);

    reze::BspCausalGraph causal;
    reze::bsp::detail::ExtractCausalGraph(ents, causal);

    // Pure +use lever (spawnflags & 256, outputs non-empty, no reverseActivators)
    // is NOT emitted into causal.doors; both "wrota" and "door_plain_use" remain.
    CHECK(causal.doors.size() == 2);
    const reze::BspDoorInfo* wrota = nullptr;
    bool hasPlainUseDoor = false;
    for (const auto& d : causal.doors) {
        CHECK(d.bspIndex != 0);
        if (d.targetname == "wrota") wrota = &d;
        if (d.targetname == "door_plain_use") hasPlainUseDoor = true;
    }
    CHECK(wrota != nullptr);
    CHECK(hasPlainUseDoor);
    if (wrota != nullptr) {
        CHECK(wrota->activators.size() == 1);
        if (wrota->activators.size() == 1) {
            CHECK(wrota->activators[0].activatorBspIndex == 0);
            CHECK(wrota->activators[0].activatorClassname == "func_door_rotating");
            CHECK(wrota->activators[0].method == reze::BspActivationMethod::Use);
        }
    }
}

void TestDrawbridgeOpenDurationAndSpan() {
    std::vector<reze::BspModelBounds> models(3);
    models[1].mins = {-10.0f, -111.0f, -6.0f};
    models[1].maxs = {10.0f, 110.0f, 340.0f};
    models[2].mins = {-10.0f, -40.0f, 0.0f};
    models[2].maxs = {10.0f, 40.0f, 64.0f};

    const std::string lump =
        "{ \"classname\" \"func_door_rotating\" \"targetname\" \"drawbridge\" "
        "\"model\" \"*1\" \"origin\" \"1213 -479 1680\" "
        "\"distance\" \"90\" \"speed\" \"5\" \"spawnflags\" \"146\" }\n"
        "{ \"classname\" \"func_door_rotating\" \"targetname\" \"small_rot_door\" "
        "\"model\" \"*2\" \"origin\" \"0 0 0\" "
        "\"distance\" \"90\" \"speed\" \"30\" \"spawnflags\" \"0\" }\n";

    std::vector<reze::BspEntityInfo> ents;
    reze::bsp::detail::ParseEntityLump(lump, models, ents);
    CHECK(ents.size() == 2);

    reze::BspCausalGraph causal;
    reze::bsp::detail::ExtractCausalGraph(ents, causal);
    CHECK(causal.doors.size() == 2);
    if (causal.doors.size() == 2) {
        const auto& d = causal.doors[0];
        CHECK(std::fabs(d.openDurationSec - 21.2f) <= 0.01f);
        CHECK(d.hasOpenSpan);
        CHECK(d.openMins.x < 900.0f && d.openMaxs.x > 1200.0f);
        CHECK(Near(d.openMins.z, 1650.0f));
        CHECK(Near(d.openMaxs.z, 1670.0f));

        const auto& small = causal.doors[1];
        CHECK(!small.hasOpenSpan);
        CHECK(std::fabs(small.openDurationSec - 3.0f) <= 0.01f);
    }
}

void TestUseDoorLeverTravelDelay() {
    std::vector<reze::BspModelBounds> models(2);
    models[1].mins = {-10.0f, -111.0f, -6.0f};
    models[1].maxs = {10.0f, 110.0f, 340.0f};

    const std::string lump =
        "{ \"classname\" \"func_door_rotating\" \"spawnflags\" \"256\" "
        "\"distance\" \"100\" \"speed\" \"40\" \"target\" \"bridge\" "
        "\"origin\" \"0 0 0\" }\n"
        "{ \"classname\" \"func_door_rotating\" \"targetname\" \"bridge\" "
        "\"model\" \"*1\" \"origin\" \"1213 -479 1680\" "
        "\"distance\" \"90\" \"speed\" \"5\" \"spawnflags\" \"146\" }\n";

    std::vector<reze::BspEntityInfo> ents;
    reze::bsp::detail::ParseEntityLump(lump, models, ents);
    CHECK(ents.size() == 2);

    reze::BspCausalGraph causal;
    reze::bsp::detail::ExtractCausalGraph(ents, causal);
    CHECK(causal.doors.size() == 1);
    if (causal.doors.size() == 1) {
        const auto& door = causal.doors[0];
        CHECK(door.activators.size() == 1);
        if (door.activators.size() == 1) {
            CHECK(std::fabs(door.activators[0].totalDelaySec - 2.5f) <= 0.01f);
        }
        CHECK(std::fabs(door.openDurationSec - 21.2f) <= 0.01f);
        CHECK(door.hasOpenSpan);
        CHECK(Near(door.openMins.z, 1650.0f));
        CHECK(Near(door.openMaxs.z, 1670.0f));
    }
}

// ---------------------------------------------------------------------------
// stripper: filter/modify/add cascading rules, worldspawn+player protection,
// wildcard matching, and the no-mutation -> nullptr contract.
// ---------------------------------------------------------------------------
void TestStripperRules() {
    reze::stripper::ResetMapState();
    const fs::path cstrike = MakeTempCstrike("stripper");
    WriteTextFile(cstrike / "addons" / "amxmodx" / "configs" / "reze" / "stripper.json", R"JSON({
  "enabled": true,
  "filter": [
    { "classname": "func_wall*" },
    { "targetname": "*secret*" },
    { "classname": "worldspawn" }
  ],
  "modify": [
    {
      "match": { "classname": "func_door_rotating" },
      "delete": ["speed"],
      "replace": { "lip": "0" },
      "insert": { "noise": "common/door_unlock1.wav" }
    }
  ],
  "add": [
    { "classname": "info_portal_marker", "portal_count": "3" },
    { "classname": "worldspawn", "message": "should_be_rejected" }
  ]
})JSON");

    const std::string rawLump =
        "{ \"classname\" \"worldspawn\" \"message\" \"orig_world\" }\n"
        "{ \"classname\" \"player\" }\n"
        "{ \"classname\" \"func_door_rotating\" \"targetname\" \"d1\" \"speed\" \"150\" \"lip\" \"4\" }\n"
        "{ \"classname\" \"func_wall\" \"targetname\" \"secret_wall\" }\n"
        "{ \"classname\" \"func_wall_toggle\" \"targetname\" \"open_wall\" }\n"
        "{ \"classname\" \"FUNC_WALL\" \"targetname\" \"upper_case\" }\n"
        "{ \"classname\" \"misc_explobox\" }\n";

    char* patched = reze::stripper::ApplyToEntityLump(cstrike.string(), "ze_test", rawLump.c_str());
    CHECK(patched != nullptr);
    if (!patched) return;
    const std::string out(patched);

    // Added entity present; worldspawn "add" rule rejected at parse time.
    CHECK(out.find("\"info_portal_marker\"") != std::string::npos);
    CHECK(out.find("should_be_rejected") == std::string::npos);
    // Filtered: func_wall* wildcard (case-insensitive) + *secret* targetname.
    CHECK(out.find("secret_wall") == std::string::npos);
    CHECK(out.find("open_wall") == std::string::npos);
    CHECK(out.find("upper_case") == std::string::npos);
    // Modify: speed deleted, lip replaced, noise inserted on the door.
    CHECK(out.find("\"speed\"") == std::string::npos);
    CHECK(out.find("\"lip\" \"0\"") != std::string::npos);
    CHECK(out.find("common/door_unlock1.wav") != std::string::npos);
    // Protected entities survive untouched despite the worldspawn filter rule.
    CHECK(out.find("orig_world") != std::string::npos);
    CHECK(out.find("\"classname\" \"player\"") != std::string::npos);
    CHECK(out.find("\"classname\" \"misc_explobox\"") != std::string::npos);

    // Survivors: worldspawn, player, func_door_rotating, misc_explobox,
    // info_portal_marker.
    size_t blocks = 0;
    for (size_t pos = 0; (pos = out.find("{\n", pos)) != std::string::npos; pos += 2) ++blocks;
    CHECK(blocks == 5);

    const reze::engine::StripperStats st = reze::stripper::GetStats();
    CHECK(st.enabled && st.patched);
    CHECK(st.filterRules == 3 && st.modifyRules == 1 && st.addRules == 1);
    CHECK(st.filteredCount == 3 && st.modifiedCount == 1 && st.addedCount == 1);

    const std::string* lumpPtr = reze::stripper::GetPatchedEntityLump("ze_test");
    CHECK(lumpPtr != nullptr && *lumpPtr == out);
    CHECK(reze::stripper::GetPatchedEntityLump("ze_other") == nullptr);

    // Disabled rules and rule-less directories must not patch anything.
    reze::stripper::ResetMapState();
    const fs::path disabled = MakeTempCstrike("stripper_disabled");
    WriteTextFile(disabled / "addons" / "amxmodx" / "configs" / "reze" / "stripper.json",
                  R"JSON({"enabled": false, "filter": [{"classname": "*"}]})JSON");
    CHECK(reze::stripper::ApplyToEntityLump(disabled.string(), "ze_off", rawLump.c_str()) == nullptr);

    reze::stripper::ResetMapState();
    const fs::path empty = MakeTempCstrike("stripper_empty");
    CHECK(reze::stripper::ApplyToEntityLump(empty.string(), "ze_none", rawLump.c_str()) == nullptr);
}

// ---------------------------------------------------------------------------
// unprecacher: Allow/Block/Replace evaluation, glob + sound-prefix handling,
// and the protected-asset safety guard (brush models, map BSPs, critical models).
// ---------------------------------------------------------------------------
void TestUnprecacherRules() {
    using reze::unprecacher::Action;
    using reze::unprecacher::AssetKind;

    reze::unprecacher::ResetMapTracking();
    const fs::path cstrike = MakeTempCstrike("unprecacher");
    WriteTextFile(cstrike / "addons" / "amxmodx" / "configs" / "reze" / "precache.json", R"JSON({
  "enabled": true,
  "block_models": ["models/evil_*.mdl", "models/player.mdl", "models/both.mdl"],
  "replace_models": {
    "models/old_gun.mdl": "models/new_gun.mdl",
    "models/old_*.mdl": "models/legacy/*.mdl",
    "models/both.mdl": "models/other.mdl"
  },
  "block_sounds": ["sound/ambient/horror*.wav"],
  "replace_sounds": { "sound/old_beep.wav": "sound/new_beep.wav" },
  "block_generic": ["maps/*.bsp"]
})JSON");

    const std::string dir = cstrike.string();
    const char* map = "ze_uc_test";
    auto evalModel = [&](const std::string& path, const char** outRep) {
        const char* rep = nullptr;
        const Action a = reze::unprecacher::Evaluate(
            AssetKind::Model, dir, map, path.c_str(), rep);
        if (outRep) *outRep = rep;
        return a;
    };

    // Block via case-insensitive glob.
    CHECK(evalModel("models/evil_spawner.mdl", nullptr) == Action::Block);
    // Exact replace wins over wildcard replace.
    const char* rep = nullptr;
    CHECK(evalModel("models/old_gun.mdl", &rep) == Action::Replace);
    CHECK(rep != nullptr && std::strcmp(rep, "models/new_gun.mdl") == 0);
    // Wildcard replace keeps the configured pattern as the replacement.
    CHECK(evalModel("models/old_rifle.mdl", &rep) == Action::Replace);
    CHECK(rep != nullptr && std::strcmp(rep, "models/legacy/*.mdl") == 0);
    // Replace takes precedence over Block when both rules match.
    CHECK(evalModel("models/both.mdl", &rep) == Action::Replace);
    CHECK(rep != nullptr && std::strcmp(rep, "models/other.mdl") == 0);
    // Backslash and uppercase paths normalize before matching.
    CHECK(evalModel("models\\old_gun.mdl", &rep) == Action::Replace);
    CHECK(evalModel("MODELS/OLD_GUN.MDL", &rep) == Action::Replace);
    // Untouched assets are allowed.
    CHECK(evalModel("models/normal.mdl", nullptr) == Action::Allow);

    // Protected assets bypass every rule.
    CHECK(evalModel("models/player.mdl", nullptr) == Action::Allow); // critical model
    CHECK(evalModel("*12", nullptr) == Action::Allow);               // brush model
    CHECK(reze::unprecacher::Evaluate(AssetKind::Generic, dir, map, "maps/de_dust2.bsp", rep) ==
          Action::Allow); // map BSP

    // Sounds: "sound/" prefix stripped on both sides of the match.
    CHECK(reze::unprecacher::Evaluate(AssetKind::Sound, dir, map,
                                      "sound/ambient/horror_loop.wav", rep) == Action::Block);
    CHECK(reze::unprecacher::Evaluate(AssetKind::Sound, dir, map,
                                      "sound/old_beep.wav", rep) == Action::Replace);
    CHECK(rep != nullptr && std::strcmp(rep, "new_beep.wav") == 0);
    CHECK(reze::unprecacher::Evaluate(AssetKind::Sound, dir, map,
                                      "sound/music/track.wav", rep) == Action::Allow);

    const reze::unprecacher::StatsSnapshot snap = reze::unprecacher::GetStats();
    CHECK(snap.enabled);
    CHECK(snap.ruleCount == 9);
    CHECK(snap.blockedModels == 1);
    CHECK(snap.replacedModels == 5);
    CHECK(snap.blockedSounds == 1);
    CHECK(snap.replacedSounds == 1);

    // Disabled rules allow everything through.
    reze::unprecacher::ResetMapTracking();
    const fs::path off = MakeTempCstrike("unprecacher_off");
    WriteTextFile(off / "addons" / "amxmodx" / "configs" / "reze" / "precache.json",
                  R"JSON({"enabled": false, "block_models": ["models/*"]})JSON");
    CHECK(reze::unprecacher::Evaluate(AssetKind::Model, off.string(), "ze_off",
                                      "models/anything.mdl", rep) == Action::Allow);
}

} // namespace

int main() {
    TestMiniJson();
    TestBspEntityParsing();
    TestBspCausalGraph();
    TestBspUseDoorLever();
    TestDrawbridgeOpenDurationAndSpan();
    TestUseDoorLeverTravelDelay();
    TestStripperRules();
    TestUnprecacherRules();

    std::error_code ec;
    for (const fs::path& root : g_tempRoots) fs::remove_all(root, ec);

    if (g_failures != 0) {
        std::fprintf(stderr, "native_world_host_test: %d of %d checks FAILED\n",
                     g_failures, g_checks);
        return 1;
    }
    std::printf("native_world_host_test: ALL PASS (%d checks)\n", g_checks);
    return 0;
}