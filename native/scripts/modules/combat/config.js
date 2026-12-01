import * as reze from "reze";
import * as cfg from "../../core/config.js";
import { state } from "./state.js";
import {
  ARMOR_HIT_SOUND,
  DEFAULT_TRAIL_SPRITE,
  HITGROUP_CHEST,
  HITGROUP_GENERIC,
  HITGROUP_HEAD,
  HITGROUP_LEFTARM,
  HITGROUP_LEFTLEG,
  HITGROUP_RIGHTARM,
  HITGROUP_RIGHTLEG,
  HITGROUP_STOMACH,
  MAX_WEAPONS,
  clamp,
  resolveWeaponIdByName,
} from "./shared.js";

function initDefaultWeaponKb() {
  state.weaponKb.fill(1.0);
  state.weaponKb[1] = 1.05;
  state.weaponKb[10] = 1.15;
  state.weaponKb[11] = 1.05;
  state.weaponKb[16] = 1.05;
  state.weaponKb[17] = 1.0;
  state.weaponKb[26] = 1.65;
  state.weaponKb[21] = 2.4;
  state.weaponKb[5] = 2.1;
  state.weaponKb[7] = 1.15;
  state.weaponKb[12] = 1.3;
  state.weaponKb[19] = 1.25;
  state.weaponKb[23] = 1.15;
  state.weaponKb[30] = 1.35;
  state.weaponKb[8] = 1.4;
  state.weaponKb[14] = 1.3;
  state.weaponKb[15] = 1.3;
  state.weaponKb[22] = 1.4;
  state.weaponKb[27] = 1.4;
  state.weaponKb[28] = 1.45;
  state.weaponKb[3] = 1.8;
  state.weaponKb[13] = 1.55;
  state.weaponKb[18] = 2.25;
  state.weaponKb[20] = 1.45;
  state.weaponKb[24] = 1.55;
  state.weaponKb[29] = 0.6;
  state.weaponKb[4] = 2.0;
}

function applyWeaponKbMap(mapObj) {
  if (!mapObj || typeof mapObj !== "object" || Array.isArray(mapObj)) return;
  for (const [k, v] of Object.entries(mapObj)) {
    const num = Number(v);
    if (!Number.isFinite(num) || num < 0) continue;
    const wid = resolveWeaponIdByName(k);
    if (wid > 0 && wid < MAX_WEAPONS) {
      state.weaponKb[wid] = num;
    }
  }
}

function applyWeaponKbArray(arr) {
  if (!Array.isArray(arr)) return;
  for (const entry of arr) {
    if (!entry || typeof entry !== "object") continue;
    const wpnName = entry.weapon || entry.classname || "";
    const kb = Number(entry.knockback);
    if (!wpnName || !Number.isFinite(kb) || kb < 0) continue;
    const wid = resolveWeaponIdByName(wpnName);
    if (wid > 0 && wid < MAX_WEAPONS) {
      state.weaponKb[wid] = kb;
    }
  }
}

export function loadCombatConfig() {
  initDefaultWeaponKb();

  state.kbEnabled = Boolean(cfg.get("combat.knockback.enabled", true));
  state.kbBaseScale = Number(cfg.get("combat.knockback.base_scale", 140.0)) || 140.0;
  state.kbRefDamage = Math.max(
    1.0,
    Number(cfg.get("combat.knockback.reference_damage", 25.0)) || 25.0
  );
  state.kbDuckMult = Number(cfg.get("combat.knockback.duck_mult", 0.75));
  state.kbAirMult = Number(cfg.get("combat.knockback.airborne_mult", 1.2));
  state.kbFalloffMin = Number(cfg.get("combat.knockback.falloff_min_dist", 200.0));
  state.kbFalloffMax = Number(cfg.get("combat.knockback.falloff_max_dist", 1400.0));
  state.kbFalloffMinMul = clamp(
    Number(cfg.get("combat.knockback.falloff_min_mult", 0.35)),
    0.0,
    2.0
  );
  state.kbZBoost = Number(cfg.get("combat.knockback.z_boost", 18.0));
  state.kbMaxVelocity = Math.max(
    100.0,
    Number(cfg.get("combat.knockback.max_velocity", 900.0)) || 900.0
  );
  state.kbMaxZVel = Math.max(
    100.0,
    Number(cfg.get("combat.knockback.max_z_velocity", 420.0)) || 420.0
  );
  state.kbPainShock = clamp(
    Number(cfg.get("combat.knockback.pain_shock", 0.85)),
    0.1,
    1.0
  );

  state.hitgroupMult[HITGROUP_GENERIC] = Number(
    cfg.get("combat.knockback.hitgroup.generic", 1.0)
  );
  state.hitgroupMult[HITGROUP_HEAD] = Number(cfg.get("combat.knockback.hitgroup.head", 1.35));
  state.hitgroupMult[HITGROUP_CHEST] = Number(cfg.get("combat.knockback.hitgroup.chest", 1.0));
  state.hitgroupMult[HITGROUP_STOMACH] = Number(
    cfg.get("combat.knockback.hitgroup.stomach", 1.0)
  );
  const armMult = Number(cfg.get("combat.knockback.hitgroup.arms", 0.85));
  const legMult = Number(cfg.get("combat.knockback.hitgroup.legs", 0.75));
  state.hitgroupMult[HITGROUP_LEFTARM] = armMult;
  state.hitgroupMult[HITGROUP_RIGHTARM] = armMult;
  state.hitgroupMult[HITGROUP_LEFTLEG] = legMult;
  state.hitgroupMult[HITGROUP_RIGHTLEG] = legMult;

  state.blockFriendlyFire = Boolean(cfg.get("combat.block_friendly_fire", true));
  state.blockPreActiveDmg = Boolean(cfg.get("combat.block_pre_active_damage", true));
  state.armorProtects = Boolean(cfg.get("combat.infection.armor_protects", true));
  state.armorDrainMult = Math.max(
    0.0,
    Number(cfg.get("combat.infection.armor_drain_mult", 1.0)) || 0.0
  );
  state.armorDrainFixed = Math.max(
    0,
    Math.round(Number(cfg.get("combat.infection.armor_drain_per_hit", 0)) || 0)
  );
  state.blockHumanFlash = Boolean(cfg.get("combat.grenades.block_human_flash", true));
  state.bossKillsHuman = Boolean(cfg.get("combat.infection.boss_kills_human", true));
  state.lastHumanKill = Boolean(cfg.get("combat.infection.last_human_kill", false));
  state.spawnGraceSec = Math.max(
    0.0,
    Number(cfg.get("combat.infection.spawn_grace", 0.0)) || 0.0
  );
  state.humanizeGraceSec = Math.max(
    0.0,
    Number(cfg.get("combat.infection.humanize_grace", 3.0)) || 0.0
  );
  state.assistMinRatio = clamp(
    Number(cfg.get("combat.assist.min_ratio", 0.15)) || 0.15,
    0.01,
    1.0
  );

  const weaponsDom = cfg.getDomain("weapons");
  if (weaponsDom && typeof weaponsDom === "object") {
    applyWeaponKbMap(weaponsDom.knockback || weaponsDom.knockback_powers);
    applyWeaponKbArray(weaponsDom.primary || weaponsDom.primaries);
    applyWeaponKbArray(weaponsDom.secondary || weaponsDom.secondaries);
    applyWeaponKbArray(weaponsDom.weapons);
  }
  applyWeaponKbMap(cfg.get("combat.knockback.weapons", null));
}

export function precacheCombatAssets() {
  const trailPath = String(
    cfg.get("combat.grenades.trail_sprite", DEFAULT_TRAIL_SPRITE) || DEFAULT_TRAIL_SPRITE
  );
  const effectiveTrail =
    trailPath === DEFAULT_TRAIL_SPRITE || reze.server.fileExists(trailPath)
      ? trailPath
      : DEFAULT_TRAIL_SPRITE;
  state.trailSpriteIndex = reze.server.precacheModel(effectiveTrail);

  if (reze.server.fileExists(`sound/${ARMOR_HIT_SOUND}`)) {
    reze.server.precacheSound(ARMOR_HIT_SOUND);
    state.hasArmorSound = true;
  }
}
