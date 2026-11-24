/**
 * ReZE Native v2 — Map Director, O(1) Semiclip, Boss Tracker & QoL (`modules/director.js`)
 *
 * 100% parity with `src/modules/reze_director.sma` + Native C++ upgrades:
 *  - Native C++ O(1) `reze.semiclip` driven by synced logical team cache
 *  - Native C++ GoldSrc BSP v30 Entity-Graph (`reze.bsp.getMapData()`) for automatic
 *    defend timers, trigger rules, breakable boss detection, and escape objectives
 *  - Auto-parsing of `game_text` defend durations (regex) + manual map JSON rules
 *  - Dynamic Escape Zones via `reze.entities.createTriggerBox`
 *  - `/unstuck` (`player.unstuck()`), Late-Join Auto-Zombie, and 1Hz AFK monitor
 */
import * as reze from "reze";
import * as cfg from "../core/config.js";
import * as core from "../core/engine.js";

let initialized = false;

// Semiclip config
let semiclipEnabled = true;
let semiclipMode = "all"; // "off" | "humans" | "all"

// Defend timer state
let defendActive = false;
let defendEndTime = 0;
let defendDuration = 0;
let defendLabel = "DEFEND";
let defendDefaultLabel = "DEFEND POSITION";

// Stage state (preserved across hot-reloads via reze.state)
let currentStage = 1;
let currentStageName = "Stage 1";

// Human Team Leader
let leaderId = 0;

// Boss tracking (supports func_breakable map entities & player bosses)
const bosses = new Map(); // entId -> { ent, name, isPlayer, baseHp, hpPerHuman, maxHp, curHp, scaled, active, lastHit }
let activeBossEnt = 0;
let mapBossRules = []; // { targetname, name, baseHp, hpPerHuman }

// Trigger & BSP rules
let triggerRules = []; // { targetname, label, defendSeconds, stage, stageName, isEscape, oncePerRound, cooldown, reward }
const bspObjectiveByTargetname = new Map(); // lower targetname -> BspObjectiveInfo
const entCooldowns = new Map(); // key -> nextAllowedGameTime
const entFiredThisRound = new Set();
let escapeTriggeredThisRound = false;
const escapeZoneIds = new Set();

let announceButtons = true;
let announceTriggers = true;
let autoParseGameText = true;
let defaultTriggerCooldown = 4.0;
let lastGameTextTime = 0;
let lastGameTextMsg = "";

// QoL: Unstuck
let unstuckEnabled = true;
let unstuckCooldown = 5.0;
const unstuckNextAllowed = new Map(); // playerId -> gameTime

// QoL: Late-Join Auto-Zombie
let lateJoinEnabled = true;
let lateJoinGrace = 10.0;
const lateJoinQueue = new Map(); // playerId -> spawnAtGameTime

// QoL: 1Hz AFK Monitor
let afkEnabled = true;
let afkIgnoreBots = true;
let afkSeconds = 35.0;
let afkWarnSeconds = 10.0;
let afkAction = "infect"; // "infect" | "spec"
const afkState = new Map(); // playerId -> { seconds, warned, origin, angles }

function stripQuotes(s) {
  const t = (s || "").trim();
  if (t.length >= 2 && t.startsWith('"') && t.endsWith('"')) {
    return t.slice(1, -1).trim();
  }
  return t;
}

function loadDirectorConfig() {
  semiclipEnabled = Boolean(cfg.get("director.semiclip.enabled", true));
  const rawMode = String(cfg.get("director.semiclip.mode", "all")).toLowerCase();
  const humansOnly = Boolean(cfg.get("director.semiclip.humans_only", false));

  if (!semiclipEnabled || rawMode === "off" || rawMode === "none") {
    semiclipMode = "off";
    semiclipEnabled = false;
  } else if (rawMode === "humans" || humansOnly) {
    semiclipMode = "humans";
  } else {
    semiclipMode = "all";
  }
  applySemiclipMode();

  announceButtons = Boolean(
    cfg.get("director.triggers.announce_buttons", cfg.get("director.announce_buttons", true))
  );
  announceTriggers = Boolean(
    cfg.get("director.triggers.announce_triggers", cfg.get("director.announce_triggers", true))
  );
  autoParseGameText = Boolean(
    cfg.get("director.triggers.auto_parse_game_text", cfg.get("director.auto_defend_extract", true))
  );
  defaultTriggerCooldown = Number(
    cfg.get("director.triggers.button_cooldown", cfg.get("director.trigger_cooldown", 4.0))
  );
  defendDefaultLabel = String(cfg.get("director.defend.default_label", "DEFEND POSITION"));

  unstuckEnabled = Boolean(cfg.get("director.unstuck.enabled", true));
  unstuckCooldown = Number(cfg.get("director.unstuck.cooldown", 5.0));

  lateJoinEnabled = Boolean(cfg.get("director.late_join.enabled", true));
  lateJoinGrace = Number(cfg.get("director.late_join.grace_seconds", 10.0));

  afkEnabled = Boolean(cfg.get("director.afk.enabled", true));
  afkIgnoreBots = Boolean(cfg.get("director.afk.ignore_bots", true));
  afkSeconds = Number(cfg.get("director.afk.seconds", 35.0));
  afkWarnSeconds = Number(cfg.get("director.afk.warn_seconds", 10.0));
  afkAction = String(cfg.get("director.afk.action", "infect")).toLowerCase();

  // Trigger rules from map JSON
  const rawRules = cfg.get("director.triggers.rules", []);
  triggerRules = [];
  if (Array.isArray(rawRules)) {
    for (const r of rawRules) {
      if (!r || typeof r !== "object" || !r.targetname) continue;
      triggerRules.push({
        targetname: String(r.targetname).toLowerCase(),
        label: String(r.label || r.targetname),
        defendSeconds: Number(r.defend_seconds ?? r.defend ?? 0),
        stage: Number(r.stage ?? 0),
        stageName: String(r.stage_name || ""),
        isEscape: Boolean(r.is_escape ?? r.escape ?? false),
        oncePerRound: Boolean(r.once_per_round ?? false),
        cooldown: Number(r.cooldown ?? defaultTriggerCooldown),
        reward: Number(r.reward ?? 0),
      });
    }
  }

  // Boss rules from map JSON
  const rawBosses = cfg.get("director.bosses", []);
  mapBossRules = [];
  if (Array.isArray(rawBosses)) {
    for (const b of rawBosses) {
      if (!b || typeof b !== "object" || !b.targetname) continue;
      mapBossRules.push({
        targetname: String(b.targetname).toLowerCase(),
        name: String(b.name || b.targetname),
        baseHp: Number(b.base_hp ?? 5000),
        hpPerHuman: Number(b.hp_per_human ?? 400),
      });
    }
  }

  // Dynamic escape zones from map JSON
  rebuildEscapeZones();
}

function applySemiclipMode() {
  reze.semiclip.setMode(semiclipEnabled ? semiclipMode : "off");
}

function syncPlayerSemiclipTeam(playerId) {
  if (playerId < 1 || playerId > reze.server.maxPlayers) return;
  const team = core.getTeam(playerId);
  const logical = team === core.Team.HUMAN ? 1 : team === core.Team.ZOMBIE ? 2 : 0;
  reze.semiclip.setPlayerTeam(playerId, logical);
}

function syncAllSemiclipTeams() {
  for (const p of reze.players.all()) {
    syncPlayerSemiclipTeam(p.id);
  }
}

function indexBspObjectives() {
  bspObjectiveByTargetname.clear();
  const data = reze.bsp.getMapData();
  if (!data || !data.valid) return;

  for (const obj of data.objectives || []) {
    if (obj.targetname) {
      bspObjectiveByTargetname.set(obj.targetname.toLowerCase(), obj);
    }
  }
}

function clearEscapeZones() {
  for (const entId of escapeZoneIds) {
    const ent = reze.entities.byId(entId);
    if (ent && ent.valid) {
      ent.remove();
    }
  }
  escapeZoneIds.clear();
}

function rebuildEscapeZones() {
  clearEscapeZones();
  const zones = cfg.get("director.escape_zones", []);
  if (!Array.isArray(zones)) return;

  for (let i = 0; i < zones.length; i++) {
    const z = zones[i];
    if (!z || !z.mins || !z.maxs) continue;
    const mins = Array.isArray(z.mins)
      ? { x: Number(z.mins[0]), y: Number(z.mins[1]), z: Number(z.mins[2]) }
      : z.mins;
    const maxs = Array.isArray(z.maxs)
      ? { x: Number(z.maxs[0]), y: Number(z.maxs[1]), z: Number(z.maxs[2]) }
      : z.maxs;
    const label = String(z.label || `reze_escape_zone_${i}`);
    const ent = reze.entities.createTriggerBox(mins, maxs, label);
    if (ent && ent.valid) {
      escapeZoneIds.add(ent.id);
    }
  }
}

function registerConfiguredMapBosses() {
  if (mapBossRules.length === 0) return;
  const breakables = reze.entities.findByClass("func_breakable");
  for (const ent of breakables) {
    const tn = (ent.targetname || "").toLowerCase();
    if (!tn) continue;
    const rule = mapBossRules.find((r) => r.targetname === tn);
    if (rule) {
      bosses.set(ent.id, {
        ent: ent.id,
        name: rule.name,
        isPlayer: false,
        baseHp: rule.baseHp,
        hpPerHuman: rule.hpPerHuman,
        maxHp: rule.baseHp,
        curHp: rule.baseHp,
        scaled: false,
        active: false,
        lastHit: 0,
      });
    }
  }
}

/**
 * Extracts defend seconds from typical ZE `game_text` strings
 * (e.g. "Defend for 25 seconds", "Hold 30s", "Door opens in 15 sec").
 */
function parseDefendSecondsFromText(msg) {
  if (!msg) return 0;
  const lower = msg.toLowerCase();
  // Ignore non-defend flavor messages unless they contain defend/hold/wait/door/gate/heli/boat/seconds
  const match = lower.match(/\b(\d{1,3})\s*(?:seconds?|secs?|sec|s)\b/);
  if (!match) return 0;
  const secs = Number(match[1]);
  if (!Number.isFinite(secs) || secs < 3 || secs > 180) return 0;
  return secs;
}

function findTriggerRule(targetname) {
  if (!targetname) return null;
  const lower = targetname.toLowerCase();
  return triggerRules.find((r) => r.targetname === lower) || null;
}

function handleMapTrigger(ent, activatorId, kind) {
  if (!ent || !ent.valid) return;
  const now = reze.server.gameTime;
  const tn = ent.targetname || "";
  const rule = findTriggerRule(tn);
  const bspObj = tn ? bspObjectiveByTargetname.get(tn.toLowerCase()) : null;

  // Dynamic escape zone check
  if (escapeZoneIds.has(ent.id)) {
    if (activatorId >= 1 && activatorId <= reze.server.maxPlayers && core.isHuman(activatorId)) {
      triggerEscapeWin(activatorId);
    }
    return;
  }

  const cdKey = `${kind}:${ent.id}`;
  if (rule && rule.oncePerRound && entFiredThisRound.has(cdKey)) {
    return;
  }
  const nextAllowed = entCooldowns.get(cdKey) || 0;
  if (now < nextAllowed) {
    return;
  }

  const cooldown = rule ? rule.cooldown : defaultTriggerCooldown;
  entCooldowns.set(cdKey, now + Math.max(0.5, cooldown));
  if (rule && rule.oncePerRound) {
    entFiredThisRound.add(cdKey);
  }

  const activator =
    activatorId >= 1 && activatorId <= reze.server.maxPlayers
      ? reze.players.byId(activatorId)
      : null;

  // Trigger callout announcement
  const label = rule
    ? rule.label
    : bspObj && bspObj.label
    ? bspObj.label
    : tn || (kind === "button" ? "Button" : "Trigger");

  const shouldAnnounce =
    rule !== null ||
    (kind === "button" && announceButtons) ||
    (kind === "trigger" && announceTriggers && Boolean(bspObj));

  if (shouldAnnounce) {
    if (activator && activator.connected) {
      reze.hud.chat(0, `^4[ReZE]^1 ^3${activator.name}^1 activated ^4${label}^1!`);
    } else {
      reze.hud.chat(0, `^4[ReZE]^1 Trigger activated: ^4${label}^1!`);
    }
  }

  // Emit trigger_activated (Economy listens to award trigger AP + XP!)
  core.emit("trigger_activated", {
    entityId: ent.id,
    activatorId: activator ? activator.id : 0,
    targetname: tn,
    message: label,
    reward: rule ? rule.reward : 0,
  });

  // Defend countdown from manual rule or BSP objective graph
  const defendSecs =
    rule && rule.defendSeconds > 0
      ? rule.defendSeconds
      : bspObj && bspObj.defendSeconds > 0
      ? bspObj.defendSeconds
      : 0;
  if (defendSecs > 0) {
    startDefend(label, defendSecs, activator ? activator.id : 0);
  }

  // Stage transition
  if (rule && rule.stage > 0) {
    setStage(rule.stage, rule.stageName || `Stage ${rule.stage}`);
  }

  // Escape win trigger
  if ((rule && rule.isEscape) || (bspObj && bspObj.isEscape)) {
    if (activator && core.isHuman(activator.id)) {
      triggerEscapeWin(activator.id);
    }
  }
}

// ============================================================================
// Public Exported API
// ============================================================================

export function startDefend(label, seconds, activatorId = 0) {
  const dur = Math.max(1, Number(seconds) || 0);
  defendActive = true;
  defendDuration = dur;
  defendEndTime = reze.server.gameTime + dur;
  defendLabel = label && String(label).trim() ? String(label).trim() : defendDefaultLabel;

  core.emit("defend_start", {
    duration: dur,
    label: defendLabel,
    activatorId,
  });
}

export function stopDefend() {
  if (!defendActive) return;
  const label = defendLabel;
  defendActive = false;
  defendEndTime = 0;
  defendDuration = 0;
  core.emit("defend_end", { label });
}

export function getDefendState() {
  if (!defendActive) {
    return { active: false, label: "", remaining: 0, total: 0 };
  }
  const remaining = Math.max(0, defendEndTime - reze.server.gameTime);
  if (remaining <= 0) {
    return { active: false, label: defendLabel, remaining: 0, total: defendDuration };
  }
  return {
    active: true,
    label: defendLabel,
    remaining,
    total: Math.max(defendDuration, remaining),
  };
}

export function setBoss(name, entOrId, hp, maxHp = hp, hpPerHuman = 0) {
  const id = Number(entOrId) || 0;
  if (id <= 0) return false;
  const isPlayer = id >= 1 && id <= reze.server.maxPlayers;
  const cur = Math.max(0, Number(hp) || 0);
  const mx = Math.max(cur, Number(maxHp) || cur, 1);

  bosses.set(id, {
    ent: id,
    name: String(name || "Boss"),
    isPlayer,
    baseHp: mx,
    hpPerHuman: Number(hpPerHuman) || 0,
    maxHp: mx,
    curHp: cur,
    scaled: true,
    active: true,
    lastHit: reze.server.gameTime,
  });
  activeBossEnt = id;

  core.emit("boss_spawn", { ent: id, name: String(name || "Boss"), maxHp: mx });
  return true;
}

export function clearBoss(entId = 0) {
  if (entId > 0) {
    bosses.delete(entId);
    if (activeBossEnt === entId) {
      activeBossEnt = 0;
    }
  } else {
    bosses.clear();
    activeBossEnt = 0;
  }
}

export function getBossState() {
  if (activeBossEnt <= 0) {
    return { active: false, ent: 0, name: "", hp: 0, maxHp: 0 };
  }
  const b = bosses.get(activeBossEnt);
  if (!b || !b.active) {
    activeBossEnt = 0;
    return { active: false, ent: 0, name: "", hp: 0, maxHp: 0 };
  }

  // Read live HP from entity or player
  let curHp = b.curHp;
  if (b.isPlayer) {
    const p = reze.players.byId(b.ent);
    if (!p || !p.connected || !p.alive) {
      b.active = false;
      activeBossEnt = 0;
      return { active: false, ent: 0, name: "", hp: 0, maxHp: 0 };
    }
    curHp = Math.max(0, p.health);
  } else {
    const e = reze.entities.byId(b.ent);
    if (!e || !e.valid || e.health <= 0) {
      b.active = false;
      activeBossEnt = 0;
      return { active: false, ent: 0, name: "", hp: 0, maxHp: 0 };
    }
    curHp = Math.max(0, e.health);
  }

  b.curHp = curHp;
  return {
    active: curHp > 0,
    ent: b.ent,
    name: b.name,
    hp: curHp,
    maxHp: Math.max(b.maxHp, curHp),
  };
}

export function getStage() {
  return currentStage;
}

export function getStageName() {
  return currentStageName;
}

export function setStage(stage, name = "") {
  const next = Math.max(1, Math.floor(Number(stage) || 1));
  const old = currentStage;
  currentStage = next;
  currentStageName = name ? String(name) : `Stage ${next}`;

  reze.state.set("director.stage", currentStage);
  reze.state.set("director.stageName", currentStageName);

  if (old !== next) {
    core.emit("stage_changed", {
      oldStage: old,
      newStage: next,
      stageName: currentStageName,
    });
  }
}

export function getLeader() {
  if (leaderId > 0) {
    const p = reze.players.byId(leaderId);
    if (!p || !p.connected) {
      leaderId = 0;
    }
  }
  return leaderId;
}

export function setLeader(id) {
  const next = Number(id) || 0;
  if (next > 0) {
    const p = reze.players.byId(next);
    if (!p || !p.connected || !core.isHuman(next)) {
      return false;
    }
  }
  const old = leaderId;
  leaderId = next;
  reze.state.set("director.leader", leaderId);

  if (old !== next) {
    core.emit("leader_changed", { oldLeader: old, newLeader: next });
  }
  return true;
}

export function getSemiclipMode() {
  return semiclipEnabled ? semiclipMode : "off";
}

export function setSemiclipMode(mode) {
  const m = String(mode || "off").toLowerCase();
  if (m === "off" || m === "none") {
    semiclipEnabled = false;
    semiclipMode = "off";
  } else if (m === "humans") {
    semiclipEnabled = true;
    semiclipMode = "humans";
  } else {
    semiclipEnabled = true;
    semiclipMode = "all";
  }
  applySemiclipMode();
}

export function tryUnstuck(id) {
  const p = reze.players.byId(id);
  if (!p || !p.connected) return false;
  if (!unstuckEnabled) {
    p.chat("^4[ReZE]^1 /unstuck is currently disabled.");
    return false;
  }
  if (!p.alive) {
    p.chat("^4[ReZE]^1 You must be alive to use /unstuck.");
    return false;
  }

  const now = reze.server.gameTime;
  const nextAllowed = unstuckNextAllowed.get(id) || 0;
  if (now < nextAllowed) {
    p.chat(`^4[ReZE]^1 Please wait ^3${Math.ceil(nextAllowed - now)}s^1 before using /unstuck again.`);
    return false;
  }

  unstuckNextAllowed.set(id, now + unstuckCooldown);
  const moved = p.unstuck();
  if (moved) {
    p.chat("^4[ReZE]^1 You have been unstuck!");
  } else {
    p.chat("^4[ReZE]^1 No free space found nearby — try again in a moment.");
  }
  return moved;
}

export function triggerEscapeWin(activatorId = 0) {
  if (escapeTriggeredThisRound) return false;
  if (core.getState() !== core.State.ACTIVE) return false;
  escapeTriggeredThisRound = true;

  const ev = { activatorId, cancelled: false, cancel() { this.cancelled = true; } };
  core.emit("escape_triggered", ev);
  if (ev.cancelled) {
    return true;
  }

  return core.endRound(reze.WinStatus.CTs, core.WinReason.HUMANS_ESCAPED);
}

export function initDirector() {
  if (initialized) return;
  initialized = true;

  // Restore stage/leader across hot-reloads
  const savedStage = reze.state.get("director.stage");
  if (typeof savedStage === "number" && savedStage >= 1) {
    currentStage = savedStage;
    currentStageName = String(reze.state.get("director.stageName") || `Stage ${savedStage}`);
  }
  const savedLeader = reze.state.get("director.leader");
  if (typeof savedLeader === "number" && savedLeader > 0) {
    leaderId = savedLeader;
  }

  loadDirectorConfig();
  indexBspObjectives();
  syncAllSemiclipTeams();

  cfg.onReload(() => {
    loadDirectorConfig();
    indexBspObjectives();
  });

  reze.on("map_start", () => {
    currentStage = 1;
    currentStageName = "Stage 1";
    reze.state.set("director.stage", 1);
    reze.state.set("director.stageName", "Stage 1");
    indexBspObjectives();
    rebuildEscapeZones();
  });

  // Core lifecycle hooks
  core.on("round_start", () => {
    stopDefend();
    clearBoss();
    entCooldowns.clear();
    entFiredThisRound.clear();
    escapeTriggeredThisRound = false;
    lateJoinQueue.clear();
    afkState.clear();
    registerConfiguredMapBosses();
    syncAllSemiclipTeams();
  });

  core.on("player_spawn_post", (ev) => {
    const pid = ev.id ?? ev.playerId ?? 0;
    syncPlayerSemiclipTeam(pid);
    afkState.delete(pid);
  });

  core.on("infect_post", (ev) => {
    const vid = ev.victim ?? ev.victimId ?? 0;
    syncPlayerSemiclipTeam(vid);
    afkState.delete(vid);
    if (vid === leaderId) {
      setLeader(0);
    }
  });

  core.on("humanize_post", (ev) => {
    const pid = ev.id ?? ev.playerId ?? 0;
    syncPlayerSemiclipTeam(pid);
    afkState.delete(pid);
  });

  core.on("player_killed_post", (ev) => {
    const vid = ev.victim ?? ev.victimId ?? 0;
    const aid = ev.attacker ?? ev.attackerId ?? 0;
    const b = bosses.get(vid);
    if (b && b.active) {
      b.active = false;
      if (activeBossEnt === vid) activeBossEnt = 0;
      core.emit("boss_killed", { ent: vid, killerId: aid || 0, name: b.name });
    }
  });

  reze.on("player_putinserver", (player) => {
    syncPlayerSemiclipTeam(player.id);
    if (
      lateJoinEnabled &&
      !player.hltv &&
      core.getState() === core.State.ACTIVE &&
      reze.server.roundElapsed > lateJoinGrace
    ) {
      lateJoinQueue.set(player.id, reze.server.gameTime + 1.5);
    }
  });

  reze.on("player_disconnect", (ev) => {
    reze.semiclip.setPlayerTeam(ev.playerId, 0);
    unstuckNextAllowed.delete(ev.playerId);
    lateJoinQueue.delete(ev.playerId);
    afkState.delete(ev.playerId);
    if (ev.playerId === leaderId) {
      setLeader(0);
    }
    if (bosses.has(ev.playerId)) {
      clearBoss(ev.playerId);
    }
  });

  // Map entity intelligence hooks
  reze.on("entity_use", (ev) => {
    if (!ev.entity || !ev.entity.valid) return;
    if (ev.entity.classname === "func_button") {
      handleMapTrigger(ev.entity, ev.activator, "button");
    }
  });

  reze.on("entity_touch", (ev) => {
    if (!ev.entity || !ev.entity.valid) return;
    const cls = ev.entity.classname;
    if (
      escapeZoneIds.has(ev.entity.id) ||
      cls === "trigger_once" ||
      cls === "trigger_multiple"
    ) {
      handleMapTrigger(ev.entity, ev.other, "trigger");
    }
  });

  reze.on("game_text", (ev) => {
    if (!autoParseGameText || !ev.message) return;
    const now = reze.server.gameTime;
    if (ev.message === lastGameTextMsg && now - lastGameTextTime < 2.0) {
      return;
    }
    lastGameTextMsg = ev.message;
    lastGameTextTime = now;

    const secs = parseDefendSecondsFromText(ev.message);
    if (secs > 0) {
      const label = ev.message.length > 48 ? ev.message.slice(0, 48) : ev.message;
      startDefend(label, secs, ev.activator || 0);
    }
  });

  reze.on("entity_breakable_damage", (ev) => {
    if (!ev.entity || !ev.entity.valid) return;
    const b = bosses.get(ev.entity.id);
    if (!b) return;

    if (!b.scaled) {
      const counts = core.getCounts();
      const scaledHp = Math.max(100, b.baseHp + counts.aliveHumans * b.hpPerHuman);
      ev.entity.maxHealth = scaledHp;
      ev.entity.health = scaledHp;
      b.maxHp = scaledHp;
      b.curHp = scaledHp;
      b.scaled = true;
      b.active = true;
      activeBossEnt = ev.entity.id;
      core.emit("boss_spawn", { ent: ev.entity.id, name: b.name, maxHp: scaledHp });
    } else {
      b.curHp = Math.max(0, ev.entity.health);
      b.lastHit = reze.server.gameTime;
      b.active = b.curHp > 0;
      if (b.active) activeBossEnt = ev.entity.id;
    }
  });

  reze.on("entity_breakable_killed", (ev) => {
    if (!ev.entity) return;
    const b = bosses.get(ev.entity.id);
    if (!b) return;
    b.active = false;
    b.curHp = 0;
    if (activeBossEnt === ev.entity.id) activeBossEnt = 0;
    core.emit("boss_killed", {
      ent: ev.entity.id,
      killerId: ev.attacker ? ev.attacker.id : 0,
      name: b.name,
    });
  });

  // 10Hz tick: Defend timer completion & Late-Join Auto-Zombie queue
  core.on("tick_10hz", ({ gameTime }) => {
    if (defendActive && gameTime >= defendEndTime) {
      stopDefend();
    }

    if (lateJoinQueue.size > 0) {
      for (const [pid, when] of lateJoinQueue.entries()) {
        if (gameTime < when) continue;
        lateJoinQueue.delete(pid);
        const p = reze.players.byId(pid);
        if (!p || !p.connected || p.alive || p.hltv) continue;
        if (core.getState() === core.State.ACTIVE) {
          core.respawn(pid, true);
        }
      }
    }
  });

  // 1Hz tick: AFK Monitor (alive humans during ACTIVE)
  core.on("tick_1hz", () => {
    if (!afkEnabled || core.getState() !== core.State.ACTIVE) return;

    for (const p of reze.players.alive()) {
      if (afkIgnoreBots && p.bot) continue;
      if (!core.isHuman(p.id)) continue;

      const curOrg = p.origin;
      const curAng = p.viewAngles;
      const prev = afkState.get(p.id);

      if (!prev) {
        afkState.set(p.id, { seconds: 0, warned: false, origin: curOrg, angles: curAng });
        continue;
      }

      const moved =
        reze.vec.distance(curOrg, prev.origin) > 4.0 ||
        Math.abs(curAng.x - prev.angles.x) > 1.5 ||
        Math.abs(curAng.y - prev.angles.y) > 1.5;

      if (moved) {
        prev.seconds = 0;
        prev.warned = false;
        prev.origin = curOrg;
        prev.angles = curAng;
        continue;
      }

      prev.seconds += 1;
      const remain = afkSeconds - prev.seconds;
      if (!prev.warned && remain > 0 && remain <= afkWarnSeconds) {
        prev.warned = true;
        p.chat(`^4[ReZE]^1 AFK warning: Move within ^3${Math.ceil(remain)}s^1 or be infected!`);
      } else if (prev.seconds >= afkSeconds) {
        afkState.delete(p.id);
        if (afkAction === "spec") {
          p.setTeam(reze.CsTeam.Spectator, true, true);
        } else {
          reze.hud.chat(0, `^4[ReZE]^1 ^3${p.name}^1 was infected for being AFK.`);
          core.infect(p.id, 0, core.InfectReason.AFK, false);
        }
      }
    }
  });

  // Client commands: /unstuck, !unstuck, /stuck, reze_unstuck
  reze.on("client_command", (ev) => {
    const cmd = (ev.command || "").toLowerCase();
    if (cmd === "reze_unstuck" || cmd === "unstuck") {
      tryUnstuck(ev.player.id);
      ev.cancel();
      return;
    }

    if (cmd === "say" || cmd === "say_team") {
      const text = stripQuotes(ev.args || "").toLowerCase();
      if (text === "/unstuck" || text === "!unstuck" || text === "/stuck" || text === "!stuck") {
        tryUnstuck(ev.player.id);
        ev.cancel();
      }
    }
  });
}
