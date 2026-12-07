#include "bridge/regame_internal.h"
#include "bridge/ez_compat_host.h"

namespace reze::regame_bridge {

// ============================================================================
// ReGameDLL 5.30 Hookchain Handlers
// ============================================================================

void Hook_CSGameRules_RestartRound(IReGameHook_CSGameRules_RestartRound* chain) {
    bool completeReset = false;
    if (auto* gr = GetGameRulesSafe()) {
        completeReset = gr->m_bCompleteReset;
    }
    g_AirJumpsUsed.fill(0);
    reze::engine::ClearAllBotCombatOverrides();
    reze::events::OnRoundStartPre(completeReset);
    chain->callNext();
    reze::events::OnRoundStart(completeReset);
}

void Hook_CSGameRules_CheckWinConditions(IReGameHook_CSGameRules_CheckWinConditions* chain) {
    if (reze::events::OnCheckWinConditions() == reze::HookResult::Supercede) {
        return;
    }
    chain->callNext();
}

BOOL Hook_CSGameRules_FPlayerCanRespawn(IReGameHook_CSGameRules_FPlayerCanRespawn* chain, CBasePlayer* pPlayer) {
    const int id = IndexOfEnt(pPlayer);
    if (id >= 1 && id <= MaxClientsSafe()) {
        bool canRespawn = false;
        const auto res = reze::events::OnPlayerCanRespawn(id, canRespawn);
        if (res == reze::HookResult::Supercede) {
            return canRespawn ? TRUE : FALSE;
        }
        if (canRespawn) {
            return TRUE;
        }
    }
    return chain->callNext(pPlayer);
}

// Set while a script-initiated reze::engine::EndRound is inside
// TerminateRound, so Hook_RoundEnd does not fire OnRoundEnd a second time.
bool g_inScriptEndRound = false;

bool Hook_RoundEnd(IReGameHook_RoundEnd* chain, int status, ScenarioEventEndRound event, float tmDelay) {
    const auto winStatus = static_cast<reze::WinStatus>(status);
    float delay = tmDelay;
    if (!g_inScriptEndRound &&
        reze::events::OnRoundEnd(winStatus, static_cast<int>(event), delay) == reze::HookResult::Supercede) {
        return false;
    }
    const bool ret = chain->callNext(status, event, delay);
    reze::vm::RunIdleGC();
    return ret;
}

void Hook_CBasePlayer_Spawn(IReGameHook_CBasePlayer_Spawn* chain, CBasePlayer* pPlayer) {
    // Latch bot status BEFORE Spawn_OrigFunc() wipes FL_FAKECLIENT via
    // `pev->flags = (pev->flags & FL_PROXY) | FL_CLIENT;`
    const int preId = IndexOfEnt(pPlayer);
    if (preId >= 1 && preId <= MaxClientsSafe()) {
        (void)reze::engine::IsPlayerBot(preId);
    }
    chain->callNext(pPlayer);
    if (!pPlayer || !pPlayer->pev) return;
    const int id = IndexOfEnt(pPlayer);
    if (id >= 1 && id <= MaxClientsSafe() && pPlayer->pev->deadflag == DEAD_NO && pPlayer->pev->health > 0.0f) {
        if (pPlayer->m_iTeam == CT || pPlayer->m_iTeam == TERRORIST) {
            g_AirJumpsUsed[id] = 0;
            reze::events::OnPlayerSpawn(id);
        }
    }
}

void Hook_CBasePlayer_Killed(IReGameHook_CBasePlayer_Killed* chain, CBasePlayer* pPlayer, entvars_t* pevAttacker, int iGib) {
    chain->callNext(pPlayer, pevAttacker, iGib);
    if (!pPlayer || !pPlayer->pev) return;
    const int victim = IndexOfEnt(pPlayer);
    const int attacker = (pevAttacker && pevAttacker->pContainingEntity) ? IndexOf(pevAttacker->pContainingEntity) : 0;
    const bool headshot = (pPlayer->m_LastHitGroup == HITGROUP_HEAD);
    if (victim >= 1 && victim <= MaxClientsSafe()) {
        g_AirJumpsUsed[victim] = 0;
        g_BotCombatOverrides[victim] = {};
        reze::events::OnPlayerKilled(victim, attacker, attacker, iGib, headshot);
    }
}

void Hook_CBasePlayer_TraceAttack(IReGameHook_CBasePlayer_TraceAttack* chain, CBasePlayer* pPlayer,
                                  entvars_t* pevAttacker, float flDamage, Vector& vecDir,
                                  TraceResult* ptr, int bitsDamageType) {
    const int victim = IndexOfEnt(pPlayer);
    const int attacker = (pevAttacker && pevAttacker->pContainingEntity) ? IndexOf(pevAttacker->pContainingEntity) : 0;
    const int hitgroup = ptr ? ptr->iHitgroup : 0;
    if (victim >= 1 && victim <= MaxClientsSafe()) {
        reze::Vec3 dir = ToVec3(vecDir);
        const auto res = reze::events::OnPlayerTraceAttack(victim, attacker, flDamage, dir, hitgroup, bitsDamageType);
        vecDir = FromVec3(dir);
        if (res == reze::HookResult::Supercede) {
            return;
        }
    }
    chain->callNext(pPlayer, pevAttacker, flDamage, vecDir, ptr, bitsDamageType);
}

BOOL Hook_CBasePlayer_TakeDamage(IReGameHook_CBasePlayer_TakeDamage* chain, CBasePlayer* pPlayer,
                                 entvars_t* pevInflictor, entvars_t* pevAttacker,
                                 float& flDamage, int bitsDamageType) {
    const int victim = IndexOfEnt(pPlayer);
    const int inflictor = (pevInflictor && pevInflictor->pContainingEntity) ? IndexOf(pevInflictor->pContainingEntity) : 0;
    const int attacker = (pevAttacker && pevAttacker->pContainingEntity) ? IndexOf(pevAttacker->pContainingEntity) : 0;
    const int hitgroup = pPlayer ? pPlayer->m_LastHitGroup : 0;
    if (victim >= 1 && victim <= MaxClientsSafe()) {
        const auto res = reze::events::OnPlayerTakeDamage(victim, inflictor, attacker, flDamage, bitsDamageType, hitgroup);
        if (res == reze::HookResult::Supercede) {
            return FALSE;
        }
    }
    return chain->callNext(pPlayer, pevInflictor, pevAttacker, flDamage, bitsDamageType);
}

void Hook_CBasePlayer_TakeDamageImpulse(IReGameHook_CBasePlayer_TakeDamageImpulse* chain,
                                        CBasePlayer* pPlayer, CBasePlayer* pAttacker,
                                        float flKnockbackForce, float flVelModifier) {
    const int victim = IndexOfEnt(pPlayer);
    const int attacker = IndexOfEnt(pAttacker);
    if (victim >= 1 && victim <= MaxClientsSafe()) {
        const auto res = reze::events::OnPlayerTakeDamageImpulse(victim, attacker, flKnockbackForce, flVelModifier);
        if (res == reze::HookResult::Supercede) {
            return;
        }
    }
    chain->callNext(pPlayer, pAttacker, flKnockbackForce, flVelModifier);
}

void Hook_CBasePlayer_ResetMaxSpeed(IReGameHook_CBasePlayer_ResetMaxSpeed* chain, CBasePlayer* pPlayer) {
    chain->callNext(pPlayer);
    if (!pPlayer || !pPlayer->pev) return;
    const int id = IndexOfEnt(pPlayer);
    if (id >= 1 && id <= MaxClientsSafe()) {
        const float origSpeed = pPlayer->pev->maxspeed;
        float speed = origSpeed;
        const auto res = reze::events::OnPlayerResetMaxSpeed(id, speed);
        if (res != reze::HookResult::Continue || std::fabs(speed - origSpeed) > 1e-3f) {
            pPlayer->pev->maxspeed = speed;
        }
    }
}

void Hook_ShowVGUIMenu(IReGameHook_ShowVGUIMenu* chain, CBasePlayer* pPlayer, int MenuType, int BitMask, char* szOldMenu) {
    const int id = IndexOfEnt(pPlayer);
    if (id >= 1 && id <= MaxClientsSafe()) {
        if (reze::events::OnShowVguiMenu(id, MenuType) == reze::HookResult::Supercede) {
            return;
        }
    }
    chain->callNext(pPlayer, MenuType, BitMask, szOldMenu);
}

BOOL Hook_HandleMenu_ChooseTeam(IReGameHook_HandleMenu_ChooseTeam* chain, CBasePlayer* pPlayer, int slot) {
    const int id = IndexOfEnt(pPlayer);
    if (id >= 1 && id <= MaxClientsSafe()) {
        if (reze::events::OnChooseTeam(id, slot) == reze::HookResult::Supercede) {
            return FALSE;
        }
    }
    return chain->callNext(pPlayer, slot);
}

bool Hook_CBasePlayer_HasRestrictItem(IReGameHook_CBasePlayer_HasRestrictItem* chain, CBasePlayer* pPlayer,
                                      ItemID item, ItemRestType type) {
    const int id = IndexOfEnt(pPlayer);
    if (id >= 1 && id <= MaxClientsSafe()) {
        bool restricted = false;
        const auto res = reze::events::OnHasRestrictItem(id, static_cast<int>(item), static_cast<int>(type), restricted);
        if (res == reze::HookResult::Supercede) {
            return restricted;
        }
        if (restricted) {
            return true;
        }
    }
    return chain->callNext(pPlayer, item, type);
}

BOOL Hook_CSGameRules_CanHavePlayerItem(IReGameHook_CSGameRules_CanHavePlayerItem* chain,
                                        CBasePlayer* pPlayer, CBasePlayerItem* pItem) {
    const int id = IndexOfEnt(pPlayer);
    if (id >= 1 && id <= MaxClientsSafe() && pItem) {
        bool canHave = true;
        const auto res = reze::events::OnCanHavePlayerItem(id, static_cast<int>(pItem->m_iId), canHave);
        if (res == reze::HookResult::Supercede) {
            return canHave ? TRUE : FALSE;
        }
    }
    return chain->callNext(pPlayer, pItem);
}

void Hook_CBasePlayer_Blind(IReGameHook_CBasePlayer_Blind* chain, CBasePlayer* pPlayer,
                            float flUntilTime, float flHoldTime, float flFadeTime, int iAlpha) {
    const int id = IndexOfEnt(pPlayer);
    if (id >= 1 && id <= MaxClientsSafe()) {
        if (reze::events::OnPlayerBlind(id, flUntilTime, flHoldTime, flFadeTime, iAlpha) == reze::HookResult::Supercede) {
            return;
        }
    }
    chain->callNext(pPlayer, flUntilTime, flHoldTime, flFadeTime, iAlpha);
}

void Hook_PM_Move(IReGameHook_PM_Move* chain, playermove_t* pm, int server) {
    if (!pm || !server) {
        chain->callNext(pm, server);
        return;
    }
    const int id = pm->player_index + 1;
    if (id >= 1 && id <= MaxClientsSafe()) {
        auto& ov = g_BotCombatOverrides[id];
        if (ov.active && gpGlobals && gpGlobals->time > ov.expiresAt) {
            ov = {};
        }
        if (ov.active && !pm->dead && (pm->movetype == MOVETYPE_WALK || pm->movetype == MOVETYPE_FLY) &&
            reze::engine::IsPlayerBot(id)) {
            edict_t* e = EdictOf(id);
            const float eyeX = pm->origin[0] + pm->view_ofs[0];
            const float eyeY = pm->origin[1] + pm->view_ofs[1];
            const float eyeZ = pm->origin[2] + pm->view_ofs[2];
            const float dx = ov.aimPos.x - eyeX;
            const float dy = ov.aimPos.y - eyeY;
            const float dz = ov.aimPos.z - eyeZ;
            const float horiz = std::hypot(dx, dy);
            constexpr float kRad2Deg = 57.2957795f;
            constexpr float kDeg2Rad = 0.0174532925f;
            const float yaw = std::atan2(dy, dx) * kRad2Deg;
            const float pitch = std::clamp(-std::atan2(dz, std::max(1.0f, horiz)) * kRad2Deg, -85.0f, 85.0f);

            pm->angles[0] = pitch;
            pm->angles[1] = yaw;
            pm->angles[2] = 0.0f;
            pm->cmd.viewangles[0] = pitch;
            pm->cmd.viewangles[1] = yaw;
            pm->cmd.viewangles[2] = 0.0f;
            if (e) {
                e->v.v_angle = Vector(pitch, yaw, 0.0f);
                e->v.angles = Vector(-pitch / 3.0f, yaw, 0.0f);
            }

            pm->cmd.forwardmove = 0.0f;
            pm->cmd.sidemove = 0.0f;
            pm->cmd.upmove = 0.0f;
            pm->cmd.buttons &= ~(IN_FORWARD | IN_BACK | IN_MOVELEFT | IN_MOVERIGHT | IN_JUMP | IN_DUCK | IN_USE |
                                 IN_ATTACK | IN_ATTACK2 | IN_RELOAD);

            const double t = gpGlobals ? static_cast<double>(gpGlobals->time) : 0.0;
            if (ov.hasMoveGoal) {
                const float mdx = ov.moveGoal.x - pm->origin[0];
                const float mdy = ov.moveGoal.y - pm->origin[1];
                const float md = std::hypot(mdx, mdy);
                const float yawRad = yaw * kDeg2Rad;
                const float fwdX = std::cos(yawRad);
                const float fwdY = std::sin(yawRad);
                const float rightX = fwdY;
                const float rightY = -fwdX;
                const float speed = std::clamp(pm->maxspeed > 1.0f ? pm->maxspeed : 240.0f, 80.0f, 320.0f);

                if (pm->movetype == MOVETYPE_FLY && !ov.fire && ov.moveGoal.z > pm->origin[2] + 8.0f) {
                    pm->cmd.forwardmove = speed;
                    pm->cmd.buttons |= IN_FORWARD;
                    if (md > 6.0f) {
                        const float sideDot = (mdx * rightX + mdy * rightY) / md;
                        if (sideDot > 0.15f) {
                            pm->cmd.sidemove = sideDot * speed * 0.5f;
                            pm->cmd.buttons |= IN_MOVERIGHT;
                        } else if (sideDot < -0.15f) {
                            pm->cmd.sidemove = sideDot * speed * 0.5f;
                            pm->cmd.buttons |= IN_MOVELEFT;
                        }
                    }
                } else if (md > (ov.fire ? 28.0f : 12.0f)) {
                    const float mx = mdx / md;
                    const float my = mdy / md;
                    pm->cmd.forwardmove = (mx * fwdX + my * fwdY) * speed;
                    pm->cmd.sidemove = (mx * rightX + my * rightY) * speed;
                    if (pm->cmd.forwardmove > 20.0f) pm->cmd.buttons |= IN_FORWARD;
                    else if (pm->cmd.forwardmove < -20.0f) pm->cmd.buttons |= IN_BACK;
                    if (pm->cmd.sidemove > 20.0f) pm->cmd.buttons |= IN_MOVERIGHT;
                    else if (pm->cmd.sidemove < -20.0f) pm->cmd.buttons |= IN_MOVELEFT;
                    if (!ov.fire && pm->movetype == MOVETYPE_WALK) {
                        const float hVel = std::hypot(pm->velocity[0], pm->velocity[1]);
                        if (pm->onground != -1 && ov.moveGoal.z > pm->origin[2] + 20.0f &&
                            (hVel < 160.0f || (md < 180.0f && ov.moveGoal.z > pm->origin[2] + 40.0f)) &&
                            std::fmod(t, 0.35) < 0.12) {
                            pm->cmd.buttons |= IN_JUMP;
                        } else if (pm->onground == -1 && ov.moveGoal.z > pm->origin[2] + 12.0f) {
                            pm->cmd.buttons |= IN_DUCK;
                        }
                    }
                }
            }

            if (ov.fire) {
                CBasePlayer* pl = GetBasePlayerSafe(id);
                CBasePlayerWeapon* active =
                    (pl && pl->m_pActiveItem) ? static_cast<CBasePlayerWeapon*>(pl->m_pActiveItem) : nullptr;
                const bool isFirearm = active &&
                                       active->m_iId != WEAPON_KNIFE &&
                                       active->m_iId != WEAPON_HEGRENADE &&
                                       active->m_iId != WEAPON_FLASHBANG &&
                                       active->m_iId != WEAPON_SMOKEGRENADE &&
                                       active->m_iId != WEAPON_C4;
                if (isFirearm) {
                    if (active->m_iClip == 0) {
                        pm->cmd.buttons |= IN_RELOAD;
                    } else {
                        const bool triggerDown = active->IsPistol()
                            ? (std::fmod(t + id * 0.07, 0.24) < 0.12)
                            : (std::fmod(t + id * 0.13, 0.75) < 0.60);
                        if (triggerDown) pm->cmd.buttons |= IN_ATTACK;
                    }
                }
            }
            if (e) e->v.button = pm->cmd.buttons;
        }
    }
    chain->callNext(pm, server);
}

void Hook_PM_Jump(IReGameHook_PM_Jump* chain) {
    playermove_t* pm = g_ReGameApi ? g_ReGameApi->GetPlayerMove() : nullptr;
    if (!pm) {
        chain->callNext();
        return;
    }

    const int id = pm->player_index + 1;
    const bool validPlayer = (id >= 1 && id <= MaxClientsSafe());

    // Native C++ fast-bhop & double-jump physics (zero JS overhead on hot path!)
    const bool hardFrozen = (pm->flags & FL_FROZEN) != 0;
    const bool speedLocked = pm->maxspeed <= 2.0f;
    const bool bhopBlocked = hardFrozen || speedLocked;
    const bool freshPress = (pm->oldbuttons & IN_JUMP) == 0;
    const bool onGround = (pm->onground != -1);
    const bool bot = validPlayer && reze::engine::IsPlayerBot(id);

    float preSpeedXY = 0.0f;
    if (validPlayer && !hardFrozen && !pm->dead && pm->movetype == MOVETYPE_WALK) {
        if (onGround) {
            g_AirJumpsUsed[id] = 0;
            if (!bhopBlocked) {
                if ((g_FastBhopEnabled || g_NoJumpSlowdown) && freshPress) {
                    pm->fuser2 = 0.0f;
                }
                if (g_FastBhopEnabled && freshPress) {
                    preSpeedXY = std::sqrt(pm->velocity[0] * pm->velocity[0] + pm->velocity[1] * pm->velocity[1]);
                }
            }
        } else if (g_DoubleJumpEnabled &&
                   (freshPress || (bot && pm->velocity[2] > 0.0f && pm->velocity[2] <= 80.0f)) &&
                   pm->waterlevel < 2 &&
                   ((g_DoubleJumpAllowedMask & (1u << static_cast<uint32_t>(id - 1))) != 0u) && g_AirJumpsUsed[id] < g_DoubleJumpMaxAir) {
            pm->velocity[2] = g_DoubleJumpBoostZ;
            pm->flFallVelocity = 0.0f;
            pm->oldbuttons |= IN_JUMP;
            ++g_AirJumpsUsed[id];
        }
    }

    if (validPlayer) {
        reze::Vec3 vel = ToVec3(pm->velocity);
        const auto res = reze::events::OnPlayerJumpPre(id, vel, pm->flags, pm->oldbuttons);
        pm->velocity[0] = vel.x;
        pm->velocity[1] = vel.y;
        pm->velocity[2] = vel.z;
        if (res == reze::HookResult::Supercede) {
            return;
        }
    }

    chain->callNext();

    if (validPlayer && g_FastBhopEnabled && onGround && pm->onground == -1 && !bhopBlocked) {
        pm->fuser2 = 0.0f;
        const float postXY = std::sqrt(pm->velocity[0] * pm->velocity[0] + pm->velocity[1] * pm->velocity[1]);
        if (preSpeedXY > postXY && postXY > 1e-3f) {
            const float target = std::min(preSpeedXY, g_BhopMaxSpeed);
            const float scale = target / postXY;
            pm->velocity[0] *= scale;
            pm->velocity[1] *= scale;
        }
    }

    if (validPlayer) {
        reze::events::OnPlayerJumpPost(id, ToVec3(pm->velocity), pm->flags);
    }
}

BOOL Hook_CBasePlayerWeapon_DefaultDeploy(IReGameHook_CBasePlayerWeapon_DefaultDeploy* chain,
                                          CBasePlayerWeapon* pWeapon, char* szViewModel,
                                          char* szWeaponModel, int iAnim, char* szAnimExt, int skiplocal) {
    if (pWeapon && pWeapon->m_pPlayer) {
        const int id = IndexOfEnt(pWeapon->m_pPlayer);
        const int weapEnt = IndexOfEnt(pWeapon);
        const std::string origVm = szViewModel ? szViewModel : "";
        const std::string origWm = szWeaponModel ? szWeaponModel : "";
        std::string vm = origVm;
        std::string wm = origWm;
        const auto res = reze::events::OnWeaponDeploy(id, weapEnt, pWeapon->m_iId, vm, wm);
        if (res == reze::HookResult::Supercede) {
            return FALSE;
        }
        const bool ezOverridden = reze::ez_compat::ApplyWeaponModelOverrides(id, pWeapon->m_iId, vm, wm);
        if (res == reze::HookResult::Handled || ezOverridden || vm != origVm || wm != origWm) {
            // vm/wm are stack-local std::string buffers; intern overrides via
            // pfnAllocString so callNext receives engine-pool pointers.
            char* nextVm = (vm != origVm) ? InternEngineString(vm) : szViewModel;
            char* nextWm = (wm != origWm) ? InternEngineString(wm) : szWeaponModel;
            return chain->callNext(pWeapon, nextVm, nextWm, iAnim, szAnimExt, skiplocal);
        }
    }
    return chain->callNext(pWeapon, szViewModel, szWeaponModel, iAnim, szAnimExt, skiplocal);
}

int Hook_CBasePlayerWeapon_DefaultReload(IReGameHook_CBasePlayerWeapon_DefaultReload* chain,
                                         CBasePlayerWeapon* pWeapon, int iClipSize, int iAnim, float fDelay) {
    const int ret = chain->callNext(pWeapon, iClipSize, iAnim, fDelay);
    if (ret && pWeapon && pWeapon->m_pPlayer) {
        reze::events::OnWeaponReload(IndexOfEnt(pWeapon->m_pPlayer), IndexOfEnt(pWeapon), pWeapon->m_iId);
    }
    return ret;
}

bool Hook_CBasePlayerWeapon_DefaultShotgunReload(IReGameHook_CBasePlayerWeapon_DefaultShotgunReload* chain,
                                                 CBasePlayerWeapon* pWeapon, int iShellId, int iMaxClip,
                                                 float fDelay, float fDelay2,
                                                 const char* pszReloadSound1, const char* pszReloadSound2) {
    const bool ret = chain->callNext(pWeapon, iShellId, iMaxClip, fDelay, fDelay2, pszReloadSound1, pszReloadSound2);
    if (ret && pWeapon && pWeapon->m_pPlayer) {
        reze::events::OnWeaponReload(IndexOfEnt(pWeapon->m_pPlayer), IndexOfEnt(pWeapon), pWeapon->m_iId);
    }
    return ret;
}

// Snapshot every live func_breakable whose bbox center is within radius + 512
// of the explosion origin. Scanning centers (instead of exact bbox distance)
// is cheap (< a few hundred edicts per map) and catches huge breakable walls
// whose center sits far outside the blast radius.
std::vector<PendingBreakableDamage> SnapshotBreakablesNear(const reze::Vec3& origin, float radius) {
    std::vector<PendingBreakableDamage> snap;
    if (!gpGlobals) return snap;
    const float scanRadius = radius + 512.0f;
    const float scanRadiusSq = scanRadius * scanRadius;
    const int last = gpGlobals->maxEntities;
    for (int i = MaxClientsSafe() + 1; i < last; ++i) {
        edict_t* e = EdictOf(i);
        if (!e || (!IsFuncBreakable(e) && !IsNativeBossEnt(e))) continue;
        if (e->v.takedamage == DAMAGE_NO || e->v.health <= 0.0f) continue;
        const Vector center = (e->v.absmin + e->v.absmax) * 0.5f;
        const Vector delta = center - FromVec3(origin);
        if (delta.LengthSquared() > scanRadiusSq) continue;
        PendingBreakableDamage item;
        item.entIdx = i;
        item.preHp = e->v.health;
        item.isBoss = IsNativeBossEnt(e);
        snap.push_back(item);
    }
    return snap;
}

// After an explosion, diff each snapshotted breakable's health and emit the
// damage/killed events with the real dealt damage and the grenade owner as
// kill credit. Missing/freed/KILLME/dead entities count as postHp = 0.
void EmitExplosionBreakableEvents(const std::vector<PendingBreakableDamage>& snap, int inflictor, int attacker, int damageBits) {
    for (const auto& item : snap) {
        edict_t* e = EdictOf(item.entIdx);
        const float postHp = (e && e->v.deadflag == DEAD_NO && (e->v.flags & FL_KILLME) == 0)
                                 ? e->v.health
                                 : 0.0f;
        if (item.isBoss) {
            // Boss entities are never destroyed: restore the HP buffer immediately
            // and route the hit to the boss_damage event only.
            float damage = item.preHp - postHp;
            if (damage <= 0.0f) continue;
            if (e && !e->free) {
                e->v.health = kNativeBossHealthBuffer;
                e->v.deadflag = DEAD_NO;
                e->v.flags &= ~FL_KILLME;
            }
            reze::events::OnBossDamage(item.entIdx, inflictor, attacker, damage, damageBits);
            continue;
        }
        if (postHp >= item.preHp) continue;
        float damage = item.preHp - postHp;
        reze::events::OnEntityBreakableDamage(item.entIdx, inflictor, attacker, damage, damageBits);
        if (postHp <= 0.0f) {
            reze::events::OnEntityBreakableKilled(item.entIdx, attacker);
        }
    }
}

void Hook_ClearMultiDamage(IReGameHook_ClearMultiDamage* chain) {
    g_PendingBreakables.clear();
    chain->callNext();
}

void Hook_AddMultiDamage(IReGameHook_AddMultiDamage* chain, entvars_t* pevInflictor,
                         CBaseEntity* pEntity, float flDamage, int bitsDamageType) {
    // Do NOT fire JS events per pellet here: accumulate func_breakable hits so
    // Hook_ApplyMultiDamage can report the true total damage and kill credit
    // once per batch.
    if (pEntity && pEntity->pev && (IsFuncBreakable(pEntity->edict()) || IsNativeBossEnt(pEntity->edict()))) {
        const int entIdx = IndexOfEnt(pEntity);
        const int inflictor = (pevInflictor && pevInflictor->pContainingEntity)
                                  ? IndexOf(pevInflictor->pContainingEntity)
                                  : 0;
        PendingBreakableDamage* entry = nullptr;
        for (auto& pending : g_PendingBreakables) {
            if (pending.entIdx == entIdx) {
                entry = &pending;
                break;
            }
        }
        if (!entry) {
            entry = &g_PendingBreakables.emplace_back();
            entry->entIdx = entIdx;
            entry->preHp = pEntity->pev->health;
            entry->inflictor = inflictor;
            entry->isBoss = IsNativeBossEnt(pEntity->edict());
        }
        if (inflictor) {
            entry->inflictor = inflictor;
        }
        entry->totalDamage += flDamage;
        entry->bitsDamageType |= bitsDamageType;
    }
    chain->callNext(pevInflictor, pEntity, flDamage, bitsDamageType);
}

void Hook_ApplyMultiDamage(IReGameHook_ApplyMultiDamage* chain, entvars_t* pevInflictor, entvars_t* pevAttacker) {
    // Swap the pending batch out BEFORE any JS callback or callNext so nested
    // damage (a breakable exploding into another breakable) cannot corrupt it.
    std::vector<PendingBreakableDamage> batch;
    batch.swap(g_PendingBreakables);

    edict_t* eAtk = (pevAttacker && pevAttacker->pContainingEntity) ? pevAttacker->pContainingEntity : nullptr;
    const int attacker = eAtk ? IndexOf(eAtk) : 0;
    const int inflictor = (pevInflictor && pevInflictor->pContainingEntity)
                              ? IndexOf(pevInflictor->pContainingEntity)
                              : attacker;

    if (batch.empty()) {
        chain->callNext(pevInflictor, pevAttacker);
        return;
    }

    // Fire the damage events BEFORE callNext: director.js scales boss HP on
    // the first hit by writing ev.entity.health, and that must land before
    // the engine deducts the accumulated damage.
    bool anyCancelled = false;
    bool allBoss = true;
    std::vector<float> preHpAfterScale(batch.size(), 0.0f);
    for (size_t i = 0; i < batch.size(); ++i) {
        PendingBreakableDamage& item = batch[i];
        if (!item.isBoss) allBoss = false;
        edict_t* e = EdictOf(item.entIdx);
        if (!e || e->v.health <= 0.0f) {
            continue;
        }
        float damage = item.totalDamage;
        const auto res = item.isBoss
            ? reze::events::OnBossDamage(
                  item.entIdx, item.inflictor ? item.inflictor : inflictor, attacker, damage, item.bitsDamageType)
            : reze::events::OnEntityBreakableDamage(
                  item.entIdx, item.inflictor ? item.inflictor : inflictor, attacker, damage, item.bitsDamageType);
        if (res == reze::HookResult::Supercede) {
            anyCancelled = true;
        }
        // Re-capture AFTER the event in case JS rescaled the breakable's HP.
        preHpAfterScale[i] = !e->free ? e->v.health : item.preHp;
    }

    if (anyCancelled || allBoss) {
        // Cancel the pending multi-damage application cleanly (gMultiDamage
        // holds a single entity, so this exactly prevents the breakable hit).
        // For all-boss batches this also keeps CBaseEntity::TakeDamage from ever
        // deducting/removing our shootable boss entity: the HP buffer is managed
        // exclusively through OnBossDamage.
        if (g_ReGameFuncs && g_ReGameFuncs->ClearMultiDamage) {
            g_ReGameFuncs->ClearMultiDamage();
        }
        return;
    }

    chain->callNext(pevInflictor, pevAttacker);

    for (size_t i = 0; i < batch.size(); ++i) {
        if (batch[i].isBoss) {
            // callNext may still have deducted damage from a boss entity in a
            // mixed batch: restore the HP buffer and never report a kill.
            if (edict_t* postE = EdictOf(batch[i].entIdx)) {
                if (!postE->free) {
                    postE->v.health = kNativeBossHealthBuffer;
                    postE->v.deadflag = DEAD_NO;
                    postE->v.flags &= ~FL_KILLME;
                }
            }
            continue;
        }
        if (preHpAfterScale[i] <= 0.0f) {
            continue;
        }
        edict_t* postE = EdictOf(batch[i].entIdx);
        if (!postE || postE->v.health <= 0.0f || postE->v.deadflag != DEAD_NO || (postE->v.flags & FL_KILLME) != 0) {
            reze::events::OnEntityBreakableKilled(batch[i].entIdx, attacker);
        }
    }
}

void ApplyGrenadeThrowHook(entvars_t* pevOwner, CGrenade* gren, reze::GrenadeSlot slot, float time) {
    if (!gren || !gren->pev) return;
    const int owner = (pevOwner && pevOwner->pContainingEntity) ? IndexOf(pevOwner->pContainingEntity) : 0;
    float fuse = time;
    const auto res = reze::events::OnGrenadeThrow(owner, IndexOfEnt(gren), slot, fuse);
    if (gpGlobals && fuse >= 0.0f && (res == reze::HookResult::Handled || std::fabs(fuse - time) > 1e-4f)) {
        gren->pev->dmgtime = gpGlobals->time + fuse;
    }
}

CGrenade* Hook_ThrowHeGrenade(IReGameHook_ThrowHeGrenade* chain, entvars_t* pevOwner, Vector& vecStart,
                              Vector& vecVelocity, float time, int iTeam, unsigned short usEvent) {
    CGrenade* gren = chain->callNext(pevOwner, vecStart, vecVelocity, time, iTeam, usEvent);
    ApplyGrenadeThrowHook(pevOwner, gren, reze::GrenadeSlot::HE, time);
    return gren;
}

CGrenade* Hook_ThrowFlashbang(IReGameHook_ThrowFlashbang* chain, entvars_t* pevOwner, Vector& vecStart,
                              Vector& vecVelocity, float time) {
    CGrenade* gren = chain->callNext(pevOwner, vecStart, vecVelocity, time);
    ApplyGrenadeThrowHook(pevOwner, gren, reze::GrenadeSlot::Flash, time);
    return gren;
}

CGrenade* Hook_ThrowSmokeGrenade(IReGameHook_ThrowSmokeGrenade* chain, entvars_t* pevOwner, Vector& vecStart,
                                 Vector& vecVelocity, float time, unsigned short usEvent) {
    CGrenade* gren = chain->callNext(pevOwner, vecStart, vecVelocity, time, usEvent);
    ApplyGrenadeThrowHook(pevOwner, gren, reze::GrenadeSlot::Smoke, time);
    return gren;
}

void Hook_CGrenade_ExplodeHeGrenade(IReGameHook_CGrenade_ExplodeHeGrenade* chain, CGrenade* pGrenade,
                                    TraceResult* pTrace, int bitsDamageType) {
    if (pGrenade && pGrenade->pev) {
        const int owner = pGrenade->pev->owner ? IndexOf(pGrenade->pev->owner) : 0;
        if (reze::events::OnGrenadeExplode(owner, IndexOfEnt(pGrenade), reze::GrenadeSlot::HE,
                                           ToVec3(pGrenade->pev->origin)) == reze::HookResult::Supercede) {
            if (g_ReGameFuncs && g_ReGameFuncs->UTIL_Remove) g_ReGameFuncs->UTIL_Remove(pGrenade);
            return;
        }
        // ReGameDLL's HE explosion applies RadiusDamage(origin, pev, owner,
        // pev->dmg, 350, CLASS_NONE, DMG_BLAST): snapshot nearby breakables so
        // the explosion reports accurate damage and kill credit.
        const int grenIdx = IndexOfEnt(pGrenade);
        const auto snap = SnapshotBreakablesNear(ToVec3(pGrenade->pev->origin), 350.0f);
        chain->callNext(pGrenade, pTrace, bitsDamageType);
        EmitExplosionBreakableEvents(snap, grenIdx, owner, DMG_BLAST | bitsDamageType);
        return;
    }
    chain->callNext(pGrenade, pTrace, bitsDamageType);
}

void Hook_CGrenade_ExplodeFlashbang(IReGameHook_CGrenade_ExplodeFlashbang* chain, CGrenade* pGrenade,
                                    TraceResult* pTrace, int bitsDamageType) {
    if (pGrenade && pGrenade->pev) {
        const int owner = pGrenade->pev->owner ? IndexOf(pGrenade->pev->owner) : 0;
        if (reze::events::OnGrenadeExplode(owner, IndexOfEnt(pGrenade), reze::GrenadeSlot::Flash,
                                           ToVec3(pGrenade->pev->origin)) == reze::HookResult::Supercede) {
            if (g_ReGameFuncs && g_ReGameFuncs->UTIL_Remove) g_ReGameFuncs->UTIL_Remove(pGrenade);
            return;
        }
    }
    chain->callNext(pGrenade, pTrace, bitsDamageType);
}

void Hook_CGrenade_ExplodeSmokeGrenade(IReGameHook_CGrenade_ExplodeSmokeGrenade* chain, CGrenade* pGrenade) {
    if (pGrenade && pGrenade->pev) {
        const int owner = pGrenade->pev->owner ? IndexOf(pGrenade->pev->owner) : 0;
        if (reze::events::OnGrenadeExplode(owner, IndexOfEnt(pGrenade), reze::GrenadeSlot::Smoke,
                                           ToVec3(pGrenade->pev->origin)) == reze::HookResult::Supercede) {
            if (g_ReGameFuncs && g_ReGameFuncs->UTIL_Remove) g_ReGameFuncs->UTIL_Remove(pGrenade);
            return;
        }
    }
    chain->callNext(pGrenade);
}


} // namespace reze::regame_bridge
