#pragma once

void LadderHatchOverlappingTeammateYields() {
    const Vec3 savedOffset = botOffset;
    const bool savedCrouched = crouched;
    const bool savedZombieBehind = zombieBehind;

    botOffset = {};
    crouched = false;
    zombieBehind = false;

    const int ct = static_cast<int>(reze::CsTeam::CT);
    const int tr = static_cast<int>(reze::CsTeam::Terrorist);

    // Bot 2 overlapping alive same-team bot 1 (dist2D = 8u, dz = 0u) -> true.
    CHECK(HasLowerIdOverlappingTeammate(2, ct, {58.f, 50.f, 0.f}));
    // Bot 1 -> false (lowest ID shoots).
    CHECK(!HasLowerIdOverlappingTeammate(1, ct, {50.f, 50.f, 0.f}));
    // Other-team bot 1 -> false.
    CHECK(!HasLowerIdOverlappingTeammate(2, tr, {58.f, 50.f, 0.f}));
    // Alive same-team bot 1 40u away -> false.
    CHECK(!HasLowerIdOverlappingTeammate(2, ct, {90.f, 50.f, 0.f}));
    // Alive same-team bot 1 76u below/above -> false.
    CHECK(!HasLowerIdOverlappingTeammate(2, ct, {50.f, 50.f, 76.f}));
    // Crouched bot 1 has feet at z=0 (origin.z=18 - 18=0), still overlaps within 76u.
    crouched = true;
    CHECK(HasLowerIdOverlappingTeammate(2, ct, {58.f, 50.f, 0.f}));

    botOffset = savedOffset;
    crouched = savedCrouched;
    zombieBehind = savedZombieBehind;
}
