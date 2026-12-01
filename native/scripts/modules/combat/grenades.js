import * as reze from "reze";
import * as core from "../../core/engine.js";
import { state } from "./state.js";
import {
  SLOT_WEAPON_MAP,
  isValidPlayerId,
  normalizeRgb,
  normalizeSlot,
} from "./shared.js";

export function registerGrenade(spec) {
  if (!spec || typeof spec !== "object") return -1;
  const key = String(spec.key || "").trim();
  const slot = normalizeSlot(spec.slot);
  if (!key || slot === -1) return -1;

  const def = {
    id: -1,
    key,
    name: String(spec.name || key),
    slot,
    trailRgb: normalizeRgb(spec.trailRgb ?? spec.trail_rgb, {
      r: 255,
      g: 255,
      b: 255,
    }),
    glowRgb: normalizeRgb(spec.glowRgb ?? spec.glow_rgb, { r: 0, g: 0, b: 0 }),
    fuseTime:
      spec.fuseTime !== undefined
        ? Number(spec.fuseTime)
        : Number(spec.fuse_time ?? -1.0),
    detonateOnImpact: Boolean(
      spec.detonateOnImpact ?? spec.detonate_on_impact ?? spec.impact_detonate ?? false
    ),
    onThrow: typeof spec.onThrow === "function" ? spec.onThrow : null,
    onExplode: typeof spec.onExplode === "function" ? spec.onExplode : null,
  };

  const existingId = state.grenadeKeyToId.get(key);
  if (existingId !== undefined) {
    def.id = existingId;
    state.grenades[existingId] = def;
    return existingId;
  }

  const newId = state.grenades.length;
  def.id = newId;
  state.grenades.push(def);
  state.grenadeKeyToId.set(key, newId);
  return newId;
}

export function findGrenade(keyOrId) {
  if (typeof keyOrId === "number") {
    return keyOrId >= 0 && keyOrId < state.grenades.length
      ? state.grenades[keyOrId]
      : null;
  }
  const id = state.grenadeKeyToId.get(String(keyOrId || ""));
  return id !== undefined ? state.grenades[id] : null;
}

export function setPlayerGrenade(id, slot, keyOrId) {
  if (!isValidPlayerId(id)) return false;
  const s = normalizeSlot(slot);
  if (s === -1) return false;

  if (keyOrId === null || keyOrId === undefined || keyOrId === "" || keyOrId === -1) {
    state.playerGrenades[id][s] = -1;
    return true;
  }

  const g = findGrenade(keyOrId);
  if (!g || g.slot !== s) return false;
  state.playerGrenades[id][s] = g.id;
  return true;
}

export function getPlayerGrenade(id, slot) {
  if (!isValidPlayerId(id)) return null;
  const s = normalizeSlot(slot);
  if (s === -1) return null;
  const gid = state.playerGrenades[id][s];
  return gid >= 0 && gid < state.grenades.length ? state.grenades[gid].key : null;
}

export function giveGrenade(id, keyOrId, count = 1) {
  if (!isValidPlayerId(id) || count <= 0) return false;
  const p = reze.players.byId(id);
  if (!p || !p.alive) return false;
  const g = findGrenade(keyOrId);
  if (!g) return false;

  const slotInfo = SLOT_WEAPON_MAP[g.slot];
  if (!slotInfo) return false;

  state.playerGrenades[id][g.slot] = g.id;
  const curAmmo = p.getBpAmmo(slotInfo.weaponId);
  if (!p.hasItem(slotInfo.classname)) {
    p.giveItem(slotInfo.classname, 0);
  }
  p.setBpAmmo(slotInfo.weaponId, curAmmo + count);
  return true;
}

export function getEntityGrenade(entId) {
  const ent = reze.entities.byId(entId);
  if (!ent || !ent.valid) return null;
  const tag = ent.getIntUser(4);
  if (tag <= 0) return null;
  const gid = tag - 1;
  return gid >= 0 && gid < state.grenades.length ? state.grenades[gid] : null;
}

export function trackImpactGrenade(entId) {
  if (entId > 0) state.impactGrenadeEnts.add(entId);
}

export function isImpactGrenadeTracked(entId) {
  return state.impactGrenadeEnts.has(entId);
}

export function handleGrenadeThrow(ev) {
  const p = ev.player;
  if (!p || !isValidPlayerId(p.id)) return;
  const slot = ev.slot;
  if (slot < 0 || slot > 2) return;

  const gid = state.playerGrenades[p.id][slot];
  if (gid < 0 || gid >= state.grenades.length) return;

  const def = state.grenades[gid];
  const ent = reze.entities.byId(ev.grenadeEnt);
  if (!ent || !ent.valid) return;

  ent.setIntUser(4, gid + 1);

  if (def.glowRgb.r !== 0 || def.glowRgb.g !== 0 || def.glowRgb.b !== 0) {
    ent.setRendering(19, def.glowRgb, 0, 16);
  }

  if (
    state.trailSpriteIndex > 0 &&
    (def.trailRgb.r !== 0 || def.trailRgb.g !== 0 || def.trailRgb.b !== 0)
  ) {
    reze.fx.beamFollow(ev.grenadeEnt, state.trailSpriteIndex, 10, 6, def.trailRgb, 200);
  }

  if (def.fuseTime >= 0.0) {
    ev.fuseTime = def.fuseTime;
  }

  if (def.detonateOnImpact) {
    state.impactGrenadeEnts.add(ev.grenadeEnt);
  }

  const payload = {
    id: p.id,
    player: p,
    entId: ev.grenadeEnt,
    entity: ent,
    grenadeId: gid,
    grenadeKey: def.key,
    slot,
  };
  if (def.onThrow) {
    try {
      def.onThrow(payload);
    } catch (err) {
      reze.server.error(`[ReZE Combat] Grenade '${def.key}' onThrow error: ${err}`);
    }
  }
  core.emit("grenade_throw", payload);
}

export function handleGrenadeTouch(ev) {
  if (state.impactGrenadeEnts.size === 0 || !ev || !ev.entity) return;
  if (!state.impactGrenadeEnts.has(ev.entity.id)) return;
  if (ev.other === ev.entity.owner) return;

  state.impactGrenadeEnts.delete(ev.entity.id);
  const now = reze.server.gameTime;
  ev.entity.dmgtime = now;
  ev.entity.setNextThink(now + 0.001);
}

export function handleGrenadeExplode(ev) {
  state.impactGrenadeEnts.delete(ev.grenadeEnt);
  const def = getEntityGrenade(ev.grenadeEnt);
  if (!def) return;

  const ownerId = ev.owner ? ev.owner.id : 0;
  const payload = {
    ownerId,
    owner: ev.owner,
    entId: ev.grenadeEnt,
    grenadeId: def.id,
    grenadeKey: def.key,
    slot: ev.slot,
    origin: ev.origin,
    cancelled: false,
    cancel() {
      this.cancelled = true;
    },
  };

  if (def.onExplode) {
    try {
      def.onExplode(payload);
    } catch (err) {
      reze.server.error(`[ReZE Combat] Grenade '${def.key}' onExplode error: ${err}`);
    }
  }

  core.emit("grenade_explode", payload);

  if (payload.cancelled) {
    const ent = reze.entities.byId(ev.grenadeEnt);
    if (ent && ent.valid) {
      ent.setIntUser(4, 0);
    }
    ev.cancel();
  }
}
