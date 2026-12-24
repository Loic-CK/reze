#include "smart_objects.h"
#include "nav_flow.h"
#include "nav_io.h"

#include <algorithm>
#include <cctype>
#include <cstring>
#include <limits>

namespace reze::bot_brain {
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

void Door(const BspCausalGraph& graph, const BspDoorInfo& door, const NavMeshData& nav,
          NavMeshFlowSoA& flow, SmartObjectRegistry& reg) {
    if (door.startOpen || door.passable) return;
    const auto p = LocatePoly(nav, door.centroid, 160);
    if (p >= nav.polyCount) return;
    const BspActivatorLink* act = nullptr;
    uint16_t source = kInvalidPoly;
    for (const auto& a : door.activators) {
        if (a.method != BspActivationMethod::Use && a.method != BspActivationMethod::Shoot &&
            a.method != BspActivationMethod::Touch) continue;
        const auto* b = Barrier(graph, a);
        if (b && (b->triggerOnly || FiniteOrZero(b->health) <= 0)) continue;
        source = LocatePoly(nav, a.activatorPos, 160);
        if (source < nav.polyCount) {
            act = &a;
            break;
        }
    }
    const float delay = act ? std::max(0.f, FiniteOrZero(act->totalDelaySec)) : 0;
    const float base = act ? door.centroid.distTo(act->activatorPos) : 0;
    Block(flow, p, BlockedDoor, base + kDefaultRunSpeed * std::max(delay, 3.f));
    if (!act || reg.zoneCount >= kMaxSmartZones || reg.objectCount + 2 > kMaxSmartObjects) return;

    const auto* b = Barrier(graph, *act);
    const auto method = act->method == BspActivationMethod::Shoot ? RequiresShoot :
                        act->method == BspActivationMethod::Touch ? RequiresTouch : RequiresUse;
    auto& z = reg.zones[reg.zoneCount++];
    z.doorPoly = p;
    z.flowMin = FiniteOrZero(flow.flowDist[p]);
    z.flowMax = z.flowMin + 600;
    z.syncTimeRemainingSec = delay;
    const int existing = b ? ExistingBarrier(reg, b->bspIndex) : -1;
    if (existing >= 0) z.primaryObjectIdx = static_cast<int8_t>(existing);
    else {
        z.primaryObjectIdx = static_cast<int8_t>(reg.objectCount);
        auto& trigger = Add(reg, b ? ShootBarrier : PressTrigger, act->activatorBspIndex,
                            b ? b->targetname : act->activatorTargetname,
                            act->activatorPos, source, b ? 4 : 1, method);
        trigger.causalTargetPoly = b ? source : p;
        trigger.triggerDelaySec = delay;
        if (b) trigger.health = trigger.maxHealth = b->health;
    }

    uint16_t upstream = source;
    const auto& poly = nav.polys[p];
    for (int e = 0; e < poly.vertCount; ++e) {
        const auto q = poly.neighbors[e];
        if (q < nav.polyCount && flow.flowDist[q] > z.flowMin && flow.flowDist[q] <= z.flowMax) {
            upstream = q;
            break;
        }
    }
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
    Open(flow, z.doorPoly, BlockedDoor);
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
        Block(flow, p, BlockedBreakable, kDefaultRunSpeed * (b.health / 250.f));
        const int existing = ExistingBarrier(reg, b.bspIndex);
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
        int16_t idx = -1;
        uint16_t p = kInvalidPoly;
        for (size_t j = 0; j < nav.vehicles.size() && j < kMaxVehicles; ++j) {
            const auto& mesh = nav.vehicles[j];
            if (mesh.dockWorldPoly >= nav.polyCount) continue;
            const bool match = v.bspIndex >= 0 && mesh.bspModelIndex == v.bspIndex;
            if (!match && !(mesh.dockWorldPos.distTo(v.boardingOrigin) <= 1.f)) continue;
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
        if (z.syncTimeRemainingSec <= 0) ReleaseZone(reg, flow, z);
        else if (Valid(reg, z.defendObjectIdx))
            reg.objects[z.defendObjectIdx].holdRemainingSec = z.syncTimeRemainingSec;
    }
}

} // namespace reze::bot_brain
