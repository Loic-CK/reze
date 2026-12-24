#include "bots/brain/nav_baker.h"
#include "bots/brain/nav_io.h"
#include "bots/brain/nav_verify.h"

#include <charconv>
#include <cmath>
#include <filesystem>
#include <iostream>
#include <string_view>

int main(int argc, char** argv) {
    using namespace reze::bot_brain;
    auto usage = [] {
        std::cerr << "Usage: reze_navbake <input.bsp> <output.rezenav>\n"
                     "       [--cell-size N] [--dump-stats] [--verify] [--verify-json] [--strict-verify]\n";
        return 2;
    };
    if (argc < 3) return usage();
    BakeConfig cfg;
    bool verify = false, json = false, strict = false;
    bool dump = false, sizeSet = false;
    for (int i = 3; i < argc; ++i) {
        std::string_view arg(argv[i]);
        if (arg == "--dump-stats" && !dump) dump = true;
        else if (arg == "--verify") verify = true;
        else if (arg == "--verify-json") json = true;
        else if (arg == "--strict-verify") strict = verify = true;
        else if (arg == "--cell-size" && !sizeSet && ++i < argc) {
            std::string_view value(argv[i]);
            const char* end = value.data()+value.size();
            auto parsed = std::from_chars(value.data(),end,cfg.cellSize);
            if (parsed.ec != std::errc{} || parsed.ptr != end || !std::isfinite(cfg.cellSize)
                || cfg.cellSize <= 0) return usage();
            sizeSet = true;
        } else return usage();
    }
    std::error_code ec;
    if (std::filesystem::equivalent(argv[1],argv[2],ec)) {
        std::cerr << "Input and output must be distinct\n";
        return 2;
    }
    BspGeometry geom;
    NavMeshData nav, loaded;
    BakeStats stats;
    std::string err;
    std::vector<uint8_t> before, after;
    if (!LoadBspGeometry(argv[1],geom,&err) || !BakeNavMesh(geom,cfg,nav,&stats,&err)
        || !SaveNavMeshFile(argv[2],nav,&err) || !LoadNavMeshFile(argv[2],loaded,&err)
        || !SerializeNavMesh(nav,before,&err) || !SerializeNavMesh(loaded,after,&err)
        || before != after) {
        std::cerr << "reze_navbake: " << (err.empty() ? "round-trip mismatch" : err) << '\n';
        return 1;
    }
    auto& log = json ? std::cerr : std::cout;
    log << geom.mapName << " polys=" << stats.polyCount << " verts=" << stats.vertCount
        << " links=" << stats.offMeshCount << " vehicles=" << stats.vehicleCount
        << " cell=" << stats.usedCellSize << " bake_ms=" << stats.bakeMs << '\n';
    if (dump)
        log << "raw_spans=" << stats.rawSpans << " walkable_spans=" << stats.walkableSpans
            << " beams=" << stats.beamPolyCount << " jumps=" << stats.jumpLinks
            << " crouch_jumps=" << stats.crouchJumpLinks << " ladders=" << stats.ladderLinks
            << " bsp_checksum=" << geom.checksum << '\n';
    if (verify || json) {
        const auto report = VerifyNavMesh(geom, loaded, cfg);
        if (verify)
            log << "verify: pass=" << report.passed << " islands=" << report.islandCount
                << " goal=" << report.goalPoly << " spawns=" << report.reachableSpawns
                << '/' << report.totalSpawns << " objs=" << report.reachableObjectives
                << '/' << report.totalObjectives << " vox_diff=" << report.voxelDiscrepancyPct
                << "% links_bad=" << report.offMeshInvalid << '/' << report.offMeshTotal << '\n';
        if (json) std::cout << FormatVerifyJson(geom.mapName, report) << '\n';
        if (strict && !report.passed) return 3;
    }
}
