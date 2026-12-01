#include "bots/bot_telemetry_internal.h"

#include <cerrno>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <limits>
#include <stdexcept>
#include <utility>
#include <unistd.h>

namespace reze::bot_telemetry::detail {
namespace {

uint64_t Hash(const unsigned char* bytes, size_t size,
              uint64_t hash = 14695981039346656037ull) {
    for (size_t i = 0; i < size; ++i)
        hash = (hash ^ bytes[i]) * 1099511628211ull;
    return hash;
}

} // namespace

uint64_t Fingerprint(const std::string& path) {
    std::ifstream file(path, std::ios::binary);
    if (!file) throw std::runtime_error("cannot read map fingerprint: " + path);
    std::array<unsigned char, 65536> buffer{};
    uint64_t hash = 14695981039346656037ull;
    size_t total = 0;
    while (file) {
        file.read(reinterpret_cast<char*>(buffer.data()), buffer.size());
        const auto count = size_t(file.gcount());
        total += count;
        if (total > 512 * 1024 * 1024)
            throw std::runtime_error("BSP exceeds fingerprint size limit");
        hash = Hash(buffer.data(), count, hash);
    }
    if (!file.eof()) throw std::runtime_error("BSP fingerprint read failed");
    return hash;
}

namespace {

void Put32(std::vector<unsigned char>& bytes, uint32_t value) {
    for (int i = 0; i < 4; ++i)
        bytes.push_back(static_cast<unsigned char>(value >> (8 * i)));
}

void Put64(std::vector<unsigned char>& bytes, uint64_t value) {
    Put32(bytes, uint32_t(value));
    Put32(bytes, uint32_t(value >> 32));
}

void PutFloat(std::vector<unsigned char>& bytes, float value) {
    uint32_t bits;
    static_assert(sizeof(bits) == sizeof(value));
    std::memcpy(&bits, &value, sizeof(bits));
    Put32(bytes, bits);
}

void PutVec(std::vector<unsigned char>& bytes, const Vec3& value) {
    PutFloat(bytes, value.x);
    PutFloat(bytes, value.y);
    PutFloat(bytes, value.z);
}

struct Reader {
    const std::vector<unsigned char>& bytes;
    size_t at = 0;

    uint32_t u32() {
        if (at + 4 > bytes.size()) throw std::runtime_error("truncated bot graph");
        uint32_t value = 0;
        for (int i = 0; i < 4; ++i) value |= uint32_t(bytes[at++]) << (8 * i);
        return value;
    }

    uint64_t u64() {
        const uint64_t low = u32();
        return low | (uint64_t(u32()) << 32);
    }

    float number() {
        const auto bits = u32();
        float value;
        std::memcpy(&value, &bits, sizeof(value));
        if (!std::isfinite(value)) throw std::runtime_error("non-finite bot graph value");
        return value;
    }

    Vec3 vec() {
        const float x = number();
        const float y = number();
        const float z = number();
        Vec3 value{x, y, z};
        if (!Finite(value)) throw std::runtime_error("out-of-range bot graph coordinate");
        return value;
    }

    float weight() {
        const float value = number();
        if (value < 0 || value > 100)
            throw std::runtime_error("out-of-range bot graph weight");
        return value;
    }
};

} // namespace

std::vector<unsigned char> Encode(const Graph& graph, uint64_t fingerprint) {
    std::vector<unsigned char> output;
    output.reserve(40 + graph.nodes.size() * 52 + graph.edges.size() * 24);
    Put32(output, 0x314E5A52); // RZN1, little endian, no compiler struct padding.
    Put32(output, 1);
    Put64(output, fingerprint);
    Put32(output, uint32_t(graph.nodes.size()));
    Put32(output, uint32_t(graph.edges.size()));
    Put32(output, graph.round);
    for (const auto& node : graph.nodes) {
        PutVec(output, node.pos);
        PutVec(output, node.aim);
        Put32(output, uint32_t(node.stage));
        Put32(output, node.zombie ? 1 : 0);
        for (float value :
             {node.defend, node.grenade, node.denial, node.grief, node.hazard})
            PutFloat(output, value);
    }
    for (const auto& edge : graph.edges) {
        Put32(output, edge.from);
        Put32(output, edge.to);
        Put32(output, uint32_t(edge.kind));
        PutFloat(output, edge.weight);
        Put32(output, edge.rounds);
        Put32(output, edge.lastRound);
    }
    Put64(output, Hash(output.data(), output.size()));
    return output;
}

Graph Decode(const std::vector<unsigned char>& bytes, uint64_t fingerprint) {
    if (bytes.size() < 36 || bytes.size() > kMaxFileBytes)
        throw std::runtime_error("invalid bot graph size");
    Reader reader{bytes};
    if (reader.u32() != 0x314E5A52 || reader.u32() != 1)
        throw std::runtime_error("unsupported bot graph format");
    if (reader.u64() != fingerprint)
        throw std::runtime_error("BSP changed; cached bot graph rejected");
    const uint32_t nodes = reader.u32();
    const uint32_t edges = reader.u32();
    if (nodes > 2500 || edges > 8000 ||
        bytes.size() != 36 + size_t(nodes) * 52 + size_t(edges) * 24)
        throw std::runtime_error("invalid bot graph counts");
    Graph graph;
    graph.round = reader.u32();
    if (graph.round >= std::numeric_limits<uint32_t>::max() - 100000)
        throw std::runtime_error("invalid bot graph round serial");
    for (uint32_t i = 0; i < nodes; ++i) {
        Node node;
        node.pos = reader.vec();
        node.aim = reader.vec();
        const auto stage = reader.u32();
        const auto zombie = reader.u32();
        if (stage > 4096 || zombie > 1)
            throw std::runtime_error("invalid bot graph stage/team");
        node.stage = int(stage);
        node.zombie = zombie != 0;
        node.defend = reader.weight();
        node.grenade = reader.weight();
        node.denial = reader.weight();
        node.grief = reader.weight();
        node.hazard = reader.weight();
        graph.nodes.push_back(node);
    }
    for (uint32_t i = 0; i < edges; ++i) {
        Edge edge;
        edge.from = reader.u32();
        edge.to = reader.u32();
        const auto kind = reader.u32();
        edge.weight = reader.weight();
        edge.rounds = reader.u32();
        edge.lastRound = reader.u32();
        if (edge.from >= nodes || edge.to >= nodes || edge.from == edge.to ||
            kind > uint32_t(bot_nav::NavEdgeKind::Swim) || edge.rounds > 65535 ||
            edge.lastRound > graph.round)
            throw std::runtime_error("invalid bot graph edge");
        const auto& from = graph.nodes[edge.from];
        const auto& to = graph.nodes[edge.to];
        if (from.stage != to.stage || from.zombie != to.zombie ||
            from.pos.distTo(to.pos) > 512)
            throw std::runtime_error("invalid bot graph connection");
        edge.kind = static_cast<bot_nav::NavEdgeKind>(kind);
        graph.edges.push_back(edge);
    }
    if (reader.u64() != Hash(bytes.data(), bytes.size() - 8))
        throw std::runtime_error("bot graph checksum mismatch");
    return graph;
}

} // namespace reze::bot_telemetry::detail
