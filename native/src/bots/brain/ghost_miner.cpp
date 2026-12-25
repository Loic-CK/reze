#include "ghost_miner.h"
#include "ghost_io.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstring>
#include <limits>
#include <utility>

namespace reze::bot_brain {
namespace {
using Samples = std::vector<DemoSample>;

// Double intermediates keep the projection finite even for extreme finite inputs.
double SegmentDistanceSq(Vec3 p, Vec3 a, Vec3 b) {
    const double x = double(b.x)-a.x, y = double(b.y)-a.y, z = double(b.z)-a.z;
    const double dx = double(p.x)-a.x, dy = double(p.y)-a.y, dz = double(p.z)-a.z;
    const double lengthSq = x*x + y*y + z*z;
    const double t = lengthSq ? std::clamp((dx*x + dy*y + dz*z)/lengthSq, 0., 1.) : 0.;
    const double u = dx-t*x, v = dy-t*y, w = dz-t*z;
    return u*u + v*v + w*w;
}

// Explicit worklist avoids recursion proportional to recording length.
std::vector<bool> Simplify(const Samples& samples, float epsilon) {
    std::vector<bool> keep(samples.size());
    if (samples.empty()) return keep;
    keep.front() = keep.back() = true;
    std::vector<std::pair<size_t, size_t>> pending{{0, samples.size()-1}};
    while (!pending.empty()) {
        auto [lo, hi] = pending.back();
        pending.pop_back();
        double worst = double(epsilon)*epsilon;
        size_t split = lo;
        for (size_t i = lo+1; i < hi; ++i) {
            double d = SegmentDistanceSq(samples[i].feetPos, samples[lo].feetPos, samples[hi].feetPos);
            if (d > worst) {
                worst = d;
                split = i;
            }
        }
        if (split != lo) {
            keep[split] = true;
            pending.emplace_back(lo, split);
            pending.emplace_back(split, hi);
        }
    }
    return keep;
}

uint16_t Cluster(GhostGraphData& g, const DemoSample& s, const MineConfig& cfg) {
    uint16_t best = kInvalidPoly;
    double radiusSq = double(cfg.clusterRadius)*cfg.clusterRadius;
    for (uint16_t i = 0; i < g.nodeCount; ++i) {
        const auto& n = g.nodes[i];
        // Never merge opposite sides of a thin wall or distinct junction exits.
        if (n.polyRef != s.polyRef || std::abs(n.pos.z-s.feetPos.z) > cfg.clusterZ) continue;
        const double x = double(n.pos.x)-s.feetPos.x, y = double(n.pos.y)-s.feetPos.y;
        if (x*x+y*y <= radiusSq) {
            best = i;
            radiusSq = x*x+y*y;
        }
    }
    if (best != kInvalidPoly || g.nodeCount == kMaxGhostNodes) return best;
    g.nodes[g.nodeCount] = {s.feetPos, s.polyRef};
    return g.nodeCount++;
}

void AddLink(const NavMeshData& nav, GhostGraphData& g, const DemoSample& a,
             const DemoSample& b, OffMeshType type) {
    if (a.polyRef == b.polyRef || a.polyRef >= nav.polyCount || b.polyRef >= nav.polyCount
        || g.linkCount == kMaxGhostLinks) return;
    const auto& p = nav.polys[a.polyRef];
    for (int i = 0; i < p.vertCount; ++i)
        if (p.neighbors[i] == b.polyRef) return;
    for (int i = 0; i < g.linkCount; ++i) {
        const auto& l = g.discoveredLinks[i];
        if (l.startPoly == a.polyRef && l.endPoly == b.polyRef && l.type == uint8_t(type)) return;
    }
    auto& link = g.discoveredLinks[g.linkCount++];
    link.start = a.feetPos;
    link.end = b.feetPos;
    link.startPoly = a.polyRef;
    link.endPoly = b.polyRef;
    link.type = uint8_t(type);
    link.bidirectional = type == OffMeshType::Ladder;
    link.takeoffSpeed = FiniteOrZero(std::hypot(a.vel.x, a.vel.y));
}

void Discover(const NavMeshData& nav, GhostGraphData& g, const Samples& samples) {
    const DemoSample* takeoff = nullptr;
    bool duck = false;
    for (size_t i = 1; i < samples.size(); ++i) {
        const auto& a = samples[i-1];
        const auto& b = samples[i];
        const int flags = a.flags | b.flags;
        if (a.feetPos.distTo(b.feetPos) > 260.f) {
            AddLink(nav, g, a, b, OffMeshType::Teleport);
            takeoff = nullptr;
        } else if (flags & FlagOnLadder) {
            AddLink(nav, g, a, b, OffMeshType::Ladder);
            takeoff = nullptr;
        } else if (flags & FlagInWater) {
            takeoff = nullptr;
        } else if (b.flags & FlagOnGround) {
            if (takeoff)
                AddLink(nav, g, *takeoff, b, duck ? OffMeshType::CrouchJump : OffMeshType::Jump);
            takeoff = nullptr;
        } else if (a.flags & FlagOnGround) {
            takeoff = &a;
            duck = ((a.buttons | b.buttons) & BtnDuck) != 0;
        } else if (takeoff && (b.buttons & BtnDuck) && b.feetPos.z >= a.feetPos.z) {
            duck = true;
        }
    }
}

ActionPrimitive Classify(const DemoSample& s) {
    using enum ActionPrimitive;
    if (s.flags & FlagOnLadder) return LadderClimb;
    if (s.flags & FlagInWater) return Swim;
    if (s.buttons & BtnUse) return Use;
    if (s.buttons & BtnJump) return (s.buttons & BtnDuck) ? CrouchJump : Jump;
    if (s.buttons & BtnDuck) return Crouch;
    if (s.buttons & BtnAttack) return FireHold;
    return Run;
}

struct Histogram {
    uint16_t to;
    uint16_t traversals = 0;
    std::array<uint32_t, kMaxActionPrimitives> counts{};
};
using Adjacency = std::array<std::vector<Histogram>, kMaxGhostNodes>;

void Observe(std::vector<Histogram>& row, uint16_t to, const Samples& samples,
             size_t begin, size_t end, uint16_t& edgeCount) {
    auto it = std::ranges::find(row, to, &Histogram::to);
    if (it == row.end()) {
        if (row.size() == UINT8_MAX || edgeCount == kMaxGhostEdges) return;
        ++edgeCount;
        row.push_back({to});
        it = row.end()-1;
    }
    if (it->traversals < UINT16_MAX) ++it->traversals;
    // Buttons at arrival belong to the next outgoing edge.
    for (size_t i = begin; i < end; ++i) ++it->counts[uint8_t(Classify(samples[i]))];
}

void Compact(GhostGraphData& g, const Adjacency& rows) {
    uint16_t next = 0;
    for (int i = 0; i < g.nodeCount; ++i) {
        auto& n = g.nodes[i];
        n.firstEdge = next;
        n.edgeCount = static_cast<uint8_t>(rows[i].size());
        for (const auto& h : rows[i]) {
            auto& e = g.edges[next++];
            e.toNode = h.to;
            e.traversals = h.traversals;
            uint64_t total = 0;
            for (auto count : h.counts) total += count;
            for (uint8_t a = 0; a < kMaxActionPrimitives; ++a) {
                if (h.counts[a] > h.counts[e.bestAction]) e.bestAction = a;
                e.actionProbQ8[a] = uint8_t((255ull*h.counts[a] + total/2)/total);
            }
        }
    }
}

void Propagate(GhostGraphData& g, float gamma) {
    // A longer route to a win can improve a shorter route to a partial goal.
    std::array<std::vector<uint16_t>, kMaxGhostNodes> incoming;
    std::vector<uint16_t> queue;
    for (uint16_t i = 0; i < g.nodeCount; ++i) {
        const auto& n = g.nodes[i];
        if (n.utility > 0.f) queue.push_back(i);
        for (int j = 0; j < n.edgeCount; ++j)
            incoming[g.edges[n.firstEdge+j].toNode].push_back(i);
    }
    std::ranges::sort(queue, [&](uint16_t a, uint16_t b) {
        return g.nodes[a].utility > g.nodes[b].utility;
    });
    for (size_t head = 0; head < queue.size(); ++head) {
        const auto to = queue[head];
        const float candidate = gamma*g.nodes[to].utility;
        for (auto from : incoming[to]) {
            if (candidate <= g.nodes[from].utility + 1e-6f) continue;
            g.nodes[from].utility = candidate;
            queue.push_back(from);
        }
    }
}

using Delays = std::array<std::vector<float>, kMaxGhostCausals>;

void Events(const DemoRecording& demo, const MineConfig& cfg, uint16_t polys,
            GhostGraphData& g, Delays& delays) {
    for (const auto& door : demo.events) {
        if (door.polyRef >= polys) continue;
        if (door.type != uint8_t(DemoEventType::DoorUnblocked)) continue;
        for (const auto& use : demo.events) {
            if (use.type != uint8_t(DemoEventType::EntityUse) || !use.targetname[0]) continue;
            const float dt = door.timeSec-use.timeSec;
            if (dt < 0 || dt > cfg.maxCausalWindowSec) continue;
            int i = 0;
            while (i < g.causalCount && (g.causals[i].doorPoly != door.polyRef
                   || std::strcmp(g.causals[i].targetname, use.targetname))) ++i;
            if (i == kMaxGhostCausals) continue;
            if (i == g.causalCount) {
                auto& c = g.causals[g.causalCount++];
                std::copy_n(use.targetname, 64, c.targetname);
                c.activatorPos = use.pos;
                c.doorPoly = door.polyRef;
            }
            if (delays[i].size() < UINT16_MAX) delays[i].push_back(dt);
        }
    }
}

using Holds = std::array<double, kMaxPolys>;

void Trace(const NavMeshData& nav, const DemoRecording& demo, const MineConfig& cfg,
           GhostGraphData& g, Adjacency& rows, Holds& holds, MineStats& stats) {
    const auto& samples = demo.samples;
    auto valid = [](const DemoSample& s) { return s.polyRef != kInvalidPoly; };
    const auto first = std::ranges::find_if(samples, valid);
    if (first == samples.end()) return;
    const auto last = std::find_if(samples.rbegin(), samples.rend(), valid);
    const float displacement = (last->feetPos - first->feetPos).length2D();
    std::array<bool, kMaxPolys> wins{};
    bool won = false;
    for (const auto& event : demo.events) {
        if (event.type != uint8_t(DemoEventType::RoundWin)) continue;
        won = true;
        if (event.polyRef < nav.polyCount) wins[event.polyRef] = true;
    }

    auto keep = Simplify(samples, cfg.rdpEpsilon);
    // Off-mesh samples can extend beyond either end of the usable path.
    keep[first - samples.begin()] = keep[last.base() - samples.begin() - 1] = true;
    std::array<bool, kMaxPolys> anchored{};
    uint16_t from = kInvalidPoly;
    size_t begin = 0;
    for (size_t i = 0; i < samples.size(); ++i) {
        const auto& s = samples[i];
        if (keep[i]) ++stats.simplifiedPts;
        const auto p = s.polyRef;
        if (p == kInvalidPoly) continue;
        const bool firing = (s.buttons & BtnAttack) && s.vel.length2D() < 0.2f*kDefaultRunSpeed;
        if (displacement >= 64.f && firing && i+1 < samples.size())
            holds[p] += double(samples[i+1].timeSec)-s.timeSec;
        // Preserve stationary evidence and explicit goals even on straight paths.
        if (!keep[i] && (anchored[p] || (!firing && !wins[p]))) continue;
        anchored[p] = true;
        const auto to = Cluster(g, s, cfg);
        if (to == kInvalidPoly) {
            from = kInvalidPoly;
            continue;
        }
        if (wins[p]) g.nodes[to].utility = 1.f;
        if (to == from) continue;
        if (from != kInvalidPoly) Observe(rows[from], to, samples, begin, i, g.edgeCount);
        from = to;
        begin = i;
    }
    if (!won && from != kInvalidPoly && displacement >= 512.f
        && !(nav.polys[last->polyRef].flags & LethalHazard))
        g.nodes[from].utility = std::max(g.nodes[from].utility, 0.35f);
}

void Summarize(GhostGraphData& g, Delays& delays, const Holds& holds, MineStats& stats) {
    for (int i = 0; i < g.causalCount; ++i) {
        auto& times = delays[i];
        std::ranges::sort(times);
        auto& c = g.causals[i];
        c.observations = static_cast<uint16_t>(times.size());
        c.observedDelaySec = float((double(times[(times.size()-1)/2]) + times[times.size()/2])/2);
    }
    const double peak = *std::ranges::max_element(holds);
    if (peak > 0) {
        for (int i = 0; i < g.nodeCount; ++i)
            g.nodes[i].holdAffinity = float(holds[g.nodes[i].polyRef]/peak);
    }
    RebuildGhostIndex(g);
    for (float h : g.polyHoldAffinity)
        if (h > 0) ++stats.holdPolys;
    stats.nodes = g.nodeCount;
    stats.edges = g.edgeCount;
    stats.discoveredLinks = g.linkCount;
    stats.causals = g.causalCount;
}
} // namespace

bool MineGhostGraph(const NavMeshData& nav, const DemoRecording* demos, size_t demoCount,
                    const MineConfig& cfg, GhostGraphData& out, MineStats* stats, std::string* err) {
    const auto start = std::chrono::steady_clock::now();
    auto fail = [&](const char* reason) {
        if (err) *err = reason;
        return false;
    };
    if (!demos || !demoCount || demoCount > UINT32_MAX || nav.polyCount > kMaxPolys
        || nav.polys.size() != nav.polyCount) return fail("Invalid mesh or demo count");
    for (const auto& p : nav.polys)
        if (p.vertCount > kMaxVertsPerPoly) return fail("Invalid polygon");
    for (float x : {cfg.rdpEpsilon, cfg.clusterRadius, cfg.clusterZ, cfg.gamma, cfg.maxCausalWindowSec})
        if (!std::isfinite(x) || x < 0) return fail("Invalid mining configuration");
    if (cfg.gamma > 1) return fail("Invalid discount");

    GhostGraphData graph;
    graph.bspChecksum = nav.bspChecksum;
    MineStats counts;
    Adjacency rows;
    Delays delays;
    Holds holds{};
    for (size_t i = 0; i < demoCount; ++i) {
        const auto& d = demos[i];
        // Reuse the wire validator for callers supplying in-memory recordings.
        std::vector<uint8_t> checked;
        if (!SerializeDemo(d, checked, err)) return false;
        if (d.bspChecksum && graph.bspChecksum && d.bspChecksum != graph.bspChecksum)
            return fail("Demo BSP checksum mismatch");
        if (!graph.bspChecksum) graph.bspChecksum = d.bspChecksum;
        if (d.samples.size() > UINT32_MAX-counts.inputSamples) return fail("Too many samples");
        float last = -std::numeric_limits<float>::infinity();
        for (const auto& s : d.samples) {
            if (s.timeSec < last || (s.polyRef != kInvalidPoly && s.polyRef >= nav.polyCount))
                return fail("Invalid sample order or polygon");
            last = s.timeSec;
        }
        ++counts.inputDemos;
        counts.inputSamples += static_cast<uint32_t>(d.samples.size());
        Events(d, cfg, nav.polyCount, graph, delays);
        Trace(nav, d, cfg, graph, rows, holds, counts);
        Discover(nav, graph, d.samples);
    }
    Compact(graph, rows);
    Propagate(graph, cfg.gamma);
    Summarize(graph, delays, holds, counts);
    out = graph;
    counts.mineMs = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now()-start).count();
    if (stats) *stats = counts;
    return true;
}

} // namespace reze::bot_brain
