#include "bot_nav_private.h"

namespace reze::bot_nav {

#ifdef REZE_BOT_SPLIT_BUILD
namespace bot_nav_private {
#else
namespace {
#endif

void FloodFillWalkableGrid(NavGraph& g,
                           const bot_world::WorldSnapshot& world,
                           int anchorCount) {
    int traceOps = 0;
    std::unordered_map<int64_t, std::vector<int>> gridBuckets;
    std::queue<int> bfs;

    auto findNearbyGridNode = [&](int gx, int gy, float z) -> int {
        const int gz = QuantizeCoord(z, kZBucket);
        for (int dzb = -1; dzb <= 1; ++dzb) {
            auto it = gridBuckets.find(MakeGridKey(gx, gy, gz + dzb));
            if (it == gridBuckets.end()) continue;
            for (int nid : it->second) {
                if (std::fabs(g.nodes[static_cast<size_t>(nid)].pos.z - z) <= 44.0f) {
                    return nid;
                }
            }
        }
        return -1;
    };
    auto findVerticalGridNode = [&](int gx, int gy, float z) -> int {
        const int gz = QuantizeCoord(z, kZBucket);
        for (int dzb = -1; dzb <= 1; ++dzb) {
            auto it = gridBuckets.find(MakeGridKey(gx, gy, gz + dzb));
            if (it == gridBuckets.end()) continue;
            for (int nid : it->second) {
                if (std::fabs(g.nodes[static_cast<size_t>(nid)].pos.z - z) <= 8.0f) return nid;
            }
        }
        return -1;
    };

    auto trySeedGridNode = [&](const Vec3& rawPos) -> int {
        if (g.gridNodes >= kMaxFloodNodes || static_cast<int>(g.nodes.size()) >= kMaxNodes) {
            return -1;
        }
        const int gx = QuantizeCoord(rawPos.x, kGridStep);
        const int gy = QuantizeCoord(rawPos.y, kGridStep);
        const Vec3 snappedXY{static_cast<float>(gx) * kGridStep, static_cast<float>(gy) * kGridStep, rawPos.z};
        Vec3 floorPos{};
        bool ok = SnapToWalkableFloor(snappedXY, g.lethalHurts, floorPos, traceOps) &&
                  (std::fabs(floorPos.z - rawPos.z) <= 64.0f);
        if (!ok) {
            ok = SnapToWalkableFloor(rawPos, g.lethalHurts, floorPos, traceOps);
        }
        if (!ok) {
            return -1;
        }
        const int existing = findNearbyGridNode(gx, gy, floorPos.z);
        if (existing >= 0) return existing;

        const int gz = QuantizeCoord(floorPos.z, kZBucket);
        const int nid = AddNode(g, floorPos, 0, false, -1, 0.0f, true, false, gx, gy, gz);
        if (nid >= 0) {
            gridBuckets[MakeGridKey(gx, gy, gz)].push_back(nid);
            bfs.push(nid);
        }
        return nid;
    };

    static constexpr int kDirs[4][2] = {{1, 0}, {-1, 0}, {0, 1}, {0, -1}};
    std::vector<int> gridNodeIds;
    gridNodeIds.reserve(kMaxFloodNodes);
    int verticalSwimNodes = 0;

    auto runBfs = [&](int nodeBudget, int traceBudget) {
        while (!bfs.empty() && g.gridNodes < nodeBudget && traceOps < traceBudget) {
            const int u = bfs.front();
            bfs.pop();
            gridNodeIds.push_back(u);

            const NavNode uNode = g.nodes[static_cast<size_t>(u)];
            bool uInWater = IsWaterPoint(g, uNode.pos);
            float uWaterMaxZ = uNode.pos.z;
            for (const auto& wb : g.waterBoxes) {
                if (PointInsideAabb(uNode.pos, wb.min, wb.max, 32.0f)) {
                    if (!uInWater || wb.max.z > uWaterMaxZ) {
                        uWaterMaxZ = wb.max.z;
                    }
                    uInWater = true;
                }
            }

            std::array<bool, 4> cardOk{false, false, false, false};
            for (int dIdx = 0; dIdx < 4; ++dIdx) {
                if (traceOps >= traceBudget || static_cast<int>(g.edges.size()) >= kMaxEdges) break;

                const auto& dir = kDirs[dIdx];
                const int ngx = uNode.gx + dir[0];
                const int ngy = uNode.gy + dir[1];
                const float nx = static_cast<float>(ngx) * kGridStep;
                const float ny = static_cast<float>(ngy) * kGridStep;

                int usedHull = 1;
                bool needJump = false;
                bool needCrouch = false;
                bool isRampClimb = false;
                bool landNarrow = false;
                Vec3 endTop{};
                bool cleared = false;

                // Probe 1a: flat walk (z + 6)
                ++traceOps;
                auto tr = engine::TraceHull(uNode.pos + Vec3{0.0f, 0.0f, 6.0f}, Vec3{nx, ny, uNode.pos.z + 6.0f}, 1, 0, true);
                if (!tr.startSolid && !tr.allSolid && tr.fraction >= 0.96f) {
                    endTop = tr.endPos;
                    cleared = true;
                }

                // Probe 1b: GoldSrc step-up (z + 20)
                if (!cleared && traceOps < traceBudget) {
                    ++traceOps;
                    tr = engine::TraceHull(uNode.pos + Vec3{0.0f, 0.0f, 20.0f}, Vec3{nx, ny, uNode.pos.z + 20.0f}, 1, 0, true);
                    if (!tr.startSolid && !tr.allSolid && tr.fraction >= 0.96f) {
                        endTop = tr.endPos;
                        cleared = true;
                    }
                }

                // Probe 1c: 2-substep walkable ramp / stepped-ledge / water-exit probe (64u + 64u)
                if (!cleared && traceOps + 4 <= traceBudget) {
                    const float startZ = uInWater ? std::max(uNode.pos.z, uWaterMaxZ) : uNode.pos.z;
                    const float midX = (uNode.pos.x + nx) * 0.5f;
                    const float midY = (uNode.pos.y + ny) * 0.5f;
                    ++traceOps;
                    const auto up1 = engine::TraceHull(
                        Vec3{uNode.pos.x, uNode.pos.y, startZ},
                        Vec3{uNode.pos.x, uNode.pos.y, startZ + 56.0f}, 1, 0, true);
                    if (!up1.startSolid && !up1.allSolid && up1.fraction >= 0.90f) {
                        ++traceOps;
                        const auto tr1 = engine::TraceHull(
                            Vec3{uNode.pos.x, uNode.pos.y, startZ + 56.0f},
                            Vec3{midX, midY, startZ + 56.0f}, 1, 0, true);
                        if (!tr1.startSolid && !tr1.allSolid && tr1.fraction >= 0.96f) {
                            ++traceOps;
                            const auto midDrop = engine::TraceHull(
                                tr1.endPos, Vec3{midX, midY, tr1.endPos.z - 120.0f}, 1, 0, true);
                            if (!midDrop.startSolid && !midDrop.allSolid && midDrop.fraction < 1.0f &&
                                midDrop.planeNormal.z >= 0.65f &&
                                (midDrop.endPos.z - startZ) <= 56.0f) {
                                ++traceOps;
                                const auto tr2 = engine::TraceHull(
                                    midDrop.endPos + Vec3{0.0f, 0.0f, 56.0f},
                                    Vec3{nx, ny, midDrop.endPos.z + 56.0f}, 1, 0, true);
                                if (!tr2.startSolid && !tr2.allSolid && tr2.fraction >= 0.96f) {
                                    endTop = tr2.endPos;
                                    isRampClimb = true;
                                    if ((midDrop.endPos.z - startZ) > 22.0f) {
                                        needJump = true;
                                    }
                                    cleared = true;
                                }
                            }
                        }
                    }
                }

                // Probe 2: unified CS 1.6 crouch-jump (head_hull = 3 at +52u above base)
                if (!cleared && traceOps + 2 <= traceBudget) {
                    const float jumpBaseZ = uInWater ? std::max(uNode.pos.z, uWaterMaxZ) : uNode.pos.z;
                    const Vec3 jumpStart{uNode.pos.x, uNode.pos.y, jumpBaseZ};
                    ++traceOps;
                    const auto headTr = engine::TraceHull(
                        jumpStart, Vec3{uNode.pos.x, uNode.pos.y, jumpBaseZ + 52.0f}, 3, 0, true);
                    if (!headTr.startSolid && !headTr.allSolid && headTr.fraction >= 0.95f) {
                        ++traceOps;
                        tr = engine::TraceHull(
                            Vec3{uNode.pos.x, uNode.pos.y, jumpBaseZ + 52.0f},
                            Vec3{nx, ny, jumpBaseZ + 52.0f}, 3, 0, true);
                        if (!tr.startSolid && !tr.allSolid && tr.fraction >= 0.96f) {
                            endTop = tr.endPos;
                            usedHull = 3;
                            needJump = true;
                            cleared = true;
                        }
                    }
                }

                // Probe 3: crouch vent (head_hull = 3)
                if (!cleared && traceOps < traceBudget) {
                    ++traceOps;
                    tr = engine::TraceHull(uNode.pos + Vec3{0.0f, 0.0f, -14.0f}, Vec3{nx, ny, uNode.pos.z - 14.0f}, 3, 0, true);
                    if (!tr.startSolid && !tr.allSolid && tr.fraction >= 0.96f) {
                        endTop = tr.endPos;
                        usedHull = 3;
                        needCrouch = true;
                        cleared = true;
                    }
                }

                if (!cleared || traceOps >= traceBudget) continue;

                // Drop down to floor (deep trace to catch cliff jumps into water pools)
                ++traceOps;
                const auto dropTr = engine::TraceHull(endTop, Vec3{endTop.x, endTop.y, endTop.z - 900.0f}, usedHull, 0, true);
                bool landValid = (!dropTr.startSolid && !dropTr.allSolid && dropTr.fraction < 1.0f &&
                                  dropTr.planeNormal.z >= 0.65f);
                Vec3 landPos = dropTr.endPos;
                if (usedHull == 3) {
                    landPos.z += 18.0f;
                }
                if (landValid && InsideAnyAabb(landPos, g.lethalHurts, 4.0f)) {
                    landValid = false;
                }
                float dz = landValid ? (landPos.z - uNode.pos.z) : -1000.0f;

                // Bounded adaptive floor probes recover narrow paths that a 128u center misses.
                if ((!landValid || dz < -80.0f || uInWater) &&
                    !isRampClimb && traceOps + 2 <= traceBudget) {
                    struct CandXY { float x; float y; };
                    std::array<CandXY, 16> cands{};
                    int nCands = 0;
                    const float gridBaseX = static_cast<float>(uNode.gx) * kGridStep;
                    const float gridBaseY = static_cast<float>(uNode.gy) * kGridStep;
                    if (std::fabs(uNode.pos.x - gridBaseX) > 8.0f || std::fabs(uNode.pos.y - gridBaseY) > 8.0f) {
                        cands[nCands++] = {
                            uNode.pos.x + static_cast<float>(dir[0]) * kGridStep,
                            uNode.pos.y + static_cast<float>(dir[1]) * kGridStep
                        };
                    }
                    for (float offset : {16.0f, 32.0f, 48.0f, 64.0f, 80.0f, 96.0f}) {
                        cands[nCands++] = {nx - static_cast<float>(dir[1]) * offset,
                                           ny + static_cast<float>(dir[0]) * offset};
                        cands[nCands++] = {nx + static_cast<float>(dir[1]) * offset,
                                           ny - static_cast<float>(dir[0]) * offset};
                    }
                    for (float retreat : {32.0f, 64.0f, 96.0f}) {
                        cands[nCands++] = {
                            nx - static_cast<float>(dir[0]) * retreat,
                            ny - static_cast<float>(dir[1]) * retreat
                        };
                    }

                    for (int ci = 0; ci < nCands; ++ci) {
                        if (traceOps + 2 > traceBudget) break;
                        const float cx = cands[ci].x;
                        const float cy = cands[ci].y;
                        ++traceOps;
                        const auto candDrop = engine::TraceHull(
                            Vec3{cx, cy, uNode.pos.z + 32.0f},
                            Vec3{cx, cy, uNode.pos.z - 80.0f}, 3, 0, true);
                        if (candDrop.startSolid || candDrop.allSolid || candDrop.fraction >= 1.0f ||
                            candDrop.planeNormal.z < 0.65f) {
                            continue;
                        }
                        const Vec3 candPos = candDrop.endPos + Vec3{0.0f, 0.0f, 18.0f};
                        const float candDz = candPos.z - uNode.pos.z;
                        if (std::fabs(candDz) > 52.0f || InsideAnyAabb(candPos, g.lethalHurts, 4.0f)) {
                            continue;
                        }
                        ++traceOps;
                        auto pathTr = engine::TraceHull(
                            uNode.pos + Vec3{0.0f, 0.0f, 12.0f},
                            candPos + Vec3{0.0f, 0.0f, 12.0f}, 1, 0, true);
                        bool pathClear = !pathTr.startSolid && !pathTr.allSolid &&
                            pathTr.fraction >= 0.94f;
                        if (!pathClear && candDz > 22.0f && traceOps < traceBudget) {
                            ++traceOps;
                            pathTr = engine::TraceHull(
                                uNode.pos + Vec3{0.0f, 0.0f, 52.0f},
                                candPos + Vec3{0.0f, 0.0f, 6.0f}, 3, 0, true);
                            pathClear = !pathTr.startSolid && !pathTr.allSolid &&
                                pathTr.fraction >= 0.90f;
                        }
                        if (pathClear) {
                            landPos = candPos;
                            landValid = true;
                            dz = candDz;
                            needJump = (candDz > 22.0f);
                            needCrouch = false;
                            landNarrow = true;
                            break;
                        }
                    }
                }

                // Probe 4: 2-cell Jump-Across-Gap when cell 1 falls into void/pit/hurt/steep face
                if ((!landValid || dz < -80.0f) && traceOps + 3 <= traceBudget) {
                    const int ngx2 = uNode.gx + dir[0] * 2;
                    const int ngy2 = uNode.gy + dir[1] * 2;
                    const float nx2 = static_cast<float>(ngx2) * kGridStep;
                    const float ny2 = static_cast<float>(ngy2) * kGridStep;
                    ++traceOps;
                    const auto gapHead = engine::TraceHull(
                        uNode.pos, uNode.pos + Vec3{0.0f, 0.0f, 48.0f}, 3, 0, true);
                    if (!gapHead.startSolid && !gapHead.allSolid && gapHead.fraction >= 0.95f) {
                        ++traceOps;
                        const auto gapTr = engine::TraceHull(
                            uNode.pos + Vec3{0.0f, 0.0f, 48.0f},
                            Vec3{nx2, ny2, uNode.pos.z + 48.0f}, 3, 0, true);
                        if (!gapTr.startSolid && !gapTr.allSolid && gapTr.fraction >= 0.96f) {
                            ++traceOps;
                            const auto farDrop = engine::TraceHull(
                                gapTr.endPos, Vec3{nx2, ny2, gapTr.endPos.z - 160.0f}, 3, 0, true);
                            if (!farDrop.startSolid && !farDrop.allSolid && farDrop.fraction < 1.0f &&
                                farDrop.planeNormal.z >= 0.65f) {
                                Vec3 farPos = farDrop.endPos + Vec3{0.0f, 0.0f, 18.0f};
                                const float farDz = farPos.z - uNode.pos.z;
                                if (!InsideAnyAabb(farPos, g.lethalHurts, 4.0f) &&
                                    farDz >= -64.0f && farDz <= 48.0f) {
                                    int v2 = findNearbyGridNode(ngx2, ngy2, farPos.z);
                                    if (v2 < 0 && g.gridNodes < nodeBudget &&
                                        static_cast<int>(g.nodes.size()) < kMaxNodes) {
                                        const int ngz2 = QuantizeCoord(farPos.z, kZBucket);
                                        v2 = AddNode(g, farPos, 0, false, -1, 0.0f, true, false, ngx2, ngy2, ngz2);
                                        if (v2 >= 0) {
                                            gridBuckets[MakeGridKey(ngx2, ngy2, ngz2)].push_back(v2);
                                            bfs.push(v2);
                                        }
                                    }
                                    if (v2 >= 0) {
                                        const float gapCost = uNode.pos.distTo(g.nodes[static_cast<size_t>(v2)].pos) + 80.0f;
                                        AddEdge(g, u, v2, NavEdgeKind::Jump, gapCost, -1, 0, true);
                                        if (-farDz <= 48.0f) {
                                            AddEdge(g, v2, u, NavEdgeKind::Jump, gapCost, -1, 0, true);
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                if (!landValid) continue;

                const bool vInWater = IsWaterPoint(g, landPos);
                const float maxClimb = isRampClimb ? 116.0f :
                    (uInWater ? 84.0f : (needCrouch ? 24.0f : (needJump ? 68.0f : 42.0f)));
                const float minDrop = vInWater ? -850.0f : -64.0f;
                if (dz > maxClimb || dz < minDrop) continue;

                int v = findNearbyGridNode(ngx, ngy, landPos.z);
                if (v < 0) {
                    if (g.gridNodes >= nodeBudget || static_cast<int>(g.nodes.size()) >= kMaxNodes) {
                        continue;
                    }
                    const int ngz = QuantizeCoord(landPos.z, kZBucket);
                    v = AddNode(g, landPos, 0, false, -1, 0.0f, true, false, ngx, ngy, ngz);
                    if (v < 0) continue;
                    gridBuckets[MakeGridKey(ngx, ngy, ngz)].push_back(v);
                    bfs.push(v);
                }
                if (landNarrow && !uInWater && !vInWater) {
                    g.nodes[static_cast<size_t>(v)].isNarrow = true;
                }

                bool unusedWall = false;
                NavEdgeKind edgeKind = NavEdgeKind::Walk;
                int linkedBsp = -1;
                int linkedEnt = 0;
                ClassifySegment(g, world, uNode.pos, g.nodes[static_cast<size_t>(v)].pos, false,
                                unusedWall, edgeKind, linkedBsp, linkedEnt);
                if (edgeKind == NavEdgeKind::Walk) {
                    const bool strictUWater = IsStrictWaterPoint(g, uNode.pos);
                    const bool strictVWater = IsStrictWaterPoint(
                        g, g.nodes[static_cast<size_t>(v)].pos);
                    if (strictUWater && strictVWater) edgeKind = NavEdgeKind::Swim;
                    else if (needCrouch) edgeKind = NavEdgeKind::Crouch;
                    else if (needJump || (!isRampClimb && dz > 22.0f)) {
                        edgeKind = dz > 44.0f ? NavEdgeKind::DoubleJump : NavEdgeKind::Jump;
                    } else if (strictUWater || strictVWater) {
                        edgeKind = NavEdgeKind::Swim;
                    }
                }
                if (edgeKind == NavEdgeKind::Walk && !g.nodes[static_cast<size_t>(v)].isNarrow &&
                    traceOps + 2 <= traceBudget) {
                    const Vec3& vPos = g.nodes[static_cast<size_t>(v)].pos;
                    const Vec3 perpendicular{
                        static_cast<float>(-dir[1]),
                        static_cast<float>(dir[0]),
                        0.0f
                    };
                    for (const float side : {-40.0f, 40.0f}) {
                        ++traceOps;
                        const Vec3 probe = vPos + perpendicular * side + Vec3{0.0f, 0.0f, 20.0f};
                        const auto floorTr = engine::TraceHull(
                            probe, probe - Vec3{0.0f, 0.0f, 72.0f}, 3, 0, true);
                        const Vec3 floorPos = floorTr.endPos + Vec3{0.0f, 0.0f, 18.0f};
                        if (floorTr.startSolid || floorTr.allSolid || floorTr.fraction >= 1.0f ||
                            floorTr.planeNormal.z < 0.65f ||
                            std::fabs(floorPos.z - vPos.z) > 32.0f ||
                            InsideAnyAabb(floorPos, g.lethalHurts, 4.0f)) {
                            g.nodes[static_cast<size_t>(v)].isNarrow = true;
                            break;
                        }
                    }
                }
                bool continuousWalk = true;
                if (edgeKind == NavEdgeKind::Walk && !uInWater && !vInWater && !isRampClimb) {
                    const Vec3& end = g.nodes[static_cast<size_t>(v)].pos;
                    for (float fraction : {0.25f, 0.5f, 0.75f}) {
                        if (traceOps >= traceBudget) {
                            continuousWalk = false;
                            break;
                        }
                        ++traceOps;
                        const Vec3 sample = uNode.pos + (end - uNode.pos) * fraction;
                        const auto floorTrace = engine::TraceHull(
                            sample + Vec3{0.0f, 0.0f, 20.0f},
                            sample - Vec3{0.0f, 0.0f, 80.0f}, 1, 0, true);
                        if (floorTrace.startSolid || floorTrace.allSolid ||
                            floorTrace.fraction >= 1.0f ||
                            floorTrace.planeNormal.z < 0.65f ||
                            InsideAnyAabb(floorTrace.endPos - Vec3{0, 0, 32}, g.lethalHurts, 4.0f) ||
                            InsideAnyAabb(floorTrace.endPos, g.lethalHurts, 4.0f)) {
                            continuousWalk = false;
                            break;
                        }
                    }
                }
                if (!continuousWalk) continue;

                float cost = uNode.pos.distTo(g.nodes[static_cast<size_t>(v)].pos);
                if (dz < -64.0f && !vInWater) {
                    cost += 350.0f;
                }
                AddEdge(g, u, v, edgeKind, cost, linkedBsp, linkedEnt, true);
                if (dz >= -80.0f) {
                    cardOk[dIdx] = true;
                }
                const float revMaxClimb = isRampClimb ? 116.0f : (vInWater ? 180.0f : (needCrouch ? 24.0f : 68.0f));
                if (-dz <= revMaxClimb) {
                    NavEdgeKind revKind = edgeKind;
                    if ((edgeKind == NavEdgeKind::Jump || edgeKind == NavEdgeKind::DoubleJump) &&
                        dz > 22.0f) {
                        revKind = NavEdgeKind::Walk;
                    } else if (!isRampClimb && edgeKind == NavEdgeKind::Walk && -dz > 22.0f) {
                        revKind = NavEdgeKind::Jump;
                    }
                    const float revCost = uNode.pos.distTo(g.nodes[static_cast<size_t>(v)].pos);
                    AddEdge(g, v, u, revKind, revCost, linkedBsp, linkedEnt, true);
                }
            }

            const int waterColumn = std::abs(uNode.gx * 31 + uNode.gy) % 4;
            if (waterColumn == 0 && verticalSwimNodes < 256 &&
                IsWaterPoint(g, uNode.pos) && traceOps + 1 <= traceBudget &&
                g.gridNodes < nodeBudget &&
                static_cast<int>(g.nodes.size()) < kMaxNodes) {
                const Vec3 swimUp = uNode.pos + Vec3{0.0f, 0.0f, 32.0f};
                if (IsWaterPoint(g, swimUp)) {
                    ++traceOps;
                    const auto up = engine::TraceHull(
                        uNode.pos + Vec3{0.0f, 0.0f, 2.0f},
                        swimUp + Vec3{0.0f, 0.0f, 2.0f}, 3, 0, true);
                    if (!up.startSolid && !up.allSolid && up.fraction >= 0.96f) {
                        int vUp = findVerticalGridNode(uNode.gx, uNode.gy, swimUp.z);
                        if (vUp < 0) {
                            const int ngz = QuantizeCoord(swimUp.z, kZBucket);
                            vUp = AddNode(g, swimUp, 0, false, -1, 0.0f, true, false,
                                          uNode.gx, uNode.gy, ngz);
                            if (vUp >= 0) {
                                gridBuckets[MakeGridKey(uNode.gx, uNode.gy, ngz)].push_back(vUp);
                                bfs.push(vUp);
                                ++verticalSwimNodes;
                            }
                        }
                        if (vUp >= 0 && vUp != u) {
                            AddEdge(g, u, vUp, NavEdgeKind::Swim, 32.0f, -1, 0, true);
                            AddEdge(g, vUp, u, NavEdgeKind::Swim, 32.0f, -1, 0, true);
                        }
                    }
                }
            }

            // Conditional diagonal BFS probes (skip open flat rooms where both cardinal neighbors succeeded)
            static constexpr int kDiagBfs[4][2] = {{1, 1}, {1, -1}, {-1, 1}, {-1, -1}};
            for (const auto& dg : kDiagBfs) {
                if (traceOps >= traceBudget || static_cast<int>(g.edges.size()) >= kMaxEdges) break;
                const int cX = (dg[0] > 0) ? 0 : 1;
                const int cY = (dg[1] > 0) ? 2 : 3;
                if (cardOk[cX] && cardOk[cY]) continue;

                const int ngx = uNode.gx + dg[0];
                const int ngy = uNode.gy + dg[1];
                const float nx = static_cast<float>(ngx) * kGridStep;
                const float ny = static_cast<float>(ngy) * kGridStep;
                int dHull = 1;
                bool dJump = false;
                Vec3 dTop{};
                bool dCleared = false;

                ++traceOps;
                auto dtr = engine::TraceHull(uNode.pos + Vec3{0.0f, 0.0f, 6.0f}, Vec3{nx, ny, uNode.pos.z + 6.0f}, 1, 0, true);
                if (!dtr.startSolid && !dtr.allSolid && dtr.fraction >= 0.96f) {
                    dTop = dtr.endPos;
                    dCleared = true;
                }
                if (!dCleared && traceOps < traceBudget) {
                    ++traceOps;
                    dtr = engine::TraceHull(uNode.pos + Vec3{0.0f, 0.0f, 20.0f}, Vec3{nx, ny, uNode.pos.z + 20.0f}, 1, 0, true);
                    if (!dtr.startSolid && !dtr.allSolid && dtr.fraction >= 0.96f) {
                        dTop = dtr.endPos;
                        dCleared = true;
                    }
                }
                if (!dCleared && traceOps + 2 <= traceBudget) {
                    const float jbZ = uInWater ? std::max(uNode.pos.z, uWaterMaxZ) : uNode.pos.z;
                    ++traceOps;
                    const auto htr = engine::TraceHull(
                        Vec3{uNode.pos.x, uNode.pos.y, jbZ},
                        Vec3{uNode.pos.x, uNode.pos.y, jbZ + 52.0f}, 3, 0, true);
                    if (!htr.startSolid && !htr.allSolid && htr.fraction >= 0.95f) {
                        ++traceOps;
                        dtr = engine::TraceHull(
                            Vec3{uNode.pos.x, uNode.pos.y, jbZ + 52.0f},
                            Vec3{nx, ny, jbZ + 52.0f}, 3, 0, true);
                        if (!dtr.startSolid && !dtr.allSolid && dtr.fraction >= 0.96f) {
                            dTop = dtr.endPos;
                            dHull = 3;
                            dJump = true;
                            dCleared = true;
                        }
                    }
                }
                if (!dCleared || traceOps >= traceBudget) continue;

                ++traceOps;
                const auto dDrop = engine::TraceHull(dTop, Vec3{dTop.x, dTop.y, dTop.z - 900.0f}, dHull, 0, true);
                if (dDrop.startSolid || dDrop.allSolid || dDrop.fraction >= 1.0f) continue;
                if (dDrop.planeNormal.z < 0.65f) continue;

                Vec3 dLand = dDrop.endPos;
                if (dHull == 3) dLand.z += 18.0f;
                if (InsideAnyAabb(dLand, g.lethalHurts, 4.0f)) continue;

                const bool vInWater = IsWaterPoint(g, dLand);
                const float dDz = dLand.z - uNode.pos.z;
                const float maxDClimb = dJump ? 68.0f : 42.0f;
                const float minDDrop = vInWater ? -850.0f : -64.0f;
                if (dDz > maxDClimb || dDz < minDDrop) continue;

                int dv = findNearbyGridNode(ngx, ngy, dLand.z);
                if (dv < 0) {
                    if (g.gridNodes >= nodeBudget || static_cast<int>(g.nodes.size()) >= kMaxNodes) continue;
                    const int ngz = QuantizeCoord(dLand.z, kZBucket);
                    dv = AddNode(g, dLand, 0, false, -1, 0.0f, true, false, ngx, ngy, ngz);
                    if (dv < 0) continue;
                    gridBuckets[MakeGridKey(ngx, ngy, ngz)].push_back(dv);
                    bfs.push(dv);
                }

                bool unusedWall = false;
                NavEdgeKind ek = NavEdgeKind::Walk;
                int lb = -1;
                int le = 0;
                ClassifySegment(g, world, uNode.pos, g.nodes[static_cast<size_t>(dv)].pos, false, unusedWall, ek, lb, le);
                if (ek == NavEdgeKind::Walk) {
                    if (uInWater || vInWater) ek = NavEdgeKind::Swim;
                    else if (dJump || dDz > 22.0f) ek = NavEdgeKind::Jump;
                }
                float dCost = uNode.pos.distTo(g.nodes[static_cast<size_t>(dv)].pos);
                if (dDz < -64.0f && !vInWater) dCost += 350.0f;
                AddEdge(g, u, dv, ek, dCost, lb, le, true);
                if (-dDz <= 68.0f) {
                    NavEdgeKind revEk = ek;
                    if (ek == NavEdgeKind::Jump && dDz > 22.0f) revEk = NavEdgeKind::Walk;
                    else if (ek == NavEdgeKind::Walk && -dDz > 22.0f) revEk = NavEdgeKind::Jump;
                    AddEdge(g, dv, u, revEk, uNode.pos.distTo(g.nodes[static_cast<size_t>(dv)].pos), lb, le, true);
                }
            }
        }
    };

    // Phase 1: expand spawn-connected corridors first
    for (int i = 0; i < anchorCount; ++i) {
        if (g.nodes[static_cast<size_t>(i)].isSpawn) {
            trySeedGridNode(g.nodes[static_cast<size_t>(i)].pos);
        }
    }
    runBfs(2000, 58000);

    // Phase 2: expand remaining semantic anchors (both sides of doors/breakables/vehicles/objectives)
    for (int i = 0; i < anchorCount; ++i) {
        if (!g.nodes[static_cast<size_t>(i)].isSpawn) {
            trySeedGridNode(g.nodes[static_cast<size_t>(i)].pos);
        }
    }
    runBfs(kMaxFloodNodes, kMaxTraceOps);

    // Drain remaining queued grid nodes into gridNodeIds for diagonal & anchor passes
    while (!bfs.empty()) {
        gridNodeIds.push_back(bfs.front());
        bfs.pop();
    }

    // Zero-trace diagonal Walk pass where both flanking cardinal Walk edges exist
    static constexpr int kDiags[4][2] = {{1, 1}, {1, -1}, {-1, 1}, {-1, -1}};
    for (int u : gridNodeIds) {
        if (static_cast<int>(g.edges.size()) >= kMaxEdges) break;
        const NavNode& uNode = g.nodes[static_cast<size_t>(u)];
        for (const auto& dg : kDiags) {
            const int n1 = findNearbyGridNode(uNode.gx + dg[0], uNode.gy, uNode.pos.z);
            const int n2 = findNearbyGridNode(uNode.gx, uNode.gy + dg[1], uNode.pos.z);
            if (n1 < 0 || n2 < 0) continue;
            if (!HasEdgeKindTo(g, u, n1, NavEdgeKind::Walk) ||
                !HasEdgeKindTo(g, u, n2, NavEdgeKind::Walk)) {
                continue;
            }
            const int dNode = findNearbyGridNode(uNode.gx + dg[0], uNode.gy + dg[1], uNode.pos.z);
            if (dNode < 0) continue;
            const Vec3& pD = g.nodes[static_cast<size_t>(dNode)].pos;
            if (std::fabs(pD.z - uNode.pos.z) > 36.0f) continue;

            bool unusedWall = false;
            NavEdgeKind ek = NavEdgeKind::Walk;
            int lb = -1;
            int le = 0;
            ClassifySegment(g, world, uNode.pos, pD, false, unusedWall, ek, lb, le);
            if (ek == NavEdgeKind::Walk) {
                AddEdge(g, u, dNode, NavEdgeKind::Walk, uNode.pos.distTo(pD), -1, 0, true);
            }
        }
    }

    // Link semantic anchors (spawns, portals, buttons, objectives) to nearest visible grid nodes
    for (int a = 0; a < anchorCount; ++a) {
        const Vec3 pA = g.nodes[static_cast<size_t>(a)].pos;
        const bool aInWater = IsWaterPoint(g, pA);
        struct GridCand {
            int nid;
            float dist;
        };
        std::vector<GridCand> cands;
        for (int gid : gridNodeIds) {
            const Vec3& pG = g.nodes[static_cast<size_t>(gid)].pos;
            const float dist2D = std::hypot(pG.x - pA.x, pG.y - pA.y);
            if (dist2D > 224.0f || std::fabs(pG.z - pA.z) > 76.0f) continue;
            cands.push_back({gid, pA.distTo(pG)});
        }
        std::sort(cands.begin(), cands.end(), [](const GridCand& x, const GridCand& y) {
            return x.dist < y.dist;
        });

        int linked = 0;
        for (const auto& c : cands) {
            if (linked >= 4) break;
            const Vec3& pG = g.nodes[static_cast<size_t>(c.nid)].pos;
            const float dist2D = std::hypot(pG.x - pA.x, pG.y - pA.y);
            auto tr = engine::TraceHull(pA + Vec3{0.0f, 0.0f, 6.0f}, pG + Vec3{0.0f, 0.0f, 6.0f}, 1, 0, true);
            bool clear = (!tr.startSolid && !tr.allSolid && tr.fraction >= 0.92f);
            if (!clear) {
                tr = engine::TraceHull(pA + Vec3{0.0f, 0.0f, 22.0f}, pG + Vec3{0.0f, 0.0f, 22.0f}, 1, 0, true);
                clear = (!tr.startSolid && !tr.allSolid && tr.fraction >= 0.92f);
            }
            if (!clear && linked == 0 && dist2D <= 112.0f && std::fabs(pG.z - pA.z) <= 64.0f) {
                const auto ltr = engine::TraceLine(pG + Vec3{0.0f, 0.0f, 18.0f}, pA + Vec3{0.0f, 0.0f, 12.0f}, 0, true);
                clear = (ltr.fraction >= 0.88f || ltr.hitEnt > 0);
            }
            if (!clear) continue;

            bool unusedWall = false;
            NavEdgeKind ek = NavEdgeKind::Walk;
            int lb = -1;
            int le = 0;
            ClassifySegment(g, world, pA, pG, false, unusedWall, ek, lb, le);
            const bool gInWater = IsWaterPoint(g, pG);
            const float gridToAnchor = pA.z - pG.z;
            const float anchorToGrid = pG.z - pA.z;
            NavEdgeKind anchorToGridKind = ek;
            NavEdgeKind gridToAnchorKind = ek;
            if (ek == NavEdgeKind::Walk && !aInWater && !gInWater) {
                if (anchorToGrid > 22.0f) anchorToGridKind = NavEdgeKind::Jump;
                if (gridToAnchor > 22.0f) gridToAnchorKind = NavEdgeKind::Jump;
            }
            if ((anchorToGrid <= 68.0f && anchorToGrid >= -64.0f) ||
                aInWater || gInWater) {
                AddEdge(g, a, c.nid, anchorToGridKind, c.dist, lb, le, true);
            }
            if ((gridToAnchor <= 68.0f && gridToAnchor >= -64.0f) ||
                aInWater || gInWater) {
                AddEdge(g, c.nid, a, gridToAnchorKind, c.dist, lb, le, true);
            }
            ++linked;
        }
    }
}

#ifdef REZE_BOT_SPLIT_BUILD
} // namespace bot_nav_private
#else
} // namespace
#endif

} // namespace reze::bot_nav
