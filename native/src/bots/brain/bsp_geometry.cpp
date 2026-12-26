#include "bsp_geometry.h"

#include <algorithm>
#include <bit>
#include <cerrno>
#include <charconv>
#include <cmath>
#include <cstring>
#include <fcntl.h>
#include <filesystem>
#include <span>
#include <sstream>
#include <string_view>
#include <sys/stat.h>
#include <unistd.h>

namespace reze::bot_brain {
namespace {

enum LumpId {
    LUMP_ENTITIES = 0, LUMP_PLANES = 1, LUMP_TEXTURES = 2, LUMP_VERTICES = 3,
    LUMP_TEXINFO = 6, LUMP_FACES = 7, LUMP_CLIPNODES = 9, LUMP_EDGES = 12,
    LUMP_SURFEDGES = 13, LUMP_MODELS = 14
};
struct Lump { int32_t offset, length; };
struct Header { int32_t version; Lump lumps[15]; };
struct TexInfo { float axes[8]; int32_t miptex, flags; };
struct Face {
    uint16_t plane;
    int16_t side;
    int32_t first;
    int16_t count, texture;
    uint8_t styles[4];
    int32_t light;
};
struct Edge { uint16_t v[2]; };
using SurfEdge = int32_t;
struct Model { Vec3 mins, maxs, origin; int32_t nodes[4], leaves, first, count; };
static_assert(std::endian::native == std::endian::little);
static_assert(sizeof(Header) == 124 && sizeof(BspClipPlane) == 20 && sizeof(Vec3) == 12);
static_assert(sizeof(TexInfo) == 40 && sizeof(Face) == 20 && sizeof(Edge) == 4);
static_assert(sizeof(SurfEdge) == 4 && sizeof(Model) == 64);

using Bytes = std::span<const uint8_t>;
constexpr size_t kTriangleLimit = 2000000;

bool Range(int32_t first, int32_t count, size_t size) {
    return first >= 0 && count >= 0 && size_t(first) <= size && size_t(count) <= size-size_t(first);
}

bool Finite(Vec3 v) {
    return std::isfinite(v.x) && std::isfinite(v.y) && std::isfinite(v.z);
}

// Lump offsets need not be naturally aligned.
template<class T>
bool Decode(Bytes bytes, std::vector<T>& records) {
    if (bytes.size() % sizeof(T)) return false;
    records.resize(bytes.size()/sizeof(T));
    if (!bytes.empty()) std::memcpy(records.data(), bytes.data(), bytes.size());
    return true;
}

int32_t ReadInt(Bytes bytes, size_t offset) {
    int32_t value;
    std::memcpy(&value, bytes.data()+offset, sizeof(value));
    return value;
}

SurfaceKind Classify(Bytes textures, int32_t index) {
    if (textures.size() < 4) return SurfaceKind::Solid;
    const auto count = ReadInt(textures, 0);
    if (!Range(index, 1, count > 0 ? size_t(count) : 0)
        || size_t(count) > (textures.size()-4)/4) return SurfaceKind::Solid;
    const auto offset = ReadInt(textures, 4+4*size_t(index));
    if (!Range(offset, 40, textures.size()) || size_t(offset) < 4+4*size_t(count))
        return SurfaceKind::Solid;
    std::string name;
    for (auto c : textures.subspan(size_t(offset), 16)) {
        if (!c) break;
        name.push_back(char(c >= 'A' && c <= 'Z' ? c+32 : c));
    }
    if (name == "sky") return SurfaceKind::Sky;
    if (name == "aaatrigger" || name == "hint" || name == "skip" || name == "origin"
        || name == "null" || name == "nodraw" || name == "bevel") return SurfaceKind::NonSolid;
    if (name == "clip" || name == "playerclip") return SurfaceKind::Clip;
    if (name.starts_with('!') || name.starts_with("water")) return SurfaceKind::Water;
    return SurfaceKind::Solid;
}

BspHullModel HullModel(const Model& m, int32_t index, Vec3 origin, bool water) {
    BspHullModel hull{index, m.mins, m.maxs, origin};
    std::copy_n(m.nodes, 4, hull.headnode);
    hull.solid = !water;
    hull.water = water;
    return hull;
}

struct Map {
    std::vector<Vec3> verts;
    std::vector<TexInfo> info;
    std::vector<Face> faces;
    std::vector<Edge> edges;
    std::vector<SurfEdge> winding;
    std::vector<Model> models;
    size_t remaining = kTriangleLimit;

    bool Read(const Bytes (&data)[15], BspCollisionData& col) {
        auto& planes = col.planes;
        if (!Decode(data[LUMP_PLANES], planes) || !Decode(data[LUMP_CLIPNODES], col.clipnodes)
            || !Decode(data[LUMP_VERTICES], verts)
            || !Decode(data[LUMP_TEXINFO], info) || !Decode(data[LUMP_FACES], faces)
            || !Decode(data[LUMP_EDGES], edges) || !Decode(data[LUMP_SURFEDGES], winding)
            || !Decode(data[LUMP_MODELS], models) || models.empty() || models.size() > 65536)
            return false;
        for (auto& p : planes)
            if (!Finite(p.normal) || !std::isfinite(p.dist)) return false;
        auto validNode = [&](int32_t node) {
            return node < 0 || size_t(node) < col.clipnodes.size();
        };
        for (const auto& node : col.clipnodes)
            if (node.planenum < 0 || size_t(node.planenum) >= planes.size()
                || !validNode(node.children[0]) || !validNode(node.children[1])) return false;
        for (auto v : verts) if (!Finite(v)) return false;
        for (auto& t : info)
            for (float x : t.axes) if (!std::isfinite(x)) return false;
        for (auto e : edges)
            if (e.v[0] >= verts.size() || e.v[1] >= verts.size()) return false;
        for (auto w : winding)
            if (size_t(std::abs(int64_t(w))) >= edges.size()) return false;
        for (auto& f : faces)
            if (f.plane >= planes.size() || (f.side != 0 && f.side != 1)
                || !Range(f.texture, 1, info.size()) || f.count < 3
                || !Range(f.first, f.count, winding.size())) return false;
        for (auto& m : models) {
            if (!Finite(m.mins) || !Finite(m.maxs) || !Finite(m.origin)
                || !Range(m.first, m.count, faces.size())) return false;
            for (int hull : {1, 3}) {
                // Geometry-only fixtures have no clip lump and zero-filled heads.
                if (col.clipnodes.empty() && m.nodes[hull] == 0) m.nodes[hull] = kContentsEmpty;
                if (!validNode(m.nodes[hull])) return false;
            }
        }
        col.solidModels.push_back(HullModel(models.front(), 0, {}, false));
        return true;
    }

    bool Triangulate(Bytes textures, BspGeometry& g) {
        g.worldMins = models.front().mins;
        g.worldMaxs = models.front().maxs;
        for (size_t i = 0; i < models.size(); ++i) {
            const auto& m = models[i];
            // BSP compilers already shift origin-brush geometry into the model frame.
            if (i) g.subModels.push_back({int32_t(i), m.mins, m.maxs, m.origin, {}});
            auto& dst = i ? g.subModels.back().triangles : g.worldTriangles;
            for (int j = 0; j < m.count; ++j) {
                const auto& f = faces[size_t(m.first+j)];
                if (size_t(f.count-2) > remaining) return false;
                remaining -= size_t(f.count-2);
                auto kind = Classify(textures, info[size_t(f.texture)].miptex);
                if (kind == SurfaceKind::Sky || kind == SurfaceKind::NonSolid) continue;
                auto point = [&](int k) {
                    const auto w = winding[size_t(f.first+k)];
                    return verts[edges[size_t(std::abs(w))].v[w < 0]];
                };
                Vec3 n = g.collision.planes[f.plane].normal.normalized() * (f.side ? -1.f : 1.f);
                if (!Finite(n) || n.lengthSq() < 0.9f) return false;
                for (int k = 2; k < f.count; ++k)
                    dst.push_back({point(0), point(k-1), point(k), n, kind});
            }
        }
        return true;
    }
};

struct Scanner {
    std::string_view text;
    char Peek() {
        for (;;) {
            auto pos = text.find_first_not_of(" \r\n\t");
            if (pos == text.npos) return 0;
            text.remove_prefix(pos);
            if (!text.starts_with("//")) return text.front();
            text.remove_prefix(std::min(text.find('\n'), text.size()));
        }
    }
    bool Quoted(std::string_view& token) {
        if (Peek() != '"') return false;
        text.remove_prefix(1);
        size_t end = text.find('"');
        if (end == text.npos || end > 65536) return false;
        token = text.substr(0, end);
        text.remove_prefix(end+1);
        return true;
    }
};

bool Entities(Bytes bytes, BspGeometry& g, Map& map) {
    if (bytes.empty()) return true;
    Scanner scan{{reinterpret_cast<const char*>(bytes.data()), bytes.size()}};
    size_t count = 0;
    while (scan.Peek()) {
        if (scan.Peek() != '{' || ++count > 65536) return false;
        scan.text.remove_prefix(1);
        BspEntityVolume e;
        std::string_view key, value, model;
        bool hasOrigin = false, solid = true, waterSkin = false;
        int32_t spawnflags = 0;
        float distance = 0.f, dmg = 0.f;
        Vec3 angles{};
        while (scan.Peek() != '}') {
            if (!scan.Quoted(key) || !scan.Quoted(value)) return false;
            if (key == "classname") e.classname = value;
            if (key == "target") e.target = value;
            if (key == "targetname") e.targetname = value;
            if (key == "model") model = value;
            if (key == "skin") waterSkin = value == "-3";
            if (key == "solid") solid = value != "0";
            if (key == "spawnflags") {
                const char* sfEnd = value.data() + value.size();
                auto sfRes = std::from_chars(value.data(), sfEnd, spawnflags);
                if (sfRes.ec != std::errc{} || sfRes.ptr != sfEnd) spawnflags = 0;
            }
            if (key == "distance") {
                std::istringstream input{std::string(value)};
                if (!(input >> distance) || !std::isfinite(distance)) distance = 0.f;
            }
            if (key == "dmg") {
                std::istringstream input{std::string(value)};
                if (!(input >> dmg) || !std::isfinite(dmg)) dmg = 0.f;
            }
            if (key == "angles") {
                std::istringstream input{std::string(value)};
                if (!(input >> angles.x >> angles.y >> angles.z) || !Finite(angles)) angles = {};
            }
            if (key == "origin") {
                std::istringstream input{std::string(value)};
                if (!(input >> e.origin.x >> e.origin.y >> e.origin.z) || !Finite(e.origin))
                    return false;
                hasOrigin = true;
            }
        }
        scan.text.remove_prefix(1);
        const auto& name = e.classname;
        if (name == "info_player_start" || name == "info_player_counterterrorist"
            || name == "info_player_deathmatch") g.spawnPoints.push_back(e.origin);
        if (name == "info_teleport_destination") g.teleportTargets.push_back(e);
        if (!model.starts_with('*')) continue;
        const char* end = model.data()+model.size();
        auto result = std::from_chars(model.data()+1, end, e.modelIndex);
        if (result.ec != std::errc{} || result.ptr != end || e.modelIndex < 1
            || size_t(e.modelIndex) > g.subModels.size()) return false;
        const auto& sub = g.subModels[size_t(e.modelIndex-1)];
        if (!hasOrigin) e.origin = sub.origin;
        e.mins = sub.mins+e.origin;
        e.maxs = sub.maxs+e.origin;
        if (!Finite(e.mins) || !Finite(e.maxs)) return false;
        if (name == "trigger_teleport") g.teleports.push_back(e);
        if (name == "trigger_hurt" && (spawnflags & 2) == 0 && dmg >= 100.f)
            g.lethalHazards.push_back(e);
        if (name == "func_ladder") g.ladders.push_back(e);
        if (name == "func_train" || name == "func_tracktrain" || name == "func_plat")
            g.vehicles.push_back(e);
        if (name == "func_button" || name == "func_breakable" || name == "trigger_multiple"
            || name == "func_tracktrain" || name == "func_train" || name == "func_vehicle"
            || name == "func_plat") g.objectives.push_back(e);
        const bool water = name == "func_water" || (name == "func_illusionary" && waterSkin);
        const bool solidConveyor = name == "func_conveyor" && (spawnflags & 2) == 0;
        const float dx = e.maxs.x - e.mins.x, dy = e.maxs.y - e.mins.y, dz = e.maxs.z - e.mins.z;
        const bool walkableSlab = solid && dz <= 48.f && std::min(dx, dy) >= 48.f && dz < std::min(dx, dy);
        if (water || (solid && (name == "func_wall" || solidConveyor))
            || (name == "func_breakable" && walkableSlab)) {
            auto& hulls = water ? g.collision.waterModels : g.collision.solidModels;
            hulls.push_back(HullModel(map.models[size_t(e.modelIndex)], e.modelIndex, e.origin, water));
            if (sub.triangles.size() > map.remaining) return false;
            map.remaining -= sub.triangles.size();
            for (auto t : sub.triangles) {
                if (water) t.kind = SurfaceKind::Water;
                else if (name != "func_wall") t.kind = SurfaceKind::Solid;
                t.a = t.a+e.origin;
                t.b = t.b+e.origin;
                t.c = t.c+e.origin;
                if (!Finite(t.a) || !Finite(t.b) || !Finite(t.c)) return false;
                g.worldTriangles.push_back(t);
            }
        } else if (solid && name == "func_door_rotating" && (spawnflags & (64 | 128)) != 0
                   && std::abs(distance) >= 60.f && (sub.maxs.z - sub.mins.z) >= 96.f) {
            // Model falling-pillar drawbridges in their rotated open pose without
            // adding the closed vertical clip hull to collision.solidModels.
            const Vec3 movedir = (spawnflags & 64) ? Vec3{0.f, 0.f, 1.f} : Vec3{1.f, 0.f, 0.f};
            const float sign = (spawnflags & 2) ? -1.f : 1.f;
            const Vec3 openAng = angles + movedir * (distance * sign);
            constexpr float kDegToRad = 3.14159265358979323846f / 180.f;
            const float sp = std::sin(openAng.x * kDegToRad), cp = std::cos(openAng.x * kDegToRad);
            const float sy = std::sin(openAng.y * kDegToRad), cy = std::cos(openAng.y * kDegToRad);
            const float sr = std::sin(openAng.z * kDegToRad), cr = std::cos(openAng.z * kDegToRad);
            const Vec3 fwd{cp * cy, cp * sy, -sp};
            const Vec3 left{sr * sp * cy - cr * sy, sr * sp * sy + cr * cy, sr * cp};
            const Vec3 up{cr * sp * cy + sr * sy, cr * sp * sy - sr * cy, cr * cp};
            auto rot = [&](Vec3 v) { return fwd * v.x + left * v.y + up * v.z; };
            // GoldSrc SV_ClipMoveToEntity uses hull[1] pre-expanded by kPlayerRadius
            // along local X/Y instead of kStandHeight * 0.5f, sinking feet when rotated.
            const float sinkZ = (kStandHeight * 0.5f - kPlayerRadius)
                * std::abs(std::sin(distance * kDegToRad));
            const Vec3 sink{0.f, 0.f, sinkZ};
            if (sub.triangles.size() > map.remaining) return false;
            map.remaining -= sub.triangles.size();
            for (auto t : sub.triangles) {
                t.kind = SurfaceKind::Solid;
                t.a = e.origin + rot(t.a) - sink;
                t.b = e.origin + rot(t.b) - sink;
                t.c = e.origin + rot(t.c) - sink;
                t.normal = rot(t.normal).normalized();
                if (!Finite(t.a) || !Finite(t.b) || !Finite(t.c) || !Finite(t.normal)) return false;
                g.worldTriangles.push_back(t);
            }
        }
    }
    return true;
}

} // namespace

bool LoadBspGeometry(const std::string& path, BspGeometry& out, std::string* err) {
    auto fail = [&](const char* reason) {
        if (err) *err = reason;
        return false;
    };
    if (path.empty() || path.find('\0') != path.npos) return fail("Invalid BSP path");
    const int fd = ::open(path.c_str(), O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC);
    if (fd < 0) return fail("Expected a regular BSP file");
    struct ScopedFd {
        int id;
        ~ScopedFd() { ::close(id); }
    } guard{fd};
    struct stat st{};
    if (::fstat(fd, &st) != 0 || !S_ISREG(st.st_mode)
        || st.st_size < static_cast<off_t>(sizeof(Header))
        || static_cast<uint64_t>(st.st_size) > 128u * 1024u * 1024u)
        return fail("Cannot open BSP or invalid size (128 MiB maximum)");
    const size_t expected = static_cast<size_t>(st.st_size);
    std::vector<uint8_t> bytes(expected);
    size_t total = 0;
    while (total < expected) {
        const ssize_t n = ::read(fd, bytes.data() + total, expected - total);
        if (n < 0) {
            if (errno == EINTR) continue;
            return fail("Short BSP read");
        }
        if (n == 0) return fail("BSP file size changed during read");
        total += static_cast<size_t>(n);
    }
    uint8_t extra = 0;
    if (::read(fd, &extra, 1) > 0) return fail("BSP file grew during read");
    Header header;
    std::memcpy(&header, bytes.data(), sizeof(header));
    if (header.version != 30) return fail("Expected GoldSrc BSP v30");
    Bytes data[15];
    for (size_t i = 0; i < 15; ++i) {
        auto [start, length] = header.lumps[i];
        if (!Range(start, length, bytes.size()) || (length && size_t(start) < sizeof(Header)))
            return fail("Invalid BSP lump range");
        if (!length) continue;
        for (size_t j = 0; j < i; ++j) {
            auto prev = header.lumps[j];
            if (prev.length && start < prev.offset+prev.length && prev.offset < start+length)
                return fail("Overlapping BSP lumps");
        }
        data[i] = Bytes(bytes).subspan(size_t(start), size_t(length));
    }
    Map map;
    BspGeometry g;
    if (!map.Read(data, g.collision) || !map.Triangulate(data[LUMP_TEXTURES], g))
        return fail("Invalid BSP geometry or excessive triangle count");
    if (!Entities(data[LUMP_ENTITIES], g, map)) return fail("Invalid BSP entity data");
    g.collision.hasClipnodes = !g.collision.clipnodes.empty() && !g.collision.solidModels.empty();
    g.mapName = std::filesystem::path(path).stem().string();
    g.checksum = 2166136261u;
    for (auto byte : bytes) g.checksum = (g.checksum ^ byte)*16777619u;
    out = std::move(g);
    return true;
}

} // namespace reze::bot_brain
