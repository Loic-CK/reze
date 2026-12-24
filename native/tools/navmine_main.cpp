#include "bots/brain/ghost_io.h"
#include "bots/brain/ghost_miner.h"
#include "bots/brain/nav_io.h"

#include <filesystem>
#include <iostream>
#include <string_view>

int main(int argc, char** argv) {
    using namespace reze::bot_brain;
    auto usage = [] {
        std::cerr << "Usage: reze_navmine <map.rezenav> <output.rezeghost> "
                     "<demo1.rezedemo> [demo2.rezedemo ...] [--dump-stats]\n";
        return 2;
    };
    if (argc < 4) return usage();
    const bool dump = std::string_view(argv[argc-1]) == "--dump-stats";
    const int end = argc - int(dump);
    if (end < 4) return usage();
    for (int i = 1; i < end; ++i) {
        if (std::string_view(argv[i]).starts_with("--")) return usage();
        std::error_code ec;
        if (i != 2 && std::filesystem::equivalent(argv[i], argv[2], ec)) {
            std::cerr << "Input and output must be distinct\n";
            return 2;
        }
    }

    NavMeshData nav;
    std::string err;
    auto fail = [&](const char* path) {
        std::cerr << "reze_navmine: " << path << ": " << err << '\n';
        return 1;
    };
    if (!LoadNavMeshFile(argv[1], nav, &err)) return fail(argv[1]);
    std::vector<DemoRecording> demos;
    for (int i = 3; i < end; ++i)
        if (!LoadDemoFile(argv[i], demos.emplace_back(), &err)) return fail(argv[i]);

    MineStats stats;
    GhostGraphData graph, loaded;
    std::vector<uint8_t> before, after;
    if (!MineGhostGraph(nav, demos.data(), demos.size(), {}, graph, &stats, &err)
        || !SaveGhostFile(argv[2], graph, &err) || !LoadGhostFile(argv[2], loaded, &err)
        || !SerializeGhost(graph, before, &err) || !SerializeGhost(loaded, after, &err))
        return fail(argv[2]);
    if (before != after) {
        std::cerr << "reze_navmine: round-trip mismatch\n";
        return 1;
    }
    if (dump)
        std::cout << "demos=" << stats.inputDemos << " samples=" << stats.inputSamples
                  << " simplified=" << stats.simplifiedPts << " nodes=" << stats.nodes
                  << " edges=" << stats.edges << " links=" << stats.discoveredLinks
                  << " holdPolys=" << stats.holdPolys << " causals=" << stats.causals
                  << " mineMs=" << stats.mineMs << '\n';
    return 0;
}
