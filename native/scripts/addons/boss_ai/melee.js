/** Directional melee swing execution. */

import * as reze from "reze";
import * as cfg from "../../core/config.js";
import * as core from "../../core/engine.js";
import * as zoneEditor from "../../modules/zone_editor.js";
import { angleDeltaDeg } from "./geometry.js";
import { canHurtPlayer, markPlayerHurt } from "./state.js";

function ctxSound(ctx, boss, key) {
  const s = ctx && ctx.sounds;
  if (s) {
    if (typeof s[key] === "string" && s[key]) return s[key];
    const pk = boss && boss.presetKey;
    if (pk && s[pk] && typeof s[pk][key] === "string" && s[pk][key]) return s[pk][key];
  }
  return (ctx && ctx.fallbackSound) || "buttons/blip1.wav";
}

export function executeMeleeCleave(boss, ent, arch, meleeState, now, ctx) {
  const preset = boss.preset;
  const hitZombies = Boolean(cfg.get("bosses.hit_zombies", false));

  // Swing FX + sound (once per swing)
  reze.sound.emitAt(ent.origin, ctxSound(ctx, boss, "attack"), 1.0, 1.0, 0, 100);
  if (ctx && ctx.sprShockwave > 0) {
    reze.fx.beamCylinder(ent.origin, Math.max(40, arch.meleeReach * 0.6), ctx.sprShockwave, {
      lifeTenths: 8,
      width: 12,
      noise: 0,
      color: preset.color,
      brightness: 240,
      speed: 14,
    });
  }
  reze.fx.dlight(ent.origin, 24, preset.color, 8, 20);

  for (const p of reze.players.alive()) {
    if (!p || !p.connected || !p.alive) continue;
    if (!hitZombies && !core.isHuman(p.id)) continue;
    if (!boss.testMode && zoneEditor.isEditing(p.id)) continue;

    const dx = p.origin.x - ent.origin.x;
    const dy = p.origin.y - ent.origin.y;
    const d2 = Math.hypot(dx, dy);
    if (d2 > arch.meleeReach) continue;
    if (Math.abs(p.origin.z - ent.origin.z) > 96) continue;
    if (d2 > 1e-6) {
      const ang = (Math.atan2(dy, dx) * 180) / Math.PI;
      if (Math.abs(angleDeltaDeg(ang, meleeState.aimYaw)) > arch.meleeConeHalfDeg) continue;
    }
    // LOS from boss chest to player chest
    const tr = reze.entities.traceLine(
      { x: ent.origin.x, y: ent.origin.y, z: ent.origin.z + 36 },
      { x: p.origin.x, y: p.origin.y, z: p.origin.z + 24 },
      boss.entId,
      true
    );
    if (!tr || tr.fraction < 0.85) continue;
    if (!canHurtPlayer(boss, p.id, now)) continue;

    if (!boss.testMode) {
      const dmg = preset.meleeDamage;
      if (p.health <= dmg) {
        p.kill(false);
        reze.hud.deathMessage(boss.entId, p.id, false, "boss");
      } else {
        p.health = Math.max(1, p.health - dmg);
      }
    }
    markPlayerHurt(boss, p.id, now);

    // Clean outward knockback
    const len = d2 || 1;
    p.applyKnockback(
      {
        x: (dx / len) * arch.meleeKnockback,
        y: (dy / len) * arch.meleeKnockback,
        z: arch.meleeKnockback * 0.6,
      },
      boss.entId,
      900,
      480
    );
    if (!p.bot && !p.hltv) {
      p.screenFade({
        duration: 0.25,
        hold: 0.05,
        flags: 0,
        r: preset.color.r,
        g: preset.color.g,
        b: preset.color.b,
        alpha: 110,
      });
      if (typeof p.screenShake === "function") {
        p.screenShake({ amplitude: 8, duration: 0.4, frequency: 45 });
      }
    }
  }
}
