#include "nav_io.h"

#include <algorithm>
#include <bit>
#include <cerrno>
#include <cmath>
#include <cstdio>
#include <fcntl.h>
#include <filesystem>
#include <limits>
#include <sys/stat.h>
#include <type_traits>
#include <unistd.h>
#include <utility>

namespace reze::bot_brain {
namespace {
constexpr size_t kFileCap = 16u * 1024u * 1024u;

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

// One v1 layout and validation path for both directions. The spatial index is derived.
bool Fields(auto& io, auto&... values) {
    return (io.field(values) && ...);
}

bool Point(auto& io, auto& v) {
    return Fields(io, v.x, v.y, v.z);
}

bool Geometry(auto& io, auto& mesh) {
    for (unsigned i = 0; i < mesh.vertCount; ++i)
        if (!Point(io, mesh.verts[i])) return false;
    for (unsigned i = 0; i < mesh.polyCount; ++i) {
        auto& p = mesh.polys[i];
        if (!Fields(io, p.vertCount, p.area, p.flags, p.minClearance) || !Point(io, p.center)
            || p.vertCount < 3 || p.vertCount > kMaxVertsPerPoly || p.minClearance < 0
            || p.area > uint8_t(PolyArea::VehicleDeck)) return false;
        for (int e = 0; e < p.vertCount; ++e) {
            if (!Fields(io, p.verts[e], p.neighbors[e], p.portalWidth[e])
                || p.verts[e] >= mesh.vertCount || p.portalWidth[e] < 0) return false;
            const auto n = p.neighbors[e];
            if (n >= mesh.polyCount && n != kBorderWall && n != kBorderDropoff) return false;
        }
    }
    return true;
}

bool Mesh(auto& io, auto& nav) {
    uint32_t magic = 0x564e5a52; // RZNV, least significant byte first
    if (!Fields(io, magic, nav.version, nav.bspChecksum, nav.polyCount, nav.vertCount,
                nav.offMeshCount, nav.vehicleCount)
        || magic != 0x564e5a52 || nav.version != 1 || nav.polyCount > kMaxPolys
        || nav.vertCount > kMaxVerts || nav.offMeshCount > kMaxOffMeshLinks
        || nav.vehicleCount > kMaxVehicles || !Point(io, nav.worldMins)
        || !Point(io, nav.worldMaxs)) return false;

    if constexpr (std::is_same_v<decltype(io), Reader&>) {
        nav.polys.resize(nav.polyCount);
        nav.verts.resize(nav.vertCount);
        nav.offMeshLinks.resize(nav.offMeshCount);
        nav.vehicles.resize(nav.vehicleCount);
    } else if (nav.polys.size() != nav.polyCount || nav.verts.size() != nav.vertCount
               || nav.offMeshLinks.size() != nav.offMeshCount
               || nav.vehicles.size() != nav.vehicleCount) return false;

    if (!Geometry(io, nav)) return false;
    for (auto& l : nav.offMeshLinks) {
        if (!Point(io, l.start) || !Point(io, l.end)
            || !Fields(io, l.startPoly, l.endPoly, l.radius, l.takeoffSpeed, l.flags,
                       l.type, l.bidirectional, l.vehicleIdx)
            || l.startPoly >= nav.polyCount || l.endPoly >= nav.polyCount
            || l.radius < 0 || l.takeoffSpeed < 0 || l.bidirectional > 1
            || l.type > uint8_t(OffMeshType::VehicleBoard)
            || l.vehicleIdx < -1 || l.vehicleIdx >= nav.vehicleCount) return false;
    }
    for (auto& v : nav.vehicles) {
        if (!Fields(io, v.bspModelIndex, v.polyCount, v.vertCount)
            || v.bspModelIndex < 0 || v.polyCount > kMaxVehiclePolys || v.vertCount > kMaxVehicleVerts
            || !Point(io, v.localMins) || !Point(io, v.localMaxs) || !Point(io, v.dockWorldPos)
            || !Fields(io, v.dockWorldPoly, v.deckLocalPoly)
            || v.dockWorldPoly >= nav.polyCount || v.deckLocalPoly >= v.polyCount
            || !Geometry(io, v)) return false;
    }
    return true;
}

int Cell(float x, float lo, float inv) {
    return int(std::clamp((double(x) - lo) * inv, 0.0, double(kSpatialGridDim - 1)));
}

bool RegularPath(const std::string& path, bool creating) {
    if (path.empty() || path.find('\0') != std::string::npos) return false;
    std::error_code ec;
    auto s = std::filesystem::symlink_status(path, ec);
    return std::filesystem::is_regular_file(s)
        || (creating && s.type() == std::filesystem::file_type::not_found);
}
} // namespace

bool SerializeNavMesh(const NavMeshData& nav, std::vector<uint8_t>& out, std::string* err) {
    std::vector<uint8_t> bytes;
    Writer writer{bytes};
    if (!Mesh(writer, nav) || bytes.size() > kFileCap) return Fail(err, "Invalid RZNV mesh");
    out.swap(bytes);
    return true;
}

bool DeserializeNavMesh(const uint8_t* data, size_t size, NavMeshData& out, std::string* err) {
    if (!data || size > kFileCap) return Fail(err, "Invalid RZNV input size or pointer");
    Reader reader{data, size};
    NavMeshData candidate;
    if (!Mesh(reader, candidate)) return Fail(err, "Malformed or truncated RZNV v1 mesh");
    if (reader.remaining) return Fail(err, "Trailing RZNV bytes");
    BuildSpatialGrid(candidate);
    out = std::move(candidate);
    return true;
}

bool SaveNavMeshFile(const std::string& path, const NavMeshData& nav, std::string* err) {
    std::vector<uint8_t> bytes;
    if (!SerializeNavMesh(nav, bytes, err)) return false;
    return nav_file::Save(path, bytes, err);
}

bool LoadNavMeshFile(const std::string& path, NavMeshData& out, std::string* err) {
    std::vector<uint8_t> bytes;
    if (!nav_file::Load(path, kFileCap, bytes, err)) return false;
    return DeserializeNavMesh(bytes.data(), bytes.size(), out, err);
}

bool nav_file::Save(const std::string& path, const std::vector<uint8_t>& bytes, std::string* err) {
    if (!RegularPath(path, true)) return Fail(err, "Invalid destination");
    // Exclusive creation avoids following a pre-existing staging symlink.
    // Replace the directory entry only after a complete write and close.
    const std::string staging = path + ".tmp";
    std::FILE* file = std::fopen(staging.c_str(), "wbx");
    if (!file) return Fail(err, "Cannot create staging file");
    bool written = std::fwrite(bytes.data(), 1, bytes.size(), file) == bytes.size();
    if (std::fclose(file) == 0 && written && std::rename(staging.c_str(), path.c_str()) == 0)
        return true;
    if (std::remove(staging.c_str()) != 0) return Fail(err, "Cannot remove failed staging file");
    return Fail(err, "Cannot write or replace file");
}

bool nav_file::Load(const std::string& path, size_t cap, std::vector<uint8_t>& bytes, std::string* err) {
    if (path.empty() || path.find('\0') != path.npos) return Fail(err, "Invalid path");
    const int fd = ::open(path.c_str(), O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC);
    if (fd < 0) return Fail(err, "Expected regular file");
    struct ScopedFd {
        int id;
        ~ScopedFd() { ::close(id); }
    } guard{fd};
    struct stat st{};
    if (::fstat(fd, &st) != 0 || !S_ISREG(st.st_mode) || st.st_size <= 0
        || static_cast<uint64_t>(st.st_size) > cap)
        return Fail(err, "Invalid file size or type");
    const size_t expected = static_cast<size_t>(st.st_size);
    bytes.resize(expected);
    size_t total = 0;
    while (total < expected) {
        const ssize_t n = ::read(fd, bytes.data() + total, expected - total);
        if (n < 0) {
            if (errno == EINTR) continue;
            return Fail(err, "Cannot read file");
        }
        if (n == 0) return Fail(err, "File size changed during read");
        total += static_cast<size_t>(n);
    }
    uint8_t extra = 0;
    return ::read(fd, &extra, 1) == 0 || Fail(err, "Cannot verify end of file");
}

void BuildSpatialGrid(NavMeshData& nav) {
    auto& g = nav.spatialGrid;
    g.entryCount = 0;
    g.cellCount.fill(0);
    if (!nav.vertCount || !nav.polyCount) return;
    g.mins = g.maxs = nav.verts.front();
    for (auto v : nav.verts) {
        g.mins = {std::min(g.mins.x,v.x), std::min(g.mins.y,v.y), std::min(g.mins.z,v.z)};
        g.maxs = {std::max(g.maxs.x,v.x), std::max(g.maxs.y,v.y), std::max(g.maxs.z,v.z)};
    }
    auto visit = [&](uint16_t i, auto emit) {
        const auto& p = nav.polys[i];
        int x0 = kSpatialGridDim, y0 = x0, x1 = 0, y1 = 0;
        for (int e = 0; e < p.vertCount; ++e) {
            auto v = nav.verts[p.verts[e]];
            int x = Cell(v.x, g.mins.x, g.invCellX), y = Cell(v.y, g.mins.y, g.invCellY);
            x0 = std::min(x0,x); x1 = std::max(x1,x);
            y0 = std::min(y0,y); y1 = std::max(y1,y);
        }
        for (int y = y0; y <= y1; ++y)
            for (int x = x0; x <= x1; ++x) emit(y * kSpatialGridDim + x);
    };
    // Coarsen until every overlapping polygon fits, even for stacked floors.
    for (int dim = kSpatialGridDim; ; dim /= 2) {
        g.invCellX = static_cast<float>(dim / std::max(1.0, double(g.maxs.x) - g.mins.x));
        g.invCellY = static_cast<float>(dim / std::max(1.0, double(g.maxs.y) - g.mins.y));
        g.cellCount.fill(0);
        g.entryCount = 0;
        for (uint16_t i = 0; i < nav.polyCount && g.entryCount <= kSpatialGridMaxEntries; ++i)
            visit(i, [&](int c) { ++g.cellCount[c]; ++g.entryCount; });
        if (g.entryCount <= kSpatialGridMaxEntries) break;
    }
    uint32_t start = 0;
    for (int c = 0; c < kSpatialGridCells; ++c) {
        g.cellStart[c] = start;
        start += g.cellCount[c];
        g.cellCount[c] = 0;
    }
    for (uint16_t i = 0; i < nav.polyCount; ++i)
        visit(i, [&](int c) { g.entries[g.cellStart[c] + g.cellCount[c]++] = i; });
}

// FNV-1a over little-endian mesh fields at their serialized widths, before ghost augmentation.
uint32_t ComputeNavHash(const NavMeshData& nav) {
    uint32_t hash = 2166136261u;
    auto mix = [&](auto value) {
        for (size_t i = 0; i < sizeof(value); ++i) {
            hash = (hash ^ (value & 0xffu)) * 16777619u;
            value >>= 8;
        }
    };
    auto point = [&](Vec3 p) {
        mix(std::bit_cast<uint32_t>(p.x));
        mix(std::bit_cast<uint32_t>(p.y));
        mix(std::bit_cast<uint32_t>(p.z));
    };
    mix(nav.bspChecksum);
    mix(nav.polyCount);
    mix(nav.vertCount);
    mix(nav.offMeshCount);
    for (const auto& poly : nav.polys) {
        point(poly.center);
        mix(poly.flags);
        mix(poly.area);
        mix(poly.vertCount);
        for (int e = 0; e < poly.vertCount && e < kMaxVertsPerPoly; ++e) mix(poly.neighbors[e]);
    }
    for (const auto& link : nav.offMeshLinks) {
        point(link.start);
        point(link.end);
        mix(link.startPoly);
        mix(link.endPoly);
        mix(link.type);
        mix(link.bidirectional);
    }
    return hash;
}

bool IsPointInPoly2D(const NavMeshData& nav, uint16_t idx, float x, float y, float eps) {
    if (idx >= nav.polyCount) return false;
    const auto& p = nav.polys[idx];
    bool positive = false, negative = false;
    for (int i = 0; i < p.vertCount; ++i) {
        auto a = nav.verts[p.verts[i]], b = nav.verts[p.verts[(i+1) % p.vertCount]];
        double dx = double(b.x) - a.x, dy = double(b.y) - a.y;
        double side = dx * (double(y)-a.y) - dy * (double(x)-a.x);
        double tol = eps * std::sqrt(dx*dx + dy*dy);
        positive |= side > tol;
        negative |= side < -tol;
        if (positive && negative) return false;
    }
    return positive || negative;
}

// Interpolate the center fan, including intermediate vertices on split sides.
float PolyHeightAt(const NavMeshData& nav, const NavPoly& poly, Vec3 point) {
    auto cross = [](Vec3 a, Vec3 b) { return a.x*b.y-a.y*b.x; };
    Vec3 offset = point-poly.center;
    for (int i = 0; i < poly.vertCount; ++i) {
        Vec3 a = nav.verts[poly.verts[i]]-poly.center;
        Vec3 b = nav.verts[poly.verts[(i+1)%poly.vertCount]]-poly.center;
        float area = cross(a,b);
        if (!area) continue;
        float u = cross(offset,b)/area, v = cross(a,offset)/area;
        if (u >= -1e-5f && v >= -1e-5f)
            return poly.center.z+u*a.z+v*b.z;
    }
    return poly.center.z;
}

uint16_t LocatePoly(const NavMeshData& nav, const Vec3& pos, float maxZDelta) {
    if (!std::isfinite(pos.x) || !std::isfinite(pos.y) || !std::isfinite(pos.z)) return kInvalidPoly;
    const auto& g = nav.spatialGrid;
    uint16_t best = kInvalidPoly;
    float dz = maxZDelta;
    // A feet position below a ledge must not snap through its solid underside.
    auto inRange = [&](float floor) {
        return floor-pos.z <= kStepHeight && std::abs(floor-pos.z) <= maxZDelta;
    };
    auto check = [&](uint16_t i) {
        float floor = PolyHeightAt(nav,nav.polys[i],pos);
        float z = std::abs(floor-pos.z);
        if (inRange(floor) && (best == kInvalidPoly || z < dz - 1e-3f)
            && IsPointInPoly2D(nav, i, pos.x, pos.y)) {
            best = i;
            dz = z;
        }
    };
    if (g.entryCount) {
        int c = Cell(pos.y,g.mins.y,g.invCellY)*kSpatialGridDim + Cell(pos.x,g.mins.x,g.invCellX);
        for (unsigned j = 0; j < g.cellCount[c]; ++j) check(g.entries[g.cellStart[c]+j]);
    } else {
        for (uint16_t i = 0; i < nav.polyCount; ++i) check(i);
    }
    if (best != kInvalidPoly) return best;

    // Allow one hull radius beyond a real edge, never snap across large gaps.
    float nearest = std::numeric_limits<float>::infinity();
    auto checkEdge = [&](uint16_t i) {
        const auto& p = nav.polys[i];
        for (int e = 0; e < p.vertCount; ++e) {
            Vec3 a = nav.verts[p.verts[e]], edge = nav.verts[p.verts[(e+1)%p.vertCount]]-a;
            edge.z = 0;
            float t = std::clamp((pos-a).dot(edge)/std::max(edge.lengthSq(),1e-8f),0.f,1.f);
            Vec3 closest = a+edge*t, delta = pos-closest;
            float d = delta.x*delta.x + delta.y*delta.y;
            if (d < nearest && d <= kPlayerRadius*kPlayerRadius && inRange(PolyHeightAt(nav,p,closest))) {
                best = i;
                nearest = d;
            }
        }
    };
    if (g.entryCount) {
        const int rx = std::max(1, static_cast<int>(std::ceil(kPlayerRadius * g.invCellX)));
        const int ry = std::max(1, static_cast<int>(std::ceil(kPlayerRadius * g.invCellY)));
        const int cx = Cell(pos.x, g.mins.x, g.invCellX);
        const int cy = Cell(pos.y, g.mins.y, g.invCellY);
        const int x0 = std::max(0, cx - rx), x1 = std::min(kSpatialGridDim - 1, cx + rx);
        const int y0 = std::max(0, cy - ry), y1 = std::min(kSpatialGridDim - 1, cy + ry);
        for (int y = y0; y <= y1; ++y)
            for (int x = x0; x <= x1; ++x) {
                const int c = y * kSpatialGridDim + x;
                for (unsigned j = 0; j < g.cellCount[c]; ++j) checkEdge(g.entries[g.cellStart[c]+j]);
            }
    } else {
        for (uint16_t i = 0; i < nav.polyCount; ++i) checkEdge(i);
    }
    return best;
}

uint16_t LocateNearestRecoverPoly(const NavMeshData& nav, const uint16_t* polyFlags,
                                  const Vec3& pos, float maxHoriz,
                                  float maxBelow, float maxAbove) {
    if (!polyFlags || !std::isfinite(pos.x) || !std::isfinite(pos.y) || !std::isfinite(pos.z))
        return kInvalidPoly;
    const auto& g = nav.spatialGrid;
    const float maxHorizSq = maxHoriz * maxHoriz;
    uint16_t best = kInvalidPoly;
    float bestScore = std::numeric_limits<float>::infinity();
    auto check = [&](uint16_t i) {
        if (i >= nav.polyCount || !(polyFlags[i] & Passable) ||
            (polyFlags[i] & (LethalHazard | BlockedDoor | BlockedBreakable))) return;
        const auto& p = nav.polys[i];
        const float dz = p.center.z - pos.z;
        if (dz < -maxBelow || dz > maxAbove) return;
        float d2 = 0.f;
        if (!IsPointInPoly2D(nav, i, pos.x, pos.y)) {
            d2 = std::numeric_limits<float>::infinity();
            for (int e = 0; e < p.vertCount; ++e) {
                Vec3 a = nav.verts[p.verts[e]], edge = nav.verts[p.verts[(e + 1) % p.vertCount]] - a;
                edge.z = 0;
                const float t = std::clamp((pos - a).dot(edge) / std::max(edge.lengthSq(), 1e-8f), 0.f, 1.f);
                const Vec3 delta = pos - (a + edge * t);
                d2 = std::min(d2, delta.x * delta.x + delta.y * delta.y);
            }
        }
        if (d2 > maxHorizSq) return;
        const float score = d2 + dz * dz;
        if (score < bestScore) { bestScore = score; best = i; }
    };
    if (g.entryCount) {
        const int rx = std::max(1, static_cast<int>(std::ceil(maxHoriz * g.invCellX)));
        const int ry = std::max(1, static_cast<int>(std::ceil(maxHoriz * g.invCellY)));
        const int cx = Cell(pos.x, g.mins.x, g.invCellX);
        const int cy = Cell(pos.y, g.mins.y, g.invCellY);
        const int x0 = std::max(0, cx - rx), x1 = std::min(kSpatialGridDim - 1, cx + rx);
        const int y0 = std::max(0, cy - ry), y1 = std::min(kSpatialGridDim - 1, cy + ry);
        for (int y = y0; y <= y1; ++y)
            for (int x = x0; x <= x1; ++x) {
                const int c = y * kSpatialGridDim + x;
                for (unsigned j = 0; j < g.cellCount[c]; ++j) check(g.entries[g.cellStart[c] + j]);
            }
    } else {
        for (uint16_t i = 0; i < nav.polyCount; ++i) check(i);
    }
    return best;
}

bool GetSharedPortal(const NavMeshData& nav, uint16_t a, uint16_t b,
                     Vec3& left, Vec3& right, float& width) {
    if (a >= nav.polyCount || b >= nav.polyCount) return false;
    const auto& p = nav.polys[a];
    for (int e = 0; e < p.vertCount; ++e) {
        if (p.neighbors[e] != b) continue;
        left = nav.verts[p.verts[e]];
        right = nav.verts[p.verts[(e+1)%p.vertCount]];
        width = (right-left).length2D();
        return true;
    }
    return false;
}

} // namespace reze::bot_brain
