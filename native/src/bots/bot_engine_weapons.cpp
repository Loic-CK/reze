#include "bot_engine_internal.h"

namespace reze::bots::bot_engine_internal {

namespace {

bool IsKnifeWeapon(int weaponId) {
    return weaponId == kCswKnife;
}

bool IsGrenadeWeapon(int weaponId) {
    return weaponId == kCswHeGrenade || weaponId == kCswFlashbang || weaponId == kCswSmokeGrenade;
}

bool IsFirearmWeapon(int weaponId) {
    return weaponId > 0 && !IsKnifeWeapon(weaponId) && !IsGrenadeWeapon(weaponId) && weaponId != kCswP228;
}

} // namespace

bool ManageWeaponSelection(BotSlot& bot, int id, double now, int activeWeaponId) {
    std::string desiredClass;
    switch (bot.cmd.weaponPref) {
        case BotWeaponPref::Knife:
            desiredClass = "weapon_knife";
            break;
        case BotWeaponPref::Grenade:
            desiredClass = bot.cmd.grenadeClass;
            break;
        case BotWeaponPref::Primary:
            desiredClass = engine::GetPlayerSlotWeaponName(id, 1);
            if (desiredClass.empty()) desiredClass = engine::GetPlayerSlotWeaponName(id, 2);
            break;
        case BotWeaponPref::Secondary:
            desiredClass = engine::GetPlayerSlotWeaponName(id, 2);
            break;
        case BotWeaponPref::Auto:
        default: {
            const bool wantKnifeSprint =
                bot.cmd.mode == BotMoveMode::RunTo &&
                bot.cmd.sprintKnifeAllowed &&
                bot.profile.allowKnifeSprint &&
                !bot.cmd.fire &&
                !bot.cmd.altFire &&
                bot.cmd.targetEnt <= 0;
            if (wantKnifeSprint) {
                desiredClass = "weapon_knife";
            } else {
                desiredClass = engine::GetPlayerSlotWeaponName(id, 1);
                if (desiredClass.empty()) {
                    desiredClass = engine::GetPlayerSlotWeaponName(id, 2);
                }
            }
            break;
        }
    }

    if (desiredClass.empty()) {
        return false;
    }

    const int desiredId = engine::GetWeaponIdByName(desiredClass.c_str());
    if (desiredId > 0 && desiredId != activeWeaponId &&
        now - bot.lastWeaponSwitchTime >= kWeaponSwitchDebounceSec) {
        if (engine::SelectPlayerItem(id, desiredClass.c_str())) {
            bot.lastWeaponSwitchTime = now;
        }
    }
    return desiredId > 0 && desiredId == activeWeaponId;
}

uint16_t ApplyWeaponInput(BotSlot& bot, double now, bool frozen, bool selectedWeaponReady,
                          int activeWeaponId, int activeWeaponEnt, float aimErrorDeg,
                          uint16_t buttons) {
    bool wantsReload = bot.cmd.reload;
    if (!wantsReload && IsFirearmWeapon(activeWeaponId) && activeWeaponEnt > 0) {
        const int maxClip = engine::GetWeaponMaxClip(activeWeaponId);
        const int curClip = engine::GetWeaponClip(activeWeaponEnt);
        if (maxClip > 0 && curClip == 0) {
            wantsReload = true;
        }
    }
    if (wantsReload) {
        buttons |= kInReload;
    }

    if (!frozen && !wantsReload && (bot.cmd.fire || bot.cmd.altFire)) {
        const bool reactionReady = (now - bot.targetAcquiredAt) >= static_cast<double>(bot.profile.reactionSec);
        const bool isMeleeOrNade = IsKnifeWeapon(activeWeaponId) || IsGrenadeWeapon(activeWeaponId);
        const float maxFireErr = IsKnifeWeapon(activeWeaponId) ? 25.0f :
            (IsGrenadeWeapon(activeWeaponId) ? 8.0f :
             std::clamp(std::atan2(14.0f, std::max(1.0f, bot.targetDistance)) * kRad2Deg, 0.8f, 10.0f));
        const bool hasTarget = bot.cmd.hasAimTarget || bot.cmd.targetEnt > 0;
        const bool aimReady = hasTarget && bot.targetVisible && aimErrorDeg <= maxFireErr;
        const int requestedNade = bot.cmd.weaponPref == BotWeaponPref::Grenade
            ? engine::GetWeaponIdByName(bot.cmd.grenadeClass.c_str()) : 0;
        const bool weaponReady = bot.cmd.weaponPref != BotWeaponPref::Grenade ||
            (IsGrenadeWeapon(activeWeaponId) && activeWeaponId == requestedNade);
        const bool meleeInRange = !IsKnifeWeapon(activeWeaponId) || bot.targetDistance <= 85.0f;

        if (reactionReady && aimReady && weaponReady && selectedWeaponReady && meleeInRange) {
            bool burstOn = true;
            if (!isMeleeOrNade) {
                const float dist = bot.targetDistance;
                if (dist > 220.0f && bot.profile.burstPauseSec > 0.01f) {
                    const double period = std::max(0.15, static_cast<double>(bot.profile.burstDurationSec + bot.profile.burstPauseSec));
                    const double phase = std::fmod(std::max(0.0, now - bot.burstCycleStart), period);
                    burstOn = (phase <= static_cast<double>(bot.profile.burstDurationSec));
                }
            }
            if (burstOn) {
                if (IsKnifeWeapon(activeWeaponId) && bot.cmd.altFire) buttons |= kInAttack2;
                else {
                    if (bot.cmd.fire) buttons |= kInAttack;
                    if (bot.cmd.altFire) buttons |= kInAttack2;
                }
            }
        }
    }
    return buttons;
}

} // namespace reze::bots::bot_engine_internal
