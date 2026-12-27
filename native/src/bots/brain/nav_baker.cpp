#include "nav_baker_internal.h"
#include "nav_io.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <deque>
#include <tuple>
#include <unordered_map>

namespace reze::bot_brain {
namespace baker {

// Clip in 3D so a long ramp contributes only its local height interval.
struct Polygon {
    // A convex clipped triangle has at most seven corners. Allow for
    // rounding at a boundary and guard the buffer even for degenerate input.
    Vec3 v[12];
    int count = 0;
    Polygon clip(float Vec3::*axis, float bound, bool lower) const {
        Polygon result;
        for (int i = 0; i < count; ++i) {
            Vec3 a = v[i], b = v[(i+1)%count];
            auto inside = [&](Vec3 p) { return lower ? p.*axis >= bound : p.*axis <= bound; };
            if (result.count > 10) return {};
            if (inside(a)) result.v[result.count++] = a;
            if (inside(a) != inside(b)) {
                Vec3 p = a+(b-a)*((bound-a.*axis)/(b.*axis-a.*axis));
                p.*axis = bound;
                result.v[result.count++] = p;
            }
        }
        return result;
    }
};

bool Rasterize(Grid& grid, const std::vector<BspTriangle>& triangles, const BakeConfig& cfg,
               bool synthetic, BakeStats& stats) {
    // Limit both skinny triangle bounding-box work and coincident surface expansion.
    size_t budget = 32000000;
    for (const auto& t : triangles) {
        if (t.kind == SurfaceKind::Sky || t.kind == SurfaceKind::NonSolid) continue;
        auto bounds = [&](float Vec3::*axis, float base, int dim) {
            auto [lo, hi] = std::minmax({t.a.*axis, t.b.*axis, t.c.*axis});
            return std::pair{std::clamp(grid.cell(lo, base, dim),0,dim-1),
                             std::min(dim-1, grid.cell(hi, base, dim))};
        };
        auto [x0, x1] = bounds(&Vec3::x, grid.origin.x, grid.width);
        auto [y0, y1] = bounds(&Vec3::y, grid.origin.y, grid.height);
        bool walk = t.kind == SurfaceKind::Solid && t.normal.z >= cfg.walkableSlopeCos;
        for (int y = y0; y <= y1; ++y) {
            if (!budget--) return false;
            Polygon tri{{t.a,t.b,t.c},3};
            auto strip = tri.clip(&Vec3::y, grid.Y(y), true).clip(&Vec3::y, grid.Y(y+1), false);
            for (int x = x0; x <= x1; ++x) {
                if (!budget--) return false;
                auto p = strip.clip(&Vec3::x, grid.X(x), true).clip(&Vec3::x, grid.X(x+1), false);
                if (p.count < 3) continue;
                float lo = p.v[0].z, hi = lo, area = 0;
                for (int i = 1; i < p.count; ++i) {
                    lo = std::min(lo, p.v[i].z);
                    hi = std::max(hi, p.v[i].z);
                    Vec3 a = p.v[i-1]-p.v[0], b = p.v[i]-p.v[0];
                    area += a.x*b.y-a.y*b.x;
                }
                if (area == 0) {
                    if (lo == hi || std::abs(t.normal.z) >= 0.05f) continue;
                    auto onEdge = [&](float Vec3::*axis, float bound) {
                        for (int i = 0; i < p.count; ++i)
                            if (std::abs(p.v[i].*axis-bound) > 0.5f) return false;
                        return true;
                    };
                    int dir = onEdge(&Vec3::x,grid.X(x)) ? West : onEdge(&Vec3::x,grid.X(x+1)) ? East
                            : onEdge(&Vec3::y,grid.Y(y)) ? South : onEdge(&Vec3::y,grid.Y(y+1)) ? North : -1;
                    if (dir >= 0) {
                        // A clipped triangle touching only the grid corner
                        // has no length along either face.
                        if (onEdge(&Vec3::x,p.v[0].x) && onEdge(&Vec3::y,p.v[0].y)) continue;
                        if (synthetic && t.kind != SurfaceKind::Water) {
                            if (++stats.rawSpans > 2000000) return false;
                            grid.barriers.push_back({x,y,dir,lo,hi});
                        }
                        continue;
                    }
                }
                auto& col = grid.at(x,y);
                if (++stats.rawSpans > 2000000 || col.size() >= 512) return false;
                Span sp{lo,hi,walk,t.kind == SurfaceKind::Water};
                sp.surfLow = lo;
                col.push_back(sp);
            }
        }
    }
    return true;
}

void Filter(Column& col, const BakeConfig& cfg) {
    std::sort(col.begin(), col.end(), [](const Span& a, const Span& b) {
        // Merge solids first, then sweep water surfaces upward over the finished floors.
        if (a.water != b.water) return !a.water;
        if (a.water) return a.z < b.z;
        return std::tie(a.low,a.z) < std::tie(b.low,b.z);
    });
    size_t n = 0, firstWater = 0;
    while (firstWater < col.size() && !col[firstWater].water) {
        const Span s = col[firstWater++];
        if (n && s.low <= col[n-1].z+cfg.cellHeight) {
            auto& prev = col[n-1];
            if (s.z > prev.z) {
                if (s.walk) {
                    prev.surfLow = (prev.walk && s.low <= prev.z) ? std::min(prev.surfLow, s.low) : s.low;
                    prev.walk = true;
                } else if (s.z > prev.z+cfg.stepHeight) {
                    prev.walk = false;
                    prev.surfLow = s.z;
                }
                prev.z = s.z;
            } else if (s.z == prev.z && s.walk) {
                prev.surfLow = prev.walk ? std::min(prev.surfLow, s.low) : s.low;
                prev.walk = true;
            }
        } else {
            col[n++] = s;
            col[n-1].surfLow = s.walk ? s.low : s.z;
        }
    }
    size_t below = 0;
    for (size_t i = firstWater; i < col.size(); ) {
        while (below < n && col[below].z < col[i].z) ++below;
        float wMin = col[i].low, wMax = col[i].z;
        size_t j = i + 1;
        while (j < col.size()) {
            size_t k = below;
            while (k < n && col[k].z < col[j].z) ++k;
            if (k != below || col[j].low > wMax + cfg.agentHeight) break;
            wMin = std::min(wMin, col[j].low);
            wMax = std::max(wMax, col[j].z);
            ++j;
        }
        if (below > 0 && !(below < n && col[below].low < wMax)) {
            const bool multi = (wMax - wMin > cfg.cellHeight);
            const float maxGap = multi ? cfg.agentHeight : 512.f;
            if (wMin <= col[below-1].z + maxGap) {
                auto& floor = col[below-1];
                floor.area = PolyArea::Water;
                floor.waterTop = std::max(floor.waterTop, wMax);
            }
        }
        i = j;
    }
    col.resize(n);
    for (size_t i = 1; i < n; ++i) {
        const float clearance = col[i].low-col[i-1].z;
        if (clearance < kCrouchHeight) col[i-1].walk = false;
        else if (clearance < cfg.agentHeight) col[i-1].crouchOnly = true;
    }
}

bool Blocks(const Column& col, float bottom, float top) {
    for (const auto& s : col)
        if (s.z > bottom && s.low < top) return true;
    return false;
}

// Recover small differences between triangle heights and the expanded clip hull.
bool FitFeet(const BspCollisionData& col, Vec3& feet, bool& crouch) {
    auto vacant = [&](Vec3 p) {
        bool stand = IsFeetVacant(col,p,PlayerHull::Stand);
        bool duck = IsFeetVacant(col,p,PlayerHull::Crouch);
        if (!stand && !duck) return false;
        crouch |= !stand;
        feet = p;
        return true;
    };
    if (vacant(feet) || vacant(feet+Vec3{0,0,2})) return true;
    for (float lift : {12.f, kStepHeight}) {
        for (auto hull : {PlayerHull::Stand, PlayerHull::Crouch}) {
            float z;
            Vec3 normal;
            if (TraceWalkableSupport(col, feet, feet.z + lift, feet.z - 12.f, hull, z, normal)
                && vacant({feet.x, feet.y, z})) return true;
        }
    }
    return false;
}

bool Narrow(const Span& s, float size) {
    if ((2*float(s.distDrop)+1)*size >= kBeamWidthThreshold) return false;
    // A single exposed side of a broad platform does not make it a beam.
    for (int axis : {South,East}) {
        float width = size;
        for (int d : {axis,axis+2}) {
            auto* p = &s;
            while (p->next[d] && width < kBeamWidthThreshold) {
                width += size;
                p = p->next[d];
            }
            if (p->wall[d]) width = kBeamWidthThreshold;
        }
        if (width < kBeamWidthThreshold) return true;
    }
    return false;
}

void Connect(Grid& g, const BakeConfig& cfg, const BspCollisionData* clip,
             const std::vector<BspEntityVolume>* lethalHazards, BakeStats& stats) {
    for (auto& col : g.columns) Filter(col,cfg);
    // Validate the entire layer before building any pointers into it.
    const float maxSlopeTan = std::sqrt(std::max(0.f,1.f-cfg.walkableSlopeCos*cfg.walkableSlopeCos))
                            / std::max(0.1f,cfg.walkableSlopeCos);
    const float maxRise = std::max(cfg.stepHeight,g.size*maxSlopeTan+cfg.cellHeight);
    if (clip) {
        for (int y = 0; y < g.height; ++y) for (int x = 0; x < g.width; ++x) {
            for (auto& s : g.at(x,y)) if (s.walk) {
                Vec3 feet{g.X(x)+g.size*.5f,g.Y(y)+g.size*.5f,s.z};
                s.walk = FitFeet(*clip,feet,s.crouchOnly);
                s.z = feet.z;
            }
        }
    }
    if (lethalHazards && !lethalHazards->empty()) {
        const float hzPad = kPlayerRadius + g.size * 0.5f;
        for (int y = 0; y < g.height; ++y) for (int x = 0; x < g.width; ++x) {
            const float cx = g.X(x)+g.size*.5f, cy = g.Y(y)+g.size*.5f;
            for (auto& s : g.at(x,y)) if (s.walk) {
                const float playerH = s.crouchOnly ? kCrouchHeight : kStandHeight;
                for (const auto& hz : *lethalHazards) {
                    if (cx + hzPad >= hz.mins.x && cx - hzPad <= hz.maxs.x
                        && cy + hzPad >= hz.mins.y && cy - hzPad <= hz.maxs.y
                        && s.z + playerH > hz.mins.z && s.z < hz.maxs.z) {
                        s.walk = false;
                        break;
                    }
                }
            }
        }
    }
    for (auto& col : g.columns) for (auto& s : col) if (s.walk) {
        s.surfLow = std::clamp(s.surfLow, s.z - maxRise, s.z);
    }
    for (auto [x,y,d,low,high] : g.barriers) {
        for (int side = 0; side < 2; ++side) {
            if (g.inside(x,y)) for (auto& s : g.at(x,y))
                if (high > s.z+cfg.stepHeight && low < s.z+kCrouchHeight) s.wall[d] = true;
            x += dx[d];
            y += dy[d];
            d = (d+2)%4;
        }
    }
    std::deque<Span*> walls, drops;
    for (int y = 0; y < g.height; ++y) for (int x = 0; x < g.width; ++x) {
        for (auto& s : g.at(x,y)) {
            if (!s.walk) continue;
            for (int d = 0; d < 4; ++d) {
                int u = x+dx[d], v = y+dy[d];
                if (!s.wall[d] && g.inside(u,v)) {
                    auto& col = g.at(u,v);
                    for (auto& other : col) {
                        float top = std::max(s.z,other.z);
                        if (other.walk && other.low <= s.z+cfg.stepHeight && s.low <= other.z+cfg.stepHeight
                            && std::abs(other.z-s.z) <= maxRise) {
                            const bool standClear = !Blocks(col,top+cfg.cellHeight,top+cfg.agentHeight)
                                && !Blocks(g.at(x,y),top+cfg.cellHeight,top+cfg.agentHeight);
                            const bool crouchClear = !Blocks(col,top+cfg.cellHeight,top+kCrouchHeight)
                                && !Blocks(g.at(x,y),top+cfg.cellHeight,top+kCrouchHeight);
                            if (standClear || crouchClear) {
                                s.wall[d] = false;
                                s.next[d] = &other;
                                break;
                            }
                        }
                        if (other.walk && other.z < s.z && s.z-other.z <= cfg.dropoffThreshold)
                            s.wall[d] = true;
                    }
                    if (!s.next[d]) {
                        const float wallH = s.crouchOnly ? kCrouchHeight : cfg.agentHeight;
                        s.wall[d] |= Blocks(col,s.z+cfg.stepHeight,s.z+wallH);
                    }
                }
                if (clip) {
                    if (auto* other = s.next[d]) {
                        const auto hull = (s.crouchOnly || other->crouchOnly) ? PlayerHull::Crouch : PlayerHull::Stand;
                        const Vec3 a{g.X(x)+g.size*.5f, g.Y(y)+g.size*.5f, s.z};
                        const Vec3 b{g.X(u)+g.size*.5f, g.Y(v)+g.size*.5f, other->z};
                        auto clear = [](const HullTraceResult& h) {
                            return !h.startSolid && (h.fraction >= 1.f || h.normal.z >= .7f);
                        };
                        bool passable = clear(TraceHullSegment(*clip, a, b, hull));
                        if (!passable) {
                            const float stepZ = std::max(s.z, other->z) + (std::abs(s.z - other->z) <= 0.5f ? cfg.stepHeight : 0.f);
                            const Vec3 ua{a.x, a.y, stepZ}, ub{b.x, b.y, stepZ};
                            passable = clear(TraceHullSegment(*clip, a, ua, hull))
                                && clear(TraceHullSegment(*clip, ua, ub, hull))
                                && clear(TraceHullSegment(*clip, ub, b, hull));
                        }
                        if (!passable) {
                            s.wall[d] = true;
                            s.next[d] = nullptr;
                        }
                    } else {
                        const auto hull = s.crouchOnly ? PlayerHull::Crouch : PlayerHull::Stand;
                        Vec3 a{g.X(x)+g.size*.5f, g.Y(y)+g.size*.5f, s.crouchOnly ? s.z : s.z + cfg.stepHeight};
                        if (!s.crouchOnly && !IsFeetVacant(*clip, a, hull)) a.z = s.z;
                        Vec3 b{g.X(u)+g.size*.5f, g.Y(v)+g.size*.5f, a.z};
                        auto hit = TraceHullSegment(*clip, a, b, hull);
                        s.wall[d] |= hit.fraction < 1.f && hit.normal.z < .7f;
                    }
                }
                if (s.next[d]) continue;
                if (s.wall[d]) s.distWall = 0;
                else s.distDrop = 0;
            }
            if (!s.distWall) walls.push_back(&s);
            if (!s.distDrop) drops.push_back(&s);
        }
    }
    auto propagate = [](std::deque<Span*>& queue, int Span::*dist) {
        while (!queue.empty()) {
            auto* s = queue.front();
            queue.pop_front();
            for (auto* p : s->next) if (p && p->*dist > s->*dist+1) {
                p->*dist = s->*dist+1;
                queue.push_back(p);
            }
        }
    };
    propagate(walls,&Span::distWall);
    propagate(drops,&Span::distDrop);
    const float erosion = clip ? 0.f : std::ceil(cfg.agentRadius/g.size);
    for (auto& col : g.columns) for (auto& s : col) if (s.walk) {
        if (float(s.distWall) < erosion) s.walk = false;
        else {
            ++stats.walkableSpans;
            if (s.area != PolyArea::Water && Narrow(s,g.size))
                s.area = PolyArea::Beam;
        }
    }
    // At coarse resolutions a slope interval may overlap two stacked floors.
    // Keep only mutual matches so reverse boundary walks stay on this layer.
    for (auto& col : g.columns) for (auto& s : col)
        for (int d = 0; d < 4; ++d) {
            auto* p = s.next[d];
            if (!p) continue;
            if (!s.walk || !p->walk || s.wall[d] || p->wall[(d+2)%4]
                || p->next[(d+2)%4] != &s) {
                s.next[d] = nullptr;
                s.wall[d] = true;
            }
        }
}

struct Rect {
    int x, y, w, h;
    Span* base;
    Span* edge(int d) const {
        Span* p = base;
        if (d == North) for (int i = 1; i < h; ++i) p = p->next[North];
        if (d == East) for (int i = 1; i < w; ++i) p = p->next[East];
        return p;
    }
    void each(auto fn) const {
        auto* row = base;
        for (int j = 0; j < h; ++j, row = row->next[North]) {
            auto* p = row;
            for (int i = 0; i < w; ++i, p = p->next[East]) fn(*p);
        }
    }
};

std::vector<Rect> Regions(Grid& g, float step, bool synthetic) {
    std::vector<Rect> rects;
    for (int y = 0; y < g.height; ++y) for (int x = 0; x < g.width; ++x) {
        for (auto& s : g.at(x,y)) {
            if (!s.walk || s.region >= 0) continue;
            Rect r{x,y,1,1,&s};
            // Fit a plane to connected spans. Limit deviation from that plane,
            // not total elevation gain across a continuous ramp.
            auto height = [](Span* p) { return (p->surfLow+p->z)*0.5f; };
            auto rise = [&](int d) {
                return s.next[d] ? height(s.next[d])-height(&s) : 0.f;
            };
            float east = rise(East), north = rise(North);
            auto fits = [&](Span* p, int i, int j) {
                if (!p || p->region >= 0 || p->area != s.area || p->crouchOnly != s.crouchOnly) return false;
                // Keep exposed rims separate for steering on triangle-only meshes.
                if (synthetic && (2*float(s.distDrop)*g.size < kBeamWidthThreshold)
                              != (2*float(p->distDrop)*g.size < kBeamWidthThreshold)) return false;
                float expected = height(&s)+float(i)*east+float(j)*north;
                return std::abs(height(p)-expected) <= step*0.5f+0.01f;
            };
            Span* row = &s;
            while (r.w < 32) {
                if (!fits(row->next[East],r.w,0)) break;
                row = row->next[East];
                ++r.w;
            }
            row = &s;
            while (r.h < 32) {
                auto* below = row;
                auto* p = row->next[North];
                int i = 0;
                for (; i < r.w && fits(p,i,r.h) && below->next[North] == p; ++i) {
                    below = below->next[East];
                    p = p->next[East];
                }
                if (i != r.w) break;
                row = row->next[North];
                ++r.h;
            }
            r.each([&](Span& p) { p.region = int(rects.size()); });
            rects.push_back(r);
        }
    }
    return rects;
}

// Walk the boundary counterclockwise. Each run is one whole portal or border.
void Boundary(const Rect& r, auto visit) {
    for (int d = 0; d < 4; ++d) {
        bool alongX = d == North || d == South;
        int length = alongX ? r.w : r.h;
        int dir = (d+1)%4;
        auto* p = r.edge(d);
        if (d >= North)
            for (int i = 1; i < length; ++i) p = p->next[(dir+2)%4];
        int last = -3;
        for (int i = 0; i < length; ++i, p = p->next[dir]) {
            int neighbor = p->next[d] ? p->next[d]->region : (p->wall[d] ? -1 : -2);
            if (neighbor != last) visit(d,i,neighbor,p);
            last = neighbor;
        }
    }
}

void SplitPortals(std::vector<Rect>& rects) {
    std::deque<int> work;
    for (int i = 0; i < int(rects.size()); ++i) work.push_back(i);
    while (!work.empty()) {
        int id = work.front();
        work.pop_front();
        auto& r = rects[size_t(id)];
        int count = 0, k = 0;
        bool alongX = false, repeated = false;
        int runs[kMaxVertsPerPoly]{};
        Boundary(r,[&](int d, int i, int neighbor, Span*) {
            // GetSharedPortal can identify only one opening per polygon pair.
            if (count < kMaxVertsPerPoly) {
                if (neighbor >= 0 && std::find(runs,runs+count,neighbor) != runs+count)
                    repeated = true;
                runs[count] = neighbor;
            }
            ++count;
            if (!i || k) return;
            alongX = d == North || d == South;
            k = d >= North ? (alongX ? r.w : r.h)-i : i;
        });
        if (repeated || count > kMaxVertsPerPoly) {
            const int maxSpan = alongX ? r.w : r.h;
            if (k <= 0 || k >= maxSpan) {
                if (r.w > 1) { alongX = true; k = r.w / 2; }
                else if (r.h > 1) { alongX = false; k = r.h / 2; }
                else continue;
            }
            Rect tail = r;
            if (alongX) { tail.x += k; tail.w -= k; r.w = k; }
            else { tail.y += k; tail.h -= k; r.h = k; }
            tail.base = r.base->next[alongX ? East : North];
            for (int i = 1; i < k; ++i) tail.base = tail.base->next[alongX ? East : North];
            int newId = int(rects.size());
            tail.each([&](Span& s) { s.region = newId; });
            tail.each([&](Span& s) {
                for (auto* n : s.next)
                    if (n && n->region != newId && n->region != id) work.push_back(n->region);
            });
            work.push_back(id);
            work.push_back(newId);
            rects.push_back(tail);
        }
    }
}

void Prune(std::vector<Rect>& rects, Grid& g, const std::vector<Vec3>& spawns) {
    std::vector<bool> keep(rects.size()), seen(rects.size());
    for (Vec3 pos : spawns) {
        int x = g.cell(pos.x,g.origin.x,g.width), y = g.cell(pos.y,g.origin.y,g.height);
        if (!g.inside(x,y)) continue;
        for (auto& s : g.at(x,y))
            if (s.walk && std::abs(pos.z-s.z) <= 96) keep[size_t(s.region)] = true;
    }
    for (size_t i = 0; i < rects.size(); ++i) {
        if (seen[i]) continue;
        std::vector<size_t> component{i};
        seen[i] = true;
        bool spawn = false;
        for (size_t j = 0; j < component.size(); ++j) {
            size_t index = component[j];
            spawn |= keep[index];
            Boundary(rects[index],[&](int, int, int neighbor, Span*) {
                if (neighbor < 0 || seen[size_t(neighbor)]) return;
                seen[size_t(neighbor)] = true;
                component.push_back(size_t(neighbor));
            });
        }
        if (spawn || component.size() >= 8)
            for (auto index : component) keep[index] = true;
    }
    size_t count = 0;
    for (size_t i = 0; i < rects.size(); ++i) if (keep[i]) {
        rects[i].each([&](Span& s) { s.region = int(count); });
        rects[count++] = rects[i];
    }
    if (count) rects.resize(count);
}

struct Corner {
    int x, y, z;
    bool operator==(const Corner&) const = default;
};
struct Hash {
    size_t operator()(Corner c) const {
        return size_t(c.x)*73856093u ^ size_t(c.y)*19349663u ^ size_t(c.z)*83492791u;
    }
};

// Use the same touching cells from both sides of a portal. A bevel must
// not pull a flat floor under its supporting surface.
int CornerHeight(Span* start, int corner, float cellHeight) {
    Span* cells[4]{};
    auto collect = [&](auto& self, Span* p, int i) -> void {
        if (!p || cells[i]) return;
        cells[i] = p;
        self(self,p->next[i],(i+3)%4);
        self(self,p->next[(i+3)%4],(i+1)%4);
    };
    collect(collect,start,corner);
    double sum = 0;
    float flat = -1e9f, top = -1e9f, bottom = 1e9f;
    int count = 0;
    for (auto* p : cells) if (p) {
        top = std::max(top,p->z);
        bottom = std::min(bottom,p->z);
        if (p->z-p->surfLow <= cellHeight) flat = std::max(flat,p->z);
        sum += (double(p->surfLow)+p->z)*0.5;
        ++count;
    }
    if (top-bottom <= cellHeight) flat = top;
    return int(std::round((flat > -1e9f ? flat : sum/count)*32));
}

void Emit(const std::vector<Rect>& rects, const Grid& g, float cellHeight, bool deck,
          const BspCollisionData* clip, NavMeshData& nav, BakeStats& stats) {
    std::unordered_map<Corner,uint16_t,Hash> vertices;
    for (auto& r : rects) {
        NavPoly poly;
        poly.flags = Passable;
        if (r.base->crouchOnly) poly.flags |= CrouchOnly;
        poly.area = uint8_t(deck ? PolyArea::VehicleDeck : r.base->area);
        int clearance = kFar;
        r.each([&](Span& s) {
            clearance = std::min({clearance,s.distWall,s.distDrop});
        });
        poly.minClearance = std::min(65535.f,2*float(clearance)*g.size);
        Boundary(r,[&](int d, int i, int neighbor, Span* p) {
            int x = r.x+((d == East || d == North) ? r.w : 0)+i*dx[(d+1)%4];
            int y = r.y+((d == North || d == West) ? r.h : 0)+i*dy[(d+1)%4];
            int z = CornerHeight(p,d,cellHeight);
            auto [it, added] = vertices.emplace(Corner{x,y,z},uint16_t(nav.verts.size()));
            if (added) nav.verts.emplace_back(g.X(x),g.Y(y),float(z)/32);
            int e = poly.vertCount++;
            poly.verts[e] = it->second;
            if (!i) poly.center = poly.center+nav.verts[it->second]*0.25f;
            poly.neighbors[e] = neighbor >= 0 ? uint16_t(neighbor)
                              : neighbor == -1 ? kBorderWall : kBorderDropoff;
        });
        if (clip) {
            // The fan center can fall between cells or below a convex ramp.
            Span* mid = r.base;
            for (int i = 0; i < r.w/2; ++i) mid = mid->next[East];
            for (int i = 0; i < r.h/2; ++i) mid = mid->next[North];
            const Vec3 midPos{g.X(r.x+r.w/2)+g.size*.5f,g.Y(r.y+r.h/2)+g.size*.5f,mid->z};
            if (std::abs(poly.center.z - mid->z) > cellHeight) poly.center.z = mid->z;
            bool crouch = r.base->crouchOnly;
            if (!FitFeet(*clip,poly.center,crouch) || (!r.base->crouchOnly && crouch)) {
                poly.center = midPos;
                crouch = r.base->crouchOnly;
            }
            if (crouch) poly.flags |= CrouchOnly;
        }
        for (int e = 0; e < poly.vertCount; ++e) if (poly.neighbors[e] < rects.size()) {
            auto a = nav.verts[poly.verts[e]], b = nav.verts[poly.verts[(e+1)%poly.vertCount]];
            poly.portalWidth[e] = (b-a).length2D();
        }
        if (poly.area == uint8_t(PolyArea::Beam)) {
            poly.flags |= BeamEdge;
            ++stats.beamPolyCount;
        }
        nav.polys.push_back(poly);
    }
    nav.polyCount = uint16_t(nav.polys.size());
    nav.vertCount = uint16_t(nav.verts.size());
}

// A low lintel can allow walking off a short ledge but no ballistic arc.
// Require continuous crouch clearance and support across the entire exit.
// The lower floor cannot walk back up, so this is a directed portal.
void CrouchDrops(const BspCollisionData& col, const Grid& g, const BakeConfig& cfg, NavMeshData& nav) {
    if (g.size > kPlayerRadius) return;
    constexpr auto hull = PlayerHull::Crouch;
    for (auto& p : nav.polys) {
        if (!(p.flags & CrouchOnly)) continue;
        for (int e = 0; e < p.vertCount; ++e) {
            if (p.neighbors[e] != kBorderDropoff) continue;
            Vec3 a = nav.verts[p.verts[e]], b = nav.verts[p.verts[(e+1)%p.vertCount]];
            float width = (b-a).length2D();
            if (width < g.size - 0.5f || width <= 1e-4f || a.z != b.z) continue;
            Vec3 outward{(b.y-a.y)/width,(a.x-b.x)/width,0};
            int count = int(std::round(width/g.size));
            uint16_t dest = kInvalidPoly;
            int i = 0;
            for (; i < count; ++i) {
                Vec3 edge = a+(b-a)*((float(i)+.5f)/float(count));
                Vec3 start = edge-outward*(.5f*g.size), end = edge+outward*(1.5f*g.size);
                auto hit = TraceHullSegment(col,start,end,hull);
                if (hit.startSolid || hit.fraction < 1.f) break;
                Vec3 normal;
                float z;
                if (!TraceWalkableSupport(col,edge+outward*(.5f*g.size),a.z+1,a.z-cfg.stepHeight,hull,z,normal)
                    || !TraceWalkableSupport(col,end,a.z+1,a.z-cfg.dropoffThreshold,hull,z,normal)
                    || a.z-z <= cfg.stepHeight) break;
                int x = g.cell(end.x,g.origin.x,g.width), y = g.cell(end.y,g.origin.y,g.height);
                if (!g.inside(x,y)) break;
                uint16_t target = kInvalidPoly;
                for (const auto& s : g.at(x,y)) {
                    if (s.walk && std::abs(s.z-z) <= cfg.cellHeight && s.region >= 0 && s.region < nav.polyCount
                        && IsPointInPoly2D(nav,uint16_t(s.region),end.x,end.y)) target = uint16_t(s.region);
                }
                if (target == kInvalidPoly || (i && target != dest)) break;
                dest = target;
            }
            if (i == count && std::find(p.neighbors,p.neighbors+p.vertCount,dest) == p.neighbors+p.vertCount) {
                p.neighbors[e] = dest;
                p.portalWidth[e] = width;
            }
        }
    }
}

bool Valid(Vec3 p) {
    auto ok = [](float v) { return std::isfinite(v) && std::abs(v) <= 1000000; };
    return ok(p.x) && ok(p.y) && ok(p.z);
}

bool BakeSurface(const std::vector<BspTriangle>& triangles, Vec3 mins, Vec3 maxs,
                 const BakeConfig& cfg, const BspGeometry* world, NavMeshData& nav, BakeStats& stats) {
    if (triangles.empty() || !Valid(mins) || !Valid(maxs)) return false;
    bool derive = mins.x >= maxs.x || mins.y >= maxs.y;
    if (derive) mins = maxs = triangles.front().a;
    for (const auto& t : triangles) {
        if (!Valid(t.normal)) return false;
        for (Vec3 p : {t.a,t.b,t.c}) {
            if (!Valid(p)) return false;
            if (derive) {
                mins = {std::min(mins.x,p.x),std::min(mins.y,p.y),std::min(mins.z,p.z)};
                maxs = {std::max(maxs.x,p.x),std::max(maxs.y,p.y),std::max(maxs.z,p.z)};
            }
        }
    }
    Vec3 extent = maxs-mins;
    if (extent.x <= 0 || extent.y <= 0) return false;
    float size = std::max({cfg.cellSize, 0.125f, std::max(extent.x,extent.y)/cfg.maxWorldExtent});
    for (int attempt = 0; attempt <= 7; ++attempt, size *= 1.3f) {
        auto dim = [&](float v) { return std::max(1,int(std::ceil(v/size))); };
        while (int64_t(dim(extent.x))*dim(extent.y) > kCells) size *= 1.1f;
        Grid grid{mins,size,dim(extent.x),dim(extent.y),{}, {}};
        grid.columns.resize(size_t(grid.width*grid.height));
        stats = {};
        stats.usedCellSize = size;
        auto* clip = world && world->collision.hasClipnodes ? &world->collision : nullptr;
        if (!Rasterize(grid,triangles,cfg,!clip,stats)) continue;
        Connect(grid,cfg,clip,world ? &world->lethalHazards : nullptr,stats);
        auto rects = Regions(grid,cfg.stepHeight,!clip);
        if (rects.empty()) continue;
        const size_t limit = world ? kMaxPolys : kMaxVehiclePolys;
        const bool prune = world && !world->spawnPoints.empty();
        if (rects.size() > limit && !prune) continue;
        SplitPortals(rects);
        if (rects.size() > limit && prune) Prune(rects,grid,world->spawnPoints);
        if (rects.size() > limit) continue;
        nav.worldMins = mins;
        nav.worldMaxs = maxs;
        Emit(rects,grid,cfg.cellHeight,!world,clip,nav,stats);
        if (nav.vertCount > (world ? kMaxVerts : kMaxVehicleVerts)) {
            nav.polys.clear();
            nav.verts.clear();
            continue;
        }
        if (clip) CrouchDrops(*clip,grid,cfg,nav);
        if (world) Links(*world,grid,cfg,nav,stats);
        return true;
    }
    return false;
}

} // namespace baker

bool BakeNavMesh(const BspGeometry& geom, const BakeConfig& cfg, NavMeshData& out,
                 BakeStats* stats, std::string* err) {
    const auto start = std::chrono::steady_clock::now();
    auto fail = [&](const char* reason) {
        if (err) *err = reason;
        return false;
    };
    for (float v : {cfg.cellSize,cfg.cellHeight,cfg.walkableSlopeCos,cfg.agentRadius,
                    cfg.agentHeight,cfg.stepHeight,cfg.dropoffThreshold,cfg.maxWorldExtent})
        if (!std::isfinite(v) || v < 0 || v > 1000000) return fail("Invalid bake parameters");
    if (!cfg.cellSize || !cfg.cellHeight || cfg.maxWorldExtent < 1 || cfg.walkableSlopeCos > 1
        || cfg.agentHeight <= 2*cfg.stepHeight) return fail("Invalid grid or agent dimensions");
    for (auto p : geom.spawnPoints) if (!baker::Valid(p)) return fail("Invalid spawn");
    BakeStats result;
    NavMeshData nav;
    nav.bspChecksum = geom.checksum;
    if (!baker::BakeSurface(geom.worldTriangles,geom.worldMins,geom.worldMaxs,cfg,&geom,nav,result)
        || !nav.polyCount || nav.polyCount > kMaxPolys || nav.vertCount > kMaxVerts)
        return fail("No walkable surface or mesh exceeds bake limits after retries");
    baker::Vehicles(geom,cfg,nav);
    BuildSpatialGrid(nav);
    result.polyCount = nav.polyCount;
    result.vertCount = nav.vertCount;
    result.offMeshCount = nav.offMeshCount;
    result.vehicleCount = nav.vehicleCount;
    result.bakeMs = std::chrono::duration<double,std::milli>(std::chrono::steady_clock::now()-start).count();
    out = std::move(nav);
    if (stats) *stats = result;
    return true;
}

} // namespace reze::bot_brain
