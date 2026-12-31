#include "smart_objects.h"
#include "nav_flow.h"
#include "nav_io.h"

#include <algorithm>
#include <cctype>
#include <charconv>
#include <cmath>
#include <cstring>
#include <limits>
#include <numbers>

namespace reze::bot_brain {

Vec3 RadialSlotPosition(const NavMeshData& nav, uint16_t anchor, int slot, int count) {
    const auto& poly = nav.polys[anchor];
    if (!slot) return poly.center;
    const float angle = 2.f * std::numbers::pi_v<float> * float(slot) / float(count);
    const Vec3 direction{std::cos(angle), std::sin(angle), 0};
    float radius = 44.f;
    // Clip the ray to the convex polygon itself, including diagonal edges inside its AABB.
    for (int e = 0; e < poly.vertCount; ++e) {
        const Vec3 a = nav.verts[poly.verts[e]];
        const Vec3 edge = nav.verts[poly.verts[(e+1)%poly.vertCount]] - a;
        const Vec3 toEdge = a - poly.center;
        const float cross = edge.x * direction.y - edge.y * direction.x;
        if (std::abs(cross) < 1e-6f) continue;
        const float distance = (edge.x * toEdge.y - edge.y * toEdge.x) / cross;
        if (distance > 0) radius = std::min(radius, .9f * distance);
    }
    return poly.center + direction * radius;
}

namespace {

bool Valid(const SmartObjectRegistry& reg, int idx) {
    return idx >= 0 && idx < reg.objectCount && idx < kMaxSmartObjects;
}

SmartObject& Add(SmartObjectRegistry& reg, ActivityTag tag, int bsp, std::string_view name,
                 Vec3 pos, uint16_t poly, uint8_t slots, uint16_t flags) {
    auto& o = reg.objects[reg.objectCount++];
    o.bspIndex = o.entityId = bsp; // provisional ID until bound to a live entity
    o.pos = pos;
    o.linkedPoly = poly;
    o.activityTag = tag;
    o.requiredRoleMask = Human;
    o.flags = Active | flags;
    o.maxSlots = slots;
    const auto len = std::min(name.size(), sizeof(o.targetname)-1);
    if (len) std::memcpy(o.targetname, name.data(), len);
    o.targetname[len] = '\0';
    return o;
}

void Block(NavMeshFlowSoA& flow, uint16_t p, uint16_t flag, float cost) {
    SetPolyFlags(flow, p, flow.polyFlags[p] | flag);
    SetPolyDynamicCost(flow, p, std::isfinite(cost) ? cost : std::numeric_limits<float>::max());
}

void Open(NavMeshFlowSoA& flow, uint16_t p, uint16_t flags) {
    if (p >= kMaxPolys) return;
    SetPolyFlags(flow, p, static_cast<uint16_t>(flow.polyFlags[p] & ~flags));
    SetPolyDynamicCost(flow, p, 0);
}

const BspBreakableInfo* Barrier(const BspCausalGraph& graph, const BspActivatorLink& link) {
    if (link.method == BspActivationMethod::Shoot && link.activatorBspIndex >= 0)
        for (const auto& b : graph.breakables)
            if (b.bspIndex == link.activatorBspIndex) return &b;
    return nullptr;
}

int ExistingBarrier(const SmartObjectRegistry& reg, int bsp) {
    for (int i = 0; bsp >= 0 && Valid(reg, i); ++i)
        if (reg.objects[i].activityTag == ShootBarrier && reg.objects[i].bspIndex == bsp) return i;
    return -1;
}

uint16_t LocateBase(const NavMeshData& nav, Vec3 pos, Vec3 mins, Vec3 maxs) {
    auto p = LocatePoly(nav, pos, 160.f);
    if (p < nav.polyCount) return p;
    const float baseZ = maxs.z >= mins.z ? std::min(maxs.z, mins.z + kStandHeight) : mins.z;
    p = LocatePoly(nav, {pos.x, pos.y, baseZ}, 256.f);
    if (p < nav.polyCount) return p;
    const Vec3 base{.5f*(mins.x+maxs.x), .5f*(mins.y+maxs.y), baseZ};
    if (base.x == pos.x && base.y == pos.y) return kInvalidPoly;
    return LocatePoly(nav, base, 256.f);
}

void AssignSpatialSlots(const NavMeshData& nav, const NavMeshFlowSoA& flow, SmartObject& obj,
                        float flowMin = -1.f, float flowMax = -1.f,
                        Vec3 avoidPos = {}, float avoidRadius = 0.f) {
    const int count = std::min<int>(obj.maxSlots, kMaxSmartObjectSlots);
    const auto& anchor = nav.polys[obj.linkedPoly];
    const auto clearOfAvoid = [&](Vec3 p) {
        return avoidRadius <= 0.f || p.distTo(avoidPos) >= avoidRadius;
    };
    obj.slotPos[0] = obj.activityTag == DefendChoke ? anchor.center : obj.pos;
    obj.slotPoly[0] = obj.linkedPoly;
    if (avoidRadius > 0.f && !clearOfAvoid(obj.slotPos[0])) {
        auto pickSafeSlot0 = [&](bool inZoneOnly) {
            for (int e = 0; e < anchor.vertCount; ++e) {
                const auto q = anchor.neighbors[e];
                if (q >= nav.polyCount || !(flow.polyFlags[q] & Passable) ||
                    (flow.polyFlags[q] & (LethalHazard | BlockedDoor | BlockedBreakable)) ||
                    !FinitePosition(nav.polys[q].center)) continue;
                if (inZoneOnly && !(flow.flowDist[q] >= flowMin && flow.flowDist[q] <= flowMax))
                    continue;
                if (!clearOfAvoid(nav.polys[q].center)) continue;
                obj.slotPoly[0] = q;
                obj.slotPos[0] = nav.polys[q].center;
                return true;
            }
            return false;
        };
        if (!(flowMin >= 0 && flowMax >= flowMin && std::isfinite(flowMax) && pickSafeSlot0(true)))
            pickSafeSlot0(false);
    }
    int s = 1;
    auto addNeighbors = [&](bool inZoneOnly) {
        for (int e = 0; e < anchor.vertCount && s < count; ++e) {
            const auto q = anchor.neighbors[e];
            if (q >= nav.polyCount || !(flow.polyFlags[q] & Passable) ||
                (flow.polyFlags[q] & (LethalHazard | BlockedDoor | BlockedBreakable)) ||
                !FinitePosition(nav.polys[q].center)) continue;
            if (!clearOfAvoid(nav.polys[q].center)) continue;
            if (inZoneOnly && !(flow.flowDist[q] >= flowMin && flow.flowDist[q] <= flowMax))
                continue;
            if (std::find(obj.slotPoly, obj.slotPoly+s, q) != obj.slotPoly+s) continue;
            // A boarding origin can already occupy the neighboring dock's center.
            if ((nav.polys[q].center - obj.slotPos[0]).lengthSq() < 1.f) continue;
            obj.slotPoly[s] = q;
            obj.slotPos[s++] = nav.polys[q].center;
        }
    };
    if (flowMin >= 0 && flowMax >= flowMin && std::isfinite(flowMax)) addNeighbors(true);
    addNeighbors(false);
    const uint16_t fallbackPoly = obj.slotPoly[0] < nav.polyCount ? obj.slotPoly[0] : obj.linkedPoly;
    const auto& fallbackAnchor = nav.polys[fallbackPoly];
    for (; s < count; ++s) {
        obj.slotPoly[s] = fallbackPoly;
        obj.slotPos[s] = RadialSlotPosition(nav, fallbackPoly, s, count);
        if ((obj.slotPos[s] - obj.slotPos[0]).lengthSq() < 1.f)
            obj.slotPos[s] = (obj.slotPos[s] + fallbackAnchor.center) * .5f;
    }
}

bool EqualsAsciiCI(std::string_view a, std::string_view b) {
    if (a.size() != b.size()) return false;
    for (size_t i = 0; i < a.size(); ++i)
        if (std::tolower(static_cast<unsigned char>(a[i])) !=
            std::tolower(static_cast<unsigned char>(b[i]))) return false;
    return true;
}

bool InOpenSpan(const BspDoorInfo& door, Vec3 c) {
    return door.hasOpenSpan &&
           c.x >= door.openMins.x && c.x <= door.openMaxs.x &&
           c.y >= door.openMins.y && c.y <= door.openMaxs.y &&
           c.z >= door.openMins.z - 32.f && c.z <= door.openMaxs.z + 32.f;
}

void Door(const BspCausalGraph& graph, const BspDoorInfo& door, const NavMeshData& nav,
          NavMeshFlowSoA& flow, SmartObjectRegistry& reg) {
    if (door.startOpen || door.passable) return;
    const bool isTouchOpenDoor = door.targetname.empty() && !door.useOnly && door.activators.empty() &&
        !door.hasOpenSpan &&
        (EqualsAsciiCI(door.classname, "func_door") || EqualsAsciiCI(door.classname, "func_door_rotating"));
    if (isTouchOpenDoor) return;
    uint16_t p = LocateBase(nav, door.centroid, door.mins, door.maxs);
    if (p >= nav.polyCount) return;
    const BspActivatorLink* act = nullptr;
    uint16_t source = kInvalidPoly;
    for (const auto& a : door.activators) {
        if (a.method != BspActivationMethod::Use && a.method != BspActivationMethod::Shoot &&
            a.method != BspActivationMethod::Touch) continue;
        const auto* b = Barrier(graph, a);
        if (b && (b->triggerOnly || FiniteOrZero(b->health) <= 0)) continue;
        source = LocateBase(nav, a.activatorPos, a.activatorPos, a.activatorPos);
        if (source < nav.polyCount && InOpenSpan(door, nav.polys[source].center)) {
            const Vec3 target{a.activatorPos.x, a.activatorPos.y,
                              std::min(a.activatorPos.z, door.mins.z + 32.f)};
            uint16_t bestOutside = kInvalidPoly;
            float bestDistSq = std::numeric_limits<float>::infinity();
            for (uint16_t q = 0; q < nav.polyCount; ++q) {
                if (!(flow.polyFlags[q] & Passable)) continue;
                const Vec3 c = nav.polys[q].center;
                if (InOpenSpan(door, c)) continue;
                if ((c - a.activatorPos).length2D() > 256.f) continue;
                if (std::abs(c.z - door.mins.z) > 96.f) continue;
                const float d2 = (c - target).lengthSq();
                if (d2 < bestDistSq) {
                    bestDistSq = d2;
                    bestOutside = q;
                }
            }
            if (bestOutside < nav.polyCount) source = bestOutside;
        }
        if (source < nav.polyCount) {
            act = &a;
            break;
        }
    }
    if (door.hasOpenSpan && act && p == source) {
        uint16_t bestSpan = kInvalidPoly;
        float bestDistSq = std::numeric_limits<float>::infinity();
        for (uint16_t q = 0; q < nav.polyCount; ++q) {
            if (q == source || !(flow.polyFlags[q] & Passable)) continue;
            if (!InOpenSpan(door, nav.polys[q].center)) continue;
            const float d2 = (nav.polys[q].center - door.centroid).lengthSq();
            if (d2 < bestDistSq) {
                bestDistSq = d2;
                bestSpan = q;
            }
        }
        if (bestSpan < nav.polyCount) p = bestSpan;
    }
    const float delay = (act ? std::max(0.f, FiniteOrZero(act->totalDelaySec)) : 0.f) +
                        std::max(0.f, FiniteOrZero(door.openDurationSec));
    const float base = act ? door.centroid.distTo(act->activatorPos) : 0.f;
    const float blockCost = base + kDefaultRunSpeed * std::max(delay, 3.f);
    Block(flow, p, InOpenSpan(door, nav.polys[p].center) ? (BlockedDoor | PendingBridge) : BlockedDoor, blockCost);

    uint16_t spanPolys[SmartZone::kMaxZonePolys]{};
    uint8_t spanCount = 0;
    if (door.hasOpenSpan) {
        for (uint16_t q = 0; q < nav.polyCount && spanCount < SmartZone::kMaxZonePolys; ++q) {
            if (q == p || q == source) continue;
            if (!(flow.polyFlags[q] & Passable)) continue;
            const Vec3 c = nav.polys[q].center;
            if (InOpenSpan(door, c)) {
                Block(flow, q, BlockedDoor | PendingBridge, blockCost);
                spanPolys[spanCount++] = q;
            }
        }
    }
    if (!act || reg.zoneCount >= kMaxSmartZones || reg.objectCount + 2 > kMaxSmartObjects) return;

    const auto* b = Barrier(graph, *act);
    const auto method = act->method == BspActivationMethod::Shoot ? RequiresShoot :
                        act->method == BspActivationMethod::Touch ? RequiresTouch : RequiresUse;
    auto& z = reg.zones[reg.zoneCount++];
    z.doorPoly = p;
    z.blockedPolyCount = spanCount;
    for (uint8_t i = 0; i < spanCount; ++i) z.blockedPolys[i] = spanPolys[i];
    z.flowMin = FiniteOrZero(flow.flowDist[p]);
    z.flowMax = z.flowMin + 600;
    z.syncTimeRemainingSec = delay;
    z.openDurationSec = std::max(0.f, FiniteOrZero(door.openDurationSec));
    const int existing = b ? ExistingBarrier(reg, b->bspIndex) : -1;
    if (existing >= 0) z.primaryObjectIdx = static_cast<int8_t>(existing);
    else {
        z.primaryObjectIdx = static_cast<int8_t>(reg.objectCount);
        auto& trigger = Add(reg, b ? ShootBarrier : PressTrigger, act->activatorBspIndex,
                            b ? b->targetname : act->activatorTargetname,
                            act->activatorPos, source, b ? 4 : 1, method);
        trigger.causalTargetPoly = b ? source : p;
        trigger.triggerDelaySec = delay;
        trigger.sweepOrigin = act->sweepOrigin;
        trigger.sweepClearRadius = act->sweepClearRadius;
        if (b) trigger.health = trigger.maxHealth = b->health;
    }

    uint16_t upstream = source;
    uint16_t fallbackUpstream = kInvalidPoly;
    const auto& poly = nav.polys[p];
    const Vec3 clearOrigin = (act->sweepClearRadius > 0.f && FinitePosition(act->sweepOrigin))
                             ? act->sweepOrigin : act->activatorPos;
    const float clearRadius = std::max(72.f, act->sweepClearRadius);
    for (int e = 0; e < poly.vertCount; ++e) {
        const auto q = poly.neighbors[e];
        bool onSpan = false;
        for (uint8_t i = 0; i < z.blockedPolyCount; ++i) {
            if (z.blockedPolys[i] == q) {
                onSpan = true;
                break;
            }
        }
        if (onSpan) continue;
        if (q < nav.polyCount && flow.flowDist[q] > z.flowMin && flow.flowDist[q] <= z.flowMax) {
            if ((nav.polys[q].center - clearOrigin).length2D() >= clearRadius) {
                upstream = q;
                fallbackUpstream = kInvalidPoly;
                break;
            }
            if (fallbackUpstream == kInvalidPoly) fallbackUpstream = q;
        }
    }
    if (fallbackUpstream != kInvalidPoly) upstream = fallbackUpstream;
    z.defendObjectIdx = static_cast<int8_t>(reg.objectCount);
    auto& defend = Add(reg, DefendChoke, door.bspIndex, door.targetname,
                       nav.polys[upstream].center, upstream, 8, 0);
    defend.causalTargetPoly = p;
    defend.holdRemainingSec = delay;
}

bool MatchName(const SmartObject& o, std::string_view name) {
    if (name.empty() || name.size() >= sizeof(o.targetname) || o.targetname[name.size()]) return false;
    for (size_t i = 0; i < name.size(); ++i)
        if (!o.targetname[i] || std::tolower(static_cast<unsigned char>(name[i])) !=
            std::tolower(static_cast<unsigned char>(o.targetname[i]))) return false;
    return true;
}

void ReleaseZone(SmartObjectRegistry& reg, NavMeshFlowSoA& flow, SmartZone& z) {
    z.active = false;
    z.released = true;
    z.syncTimeRemainingSec = 0;
    z.doorTriggered = false;
    z.doorWaitGraceSec = 0.f;
    z.rearmCount = 0;
    Open(flow, z.doorPoly, BlockedDoor | PendingBridge);
    for (uint8_t i = 0; i < z.blockedPolyCount && i < SmartZone::kMaxZonePolys; ++i)
        Open(flow, z.blockedPolys[i], BlockedDoor | PendingBridge);
    InvalidateObject(reg, z.defendObjectIdx);
}

void Activate(SmartObjectRegistry& reg, NavMeshFlowSoA& flow, int i) {
    const auto& o = reg.objects[i];
    bool linked = false;
    for (int j = 0; j < reg.zoneCount && j < kMaxSmartZones; ++j) {
        auto& z = reg.zones[j];
        if (z.primaryObjectIdx != i) continue;
        linked = true;
        // A shared barrier can start multiple doors with independent delays.
        z.syncTimeRemainingSec = FiniteOrZero(o.activityTag == ShootBarrier ?
                                              z.syncTimeRemainingSec : o.triggerDelaySec);
        if (z.syncTimeRemainingSec <= 0) ReleaseZone(reg, flow, z);
        else {
            z.active = true;
            z.doorTriggered = false;
            z.doorWaitGraceSec = (z.openDurationSec > 0.f && z.blockedPolyCount > 0) ? 6.f : 0.f;
            if (Valid(reg, z.defendObjectIdx))
                reg.objects[z.defendObjectIdx].holdRemainingSec = z.syncTimeRemainingSec;
        }
    }
    if (o.activityTag == ShootBarrier) Open(flow, o.causalTargetPoly, BlockedBreakable);
    InvalidateObject(reg, i, linked || o.activityTag == ShootBarrier ? nullptr : &flow);
}

uint8_t Bit(int s) { return static_cast<uint8_t>(1u << s); }

} // namespace

void ResetSmartObjects(SmartObjectRegistry& reg) {
    reg.objects.fill(SmartObject{});
    reg.zones.fill(SmartZone{});
    reg.objectCount = reg.zoneCount = 0;
}

void SynthesizeSmartObjects(const BspCausalGraph& causal, const NavMeshData& nav,
                            NavMeshFlowSoA& flow, SmartObjectRegistry& reg) {
    ResetSmartObjects(reg);
    for (const auto& d : causal.doors) Door(causal, d, nav, flow, reg);
    for (const auto& b : causal.breakables) {
        if (b.triggerOnly || FiniteOrZero(b.health) <= 0) continue;
        const auto p = LocatePoly(nav, b.centroid, 160);
        if (p >= nav.polyCount) continue;
        const int existing = ExistingBarrier(reg, b.bspIndex);
        if (existing < 0) {
            const Vec3 sz = b.maxs - b.mins;
            const bool hasBounds = std::isfinite(sz.x) && std::isfinite(sz.y) && std::isfinite(sz.z) &&
                                   sz.x > 0.f && sz.y > 0.f && sz.z > 0.f;
            const float horiz = std::max(sz.x, sz.y);
            if (hasBounds && sz.z <= 16.f && horiz >= 48.f && horiz >= 4.f * std::max(sz.z, 1.f))
                continue;
            if (hasBounds && b.mins.z > nav.polys[p].center.z + kStandHeight + 4.f)
                continue;
        }
        Block(flow, p, BlockedBreakable, kDefaultRunSpeed * (b.health / 250.f));
        if (existing < 0 && reg.objectCount >= kMaxSmartObjects) continue;
        auto& o = existing >= 0 ? reg.objects[existing] :
            Add(reg, ShootBarrier, b.bspIndex, b.targetname, b.centroid, p, 6, RequiresShoot);
        o.pos = b.centroid;
        o.linkedPoly = p;
        o.causalTargetPoly = p;
        o.health = o.maxHealth = b.health;
        o.boundsMin = b.mins;
        o.boundsMax = b.maxs;
    }
    for (const auto& v : causal.vehicles) {
        if (reg.objectCount >= kMaxSmartObjects) break;
        if (!FinitePosition(v.boardingOrigin)) continue;
        int modelIdx = -1;
        if (!v.model.empty() && v.model[0] == '*') {
            const auto end = v.model.data() + v.model.size();
            const auto [ptr, ec] = std::from_chars(v.model.data()+1, end, modelIdx);
            if (ec != std::errc{} || ptr != end) modelIdx = -1;
        }
        const int expected = modelIdx >= 0 ? modelIdx : v.bspIndex;
        int16_t idx = -1;
        uint16_t p = kInvalidPoly;
        float nearest = 64.f;
        for (size_t j = 0; j < nav.vehicles.size() && j < kMaxVehicles; ++j) {
            const auto& mesh = nav.vehicles[j];
            if (mesh.dockWorldPoly >= nav.polyCount) continue;
            const bool match = expected >= 0 && mesh.bspModelIndex == expected;
            const float distance = mesh.dockWorldPos.distTo(v.boardingOrigin);
            if (!match && !(distance <= nearest)) continue;
            nearest = distance;
            idx = static_cast<int16_t>(j);
            p = mesh.dockWorldPoly;
            if (match) break;
        }
        if (p == kInvalidPoly) p = LocatePoly(nav, v.boardingOrigin, 192);
        if (p >= nav.polyCount) continue;
        auto& o = Add(reg, BoardVehicle, v.bspIndex, v.targetname, v.boardingOrigin, p, 8, VehicleBoardingOpen);
        o.vehicleIdx = idx;
        o.boundsMin = v.mins;
        o.boundsMax = v.maxs;
    }
    // Wait until every door and breakable has marked its blocked polygon.
    for (int i = 0; i < reg.zoneCount; ++i) {
        const auto& z = reg.zones[i];
        Vec3 avoidPos{};
        float avoidRadius = 0.f;
        if (Valid(reg, z.primaryObjectIdx) && reg.objects[z.primaryObjectIdx].activityTag == PressTrigger) {
            avoidPos = reg.objects[z.primaryObjectIdx].pos;
            avoidRadius = 72.f;
        }
        AssignSpatialSlots(nav, flow, reg.objects[z.defendObjectIdx], z.flowMin, z.flowMax, avoidPos, avoidRadius);
    }
    for (int i = 0; i < reg.objectCount; ++i) {
        auto& o = reg.objects[i];
        if (o.activityTag == ShootBarrier || o.activityTag == BoardVehicle)
            AssignSpatialSlots(nav, flow, o);
    }
}

int FindClaimableSlot(const SmartObject& o, int8_t id, float score, bool steal) {
    if (id < 0 || !std::isfinite(score) || !(o.flags & Active) || (o.flags & Completed)) return -1;
    int first = -1, weakest = -1;
    for (int s = 0; s < std::min<int>(o.maxSlots, kMaxSmartObjectSlots); ++s) {
        if (o.slotOwner[s] == id) return s;
        if (o.occupiedMask & Bit(s)) continue;
        if (!(o.claimedMask & Bit(s))) {
            if (first < 0) first = s;
        } else if (weakest < 0 || o.slotScore[s] < o.slotScore[weakest]) weakest = s;
    }
    if (first >= 0) return first;
    return steal && !(o.flags & Locked) && weakest >= 0 &&
           score > o.slotScore[weakest] * 1.15f ? weakest : -1;
}

int ClaimSlot(SmartObjectRegistry& reg, int idx, int8_t id, float score, bool steal) {
    if (!Valid(reg, idx)) return -1;
    auto& o = reg.objects[idx];
    const int s = FindClaimableSlot(o, id, score, steal);
    if (s >= 0) {
        o.claimedMask |= Bit(s);
        o.slotOwner[s] = id;
        o.slotScore[s] = score;
    }
    return s;
}

bool OccupySlot(SmartObjectRegistry& reg, int idx, int8_t id) {
    if (!Valid(reg, idx) || id < 0) return false;
    auto& o = reg.objects[idx];
    for (int s = 0; s < std::min<int>(o.maxSlots, kMaxSmartObjectSlots); ++s) {
        if (o.slotOwner[s] != id || !(o.claimedMask & Bit(s))) continue;
        o.occupiedMask |= Bit(s);
        return true;
    }
    return false;
}

void ReleaseBotSlots(SmartObjectRegistry& reg, int8_t id) {
    if (id < 0) return;
    for (int i = 0; Valid(reg, i); ++i) {
        auto& o = reg.objects[i];
        for (int s = 0; s < kMaxSmartObjectSlots; ++s) {
            if (o.slotOwner[s] != id) continue;
            o.claimedMask &= static_cast<uint8_t>(~Bit(s));
            o.occupiedMask &= static_cast<uint8_t>(~Bit(s));
            o.slotOwner[s] = -1;
            o.slotScore[s] = 0;
        }
    }
}

void InvalidateObject(SmartObjectRegistry& reg, int idx, NavMeshFlowSoA* flow) {
    if (!Valid(reg, idx)) return;
    auto& o = reg.objects[idx];
    o.flags = static_cast<uint16_t>((o.flags & ~Active) | Completed);
    o.claimedMask = o.occupiedMask = 0;
    o.holdRemainingSec = 0;
    std::fill_n(o.slotOwner, kMaxSmartObjectSlots, int8_t{-1});
    std::fill_n(o.slotScore, kMaxSmartObjectSlots, 0.f);
    if (flow) Open(*flow, o.causalTargetPoly, BlockedDoor | BlockedBreakable);
}

void OnTriggerActivated(SmartObjectRegistry& reg, NavMeshFlowSoA& flow, int32_t id, std::string_view name) {
    for (int i = 0; Valid(reg, i); ++i) {
        const auto& o = reg.objects[i];
        if (o.activityTag == PressTrigger && (o.flags & Active) &&
            ((id >= 0 && id == o.entityId) || MatchName(o, name))) Activate(reg, flow, i);
    }
    for (int j = 0; j < reg.zoneCount && j < kMaxSmartZones; ++j) {
        auto& z = reg.zones[j];
        if (!z.active || z.released || z.openDurationSec <= 0.f || !Valid(reg, z.defendObjectIdx)) continue;
        const auto& d = reg.objects[z.defendObjectIdx];
        const bool selfDoor = Valid(reg, z.primaryObjectIdx) &&
                              reg.objects[z.primaryObjectIdx].bspIndex >= 0 &&
                              reg.objects[z.primaryObjectIdx].bspIndex == d.bspIndex &&
                              id >= 0 && id == reg.objects[z.primaryObjectIdx].entityId;
        if (selfDoor || (id >= 0 && id == d.entityId) || MatchName(d, name)) {
            z.doorTriggered = true;
            z.doorWaitGraceSec = 0.f;
            z.syncTimeRemainingSec = std::max(FiniteOrZero(z.syncTimeRemainingSec), z.openDurationSec);
            reg.objects[z.defendObjectIdx].holdRemainingSec = z.syncTimeRemainingSec;
        }
    }
}

void OnBreakableDamaged(SmartObjectRegistry& reg, NavMeshFlowSoA& flow, int32_t id, float hp) {
    if (id < 0 || !std::isfinite(hp)) return;
    if (hp <= 0) return OnBreakableKilled(reg, flow, id);
    for (int i = 0; Valid(reg, i); ++i) {
        auto& o = reg.objects[i];
        if (o.activityTag != ShootBarrier || !(o.flags & Active) || o.entityId != id) continue;
        o.health = hp;
        if (o.causalTargetPoly < kMaxPolys)
            SetPolyDynamicCost(flow, o.causalTargetPoly, kDefaultRunSpeed * (hp / 250.f));
    }
}

void OnBreakableKilled(SmartObjectRegistry& reg, NavMeshFlowSoA& flow, int32_t id) {
    if (id < 0) return;
    for (int i = 0; Valid(reg, i); ++i) {
        auto& o = reg.objects[i];
        if (o.activityTag != ShootBarrier || !(o.flags & Active) || o.entityId != id) continue;
        o.health = 0;
        Activate(reg, flow, i);
    }
}

void TickSmartZones(SmartObjectRegistry& reg, NavMeshFlowSoA& flow, float dtSec) {
    const float dt = std::max(0.f, FiniteOrZero(dtSec));
    for (int i = 0; i < reg.zoneCount && i < kMaxSmartZones; ++i) {
        auto& z = reg.zones[i];
        if (!z.active) continue;
        z.syncTimeRemainingSec = FiniteOrZero(z.syncTimeRemainingSec) - dt;
        if (z.syncTimeRemainingSec <= 0) {
            if (z.openDurationSec > 0.f && z.blockedPolyCount > 0 && !z.doorTriggered) {
                z.syncTimeRemainingSec = 0.f;
                z.doorWaitGraceSec = std::max(0.f, z.doorWaitGraceSec - dt);
                if (z.doorWaitGraceSec > 0.f) {
                    if (Valid(reg, z.defendObjectIdx))
                        reg.objects[z.defendObjectIdx].holdRemainingSec = z.doorWaitGraceSec;
                } else if (z.rearmCount < 2 && Valid(reg, z.primaryObjectIdx) &&
                           reg.objects[z.primaryObjectIdx].activityTag == PressTrigger) {
                    auto& primary = reg.objects[z.primaryObjectIdx];
                    primary.flags = static_cast<uint16_t>((primary.flags & ~Completed) | Active);
                    primary.claimedMask = primary.occupiedMask = 0;
                    std::fill_n(primary.slotOwner, kMaxSmartObjectSlots, int8_t{-1});
                    std::fill_n(primary.slotScore, kMaxSmartObjectSlots, 0.f);
                    ++z.rearmCount;
                    z.active = false;
                    z.syncTimeRemainingSec = 0.f;
                    z.doorWaitGraceSec = 0.f;
                    if (Valid(reg, z.defendObjectIdx))
                        reg.objects[z.defendObjectIdx].holdRemainingSec = 0.f;
                } else {
                    ReleaseZone(reg, flow, z);
                }
            } else {
                ReleaseZone(reg, flow, z);
            }
        } else if (Valid(reg, z.defendObjectIdx)) {
            reg.objects[z.defendObjectIdx].holdRemainingSec = z.syncTimeRemainingSec;
        }
    }
}

bool IsLockedZoneSpan(const SmartObjectRegistry& reg, uint16_t poly) {
    for (int i = 0; i < reg.zoneCount && i < kMaxSmartZones; ++i) {
        const auto& z = reg.zones[i];
        if (z.released) continue;
        for (uint8_t k = 0; k < z.blockedPolyCount && k < SmartZone::kMaxZonePolys; ++k)
            if (z.blockedPolys[k] == poly) return true;
    }
    return false;
}

bool UseTriggerYieldWish(const SmartObjectRegistry& reg, BotActionId action,
                         Vec3 pos, Vec3 vel, Vec3 wishVel, float speed, Vec3& outWish) {
    if (action == BotActionId::PressTrigger || !FinitePosition(pos)) return false;
    for (int i = 0; i < reg.zoneCount && i < kMaxSmartZones; ++i) {
        const auto& z = reg.zones[i];
        if (z.released || z.doorTriggered || !Valid(reg, z.primaryObjectIdx)) continue;
        const auto& o = reg.objects[z.primaryObjectIdx];
        if (o.activityTag != PressTrigger || !(o.flags & RequiresUse) || !FinitePosition(o.pos)) continue;
        const bool busy = (z.active && !z.doorTriggered) || ((o.flags & Active) && o.claimedMask != 0);
        if (!busy) continue;
        const Vec3 center = (o.sweepClearRadius > 0.f && FinitePosition(o.sweepOrigin)) ? o.sweepOrigin : o.pos;
        const float innerR = o.sweepClearRadius > 0.f ? o.sweepClearRadius : 68.f;
        const float outerR = innerR + 16.f;
        if (std::abs(pos.z - center.z) > 96.f) continue;
        Vec3 toTrig = center - pos;
        toTrig.z = 0.f;
        const float d2 = toTrig.lengthSq();
        if (d2 > outerR * outerR) continue;
        const float dist = std::sqrt(d2);
        const float wishDot = wishVel.x * toTrig.x + wishVel.y * toTrig.y;
        const float velDot = vel.x * toTrig.x + vel.y * toTrig.y;
        if (d2 < innerR * innerR) {
            if (wishDot < 0.f) continue;
            outWish = dist > 1e-3f ? (toTrig * (-1.f / dist)) * (speed * 0.75f) : StopBrakeWish(vel, speed);
            return true;
        }
        if (wishDot > 0.f || (wishDot >= 0.f && dist > 1e-3f && velDot > 20.f * dist)) {
            outWish = StopBrakeWish(vel, speed);
            return true;
        }
    }
    return false;
}

} // namespace reze::bot_brain
