#include "bot_nav_private.h"

namespace reze::bot_nav {

#ifdef REZE_BOT_SPLIT_BUILD
namespace bot_nav_private {
#else
namespace {
#endif

void ComputeSpawnDistances(NavGraph& g, const BspMapData& bspData, const bot_world::WorldSnapshot& world) {
    const size_t nNodes = g.nodes.size();
    g.spawnDist.assign(nNodes, kInfCost);
    g.spawnReachableNodes = 0;
    g.progressionTargets.clear();
    if (nNodes == 0) return;

    struct DItem {
        float dist;
        int node;
        bool operator>(const DItem& o) const { return dist > o.dist; }
    };
    std::priority_queue<DItem, std::vector<DItem>, std::greater<DItem>> pq;

    for (size_t i = 0; i < nNodes; ++i) {
        if (g.nodes[i].isSpawn) {
            g.spawnDist[i] = 0.0f;
            pq.push({0.0f, static_cast<int>(i)});
        }
    }
    if (pq.empty()) {
        g.spawnDist[0] = 0.0f;
        pq.push({0.0f, 0});
    }

    while (!pq.empty()) {
        const auto cur = pq.top();
        pq.pop();
        if (cur.dist > g.spawnDist[static_cast<size_t>(cur.node)]) continue;

        for (int eid : g.adj[static_cast<size_t>(cur.node)]) {
            const NavEdge& e = g.edges[static_cast<size_t>(eid)];
            float w = e.baseCost;
            if (e.kind == NavEdgeKind::Door || e.kind == NavEdgeKind::Breakable) w += 180.0f;
            else if (e.kind == NavEdgeKind::Vehicle || e.kind == NavEdgeKind::Teleport) w += 300.0f;
            const float nd = cur.dist + w;
            if (nd < g.spawnDist[static_cast<size_t>(e.to)]) {
                g.spawnDist[static_cast<size_t>(e.to)] = nd;
                pq.push({nd, e.to});
            }
        }
    }

    g.reachMin = {};
    g.reachMax = {};
    bool hasReach = false;
    for (size_t i = 0; i < nNodes; ++i) {
        if (g.spawnDist[i] < kInfCost * 0.5f) {
            ++g.spawnReachableNodes;
            const Vec3& p = g.nodes[i].pos;
            if (!hasReach) {
                g.reachMin = p;
                g.reachMax = p;
                hasReach = true;
            } else {
                g.reachMin.x = std::min(g.reachMin.x, p.x);
                g.reachMin.y = std::min(g.reachMin.y, p.y);
                g.reachMin.z = std::min(g.reachMin.z, p.z);
                g.reachMax.x = std::max(g.reachMax.x, p.x);
                g.reachMax.y = std::max(g.reachMax.y, p.y);
                g.reachMax.z = std::max(g.reachMax.z, p.z);
            }
        }
    }

    const bool hasLiveGrid = !g.nodes.empty() && g.gridNodes > 0;
    auto nearestWalkDist = [&](const Vec3& pos) -> float {
        float best = kInfCost;
        for (size_t i = 0; i < nNodes; ++i) {
            if (g.spawnDist[i] >= kInfCost * 0.5f) continue;
            const Vec3& np = g.nodes[i].pos;
            const float d2D = std::hypot(pos.x - np.x, pos.y - np.y);
            if (d2D > 240.0f || std::fabs(pos.z - np.z) > 96.0f) continue;
            if (hasLiveGrid) {
                const auto tr = engine::TraceLine(np + Vec3{0.0f, 0.0f, 20.0f}, pos + Vec3{0.0f, 0.0f, 12.0f}, 0, true);
                if (tr.fraction < 0.85f && tr.hitEnt == 0) continue;
            }
            best = std::min(best, g.spawnDist[i] + pos.distTo(np));
        }
        if (best >= kInfCost * 0.5f) {
            for (size_t i = 0; i < nNodes; ++i) {
                if (g.spawnDist[i] >= kInfCost * 0.5f) continue;
                const Vec3& np = g.nodes[i].pos;
                const float d2D = std::hypot(pos.x - np.x, pos.y - np.y);
                if (d2D > 360.0f || std::fabs(pos.z - np.z) > 112.0f) continue;
                if (hasLiveGrid) {
                    const auto tr = engine::TraceLine(np + Vec3{0.0f, 0.0f, 20.0f}, pos + Vec3{0.0f, 0.0f, 12.0f}, 0, true);
                    if (tr.fraction < 0.85f && tr.hitEnt == 0) continue;
                }
                best = std::min(best, g.spawnDist[i] + pos.distTo(np));
            }
        }
        return best;
    };

    std::vector<NavProgressionTarget> raw;
    for (const auto& btn : world.buttons) {
        const float wd = nearestWalkDist(btn.position);
        if (wd >= kInfCost * 0.5f) continue;
        raw.push_back(NavProgressionTarget{
            "button", btn.bspIndex, btn.entId, btn.position, wd, false,
            btn.targetname.empty() ? btn.target : btn.targetname
        });
    }
    for (const auto& brk : world.breakables) {
        if (brk.kind != BspBreakableKind::Obstacle) continue;
        const float wd = nearestWalkDist(brk.center);
        if (wd >= kInfCost * 0.5f) continue;
        raw.push_back(NavProgressionTarget{
            "breakable", brk.bspIndex, brk.entId, brk.center, wd, false,
            brk.targetname.empty() ? "breakable" : brk.targetname
        });
    }
    for (const auto& veh : world.vehicles) {
        const float wd = nearestWalkDist(veh.boardPoint);
        if (wd >= kInfCost * 0.5f) continue;
        raw.push_back(NavProgressionTarget{
            "vehicle", veh.bspIndex, veh.entId, veh.boardPoint, wd, veh.isEscapeVehicle,
            veh.targetname.empty() ? veh.classname : veh.targetname
        });
    }
    for (const auto& obj : bspData.objectives) {
        const float wd = nearestWalkDist(obj.position);
        if (wd >= kInfCost * 0.5f) continue;
        raw.push_back(NavProgressionTarget{
            "objective", obj.bspIndex, 0, obj.position, wd, obj.isEscape, obj.label
        });
    }

    auto kindPriority = [](const std::string& k) -> int {
        if (k == "vehicle") return 3;
        if (k == "button") return 2;
        if (k == "breakable") return 1;
        return 0;
    };

    std::sort(raw.begin(), raw.end(), [&](const NavProgressionTarget& a, const NavProgressionTarget& b) {
        if (std::fabs(a.walkDistFromSpawn - b.walkDistFromSpawn) > 1.0f) {
            return a.walkDistFromSpawn < b.walkDistFromSpawn;
        }
        return kindPriority(a.kind) > kindPriority(b.kind);
    });

    for (const auto& t : raw) {
        bool duplicate = false;
        for (const auto& existing : g.progressionTargets) {
            const bool sameEntity =
                existing.kind == t.kind &&
                existing.bspIndex == t.bspIndex;
            if (sameEntity && existing.position.distTo(t.position) <= 140.0f) {
                duplicate = true;
                break;
            }
        }
        if (!duplicate) {
            g.progressionTargets.push_back(t);
        }
    }

    std::sort(g.progressionTargets.begin(), g.progressionTargets.end(),
              [](const NavProgressionTarget& a, const NavProgressionTarget& b) {
                  if (a.isEscape != b.isEscape) return !a.isEscape;
                  return a.walkDistFromSpawn < b.walkDistFromSpawn;
              });
}

NavGraph BuildGraphInternal(const BspMapData& bspData,
                            const bot_world::WorldSnapshot& world,
                            bool useEngineTraces) {
    NavGraph g{};
    g.mapName = bspData.mapName;
    g.built = bspData.valid;
    if (!bspData.valid) return g;

    for (size_t i = 0; i < world.doors.size(); ++i) {
        g.doorByBsp[world.doors[i].bspIndex] = i;
    }
    for (size_t i = 0; i < world.breakables.size(); ++i) {
        g.breakableByBsp[world.breakables[i].bspIndex] = i;
    }
    for (size_t i = 0; i < world.vehicles.size(); ++i) {
        g.vehicleByBsp[world.vehicles[i].bspIndex] = i;
    }
    for (size_t i = 0; i < world.teleports.size(); ++i) {
        g.teleportByBsp[world.teleports[i].triggerBspIndex] = i;
    }
    for (size_t i = 0; i < world.buttons.size(); ++i) {
        g.buttonByBsp[world.buttons[i].bspIndex] = i;
    }

    if (!useEngineTraces) {
        for (const auto& ent : bspData.entities) {
            if (ToLower(ent.classname) == "func_wall" && ent.hasBrushBounds) {
                g.syntheticWalls.push_back(WallAabb{ent.origin + ent.mins, ent.origin + ent.maxs});
            }
        }
    }

    for (const auto& ent : bspData.entities) {
        const std::string cls = ToLower(ent.classname);
        if (cls == "trigger_hurt" && ent.hasBrushBounds && (ent.spawnflags & 2) == 0) {
            float dmg = 10.0f;
            auto it = ent.props.find("dmg");
            if (it != ent.props.end()) dmg = std::strtof(it->second.c_str(), nullptr);
            if (dmg >= 20.0f) {
                g.lethalHurts.push_back(WallAabb{ent.origin + ent.mins, ent.origin + ent.maxs});
            }
        } else if (cls == "func_ladder" && ent.hasBrushBounds) {
            g.ladders.push_back(WallAabb{ent.origin + ent.mins, ent.origin + ent.maxs});
        } else if ((cls == "func_water" ||
                    (cls == "func_door" && (static_cast<uint32_t>(ent.spawnflags) & (1u << 31)) != 0)) &&
                   ent.hasBrushBounds) {
            g.waterBoxes.push_back(WallAabb{ent.origin + ent.mins, ent.origin + ent.maxs});
        }
    }

    // 1. Spawn anchors
    for (const auto& ent : bspData.entities) {
        const std::string cls = ToLower(ent.classname);
        if (cls == "info_player_start" || cls == "info_player_deathmatch") {
            AddNode(g, ent.origin + Vec3{0.0f, 0.0f, 18.0f}, 0, false, -1, 96.0f, false, true);
        } else if (cls == "info_target" || cls == "info_node" || cls == "path_corner") {
            AddNode(g, ent.origin + Vec3{0.0f, 0.0f, 18.0f}, 0, false, -1, 48.0f);
        }
    }

    // 2. Objective anchors
    for (const auto& obj : bspData.objectives) {
        AddNode(g, obj.position + Vec3{0.0f, 0.0f, 18.0f}, obj.order, false, obj.bspIndex, 64.0f);
    }

    // 3. Button / trigger anchors
    for (const auto& btn : world.buttons) {
        AddNode(g, btn.position, 0, false, btn.bspIndex, 48.0f);
    }

    // 4. Door portals (two sides across thin axis)
    const float portalZOff = useEngineTraces ? 38.0f : 24.0f;
    for (const auto& d : world.doors) {
        const Vec3 size = d.absMax - d.absMin;
        Vec3 normal{1.0f, 0.0f, 0.0f};
        float halfThin = std::max(8.0f, size.x * 0.5f);
        if (size.y < size.x) {
            normal = {0.0f, 1.0f, 0.0f};
            halfThin = std::max(8.0f, size.y * 0.5f);
        }
        const float offset = halfThin + 48.0f;
        const Vec3 sideA{d.center.x - normal.x * offset, d.center.y - normal.y * offset, d.absMin.z + portalZOff};
        const Vec3 sideB{d.center.x + normal.x * offset, d.center.y + normal.y * offset, d.absMin.z + portalZOff};
        const int nA = AddNode(g, sideA, 0, true, d.bspIndex, 0.0f);
        const int nB = AddNode(g, sideB, 0, true, d.bspIndex, 0.0f);
        const float cost = std::max(40.0f, sideA.distTo(sideB));
        AddEdge(g, nA, nB, NavEdgeKind::Door, cost, d.bspIndex, d.entId);
        AddEdge(g, nB, nA, NavEdgeKind::Door, cost, d.bspIndex, d.entId);
    }

    // 5. Breakable portals (Obstacle across thin axis; DenialBridge along long axis)
    for (const auto& b : world.breakables) {
        if (b.kind == BspBreakableKind::Boss) continue;
        const Vec3 size = b.absMax - b.absMin;
        Vec3 normal{1.0f, 0.0f, 0.0f};
        float halfSpan = 0.0f;
        float portalZ = b.absMin.z + portalZOff;

        if (b.kind == BspBreakableKind::DenialBridge) {
            if (size.x >= size.y) {
                normal = {1.0f, 0.0f, 0.0f};
                halfSpan = std::max(16.0f, size.x * 0.5f);
            } else {
                normal = {0.0f, 1.0f, 0.0f};
                halfSpan = std::max(16.0f, size.y * 0.5f);
            }
            portalZ = b.absMax.z + portalZOff;
        } else {
            if (size.x <= size.y) {
                normal = {1.0f, 0.0f, 0.0f};
                halfSpan = std::max(8.0f, size.x * 0.5f);
            } else {
                normal = {0.0f, 1.0f, 0.0f};
                halfSpan = std::max(8.0f, size.y * 0.5f);
            }
        }
        const float offset = halfSpan + 48.0f;
        const Vec3 sideA{b.center.x - normal.x * offset, b.center.y - normal.y * offset, portalZ};
        const Vec3 sideB{b.center.x + normal.x * offset, b.center.y + normal.y * offset, portalZ};
        const int nA = AddNode(g, sideA, 0, true, b.bspIndex, 0.0f);
        const int nB = AddNode(g, sideB, 0, true, b.bspIndex, 0.0f);
        const float cost = std::max(40.0f, sideA.distTo(sideB));
        AddEdge(g, nA, nB, NavEdgeKind::Breakable, cost, b.bspIndex, b.entId);
        AddEdge(g, nB, nA, NavEdgeKind::Breakable, cost, b.bspIndex, b.entId);
    }

    // 6. Vehicle boarding -> destination edges
    for (const auto& v : world.vehicles) {
        const int nBoard = AddNode(g, v.boardPoint, 0, true, v.bspIndex, 0.0f);
        const int nDest = AddNode(g, v.finalDestination + Vec3{0.0f, 0.0f, portalZOff}, 0, true, v.bspIndex, 0.0f);
        AddEdge(g, nBoard, nDest, NavEdgeKind::Vehicle, std::max(100.0f, v.totalTravelDist * 0.25f), v.bspIndex, v.entId);
    }

    // 7. Teleport shortcut portals
    for (const auto& tp : world.teleports) {
        if (!tp.hasDestination) continue;
        const int nTrig = AddNode(g, tp.triggerOrigin, 0, true, tp.triggerBspIndex, 0.0f);
        const int nDest = AddNode(g, tp.destOrigin + Vec3{0.0f, 0.0f, 18.0f}, 0, true, tp.triggerBspIndex, 0.0f);
        AddEdge(g, nTrig, nDest, NavEdgeKind::Teleport, 40.0f, tp.triggerBspIndex, tp.entId);
    }

    // 8. Ladder portals
    for (const auto& ent : bspData.entities) {
        if (ToLower(ent.classname) != "func_ladder" || !ent.hasBrushBounds) continue;
        const Vec3 wMin = ent.origin + ent.mins;
        const Vec3 wMax = ent.origin + ent.maxs;
        const Vec3 size = wMax - wMin;
        const float centerX = (wMin.x + wMax.x) * 0.5f;
        const float centerY = (wMin.y + wMax.y) * 0.5f;
        float faceX = centerX;
        float faceY = centerY;
        Vec3 bot{faceX, faceY, wMin.z + portalZOff};
        Vec3 top{faceX, faceY, wMax.z + (useEngineTraces ? 40.0f : 24.0f)};
        if (useEngineTraces) {
            Vec3 normal{1.0f, 0.0f, 0.0f};
            float halfThin = std::max(4.0f, size.x * 0.5f);
            if (size.y < size.x) {
                normal = {0.0f, 1.0f, 0.0f};
                halfThin = std::max(4.0f, size.y * 0.5f);
            }
            const float faceOff = halfThin + 20.0f;
            const float midZ = (wMin.z + wMax.z) * 0.5f;
            const Vec3 posA{centerX + normal.x * faceOff, centerY + normal.y * faceOff, midZ};
            const Vec3 posB{centerX - normal.x * faceOff, centerY - normal.y * faceOff, midZ};
            const auto trA = engine::TraceHull(posA, posA, 1, 0, true);
            const auto trB = engine::TraceHull(posB, posB, 1, 0, true);
            const bool okA = !trA.startSolid && !trA.allSolid;
            const bool okB = !trB.startSolid && !trB.allSolid;
            float chosenSign = 1.0f;
            if (okB && !okA) {
                faceX = posB.x;
                faceY = posB.y;
                chosenSign = -1.0f;
            } else if (okA) {
                faceX = posA.x;
                faceY = posA.y;
                chosenSign = 1.0f;
            }
            bot = {faceX, faceY, wMin.z + portalZOff};
            top = {faceX, faceY, wMax.z + 40.0f};

            const float ledgeOff = halfThin + 24.0f;
            const Vec3 otherSide{
                centerX - normal.x * chosenSign * ledgeOff,
                centerY - normal.y * chosenSign * ledgeOff,
                wMax.z + 44.0f
            };
            const auto ledgeDrop = engine::TraceHull(otherSide, otherSide - Vec3{0.0f, 0.0f, 64.0f}, 1, 0, true);
            if (!ledgeDrop.startSolid && !ledgeDrop.allSolid &&
                ledgeDrop.fraction < 1.0f && ledgeDrop.planeNormal.z >= 0.65f) {
                top = ledgeDrop.endPos;
            }
        }
        const int nBot = AddNode(g, bot, 0, true, ent.bspIndex, 0.0f);
        const int nTop = AddNode(g, top, 0, true, ent.bspIndex, 0.0f);
        const float cost = std::max(40.0f, bot.distTo(top));
        AddEdge(g, nBot, nTop, NavEdgeKind::Ladder, cost, ent.bspIndex, 0);
        AddEdge(g, nTop, nBot, NavEdgeKind::Ladder, cost, ent.bspIndex, 0);
    }

    // 9. Connect semantic anchors via k-nearest neighbors (synthetic / offline graphs only;
    // live maps connect strictly through FloodFillWalkableGrid + explicit BSP portals)
    const int anchorCount = static_cast<int>(g.nodes.size());
    if (!useEngineTraces) {
        constexpr int kMaxWalkNeighbors = 8;
        constexpr float maxConnectDist = 900.0f;

        for (int u = 0; u < anchorCount; ++u) {
            struct Cand {
                int v;
                float dist;
            };
            std::vector<Cand> cands;
            cands.reserve(32);

            const Vec3& pU = g.nodes[static_cast<size_t>(u)].pos;
            for (int v = 0; v < anchorCount; ++v) {
                if (u == v) continue;
                if (HasPortalEdgeBetween(g, u, v)) continue;

                const Vec3& pV = g.nodes[static_cast<size_t>(v)].pos;
                const float dz = pV.z - pU.z;
                if (dz > 160.0f) continue;

                const float dist = pU.distTo(pV);
                if (dist <= maxConnectDist) {
                    cands.push_back(Cand{v, dist});
                }
            }
            std::sort(cands.begin(), cands.end(), [](const Cand& a, const Cand& b) {
                return a.dist < b.dist;
            });

            int added = 0;
            for (const auto& c : cands) {
                if (added >= kMaxWalkNeighbors && c.dist > 220.0f) break;
                bool blockedWall = false;
                NavEdgeKind edgeKind = NavEdgeKind::Walk;
                int linkedBsp = -1;
                int linkedEnt = 0;
                ClassifySegment(g, world, pU, g.nodes[static_cast<size_t>(c.v)].pos, false,
                                blockedWall, edgeKind, linkedBsp, linkedEnt);
                if (blockedWall) continue;
                const float dz = g.nodes[static_cast<size_t>(c.v)].pos.z - pU.z;
                if (edgeKind == NavEdgeKind::Walk && dz > 24) {
                    edgeKind = dz > 44 ? NavEdgeKind::DoubleJump : NavEdgeKind::Jump;
                }

                AddEdge(g, u, c.v, edgeKind, c.dist, linkedBsp, linkedEnt);
                ++added;
                if (static_cast<int>(g.edges.size()) >= kMaxEdges) break;
            }
            if (static_cast<int>(g.edges.size()) >= kMaxEdges) break;
        }
    }

    // 10. Live 3D walkable flood-fill nav-mesh & spawn-distance progression ranking
    if (useEngineTraces) {
        FloodFillWalkableGrid(g, world, anchorCount);
        ComputeSpawnDistances(g, bspData, world);
    }

    g.baseNodes = g.nodes.size();
    g.baseEdges = g.edges.size();
    return g;
}

#ifdef REZE_BOT_SPLIT_BUILD
} // namespace bot_nav_private
#else
} // namespace
#endif

} // namespace reze::bot_nav
