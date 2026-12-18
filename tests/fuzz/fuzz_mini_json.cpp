// Dual-mode fuzz harness for native/src/world/mini_json.{h,cpp}.
//
// Standalone build (single line):
//   g++ -std=c++20 -O2 -Wall -Wextra -fsanitize=address,undefined -I native/src tests/fuzz/fuzz_mini_json.cpp native/src/world/mini_json.cpp -o build/fuzz_mini_json
//   ./build/fuzz_mini_json [input_file ...]   # reads stdin if no args
//
// libFuzzer build (single line):
//   clang++ -std=c++20 -O2 -DREZE_LIBFUZZER -fsanitize=fuzzer,address,undefined -I native/src tests/fuzz/fuzz_mini_json.cpp native/src/world/mini_json.cpp -o build/fuzz_mini_json

#include "world/mini_json.h"

#include <algorithm>
#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <fstream>
#include <iostream>
#include <iterator>
#include <string>
#include <string_view>
#include <vector>

namespace {

size_t WalkJson(const reze::json::JsonValue& node, size_t depth) {
    if (depth > 128u) {
        return 1u;
    }
    size_t count = 1u;
    switch (node.type) {
        case reze::json::JsonType::Array:
            for (const auto& elem : node.arrVal) {
                count += WalkJson(elem, depth + 1u);
            }
            break;
        case reze::json::JsonType::Object:
            for (const auto& [k, v] : node.objVal) {
                (void)k;
                count += WalkJson(v, depth + 1u);
            }
            break;
        case reze::json::JsonType::Null:
        case reze::json::JsonType::Bool:
        case reze::json::JsonType::Number:
        case reze::json::JsonType::String:
            break;
    }
    return count;
}

} // namespace

extern "C" int LLVMFuzzerTestOneInput(const uint8_t* data, size_t size) {
    // Cap absurd allocations from external drivers while still exercising large docs.
    constexpr size_t kMaxInputBytes = 1024u * 1024u;
    if (size > kMaxInputBytes) {
        return 0;
    }
    const char* ptr = (data && size > 0u) ? reinterpret_cast<const char*>(data) : "";
    const std::string_view input(ptr, size);

    reze::json::JsonValue root;
    std::string err;
    if (reze::json::ParseJson(input, root, err)) {
        volatile size_t visited = WalkJson(root, 0u);
        (void)visited;
        if (root.type == reze::json::JsonType::Object) {
            (void)root.Find("filter");
            (void)root.Find("modify");
            (void)root.Find("add");
            (void)root.Find("");
        }
    }

    // Exercise the companion string/glob/path helpers on bounded slices.
    const size_t sliceLen = std::min<size_t>(size, 256u);
    const std::string_view slice(ptr, sliceLen);
    const std::string lower = reze::json::ToLowerAscii(slice);
    (void)reze::json::EqualsIgnoreCaseAscii(slice, lower);
    (void)reze::json::NormalizeSlashes(slice, true);
    (void)reze::json::NormalizeSlashes(slice, false);
    (void)reze::json::ExtractMapPrefix(slice);

    const size_t mid = sliceLen / 2u;
    const std::string_view pat = slice.substr(0u, mid);
    const std::string_view text = slice.substr(mid);
    (void)reze::json::GlobMatch(pat, text);
    (void)reze::json::GlobMatchCaseInsensitive(pat, text);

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
            std::fprintf(stderr, "fuzz_mini_json: failed reading stdin\n");
            return 1;
        }
        return LLVMFuzzerTestOneInput(buf.data(), buf.size());
    }
    for (int i = 1; i < argc; ++i) {
        std::ifstream fh(argv[i], std::ios::binary);
        if (!fh.is_open() || !ReadStream(fh, buf)) {
            std::fprintf(stderr, "fuzz_mini_json: failed reading '%s'\n", argv[i]);
            return 1;
        }
        (void)LLVMFuzzerTestOneInput(buf.data(), buf.size());
    }
    return 0;
}
#endif
