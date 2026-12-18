// Dual-mode fuzz harness for native/src/world/bsp_entity_parser.cpp and bsp_causal.cpp.
//
// Standalone build (single line):
//   g++ -std=c++20 -O2 -Wall -Wextra -fsanitize=address,undefined -I native/src tests/fuzz/fuzz_bsp_entity_parser.cpp native/src/world/bsp_entity_parser.cpp native/src/world/bsp_causal.cpp -o build/fuzz_bsp_entity_parser
//   ./build/fuzz_bsp_entity_parser [input_file ...]   # reads stdin if no args
//
// libFuzzer build (single line):
//   clang++ -std=c++20 -O2 -DREZE_LIBFUZZER -fsanitize=fuzzer,address,undefined -I native/src tests/fuzz/fuzz_bsp_entity_parser.cpp native/src/world/bsp_entity_parser.cpp native/src/world/bsp_causal.cpp -o build/fuzz_bsp_entity_parser

#include "world/bsp_parser_internal.h"

#include <algorithm>
#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <fstream>
#include <iostream>
#include <iterator>
#include <string>
#include <vector>

extern "C" int LLVMFuzzerTestOneInput(const uint8_t* data, size_t size) {
    constexpr size_t kMaxInputBytes = 1024u * 1024u;
    if (size > kMaxInputBytes) {
        return 0;
    }
    const char* ptr = (data && size > 0u) ? reinterpret_cast<const char*>(data) : "";
    const std::string lump(ptr, size);

    // Provide a few synthetic brush-model bounds so *N lookups execute safely.
    std::vector<reze::BspModelBounds> models;
    models.push_back({reze::Vec3{-512.0f, -512.0f, -64.0f}, reze::Vec3{512.0f, 512.0f, 256.0f}});
    models.push_back({reze::Vec3{-32.0f, -32.0f, 0.0f}, reze::Vec3{32.0f, 32.0f, 64.0f}});
    if (size >= 6u) {
        const float sx = static_cast<float>(data[0]);
        const float sy = static_cast<float>(data[1]);
        const float sz = static_cast<float>(data[2]);
        const float ex = static_cast<float>(data[3]);
        const float ey = static_cast<float>(data[4]);
        const float ez = static_cast<float>(data[5]);
        models.push_back({reze::Vec3{-sx, -sy, -sz}, reze::Vec3{ex, ey, ez}});
    }

    std::vector<reze::BspEntityInfo> entities;
    reze::bsp::detail::ParseEntityLump(lump, models, entities);

    std::vector<reze::BspObjectiveInfo> objectives;
    reze::bsp::detail::ExtractObjectives(entities, objectives);

    reze::BspCausalGraph causal;
    reze::bsp::detail::ExtractCausalGraph(entities, causal);

    const std::string head = lump.substr(0u, std::min<size_t>(lump.size(), 128u));
    volatile reze::Vec3 v = reze::bsp::detail::ParseVec3(head);
    volatile bool kw = reze::bsp::detail::LooksLikeEscapeKeyword(head);
    (void)v;
    (void)kw;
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
            std::fprintf(stderr, "fuzz_bsp_entity_parser: failed reading stdin\n");
            return 1;
        }
        return LLVMFuzzerTestOneInput(buf.data(), buf.size());
    }
    for (int i = 1; i < argc; ++i) {
        std::ifstream fh(argv[i], std::ios::binary);
        if (!fh.is_open() || !ReadStream(fh, buf)) {
            std::fprintf(stderr, "fuzz_bsp_entity_parser: failed reading '%s'\n", argv[i]);
            return 1;
        }
        (void)LLVMFuzzerTestOneInput(buf.data(), buf.size());
    }
    return 0;
}
#endif
