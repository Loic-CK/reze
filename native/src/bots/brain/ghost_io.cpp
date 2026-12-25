#include "ghost_io.h"
#include "nav_io.h"

#include <algorithm>
#include <bit>
#include <cmath>
#include <cstring>
#include <span>
#include <type_traits>
#include <utility>

namespace reze::bot_brain {
namespace {

bool Fail(std::string* err, const char* message) {
    if (err) *err = message;
    return false;
}

struct Reader {
    const uint8_t* data;
    size_t remaining;

    template<class T> bool field(T& value) {
        if (remaining < sizeof(T)) return false;
        remaining -= sizeof(T);
        if constexpr (sizeof(T) == 1) value = *data++;
        else {
            using Bits = std::conditional_t<sizeof(T) == 2, uint16_t, uint32_t>;
            uint32_t bits = 0;
            for (size_t i = 0; i < sizeof(T); ++i) bits |= uint32_t(*data++) << (8 * i);
            value = std::bit_cast<T>(static_cast<Bits>(bits));
        }
        if constexpr (std::is_floating_point_v<T>) return std::isfinite(value);
        return true;
    }
};

struct Writer {
    std::vector<uint8_t>& bytes;

    template<class T> bool field(T value) {
        if constexpr (std::is_floating_point_v<T>) {
            if (!std::isfinite(value)) return false;
            return field(std::bit_cast<uint32_t>(value));
        } else {
            for (size_t i = 0; i < sizeof(T); ++i)
                bytes.push_back(static_cast<uint8_t>(uint32_t(value) >> (8 * i)));
            return true;
        }
    }
};

// One v1 layout and validation path for both directions. Polygon indexes are derived.
bool Fields(auto& io, auto&... values) {
    return (io.field(values) && ...);
}

bool Point(auto& io, auto& v) {
    return Fields(io, v.x, v.y, v.z);
}

bool Name(auto& io, auto& name) {
    for (auto& ch : name)
        if (!io.field(ch)) return false;
    return std::memchr(name, 0, sizeof(name)) != nullptr;
}

bool Poly(uint16_t p) { return p < kMaxPolys || p == kInvalidPoly; }

bool SameLink(const OffMeshLink& a, const OffMeshLink& b) {
    return a.type == b.type && a.startPoly == b.startPoly && a.endPoly == b.endPoly;
}

bool WalkNeighbor(const NavMeshData& nav, const OffMeshLink& link) {
    if (link.startPoly >= nav.polys.size() || link.endPoly >= nav.polyCount) return false;
    const auto& p = nav.polys[link.startPoly];
    for (int i = 0; i < p.vertCount && i < kMaxVertsPerPoly; ++i)
        if (p.neighbors[i] == link.endPoly) return true;
    return false;
}

void ImportLinks(const GhostGraphData& g, NavMeshData& nav) {
    auto& links = nav.offMeshLinks;
    if (links.size() > kMaxOffMeshLinks) return;
    const auto discovered = std::span(g.discoveredLinks).first(std::min<int>(g.linkCount, kMaxGhostLinks));
    std::array<bool, kMaxOffMeshLinks> protectedSlots{};
    bool indexed = false;
    for (const auto& link : discovered) {
        if (link.startPoly >= nav.polyCount || link.endPoly >= nav.polyCount || link.vehicleIdx >= nav.vehicleCount)
            continue;
        if (std::ranges::any_of(links, [&](const auto& other) { return SameLink(link, other); })) continue;
        if (links.size() < kMaxOffMeshLinks) {
            links.push_back(link);
            continue;
        }

        // Protect existing human links even if they occur later in this recording.
        if (!indexed) {
            for (size_t i = 0; i < links.size(); ++i)
                protectedSlots[i] = std::ranges::any_of(discovered, [&](const auto& other) {
                    return SameLink(links[i], other);
                });
            indexed = true;
        }
        size_t slot = links.size();
        for (size_t i = links.size(); i-- > 0;) {
            const auto type = OffMeshType(links[i].type);
            if (protectedSlots[i] || (type != OffMeshType::Jump && type != OffMeshType::CrouchJump)) continue;
            if (WalkNeighbor(nav, links[i])) {
                slot = i;
                break;
            }
        }
        if (slot == links.size()) break;
        links[slot] = link;
        protectedSlots[slot] = true;
    }
    nav.offMeshCount = static_cast<uint16_t>(links.size());
}

bool Demo(auto& io, auto& demo) {
    uint32_t magic = 0x4d445a52; // RZDM
    if (demo.samples.size() > kMaxDemoSamples || demo.events.size() > kMaxDemoEvents) return false;
    auto samples = static_cast<uint32_t>(demo.samples.size());
    auto events = static_cast<uint32_t>(demo.events.size());
    if (!Fields(io, magic, demo.version, demo.bspChecksum) || magic != 0x4d445a52
        || demo.version != 1 || !Name(io, demo.mapName) || !Fields(io, samples, events)
        || samples > kMaxDemoSamples || events > kMaxDemoEvents) return false;
    if constexpr (std::is_same_v<decltype(io), Reader&>) {
        demo.samples.resize(samples);
        demo.events.resize(events);
    }
    for (auto& s : demo.samples) {
        if (!io.field(s.timeSec) || !Point(io, s.feetPos) || !Point(io, s.vel)
            || !Fields(io, s.yawDeg, s.pitchDeg, s.polyRef, s.buttons, s.team, s.flags)
            || !Poly(s.polyRef) || s.buttons > 255 || s.flags > 7) return false;
    }
    for (auto& e : demo.events) {
        if (!Fields(io, e.timeSec, e.type, e.entityId, e.polyRef) || !Point(io, e.pos)
            || !Name(io, e.targetname) || !Poly(e.polyRef)
            || e.type < uint8_t(DemoEventType::EntityUse) || e.type > uint8_t(DemoEventType::RoundWin))
            return false;
    }
    return true;
}

bool Graph(auto& io, auto& g) {
    uint32_t magic = 0x48475a52; // RZGH
    if (!Fields(io, magic, g.version, g.bspChecksum, g.nodeCount, g.edgeCount, g.linkCount, g.causalCount)
        || magic != 0x48475a52 || g.version != 1 || g.nodeCount > kMaxGhostNodes
        || g.edgeCount > kMaxGhostEdges || g.linkCount > kMaxGhostLinks
        || g.causalCount > kMaxGhostCausals) return false;
    for (int i = 0; i < g.nodeCount; ++i) {
        auto& n = g.nodes[i];
        if (!Point(io, n.pos) || !Fields(io, n.polyRef, n.holdAffinity, n.utility, n.firstEdge, n.edgeCount)
            || !Poly(n.polyRef) || int(n.firstEdge) + n.edgeCount > g.edgeCount) return false;
        if constexpr (std::is_same_v<decltype(io), Reader&>)
            n.holdAffinity = std::clamp(n.holdAffinity, 0.f, 1.f);
    }
    for (int i = 0; i < g.edgeCount; ++i) {
        auto& e = g.edges[i];
        if (!Fields(io, e.toNode, e.bestAction) || e.toNode >= g.nodeCount
            || e.bestAction >= kMaxActionPrimitives) return false;
        for (auto& p : e.actionProbQ8)
            if (!io.field(p)) return false;
        if (!io.field(e.traversals)) return false;
    }
    for (int i = 0; i < g.linkCount; ++i) {
        auto& l = g.discoveredLinks[i];
        if (!Point(io, l.start) || !Point(io, l.end)
            || !Fields(io, l.startPoly, l.endPoly, l.radius, l.takeoffSpeed, l.flags,
                       l.type, l.bidirectional, l.vehicleIdx)
            || l.startPoly >= kMaxPolys || l.endPoly >= kMaxPolys || l.radius < 0
            || l.takeoffSpeed < 0 || l.bidirectional > 1 || l.type > uint8_t(OffMeshType::VehicleBoard)
            || l.vehicleIdx < -1 || l.vehicleIdx >= kMaxVehicles) return false;
    }
    for (int i = 0; i < g.causalCount; ++i) {
        auto& c = g.causals[i];
        if (!Name(io, c.targetname) || !Point(io, c.activatorPos)
            || !Fields(io, c.doorPoly, c.observedDelaySec, c.observations)
            || c.doorPoly >= kMaxPolys || c.observedDelaySec < 0) return false;
    }
    return true;
}

} // namespace

bool SerializeDemo(const DemoRecording& value, std::vector<uint8_t>& out, std::string* err) {
    std::vector<uint8_t> bytes;
    Writer writer{bytes};
    if (!Demo(writer, value) || bytes.size() > kMaxDemoFileBytes) return Fail(err, "Invalid Demo data");
    out.swap(bytes);
    return true;
}

bool DeserializeDemo(const uint8_t* data, size_t size, DemoRecording& out, std::string* err) {
    if (!data || size > kMaxDemoFileBytes) return Fail(err, "Invalid Demo input");
    Reader reader{data, size};
    DemoRecording candidate;
    if (!Demo(reader, candidate) || reader.remaining) return Fail(err, "Malformed Demo file");
    out = std::move(candidate);
    return true;
}

bool SaveDemoFile(const std::string& path, const DemoRecording& value, std::string* err) {
    std::vector<uint8_t> bytes;
    return SerializeDemo(value, bytes, err) && nav_file::Save(path, bytes, err);
}

bool LoadDemoFile(const std::string& path, DemoRecording& out, std::string* err) {
    std::vector<uint8_t> bytes;
    return nav_file::Load(path, kMaxDemoFileBytes, bytes, err)
        && DeserializeDemo(bytes.data(), bytes.size(), out, err);
}

bool SerializeGhost(const GhostGraphData& value, std::vector<uint8_t>& out, std::string* err) {
    std::vector<uint8_t> bytes;
    Writer writer{bytes};
    if (!Graph(writer, value) || bytes.size() > kMaxGhostFileBytes) return Fail(err, "Invalid Ghost data");
    out.swap(bytes);
    return true;
}

bool DeserializeGhost(const uint8_t* data, size_t size, GhostGraphData& out, std::string* err) {
    if (!data || size > kMaxGhostFileBytes) return Fail(err, "Invalid Ghost input");
    Reader reader{data, size};
    GhostGraphData candidate;
    if (!Graph(reader, candidate) || reader.remaining) return Fail(err, "Malformed Ghost file");
    RebuildGhostIndex(candidate);
    out = std::move(candidate);
    return true;
}

bool SaveGhostFile(const std::string& path, const GhostGraphData& value, std::string* err) {
    std::vector<uint8_t> bytes;
    return SerializeGhost(value, bytes, err) && nav_file::Save(path, bytes, err);
}

bool LoadGhostFile(const std::string& path, GhostGraphData& out, std::string* err) {
    std::vector<uint8_t> bytes;
    return nav_file::Load(path, kMaxGhostFileBytes, bytes, err)
        && DeserializeGhost(bytes.data(), bytes.size(), out, err);
}

void RebuildGhostIndex(GhostGraphData& g) {
    g.polyToNode.fill(kInvalidPoly);
    g.polyHoldAffinity.fill(0);
    for (uint16_t i = 0; i < g.nodeCount && i < kMaxGhostNodes; ++i) {
        const auto& n = g.nodes[i];
        if (n.polyRef >= kMaxPolys) continue;
        auto& best = g.polyToNode[n.polyRef];
        if (best == kInvalidPoly || n.utility > g.nodes[best].utility) best = i;
        auto& hold = g.polyHoldAffinity[n.polyRef];
        hold = std::max(hold, std::clamp(n.holdAffinity, 0.f, 1.f));
    }
}

void ApplyGhostToNavAndInfluence(const GhostGraphData& g, NavMeshData& nav,
                                 NavInfluenceSoA& inf, SmartObjectRegistry& reg,
                                 NavMeshFlowSoA* flow) {
    if (nav.polyCount > kMaxPolys || (g.bspChecksum && nav.bspChecksum && g.bspChecksum != nav.bspChecksum))
        return;
    if (flow) {
        for (int i = 0; i < g.nodeCount && i < kMaxGhostNodes; ++i) {
            const auto& n = g.nodes[i];
            if (n.polyRef >= nav.polyCount || !std::isfinite(n.utility) || n.utility <= 0) continue;
            const float discount = std::clamp(1.0f - 0.25f * std::clamp(n.utility, 0.f, 1.f), 0.75f, 1.0f);
            flow->ghostBias[n.polyRef] = std::min(flow->ghostBias[n.polyRef], discount);
        }
    }
    for (int p = 0; p < nav.polyCount; ++p)
        inf.holdAffinity[p] = std::clamp(std::max(FiniteOrZero(inf.holdAffinity[p]),
                                                  FiniteOrZero(g.polyHoldAffinity[p])), 0.f, 1.f);
    ImportLinks(g, nav);
    for (int i = 0; i < g.causalCount && i < kMaxGhostCausals; ++i) {
        if (reg.objectCount >= kMaxSmartObjects || reg.zoneCount >= kMaxSmartZones) break;
        const auto& c = g.causals[i];
        if (c.doorPoly >= nav.polyCount || !c.targetname[0] || !std::memchr(c.targetname, 0, 64)) continue;
        if (std::any_of(reg.objects.begin(), reg.objects.begin() + reg.objectCount, [&](const auto& o) {
            return o.activityTag == PressTrigger && o.causalTargetPoly == c.doorPoly
                && std::strncmp(o.targetname, c.targetname, 64) == 0;
        })) continue;
        SmartZone zone;
        zone.doorPoly = c.doorPoly;
        zone.primaryObjectIdx = static_cast<int8_t>(reg.objectCount);
        zone.syncTimeRemainingSec = c.observedDelaySec;
        SmartObject obj;
        obj.activityTag = PressTrigger;
        obj.flags = Active | RequiresUse;
        obj.requiredRoleMask = Human;
        obj.pos = c.activatorPos;
        if (nav.polys.size() == nav.polyCount) obj.linkedPoly = LocatePoly(nav, obj.pos, 160);
        obj.causalTargetPoly = c.doorPoly;
        obj.triggerDelaySec = c.observedDelaySec;
        std::copy_n(c.targetname, 64, obj.targetname);
        reg.objects[reg.objectCount++] = obj;
        reg.zones[reg.zoneCount++] = zone;
    }
}

ActionPrimitive QueryGhostEdgeAction(const GhostGraphData& g, uint16_t fromPoly, uint16_t toPoly,
                                     ActionPrimitive prevAction, float* outConfidence) {
    if (outConfidence) *outConfidence = 0;
    if (fromPoly >= kMaxPolys || toPoly >= kMaxPolys || g.nodeCount > kMaxGhostNodes
        || g.edgeCount > kMaxGhostEdges) return ActionPrimitive::Run;
    const auto from = g.polyToNode[fromPoly], to = g.polyToNode[toPoly];
    if (from >= g.nodeCount || to >= g.nodeCount) return ActionPrimitive::Run;
    const auto& node = g.nodes[from];
    const int end = node.firstEdge + node.edgeCount;
    if (end > g.edgeCount) return ActionPrimitive::Run;
    for (int i = node.firstEdge; i < end; ++i) {
        const auto& edge = g.edges[i];
        if (edge.toNode != to) continue;
        float best = -1;
        auto action = ActionPrimitive::Run;
        for (int a = 0; a < kMaxActionPrimitives; ++a) {
            float score = edge.actionProbQ8[a] / 255.f;
            if (ActionPrimitive(a) == prevAction) score += 0.08f;
            if (score > best) {
                best = score;
                action = ActionPrimitive(a);
            }
        }
        if (outConfidence) *outConfidence = std::min(best, 1.f);
        return action;
    }
    return ActionPrimitive::Run;
}

} // namespace reze::bot_brain
