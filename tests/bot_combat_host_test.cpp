#include "bots/brain/combat.h"

#include <cmath>
#include <cstdio>
#include <initializer_list>
#include <limits>

namespace {
using reze::Vec3;
using namespace reze::bot_brain;

int failures = 0;
#define CHECK(expr) do { if (!(expr)) { \
    std::fprintf(stderr, "line %d: %s\n", __LINE__, #expr); ++failures; \
} } while (false)

constexpr float kNan = std::numeric_limits<float>::quiet_NaN();
constexpr float kInf = std::numeric_limits<float>::infinity();

bool Near(double a, double b) { return std::abs(a - b) < 0.0001; }

struct Fight {
    CombatState state{};
    CombatWeaponInfo weapon{.clip = 30};
    CombatTarget enemy{.entityId = 1, .eyePos = {100, 0, 0}, .visible = true};
    CombatAlly ally{.entityId = 2, .origin = {-100, 0, 0}, .isHuman = true};
    Vec3 eye{}, wish{};
    int difficulty = 4;
    bool zombie = false;
    uint32_t seed = 0;

    CombatDecision Tick(double now, float dt = 0.05f) {
        return EvaluateCombat(eye, wish, zombie, difficulty, weapon, &enemy, 1, &ally, 1,
                              dt, now, seed, state);
    }
};

void Angles() {
    CHECK(NormalizeAngleDeg(721) == 1);
    CHECK(NormalizeAngleDeg(-541) == 179);
    CHECK(NormalizeAngleDeg(181) == -179);
    CHECK(NormalizeAngleDeg(kNan) == 0 && NormalizeAngleDeg(-kInf) == 0);
    CHECK(ApproachAngleDeg(178, -175, 4) == -178);
    CHECK(ApproachAngleDeg(-178, 175, 4) == 178);
    CHECK(ApproachAngleDeg(10, 20, -1) == 10);
    CHECK(ApproachAngleDeg(10, 20, kNan) == 10);
    CHECK(std::isfinite(ApproachAngleDeg(kNan, kInf, 1)));

    Fight f;
    f.enemy.eyePos = {-50, 86.60254f, 0};
    CHECK(Near(f.Tick(0).aimYaw, 27));
    CHECK(!f.Tick(0.1).fire);
    for (int i = 2; i <= 5; ++i) f.Tick(i * 0.1);
    CHECK(Near(f.state.currentYaw, 120));
    f.enemy.eyePos = {0, 0, 100};
    CHECK(f.Tick(1, 1).aimPitch == -85);
    f.enemy.eyePos.z = -100;
    CHECK(f.Tick(2, 1).aimPitch == 50);
    CHECK(f.Tick(3, 1).aimPitch == 85);
}

void Selection() {
    CombatTarget pair[] = {
        {.entityId = 1, .eyePos = {100, 0, 0}, .visible = true},
        {.entityId = 2, .eyePos = {120, 0, 0}, .visible = true},
    };
    auto pick = [&](int prev = 0, bool zombie = false) {
        return SelectCombatTarget({}, 0, zombie, pair, 2, prev);
    };
    CHECK(pick() == 1);
    CHECK(pick(2) == 2);
    pair[1].eyePos.x = 2000;
    CHECK(pick(2) == 1);
    pair[1].threatToHuman = 100;
    CHECK(pick() == 1); // Rescue bonus capped at 0.40.
    pair[1].threatToHuman = 1;
    for (float x : {90.f, 100.f, 120.f}) {
        pair[1].eyePos.x = x;
        CHECK(pick() == 2);
    }
    CHECK(pick(0, true) == 1);
    pair[1].threatToHuman = -1;
    pair[1].isBoss = true;
    CHECK(pick() == 2 && pick(0, true) == 1);
    pair[1].isBoss = false;
    pair[0].eyePos.x = -100;
    CHECK(pick() == 2);
    pair[1].visible = false;
    CHECK(pick(2) == 1);
    pair[0].entityId = 0;
    CHECK(pick() == 0);
    CHECK(SelectCombatTarget({}, 0, false, nullptr, 2, 0) == 0);
}

void ReactionAndAim() {
    Fight slow, fast;
    slow.difficulty = -1;
    fast.difficulty = 7;
    CHECK(!slow.Tick(1).fire && !fast.Tick(1).fire);
    CHECK(Near(slow.state.reactionReadyAt, 1.38));
    CHECK(Near(fast.state.reactionReadyAt, 1.08));
    CHECK(!slow.Tick(1.15).fire && fast.Tick(1.15).fire);
    CHECK(slow.Tick(1.39).fire);
    CHECK(!fast.Tick(0.5).fire && fast.state.burstTimer == 0);
    CHECK(fast.Tick(0.65).fire);
    fast.enemy.entityId = 3;
    CHECK(!fast.Tick(1).fire && fast.state.targetId == 3 && !fast.state.firing);
    fast.state.acquiredAt = -1;
    CHECK(!fast.Tick(2).fire && fast.state.acquiredAt == 2);

    Fight lead;
    lead.enemy.eyePos.x = 1200;
    lead.enemy.velocity.y = 1000;
    CHECK(Near(lead.Tick(0).aimYaw, 5.710593));
    lead.enemy.velocity.z = kInf;
    CHECK(lead.Tick(1).aimYaw == 0);
    lead.difficulty = 2;
    lead.enemy.velocity.z = 0;
    CHECK(lead.Tick(0).aimYaw == 0);
    lead.seed = 256;
    Fight replay = lead;
    const auto a = lead.Tick(0);
    const auto b = replay.Tick(0);
    CHECK(Near(a.aimYaw, 2.2) && Near(a.aimPitch, 1.2));
    CHECK(a.aimYaw == b.aimYaw && a.aimPitch == b.aimPitch);
}

void Trust() {
    Fight f;
    f.Tick(0);
    CHECK(f.Tick(0.1).fire);
    f.ally.origin = {50, 0, 0};
    const auto blocked = f.Tick(0.2);
    CHECK(blocked.teammateBlocked && !blocked.fire && !f.state.firing);
    CHECK(!IsLineBlockedByTeammate({}, {}, &f.ally, 1));
    CHECK(!IsLineBlockedByTeammate({}, f.enemy.eyePos, nullptr, 1));
    CHECK(!IsLineBlockedByTeammate({}, f.enemy.eyePos, &f.ally, 0));
    CHECK(IsLineBlockedByTeammate({}, {100, 0, 100}, &f.ally, 1, 36));
    CHECK(!IsLineBlockedByTeammate({}, {100, 0, 100}, &f.ally, 1, 35));
    for (Vec3 pos : {Vec3{-1, 0, 0}, Vec3{101, 0, 0}, Vec3{50, 27, 0}, Vec3{50, 0, 27}}) {
        f.ally.origin = pos;
        const auto clear = f.Tick(0.3);
        CHECK(!clear.teammateBlocked && clear.fire);
    }
    f.weapon.clip = 0;
    const auto empty = f.Tick(0.4);
    CHECK(empty.reload && !empty.fire && !f.state.firing);
    f.weapon.clip = 1;
    f.weapon.isGriefWeapon = true;
    const auto grief = f.Tick(0.5);
    CHECK(!grief.fire && !grief.altFire && !grief.reload);
}

void Weapons() {
    for (bool zombie : {false, true}) {
        Fight f;
        f.zombie = zombie;
        f.weapon.isMelee = !zombie;
        f.enemy.eyePos.x = 58;
        CHECK(!f.Tick(0).fire);
        const auto close = f.Tick(0.1);
        CHECK(close.wantMelee && close.fire && close.altFire);
        f.enemy.eyePos.x = 82;
        const auto edge = f.Tick(0.2);
        CHECK(edge.fire && !edge.altFire);
        f.enemy.eyePos.x = 83;
        CHECK(!f.Tick(0.3).fire);
        f.enemy.eyePos.x = -50;
        CHECK(!f.Tick(0.4).fire);
    }
    for (int skill : {0, 4}) {
        Fight aimed;
        aimed.difficulty = skill;
        aimed.Tick(0);
        const auto desired = aimed.Tick(1, 0.25f);
        const float limit = skill == 4 ? 10.0f : 22.0f;
        aimed.state.currentYaw = desired.aimYaw + limit + 0.1f;
        CHECK(!aimed.Tick(1, 0).fire);
        aimed.state.currentYaw = desired.aimYaw + limit - 0.1f;
        CHECK(aimed.Tick(1, 0).fire);
    }
    Fight rifle;
    rifle.Tick(0);
    for (int i = 0; i < 6; ++i) CHECK(rifle.Tick(0.1 + i * 0.1, 0.1f).fire);
    CHECK(!rifle.Tick(0.7, 0.1f).fire);
    CHECK(!rifle.Tick(0.8, 0.1f).fire);
    CHECK(rifle.Tick(0.9, 0.1f).fire);

    auto cadence = [](CombatWeaponInfo weapon, double period, double duty) {
        Fight f;
        f.weapon = weapon;
        f.Tick(0);
        CHECK(f.Tick(period + duty - 0.01).fire);
        CHECK(!f.Tick(period + duty + 0.01).fire);
        CHECK(f.Tick(2 * period + 0.01).fire);
        f.seed = 512;
        CHECK(!f.Tick(2 * period + 0.01).fire);
    };
    cadence({.clip = 1, .isPistol = true}, 0.24, 0.12);
    cadence({.clip = 1, .isShotgun = true}, 0.55, 0.15);
    cadence({.clip = 1, .isSniper = true}, 0.85, 0.15);
}

void IdleAndInvalid() {
    Fight f;
    f.Tick(0);
    CHECK(f.Tick(0.2).fire);
    f.enemy.visible = false;
    f.state.currentPitch = 30;
    f.wish = {0, 15, 0};
    const auto idle = f.Tick(0.3);
    CHECK(!idle.hasTarget && !idle.fire && idle.targetId == 0);
    CHECK(f.state.targetId == 0 && f.state.acquiredAt == -1 && f.state.reactionReadyAt == -1);
    CHECK(!f.state.firing && f.state.burstTimer == 0);
    CHECK(Near(idle.aimYaw, 15) && Near(idle.aimPitch, 21));
    f.wish.y = 10;
    CHECK(Near(f.Tick(0.4).aimYaw, 15));

    for (float bad : {kNan, kInf, -kInf}) {
        Fight g;
        auto check = [&](double now, float dt = 0.05f) {
            const auto out = g.Tick(now, dt);
            CHECK(std::isfinite(out.aimYaw) && std::isfinite(out.aimPitch));
            CHECK(std::isfinite(g.state.acquiredAt) && std::isfinite(g.state.reactionReadyAt));
            return out;
        };
        g.eye.z = bad;
        CHECK(!check(0).hasTarget);
        g.eye.z = 0;
        g.enemy.eyePos.x = bad;
        g.wish.y = bad;
        CHECK(!check(1).hasTarget);
        g.enemy.eyePos = {0, 100, 0};
        g.enemy.threatToHuman = bad;
        g.ally.origin = {0, 50, bad};
        CHECK(check(2, bad).aimYaw == 0);
        CHECK(check(3, -1).aimYaw == 0);
        CHECK(check(4, 1).fire);
        CHECK(!check(bad).fire);
    }
}
} // namespace

int main() {
    Angles();
    Selection();
    ReactionAndAim();
    Trust();
    Weapons();
    IdleAndInvalid();
    if (failures) return 1;
    std::puts("ALL PASS");
    return 0;
}
