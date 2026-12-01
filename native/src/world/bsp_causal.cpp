#include "bsp_parser_internal.h"

#include <algorithm>
#include <cctype>
#include <cstdlib>
#include <initializer_list>
#include <queue>
#include <unordered_set>
#include <utility>

namespace reze::bsp::detail {

namespace {

std::string ToLower(const std::string& s) {
    std::string out;
    out.reserve(s.size());
    for (unsigned char c : s) {
        out.push_back(static_cast<char>(std::tolower(c)));
    }
    return out;
}

Vec3 ParseVec3(const std::string& val) {
    Vec3 out{};
    const char* p = val.c_str();
    char* end = nullptr;
    out.x = std::strtof(p, &end);
    if (end && *end != '\0') {
        out.y = std::strtof(end, &end);
        if (end && *end != '\0') {
            out.z = std::strtof(end, nullptr);
        }
    }
    return out;
}

bool LooksLikeEscapeKeyword(const std::string& text) {
    const std::string lower = ToLower(text);
    return lower.find("escape") != std::string::npos ||
           lower.find("nuke") != std::string::npos ||
           lower.find("heli") != std::string::npos ||
           lower.find("chopper") != std::string::npos ||
           lower.find("boat") != std::string::npos ||
           lower.find("extract") != std::string::npos ||
           lower.find("final") != std::string::npos ||
           lower.find("win") != std::string::npos;
}

std::string GetPropLower(const BspEntityInfo& ent, const char* key) {
    for (const auto& [k, v] : ent.props) {
        if (ToLower(k) == key) {
            return v;
        }
    }
    return "";
}

float GetPropFloat(const BspEntityInfo& ent, const char* key, float fallback = 0.0f) {
    const std::string val = GetPropLower(ent, key);
    if (val.empty()) return fallback;
    return std::strtof(val.c_str(), nullptr);
}

void GetEntityWorldBounds(const BspEntityInfo& ent, Vec3& outMin, Vec3& outMax) {
    if (ent.hasBrushBounds) {
        outMin = ent.origin + ent.mins;
        outMax = ent.origin + ent.maxs;
    } else {
        outMin = ent.centroid - Vec3{16.0f, 16.0f, 16.0f};
        outMax = ent.centroid + Vec3{16.0f, 16.0f, 16.0f};
    }
}

bool AabbOverlapXY(const Vec3& aMin, const Vec3& aMax, const Vec3& bMin, const Vec3& bMax, float margin = 0.0f) {
    return (aMax.x + margin >= bMin.x && aMin.x - margin <= bMax.x) &&
           (aMax.y + margin >= bMin.y && aMin.y - margin <= bMax.y);
}

bool AabbOverlap3D(const Vec3& aMin, const Vec3& aMax, const Vec3& bMin, const Vec3& bMax, float margin = 0.0f) {
    return AabbOverlapXY(aMin, aMax, bMin, bMax, margin) &&
           (aMax.z + margin >= bMin.z && aMin.z - margin <= bMax.z);
}

bool ContainsAnyKeyword(const std::string& text, const std::initializer_list<const char*>& words) {
    if (text.empty()) return false;
    const std::string lower = ToLower(text);
    for (const char* w : words) {
        if (lower.find(w) != std::string::npos) return true;
    }
    return false;
}

BspActivationMethod ClassifyActivationMethod(const BspEntityInfo& ent, const std::string& lowerCls) {
    if (lowerCls == "trigger_once" || lowerCls == "trigger_multiple") {
        return BspActivationMethod::Touch;
    }
    if (lowerCls == "func_breakable") {
        return BspActivationMethod::Shoot;
    }
    if (lowerCls == "func_button" || lowerCls == "func_rot_button") {
        // SF_BUTTON_DAMAGE_ACTIVATES (health > 0 or bit 9 = 512) / SF_BUTTON_TOUCH_ONLY (bit 8 = 256)
        if (ent.health > 0.0f || (ent.spawnflags & 512) != 0) {
            return BspActivationMethod::Shoot;
        }
        if ((ent.spawnflags & 256) != 0) {
            return BspActivationMethod::Touch;
        }
        return BspActivationMethod::Use;
    }
    return BspActivationMethod::Trigger;
}

bool IsActionableActivatorClass(const BspEntityInfo& ent, const std::string& lowerCls) {
    if (lowerCls == "func_button" || lowerCls == "func_rot_button" ||
        lowerCls == "trigger_once" || lowerCls == "trigger_multiple") {
        return true;
    }
    if (lowerCls == "func_breakable" && (ent.spawnflags & 1) == 0 && ent.health > 0.0f) {
        return true;
    }
    return false;
}

} // namespace

void ExtractCausalGraph(std::vector<BspEntityInfo>& entities, BspCausalGraph& outCausal) {
    std::unordered_map<std::string, std::vector<size_t>> byTargetName;
    byTargetName.reserve(entities.size());
    std::unordered_map<int, size_t> byBspIndex;
    byBspIndex.reserve(entities.size());

    for (size_t i = 0; i < entities.size(); ++i) {
        byBspIndex[entities[i].bspIndex] = i;
        if (!entities[i].targetname.empty()) {
            byTargetName[ToLower(entities[i].targetname)].push_back(i);
        }
    }

    struct RevEdge {
        size_t sourceIdx = 0;
        float delaySec = 0.0f;
    };
    std::vector<std::vector<RevEdge>> revEdges(entities.size());
    for (size_t u = 0; u < entities.size(); ++u) {
        for (const BspTargetLink& link : entities[u].outputs) {
            auto it = byTargetName.find(ToLower(link.target));
            if (it == byTargetName.end()) continue;
            for (size_t v : it->second) {
                revEdges[v].push_back(RevEdge{u, std::max(0.0f, link.delaySec)});
                auto& revList = entities[v].reverseActivators;
                if (std::find(revList.begin(), revList.end(), entities[u].bspIndex) == revList.end()) {
                    revList.push_back(entities[u].bspIndex);
                }
            }
        }
    }

    auto findActivators = [&](size_t targetIdx) -> std::vector<BspActivatorLink> {
        struct QNode {
            size_t idx;
            int depth;
            int pathHops;
            float delaySec;
        };
        std::queue<QNode> q;
        std::unordered_set<size_t> visited;
        std::unordered_map<int, BspActivatorLink> bestByBsp;

        visited.insert(targetIdx);
        q.push({targetIdx, 0, 0, 0.0f});

        while (!q.empty()) {
            const QNode cur = q.front();
            q.pop();
            if (cur.depth >= 6 || cur.pathHops >= 32) continue;

            for (const RevEdge& re : revEdges[cur.idx]) {
                const size_t u = re.sourceIdx;
                const BspEntityInfo& uEnt = entities[u];
                const std::string uCls = ToLower(uEnt.classname);
                const float totalDelay = cur.delaySec + re.delaySec;
                const bool isPath = (uCls == "path_track" || uCls == "path_corner");
                const int nextDepth = isPath ? cur.depth : (cur.depth + 1);
                const int nextHops = isPath ? (cur.pathHops + 1) : cur.pathHops;

                if (IsActionableActivatorClass(uEnt, uCls)) {
                    BspActivatorLink link{};
                    link.activatorBspIndex = uEnt.bspIndex;
                    link.activatorClassname = uEnt.classname;
                    link.activatorTargetname = uEnt.targetname;
                    link.activatorPos = uEnt.centroid;
                    link.method = ClassifyActivationMethod(uEnt, uCls);
                    link.totalDelaySec = totalDelay;
                    link.waitSec = uEnt.wait;
                    link.depth = std::max(1, nextDepth);

                    auto existing = bestByBsp.find(uEnt.bspIndex);
                    if (existing == bestByBsp.end() ||
                        link.depth < existing->second.depth ||
                        (link.depth == existing->second.depth && link.totalDelaySec < existing->second.totalDelaySec)) {
                        bestByBsp[uEnt.bspIndex] = std::move(link);
                    }
                    continue; // stop at player-actionable activator
                }

                if (visited.insert(u).second) {
                    q.push({u, nextDepth, nextHops, totalDelay});
                }
            }
        }

        std::vector<BspActivatorLink> out;
        out.reserve(bestByBsp.size());
        for (auto& [k, v] : bestByBsp) {
            (void)k;
            out.push_back(std::move(v));
        }
        std::sort(out.begin(), out.end(), [](const BspActivatorLink& a, const BspActivatorLink& b) {
            if (a.depth != b.depth) return a.depth < b.depth;
            if (a.totalDelaySec != b.totalDelaySec) return a.totalDelaySec < b.totalDelaySec;
            return a.activatorBspIndex < b.activatorBspIndex;
        });
        return out;
    };

    struct HurtVolume {
        Vec3 min{};
        Vec3 max{};
        std::string targetname;
        float dmg = 0.0f;
    };
    std::vector<HurtVolume> hurtVolumes;
    for (const auto& ent : entities) {
        if (ToLower(ent.classname) == "trigger_hurt") {
            HurtVolume hv{};
            GetEntityWorldBounds(ent, hv.min, hv.max);
            hv.targetname = ToLower(ent.targetname);
            hv.dmg = GetPropFloat(ent, "dmg", 10.0f);
            hurtVolumes.push_back(std::move(hv));
        }
    }

    // Track bspIndices of causal objects for button target mapping
    std::unordered_set<int> causalTargetBspIndices;

    // 1. Doors & Toggle Walls
    for (size_t i = 0; i < entities.size(); ++i) {
        const auto& ent = entities[i];
        const std::string cls = ToLower(ent.classname);
        if (cls == "func_door" && (ent.spawnflags & (1u << 31)) != 0) {
            continue; // SF_DOOR_ACTUALLY_WATER
        }
        if (cls != "func_door" && cls != "func_door_rotating" && cls != "func_wall_toggle") {
            continue;
        }
        BspDoorInfo door{};
        door.bspIndex = ent.bspIndex;
        door.classname = ent.classname;
        door.targetname = ent.targetname;
        door.model = ent.model;
        door.centroid = ent.centroid;
        GetEntityWorldBounds(ent, door.mins, door.maxs);
        door.startOpen = (ent.spawnflags & 1) != 0;
        door.passable = (ent.spawnflags & 8) != 0;
        door.toggleable = (cls == "func_wall_toggle") || ((ent.spawnflags & 32) != 0) || (ent.wait < 0.0f);
        door.useOnly = (cls != "func_wall_toggle") && ((ent.spawnflags & 256) != 0);
        door.waitSec = ent.wait;
        door.activators = findActivators(i);
        causalTargetBspIndices.insert(door.bspIndex);
        outCausal.doors.push_back(std::move(door));
    }

    // 2. Breakables (Obstacle / DenialBridge / Boss)
    for (size_t i = 0; i < entities.size(); ++i) {
        const auto& ent = entities[i];
        const std::string cls = ToLower(ent.classname);
        if (cls != "func_breakable") continue;
        const bool triggerOnly = (ent.spawnflags & 1) != 0;
        if (ent.health <= 0.0f && !triggerOnly) continue;

        BspBreakableInfo brk{};
        brk.bspIndex = ent.bspIndex;
        brk.targetname = ent.targetname;
        brk.model = ent.model;
        brk.centroid = ent.centroid;
        GetEntityWorldBounds(ent, brk.mins, brk.maxs);
        brk.health = ent.health;
        brk.triggerOnly = triggerOnly;

        const Vec3 size = brk.maxs - brk.mins;
        const bool isBoss =
            ent.health >= 3000.0f ||
            ContainsAnyKeyword(ent.targetname, {"boss", "nemesis", "dragon", "garg", "alien", "tyrant", "titan", "balrog", "sephiroth", "trex", "dino"});

        bool hasHurtBelow = false;
        if (!isBoss && size.z <= 80.0f && std::max(size.x, size.y) >= 72.0f) {
            for (const auto& hv : hurtVolumes) {
                if (AabbOverlapXY(brk.mins, brk.maxs, hv.min, hv.max, 32.0f) &&
                    hv.min.z <= brk.mins.z + 16.0f) {
                    hasHurtBelow = true;
                    break;
                }
            }
        }
        const bool bridgeName = ContainsAnyKeyword(
            ent.targetname, {"bridge", "puente", "plank", "floor", "trap", "trampa", "glass", "catwalk", "walkway", "rope"});

        if (isBoss) {
            brk.kind = BspBreakableKind::Boss;
        } else if (hasHurtBelow || (bridgeName && size.z <= 96.0f && std::max(size.x, size.y) >= 64.0f)) {
            brk.kind = BspBreakableKind::DenialBridge;
        } else {
            brk.kind = BspBreakableKind::Obstacle;
        }

        brk.activators = findActivators(i);
        causalTargetBspIndices.insert(brk.bspIndex);
        outCausal.breakables.push_back(std::move(brk));
    }

    // 3. Vehicles & Elevators (func_tracktrain, func_train, func_plat, func_platrot)
    for (size_t i = 0; i < entities.size(); ++i) {
        const auto& ent = entities[i];
        const std::string cls = ToLower(ent.classname);
        if (cls != "func_tracktrain" && cls != "func_train" && cls != "func_plat" && cls != "func_platrot") {
            continue;
        }

        BspVehicleInfo veh{};
        veh.bspIndex = ent.bspIndex;
        veh.classname = ent.classname;
        veh.targetname = ent.targetname;
        veh.model = ent.model;
        veh.mins = ent.mins;
        veh.maxs = ent.maxs;
        veh.speed = std::max(10.0f, GetPropFloat(ent, "speed", 100.0f));
        veh.boardingOrigin = (ent.origin.lengthSq() > 1.0f) ? ent.origin : ent.centroid;

        if (cls == "func_tracktrain" || cls == "func_train") {
            std::string curTarget = ent.target;
            std::unordered_set<size_t> seenPath;
            for (int hop = 0; hop < 64 && !curTarget.empty(); ++hop) {
                auto it = byTargetName.find(ToLower(curTarget));
                if (it == byTargetName.end() || it->second.empty()) break;

                size_t wpIdx = it->second[0];
                for (size_t cand : it->second) {
                    const std::string cCls = ToLower(entities[cand].classname);
                    if (cCls == "path_track" || cCls == "path_corner") {
                        wpIdx = cand;
                        break;
                    }
                }
                if (!seenPath.insert(wpIdx).second) break;

                const BspEntityInfo& wpEnt = entities[wpIdx];
                const std::string wpCls = ToLower(wpEnt.classname);
                if (wpCls != "path_track" && wpCls != "path_corner") break;

                BspVehicleWaypoint wp{};
                wp.bspIndex = wpEnt.bspIndex;
                wp.targetname = wpEnt.targetname;
                wp.origin = wpEnt.origin;
                wp.speed = GetPropFloat(wpEnt, "speed", veh.speed);
                wp.fireTarget = wpEnt.message;
                wp.isStop = ((wpEnt.spawnflags & 8) != 0) || wpEnt.target.empty();
                veh.waypoints.push_back(std::move(wp));
                curTarget = wpEnt.target;
            }
        } else {
            // func_plat / func_platrot
            const float height = std::max(32.0f, GetPropFloat(ent, "height", std::max(64.0f, ent.maxs.z - ent.mins.z)));
            BspVehicleWaypoint wp0{};
            wp0.bspIndex = ent.bspIndex;
            wp0.targetname = ent.targetname + "_start";
            wp0.origin = veh.boardingOrigin;
            wp0.speed = veh.speed;
            wp0.isStop = true;
            BspVehicleWaypoint wp1{};
            wp1.bspIndex = ent.bspIndex;
            wp1.targetname = ent.targetname + "_top";
            wp1.origin = veh.boardingOrigin + Vec3{0.0f, 0.0f, height};
            wp1.speed = veh.speed;
            wp1.isStop = true;
            veh.waypoints.push_back(std::move(wp0));
            veh.waypoints.push_back(std::move(wp1));
        }

        if (!veh.waypoints.empty()) {
            veh.waypoints.back().isStop = true;
            veh.finalDestination = veh.waypoints.back().origin;
            float dist = veh.boardingOrigin.distTo(veh.waypoints[0].origin);
            for (size_t w = 1; w < veh.waypoints.size(); ++w) {
                dist += veh.waypoints[w - 1].origin.distTo(veh.waypoints[w].origin);
            }
            veh.totalTravelDist = dist;
        } else {
            veh.finalDestination = veh.boardingOrigin;
            veh.totalTravelDist = 0.0f;
        }

        // Compute safe deck bounds relative to vehicle origin (inset + trigger_hurt clipping)
        if (ent.hasBrushBounds) {
            const Vec3 size = ent.maxs - ent.mins;
            const float insetX = std::min(12.0f, std::max(0.0f, size.x * 0.20f));
            const float insetY = std::min(12.0f, std::max(0.0f, size.y * 0.20f));
            veh.safeDeckMins.x = ent.mins.x + insetX;
            veh.safeDeckMaxs.x = ent.maxs.x - insetX;
            veh.safeDeckMins.y = ent.mins.y + insetY;
            veh.safeDeckMaxs.y = ent.maxs.y - insetY;
            if (size.z > 80.0f) {
                // Hollow cabin (helicopter / train): walkable floor near bottom, roof clipped
                veh.safeDeckMins.z = ent.mins.z + 8.0f;
                veh.safeDeckMaxs.z = ent.maxs.z - 16.0f;
            } else {
                // Flat platform / ramp
                veh.safeDeckMins.z = ent.maxs.z - 8.0f;
                veh.safeDeckMaxs.z = ent.maxs.z + 64.0f;
            }

            Vec3 vehWorldMin = veh.boardingOrigin + ent.mins;
            Vec3 vehWorldMax = veh.boardingOrigin + ent.maxs;
            const float midLocalZ = (ent.mins.z + ent.maxs.z) * 0.5f;
            for (const auto& hv : hurtVolumes) {
                const bool overlaps = AabbOverlap3D(vehWorldMin, vehWorldMax, hv.min, hv.max, 24.0f);
                const bool sharesHeliName =
                    ContainsAnyKeyword(hv.targetname, {"heli", "rotor", "blade"}) &&
                    ContainsAnyKeyword(ent.targetname, {"heli", "rescate", "chopper"});
                if (!overlaps && !sharesHeliName) continue;

                const float hurtLocalMinZ = hv.min.z - veh.boardingOrigin.z;
                const float hurtLocalMaxZ = hv.max.z - veh.boardingOrigin.z;
                if (hurtLocalMinZ >= midLocalZ) {
                    veh.safeDeckMaxs.z = std::min(veh.safeDeckMaxs.z, hurtLocalMinZ - 8.0f);
                } else {
                    veh.safeDeckMins.z = std::max(veh.safeDeckMins.z, hurtLocalMaxZ + 8.0f);
                }
            }
            if (veh.safeDeckMaxs.z < veh.safeDeckMins.z + 8.0f) {
                veh.safeDeckMaxs.z = veh.safeDeckMins.z + 8.0f;
            }
        } else {
            veh.safeDeckMins = {-32.0f, -32.0f, 0.0f};
            veh.safeDeckMaxs = {32.0f, 32.0f, 64.0f};
        }

        veh.activators = findActivators(i);

        bool escapeHint =
            veh.totalTravelDist >= 900.0f ||
            LooksLikeEscapeKeyword(ent.targetname) ||
            ContainsAnyKeyword(ent.targetname, {"rescate", "escape", "heli", "boat", "train", "chopper"});
        if (!escapeHint) {
            for (const auto& wp : veh.waypoints) {
                if (LooksLikeEscapeKeyword(wp.fireTarget) || LooksLikeEscapeKeyword(wp.targetname)) {
                    escapeHint = true;
                    break;
                }
            }
        }
        veh.isEscapeVehicle = escapeHint;

        causalTargetBspIndices.insert(veh.bspIndex);
        outCausal.vehicles.push_back(std::move(veh));
    }

    // 4. Zombie Shortcut Teleports (trigger_teleport -> info_teleport_destination)
    for (size_t i = 0; i < entities.size(); ++i) {
        const auto& ent = entities[i];
        if (ToLower(ent.classname) != "trigger_teleport") continue;

        BspTeleportInfo tp{};
        tp.triggerBspIndex = ent.bspIndex;
        tp.targetname = ent.targetname;
        tp.destName = ent.target;
        tp.model = ent.model;
        tp.triggerOrigin = ent.centroid;
        GetEntityWorldBounds(ent, tp.triggerMins, tp.triggerMaxs);
        tp.activators = findActivators(i);
        tp.startsDisabled = ((ent.spawnflags & 2) != 0) || (!ent.targetname.empty() && !tp.activators.empty());

        if (!ent.target.empty()) {
            auto it = byTargetName.find(ToLower(ent.target));
            if (it != byTargetName.end() && !it->second.empty()) {
                size_t destIdx = it->second[0];
                for (size_t cand : it->second) {
                    if (ToLower(entities[cand].classname) == "info_teleport_destination") {
                        destIdx = cand;
                        break;
                    }
                }
                const BspEntityInfo& dest = entities[destIdx];
                tp.destOrigin = dest.origin;
                const std::string anglesStr = GetPropLower(dest, "angles");
                if (!anglesStr.empty()) {
                    tp.destAngles = ParseVec3(anglesStr);
                } else {
                    tp.destAngles.y = GetPropFloat(dest, "angle", 0.0f);
                }
                tp.hasDestination = true;
            }
        }

        causalTargetBspIndices.insert(tp.triggerBspIndex);
        outCausal.teleports.push_back(std::move(tp));
    }

    // 5. Buttons & Progression Triggers (forward causal links)
    for (size_t i = 0; i < entities.size(); ++i) {
        const auto& ent = entities[i];
        const std::string cls = ToLower(ent.classname);
        if (cls != "func_button" && cls != "func_rot_button" &&
            cls != "trigger_once" && cls != "trigger_multiple") {
            continue;
        }
        if ((cls == "trigger_once" || cls == "trigger_multiple") && ent.outputs.empty()) {
            continue;
        }

        BspButtonInfo btn{};
        btn.bspIndex = ent.bspIndex;
        btn.classname = ent.classname;
        btn.targetname = ent.targetname;
        btn.target = ent.target;
        btn.model = ent.model;
        btn.position = ent.centroid;
        GetEntityWorldBounds(ent, btn.mins, btn.maxs);
        btn.method = ClassifyActivationMethod(ent, cls);
        btn.waitSec = ent.wait;
        btn.delaySec = ent.delay;

        std::queue<std::pair<size_t, int>> fq;
        std::unordered_set<size_t> fVisited;
        fVisited.insert(i);
        fq.push({i, 0});
        while (!fq.empty()) {
            const auto [curIdx, depth] = fq.front();
            fq.pop();
            if (depth >= 5) continue;

            for (const BspTargetLink& link : entities[curIdx].outputs) {
                auto it = byTargetName.find(ToLower(link.target));
                if (it == byTargetName.end()) continue;
                for (size_t nxt : it->second) {
                    const int nxtBsp = entities[nxt].bspIndex;
                    if (causalTargetBspIndices.count(nxtBsp) > 0 &&
                        std::find(btn.targetBspIndices.begin(), btn.targetBspIndices.end(), nxtBsp) == btn.targetBspIndices.end()) {
                        btn.targetBspIndices.push_back(nxtBsp);
                    }
                    if (fVisited.insert(nxt).second) {
                        fq.push({nxt, depth + 1});
                    }
                }
            }
        }

        outCausal.buttons.push_back(std::move(btn));
    }
}

} // namespace reze::bsp::detail
