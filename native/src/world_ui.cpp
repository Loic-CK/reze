// ReZE Native — 3D World-Space Boss UI Pool (pure C++20, zero SDK headers)
//
// Manages pooled info_target sprite entities for:
//   1. Floating 3D Boss HP Bar (`sprites/reze_boss_hp.spr`, 21 frames 0..20)
//   2. Globally-aggregated 0.25s-bucketed 3D Damage Popups (`sprites/reze_dmg_digits.spr`)
//
// Per-player visibility (3D Boss UI opt-out) and per-viewer horizontal digit
// billboarding are evaluated in O(1) from Metamod's AddToFullPack / Post hooks.

#include "engine_api.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <filesystem>
#include <string>
#include <vector>

namespace reze::world_ui {

namespace {

constexpr const char* kBossHpSprite = "sprites/reze_boss_hp.spr";
constexpr const char* kDmgDigitSprite = "sprites/reze_dmg_digits.spr";
constexpr int kRenderTransAlpha = 4;
constexpr int kRenderTransAdd = 5;

constexpr int kMaxEntityLookup = 4096;
constexpr int kMaxBossBars = 8;
constexpr int kMaxDmgPopups = 8;
constexpr size_t kMaxPendingBuckets = static_cast<size_t>(kMaxDmgPopups * 2);
constexpr int kMaxDigitsPerPopup = 4;
constexpr double kAggWindowSec = 0.25;
constexpr double kPopupDurationSec = 0.90;
constexpr float kDamageRiseUnits = 44.0f;

enum EntityKind : uint8_t {
    kKindNone = 0,
    kKindActiveBar = 1,
    kKindActiveDigit = 2,
    kKindHidden = 3,
};

struct BossBarSlot {
    bool active = false;
    int bossEntId = 0;
    int spriteEnt = kInvalidEntity;
    Vec3 origin{};
    float zOffset = 110.0f;
    float ratio = 1.0f;
    float scale = 0.45f;
};

struct DamageBucket {
    int bossEntId = 0;
    double windowEnd = 0.0;
    double totalDamage = 0.0;
    Vec3 origin{};
    bool critical = false;
};

struct DmgPopupSlot {
    bool active = false;
    double startTime = 0.0;
    Vec3 baseOrigin{};
    ColorRgb color{255, 255, 255};
    float scale = 0.68f;
    int digitCount = 0;
    std::array<int, kMaxDigitsPerPopup> ents{
        kInvalidEntity, kInvalidEntity, kInvalidEntity, kInvalidEntity,
    };
    std::array<int, kMaxDigitsPerPopup> frames{};
    std::array<float, kMaxDigitsPerPopup> offsets{};
};

bool g_HpSpriteReady = false;
bool g_DmgSpriteReady = false;
uint32_t g_DisabledPlayerMask = 0u;
uint32_t g_SpawnSeq = 0u;

std::array<BossBarSlot, kMaxBossBars> g_Bars{};
std::array<DmgPopupSlot, kMaxDmgPopups> g_Popups{};
std::vector<DamageBucket> g_Buckets;

// O(1) lookup tables queried from MM_AddToFullPack / MM_AddToFullPack_Post
std::array<uint8_t, kMaxEntityLookup> g_EntityKind{};
std::array<float, kMaxEntityLookup> g_DigitRightOffset{};

void SetEntKind(int ent, EntityKind kind, float rightOffset = 0.0f) {
    if (ent >= 1 && ent < kMaxEntityLookup) {
        g_EntityKind[ent] = static_cast<uint8_t>(kind);
        g_DigitRightOffset[ent] = rightOffset;
    }
}

void DestroySpriteEnt(int& ent) {
    if (ent > 0) {
        SetEntKind(ent, kKindNone, 0.0f);
        if (engine::IsValidEntity(ent)) {
            engine::RemoveEntity(ent);
        }
        ent = kInvalidEntity;
    }
}

void HidePopupSlot(DmgPopupSlot& slot) {
    slot.active = false;
    slot.digitCount = 0;
    for (int i = 0; i < kMaxDigitsPerPopup; ++i) {
        const int ent = slot.ents[i];
        if (ent > 0) {
            SetEntKind(ent, kKindHidden, 0.0f);
            if (engine::IsValidEntity(ent)) {
                engine::UpdateWorldSprite(ent, slot.baseOrigin, 0.0f, slot.scale, 0, slot.color, false);
            } else {
                slot.ents[i] = kInvalidEntity;
                SetEntKind(ent, kKindNone, 0.0f);
            }
        }
    }
}

int CharToDigitFrame(char ch) {
    if (ch >= '0' && ch <= '9') return ch - '0';
    if (ch == '!') return 10;
    if (ch == 'K') return 11;
    return 0;
}

int FormatDamageFrames(double rawDamage, bool critical, std::array<int, kMaxDigitsPerPopup>& outFrames) {
    // Guard NaN/Inf and clamp BEFORE llround: an unclamped value could overflow
    // the 32-bit int cast (UB) or produce an absurd digit string.
    if (!std::isfinite(rawDamage)) return 0;
    const double clamped = std::clamp(rawDamage, 1.0, 999999.0);
    const int val = std::max(1, static_cast<int>(std::llround(clamped)));
    std::string text;
    if (val >= 10000) {
        const int kVal = std::clamp(val / 1000, 10, 99);
        text = std::to_string(kVal) + "K";
    } else {
        text = std::to_string(val);
        if ((critical || val >= 600) && text.size() <= 3) {
            text.push_back('!');
        }
    }
    if (text.size() > static_cast<size_t>(kMaxDigitsPerPopup)) {
        text.resize(static_cast<size_t>(kMaxDigitsPerPopup));
    }
    for (size_t i = 0; i < text.size(); ++i) {
        outFrames[i] = CharToDigitFrame(text[i]);
    }
    return static_cast<int>(text.size());
}

void SpawnPopupFromBucket(const DamageBucket& bucket, double now) {
    if (!g_DmgSpriteReady) return;

    int chosen = -1;
    double oldestTime = 1e18;
    int oldestIdx = 0;
    for (int i = 0; i < kMaxDmgPopups; ++i) {
        if (!g_Popups[i].active) {
            chosen = i;
            break;
        }
        if (g_Popups[i].startTime < oldestTime) {
            oldestTime = g_Popups[i].startTime;
            oldestIdx = i;
        }
    }
    if (chosen < 0) {
        chosen = oldestIdx;
        HidePopupSlot(g_Popups[chosen]);
    }

    DmgPopupSlot& slot = g_Popups[chosen];
    slot.digitCount = FormatDamageFrames(bucket.totalDamage, bucket.critical, slot.frames);
    if (slot.digitCount <= 0) return;

    const bool isCrit = bucket.critical || bucket.totalDamage >= 600.0;
    slot.active = true;
    slot.startTime = now;
    slot.color = isCrit ? ColorRgb{255, 225, 65} : ColorRgb{255, 255, 255};
    slot.scale = isCrit ? 0.85f : 0.68f;

    const uint32_t seq = g_SpawnSeq++;
    const float jitterX = static_cast<float>(static_cast<int>(seq % 5) - 2) * 10.0f;
    const float jitterY = static_cast<float>(static_cast<int>((seq / 5) % 3) - 1) * 10.0f;
    const float jitterZ = 20.0f + static_cast<float>(seq % 3) * 8.0f;
    slot.baseOrigin = Vec3{
        bucket.origin.x + jitterX,
        bucket.origin.y + jitterY,
        bucket.origin.z + jitterZ,
    };

    const float spacing = isCrit ? 13.0f : 10.5f;
    const float halfSpan = static_cast<float>(slot.digitCount - 1) * 0.5f;

    for (int i = 0; i < kMaxDigitsPerPopup; ++i) {
        if (i < slot.digitCount) {
            slot.offsets[i] = (static_cast<float>(i) - halfSpan) * spacing;
            // A stale handle (> 0 but no longer a valid entity) would leave a
            // kind mask on a reused edict slot: clear it and drop the handle
            // so the slot is never hidden or displaced by stale bookkeeping.
            if (slot.ents[i] > 0 && !engine::IsValidEntity(slot.ents[i])) {
                SetEntKind(slot.ents[i], kKindNone, 0.0f);
                slot.ents[i] = kInvalidEntity;
            }
            if (slot.ents[i] <= 0) {
                slot.ents[i] = engine::CreateWorldSprite(
                    kDmgDigitSprite, slot.baseOrigin, slot.scale,
                    kRenderTransAdd, 255, slot.color, static_cast<float>(slot.frames[i]));
            }
            if (slot.ents[i] > 0) {
                engine::UpdateWorldSprite(
                    slot.ents[i], slot.baseOrigin,
                    static_cast<float>(slot.frames[i]), slot.scale, 255, slot.color, true);
                SetEntKind(slot.ents[i], kKindActiveDigit, slot.offsets[i]);
            }
        } else if (slot.ents[i] > 0) {
            if (engine::IsValidEntity(slot.ents[i])) {
                SetEntKind(slot.ents[i], kKindHidden, 0.0f);
                engine::UpdateWorldSprite(slot.ents[i], slot.baseOrigin, 0.0f, slot.scale, 0, slot.color, false);
            } else {
                // Stale handle: never leave a reused edict slot marked hidden.
                SetEntKind(slot.ents[i], kKindNone, 0.0f);
                slot.ents[i] = kInvalidEntity;
            }
        }
    }
}

} // namespace

bool Precache() {
    std::error_code ec;
    const std::string cstrike = engine::GetCstrikeDir();
    auto checkAndPrecache = [&](const char* relPath) -> bool {
        if (cstrike.empty()) return false;
        const std::filesystem::path full = std::filesystem::path(cstrike) / relPath;
        if (!std::filesystem::exists(full, ec)) return false;
        return engine::PrecacheModel(relPath) > 0;
    };

    g_HpSpriteReady = checkAndPrecache(kBossHpSprite);
    g_DmgSpriteReady = checkAndPrecache(kDmgDigitSprite);
    return g_HpSpriteReady && g_DmgSpriteReady;
}

bool SetBossBar(int bossEntId, const Vec3& origin, float ratio, float zOffset, float scale) {
    if (!g_HpSpriteReady || bossEntId <= 0) return false;
    // Untrusted JS floats: NaN/Inf would corrupt the clamp, frame selection,
    // and sprite placement, so reject them at the boundary.
    if (!std::isfinite(ratio) || !std::isfinite(zOffset) || !std::isfinite(scale) ||
        !std::isfinite(origin.x) || !std::isfinite(origin.y) || !std::isfinite(origin.z)) {
        return false;
    }

    const float clampedRatio = std::clamp(ratio, 0.0f, 1.0f);
    const float clampedScale = std::clamp(scale, 0.1f, 2.5f);
    const Vec3 barPos{origin.x, origin.y, origin.z + zOffset};
    const float frame = static_cast<float>(std::clamp(static_cast<int>(std::lround(clampedRatio * 20.0f)), 0, 20));
    constexpr ColorRgb kWhite{255, 255, 255};

    BossBarSlot* target = nullptr;
    for (auto& slot : g_Bars) {
        if (slot.active && slot.bossEntId == bossEntId) {
            target = &slot;
            break;
        }
        if (!slot.active && !target) {
            target = &slot;
        }
    }
    if (!target) return false;

    target->active = true;
    target->bossEntId = bossEntId;
    target->origin = barPos;
    target->zOffset = zOffset;
    target->ratio = clampedRatio;
    target->scale = clampedScale;

    // Stale sprite handle: clear its kind mask and drop it so a reused edict
    // slot is never hidden or displaced by this bar's stale bookkeeping.
    if (target->spriteEnt > 0 && !engine::IsValidEntity(target->spriteEnt)) {
        SetEntKind(target->spriteEnt, kKindNone, 0.0f);
        target->spriteEnt = kInvalidEntity;
    }
    if (target->spriteEnt <= 0) {
        target->spriteEnt = engine::CreateWorldSprite(
            kBossHpSprite, barPos, clampedScale, kRenderTransAlpha, 255, kWhite, frame);
        if (target->spriteEnt <= 0) {
            target->active = false;
            return false;
        }
    } else {
        engine::UpdateWorldSprite(target->spriteEnt, barPos, frame, clampedScale, 255, kWhite, true);
    }

    SetEntKind(target->spriteEnt, kKindActiveBar, 0.0f);
    return true;
}

void RemoveBossBar(int bossEntId) {
    for (auto& slot : g_Bars) {
        if (slot.active && slot.bossEntId == bossEntId) {
            slot.active = false;
            slot.bossEntId = 0;
            DestroySpriteEnt(slot.spriteEnt);
        }
    }
}

void RecordBossDamage(int bossEntId, const Vec3& origin, float damage, bool critical) {
    if (!g_DmgSpriteReady || bossEntId <= 0 || !std::isfinite(damage) || damage <= 0.0f ||
        !std::isfinite(origin.x) || !std::isfinite(origin.y) || !std::isfinite(origin.z)) {
        return;
    }

    const double now = engine::GetGameTime();
    for (auto& bucket : g_Buckets) {
        if (bucket.bossEntId == bossEntId) {
            bucket.totalDamage += static_cast<double>(damage);
            bucket.origin = origin;
            bucket.critical = bucket.critical || critical;
            return;
        }
    }

    if (g_Buckets.size() >= kMaxPendingBuckets) return;

    DamageBucket b{};
    b.bossEntId = bossEntId;
    b.windowEnd = now + kAggWindowSec;
    b.totalDamage = static_cast<double>(damage);
    b.origin = origin;
    b.critical = critical;
    g_Buckets.push_back(b);
}

void SetPlayerEnabled(int playerId, bool enabled) {
    const uint32_t bit = util::PlayerBit(playerId);
    if (bit == 0u) return;
    if (enabled) {
        g_DisabledPlayerMask &= ~bit;
    } else {
        g_DisabledPlayerMask |= bit;
    }
}

bool IsPlayerEnabled(int playerId) {
    const uint32_t bit = util::PlayerBit(playerId);
    if (bit == 0u) return false;
    return (g_DisabledPlayerMask & bit) == 0u;
}

void OnPlayerDisconnect(int playerId) {
    SetPlayerEnabled(playerId, true);
}

void Tick(double gameTime) {
    for (auto& slot : g_Bars) {
        if (!slot.active) continue;
        if (slot.bossEntId <= 0 || !engine::IsValidEntity(slot.bossEntId) ||
            slot.spriteEnt <= 0 || !engine::IsValidEntity(slot.spriteEnt)) {
            slot.active = false;
            slot.bossEntId = 0;
            DestroySpriteEnt(slot.spriteEnt);
        }
    }

    for (size_t i = 0; i < g_Buckets.size();) {
        if (gameTime >= g_Buckets[i].windowEnd) {
            DamageBucket due = g_Buckets[i];
            g_Buckets.erase(g_Buckets.begin() + static_cast<std::ptrdiff_t>(i));
            SpawnPopupFromBucket(due, gameTime);
        } else {
            ++i;
        }
    }

    for (auto& slot : g_Popups) {
        if (!slot.active) continue;
        const double age = gameTime - slot.startTime;
        if (age < 0.0 || age >= kPopupDurationSec) {
            HidePopupSlot(slot);
            continue;
        }

        const float t = static_cast<float>(age / kPopupDurationSec);
        const float ease = 1.0f - (1.0f - t) * (1.0f - t);
        const Vec3 pos{
            slot.baseOrigin.x,
            slot.baseOrigin.y,
            slot.baseOrigin.z + ease * kDamageRiseUnits,
        };
        const int alpha = (t <= 0.55f)
            ? 255
            : std::clamp(static_cast<int>(std::lround(255.0f * (1.0f - (t - 0.55f) / 0.45f))), 0, 255);

        for (int i = 0; i < slot.digitCount; ++i) {
            const int ent = slot.ents[i];
            if (ent <= 0) continue;
            if (!engine::IsValidEntity(ent)) {
                // Stale digit handle: drop it and clear the mask so a reused
                // edict slot is never hidden or displaced.
                SetEntKind(ent, kKindNone, 0.0f);
                slot.ents[i] = kInvalidEntity;
                continue;
            }
            engine::UpdateWorldSprite(
                ent, pos, static_cast<float>(slot.frames[i]), slot.scale, alpha, slot.color, true);
        }
    }
}

// Clears active bars/popups/buckets but keeps the sprite-ready flags intact
// (reze.worldUi.clear()): the pool stays warm for the next damage event.
void ClearActive() {
    g_Buckets.clear();
    for (auto& slot : g_Bars) {
        slot.active = false;
        slot.bossEntId = 0;
        DestroySpriteEnt(slot.spriteEnt);
    }
    for (auto& slot : g_Popups) {
        slot.active = false;
        slot.digitCount = 0;
        for (int& ent : slot.ents) {
            DestroySpriteEnt(ent);
        }
    }
    g_EntityKind.fill(kKindNone);
    g_DigitRightOffset.fill(0.0f);
}

// Full teardown (MM_ServerDeactivate): ClearActive plus the sprite-ready
// flags, since precache state does not survive a map change.
void ClearAll() {
    ClearActive();
    g_HpSpriteReady = false;
    g_DmgSpriteReady = false;
}

bool ShouldHideForHost(int entIdx, int hostId) {
    if (entIdx < 1 || entIdx >= kMaxEntityLookup) return false;
    const uint8_t kind = g_EntityKind[entIdx];
    if (kind == kKindNone) return false;
    if (kind == kKindHidden) return true;
    const uint32_t bit = util::PlayerBit(hostId);
    if (bit != 0u && (g_DisabledPlayerMask & bit) != 0u) return true;
    return false;
}

bool GetDigitBillboardOffset(int entIdx, float& outRightOffset) {
    if (entIdx < 1 || entIdx >= kMaxEntityLookup) return false;
    if (g_EntityKind[entIdx] != kKindActiveDigit) return false;
    outRightOffset = g_DigitRightOffset[entIdx];
    return true;
}

WorldUiStats GetStats() {
    WorldUiStats st{};
    for (const auto& slot : g_Bars) {
        if (slot.active) ++st.activeBars;
    }
    for (const auto& slot : g_Popups) {
        if (slot.active) ++st.activePopups;
    }
    st.hpSpriteReady = g_HpSpriteReady;
    st.dmgSpriteReady = g_DmgSpriteReady;
    return st;
}

} // namespace reze::world_ui
