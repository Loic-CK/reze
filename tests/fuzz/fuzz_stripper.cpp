// Dual-mode fuzz harness for native/src/world/stripper.{h,cpp}.
//
// Standalone build (single line):
//   g++ -std=c++20 -O2 -Wall -Wextra -fsanitize=address,undefined -I native/src tests/fuzz/fuzz_stripper.cpp native/src/world/stripper.cpp native/src/world/mini_json.cpp -o build/fuzz_stripper
//   ./build/fuzz_stripper [input_file ...]   # reads stdin if no args
//
// libFuzzer build (single line):
//   clang++ -std=c++20 -O2 -DREZE_LIBFUZZER -fsanitize=fuzzer,address,undefined -I native/src tests/fuzz/fuzz_stripper.cpp native/src/world/stripper.cpp native/src/world/mini_json.cpp -o build/fuzz_stripper

#include "world/stripper.h"

#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <iterator>
#include <string>
#include <unistd.h>
#include <vector>

namespace reze::engine {
void LogInfo(const char* /*msg*/) {}
void LogError(const char* /*msg*/) {}
} // namespace reze::engine

namespace {

namespace fs = std::filesystem;

constexpr const char* kBaselineRules = R"json({
  "enabled": true,
  "logActions": false,
  "filter": [
    { "classname": "func_door*", "targetname": "bad_*" },
    { "classname": "env_shake" }
  ],
  "modify": [
    {
      "match": { "classname": "func_button" },
      "delete": ["locked_sound"],
      "replace": { "wait": "5" },
      "insert": { "reze_tag": "fuzzed" }
    }
  ],
  "add": [
    { "classname": "info_target", "targetname": "reze_fuzz_marker", "origin": "0 0 64" }
  ]
})json";

struct TempCstrike {
    fs::path root;
    fs::path cstrike;
    fs::path rulesPath;

    TempCstrike() {
        const std::string tag = "reze_fuzz_stripper_" + std::to_string(static_cast<unsigned long>(::getpid()));
        root = fs::temp_directory_path() / tag;
        cstrike = root / "cstrike";
        const fs::path cfgDir = cstrike / "addons" / "amxmodx" / "configs" / "reze";
        std::error_code ec;
        fs::remove_all(root, ec);
        fs::create_directories(cfgDir, ec);
        rulesPath = cfgDir / "stripper.json";
    }

    ~TempCstrike() {
        std::error_code ec;
        fs::remove_all(root, ec);
    }

    void WriteRules(const char* data, size_t len) const {
        std::ofstream out(rulesPath, std::ios::binary | std::ios::trunc);
        if (out.is_open()) {
            out.write(data, static_cast<std::streamsize>(len));
        }
    }
};

TempCstrike& GetEnv() {
    static TempCstrike env;
    return env;
}

} // namespace

extern "C" int LLVMFuzzerTestOneInput(const uint8_t* data, size_t size) {
    constexpr size_t kMaxInputBytes = 512u * 1024u;
    if (size > kMaxInputBytes) {
        return 0;
    }

    TempCstrike& env = GetEnv();
    const std::string cstrikeStr = env.cstrike.string();
    const std::string mapName = "ze_fuzz_test";

    std::string lump;
    if (size > 0u && data && (data[0] & 1u) != 0u) {
        // Fuzz both rules JSON and entity lump by splitting on the first NUL byte.
        const uint8_t* body = data + 1u;
        const size_t bodySize = size - 1u;
        const uint8_t* sep = static_cast<const uint8_t*>(std::memchr(body, '\0', bodySize));
        size_t ruleLen = sep ? static_cast<size_t>(sep - body) : bodySize;
        if (ruleLen > 65536u) {
            ruleLen = 65536u;
        }
        env.WriteRules(reinterpret_cast<const char*>(body), ruleLen);
        if (sep && static_cast<size_t>((sep - body) + 1) < bodySize) {
            const uint8_t* lumpPtr = sep + 1;
            const size_t lumpLen = bodySize - static_cast<size_t>(lumpPtr - body);
            lump.assign(reinterpret_cast<const char*>(lumpPtr), lumpLen);
        }
        (void)reze::stripper::ReloadRules(cstrikeStr, mapName);
    } else {
        env.WriteRules(kBaselineRules, std::strlen(kBaselineRules));
        if (data && size > 0u) {
            lump.assign(reinterpret_cast<const char*>(data), size);
        }
        (void)reze::stripper::ReloadRules(cstrikeStr, mapName);
    }

    (void)reze::stripper::ApplyToEntityLump(cstrikeStr, mapName, lump.c_str());
    (void)reze::stripper::GetPatchedEntityLump(mapName);
    (void)reze::stripper::GetStats();
    reze::stripper::ResetMapState();
    return 0;
}

#ifndef REZE_LIBFUZZER
namespace {

bool ReadStream(std::istream& in, std::vector<uint8_t>& out) {
    out.clear();
    std::string buf((std::istreambuf_iterator<char>(in)), std::istreambuf_iterator<char>());
    out.assign(buf.begin(), buf.end());
    return !in.bad();
}

} // namespace

int main(int argc, char** argv) {
    std::vector<uint8_t> buf;
    if (argc <= 1) {
        if (!ReadStream(std::cin, buf)) {
            std::fprintf(stderr, "fuzz_stripper: failed reading stdin\n");
            return 1;
        }
        return LLVMFuzzerTestOneInput(buf.data(), buf.size());
    }
    for (int i = 1; i < argc; ++i) {
        std::ifstream fh(argv[i], std::ios::binary);
        if (!fh.is_open() || !ReadStream(fh, buf)) {
            std::fprintf(stderr, "fuzz_stripper: failed reading '%s'\n", argv[i]);
            return 1;
        }
        (void)LLVMFuzzerTestOneInput(buf.data(), buf.size());
    }
    return 0;
}
#endif
