#include "demo_recorder.h"
#include "ghost_io.h"
#include "nav_io.h"

#include <algorithm>
#include <filesystem>
#include <memory>

namespace reze::bot_brain::demo_recorder {
namespace {

template<class T, size_t N>
struct Ring {
    std::array<T, N> data{};
    size_t next = 0, count = 0;
    bool overwritten = false;

    void Append(const T& item) {
        data[next] = item;
        next = (next + 1) % N;
        if (count < N) ++count;
        else overwritten = true;
    }

    void CopyTo(std::vector<T>& out) const {
        out.reserve(count);
        if (count == N) out.insert(out.end(), data.begin() + next, data.end());
        out.insert(out.end(), data.begin(), data.begin() + next);
    }
};

struct State {
    Ring<DemoSample, kMaxDemoSamples> samples;
    Ring<DemoEvent, kMaxDemoEvents> events;
    std::string dir, map;
    uint32_t checksum = 0;
    int player = 0, userId = 0;
    double startTime = -1, lastSample = -1;
    bool active = false;
};
std::unique_ptr<State> state;

bool Alive(int id) {
    return engine::IsPlayerConnected(id) && engine::IsPlayerAlive(id);
}

bool Save(const State& s, std::string* out) {
    namespace fs = std::filesystem;
    fs::path dir(s.dir);
    std::error_code ec;
    for (auto part : {"addons", "reze", "demos"}) {
        dir /= part;
        fs::create_directories(dir, ec);
        if (ec || fs::symlink_status(dir, ec).type() != fs::file_type::directory) return false;
    }
    static uint64_t counter = 0;
    fs::path path;
    do {
        path = dir / (s.map + "_" + std::to_string(++counter) + ".rezedemo");
        const auto status = fs::symlink_status(path, ec);
        if (status.type() == fs::file_type::not_found) break;
        if (ec || !fs::is_regular_file(status)) return false;
    } while (true);

    DemoRecording demo;
    demo.bspChecksum = s.checksum;
    s.map.copy(demo.mapName, sizeof(demo.mapName) - 1);
    s.samples.CopyTo(demo.samples);
    s.events.CopyTo(demo.events);
    if (s.samples.overwritten)
        std::erase_if(demo.events, [&](const auto& e) { return e.timeSec < demo.samples.front().timeSec; });
    if (!SaveDemoFile(path.string(), demo)) return false;
    if (out) *out = path.string();
    return true;
}
} // namespace

bool IsSafeMapName(std::string_view name) {
    return !name.empty() && name.size() <= 128 && name.find("..") == name.npos &&
        std::all_of(name.begin(), name.end(), [](char c) {
            return (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') ||
                   (c >= '0' && c <= '9') || c == '.' || c == '_' || c == '-';
        });
}

bool Start(const std::string& dir, const std::string& map, uint32_t checksum, int id) {
    if (IsRecording() || !IsSafeMapName(map) || dir.empty() || dir.find('\0') != dir.npos ||
        id < 0 || id > kMaxPlayers) return false;
    if (!id) {
        for (int i = 1; i <= kMaxPlayers; ++i) {
            if (Alive(i) && !engine::IsPlayerBot(i)) {
                id = i;
                break;
            }
        }
    }
    if (!id || !Alive(id)) return false;
    state = std::make_unique<State>();
    state->dir = dir;
    state->map = map;
    state->checksum = checksum;
    state->player = id;
    state->userId = engine::GetPlayerUserId(id);
    state->active = true;
    return true;
}

void Sample(double now, const NavMeshData* nav) {
    if (!IsRecording() || !std::isfinite(now)) return;
    auto& s = *state;
    if (s.lastSample >= 0 && now - s.lastSample < .05 - 1e-9) return;
    const int id = s.player;
    if (!Alive(id) || engine::GetPlayerUserId(id) != s.userId) return;
    DemoSample sample;
    const int flags = engine::GetPlayerFlags(id);
    sample.feetPos = engine::GetPlayerOrigin(id);
    sample.feetPos.z -= ((flags & (1 << 14)) ? kCrouchHeight : kStandHeight) / 2;
    sample.vel = engine::GetPlayerVelocity(id);
    const auto angles = engine::GetPlayerViewAngles(id);
    if (!FinitePosition(sample.feetPos) || !FinitePosition(sample.vel) || !FinitePosition(angles)) return;
    sample.yawDeg = angles.y;
    sample.pitchDeg = angles.x;
    sample.team = static_cast<uint8_t>(engine::GetPlayerTeam(id));
    sample.polyRef = nav ? LocatePoly(*nav, sample.feetPos, 96.f) : kInvalidPoly;
    if (flags & (1 << 9)) sample.flags |= FlagOnGround;
    if (flags & (1 << 4)) sample.flags |= FlagInWater;
    if (engine::GetPlayerMoveType(id) == 5) sample.flags |= FlagOnLadder;
    const int buttons = engine::GetPlayerButtons(id);
    constexpr DemoButtonBits bits[]{BtnAttack, BtnJump, BtnDuck, BtnForward, BtnBack, BtnUse,
                                    BtnLeft, BtnRight};
    constexpr int shifts[]{0, 1, 2, 3, 4, 5, 9, 10};
    for (size_t i = 0; i < std::size(bits); ++i)
        if (buttons & (1 << shifts[i])) sample.buttons |= bits[i];
    if (s.startTime < 0) s.startTime = now;
    sample.timeSec = static_cast<float>(now - s.startTime);
    s.lastSample = now;
    s.samples.Append(sample);
}

void RecordEvent(double now, DemoEventType type, int32_t entityId, uint16_t polyRef,
                 Vec3 pos, std::string_view targetname) {
    if (!IsRecording() || !std::isfinite(now) || !FinitePosition(pos)) return;
    auto& s = *state;
    if (s.startTime < 0) s.startTime = now;
    DemoEvent e;
    e.timeSec = static_cast<float>(std::max(0., now - s.startTime));
    e.type = static_cast<uint8_t>(type);
    e.entityId = entityId;
    e.polyRef = polyRef;
    e.pos = pos;
    if (!targetname.empty()) targetname.copy(e.targetname, sizeof(e.targetname) - 1);
    s.events.Append(e);
}

bool Stop(bool save, std::string* out, uint32_t* samples) {
    if (out) out->clear();
    if (samples) *samples = SampleCount();
    if (!IsRecording()) return false;
    auto stopped = std::move(state);
    stopped->active = false;
    return !save || !stopped->samples.count || Save(*stopped, out);
}

void Reset() { state.reset(); }
bool IsRecording() { return state && state->active; }
uint32_t SampleCount() { return state ? static_cast<uint32_t>(state->samples.count) : 0; }

} // namespace reze::bot_brain::demo_recorder
