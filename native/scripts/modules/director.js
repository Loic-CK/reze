/**
 * ReZE Native — Map Director, O(1) Semiclip, Boss Tracker & QoL (`modules/director.js`)
 *
 * Native implementation + Native C++ upgrades:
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
import * as mapprofile from "./mapprofile.js";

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
    cfg.get("director.triggers.button_cooldown", cfg.get("director.trigger_cooldown", 5.0))
  );
  defendDefaultLabel = String(cfg.get("director.defend.default_label", "DEFEND"));

  unstuckEnabled = Boolean(cfg.get("director.unstuck.enabled", true));
  unstuckCooldown = Number(cfg.get("director.unstuck.cooldown", 5.0));

  lateJoinEnabled = Boolean(cfg.get("director.late_join.enabled", true));
  lateJoinGrace = Number(cfg.get("director.late_join.grace_seconds", 10.0));

  afkEnabled = Boolean(cfg.get("director.afk.enabled", true));
  afkIgnoreBots = Boolean(cfg.get("director.afk.ignore_bots", true));
  // AMXX legacy flat key fallback (reze_director.sma:356-358), default 45s
  afkSeconds = Number(cfg.get("director.afk.seconds", cfg.get("director.afk_seconds", 45.0)));
  afkWarnSeconds = Number(cfg.get("director.afk.warn_seconds", 10.0));
  afkAction = String(cfg.get("director.afk.action", "infect")).toLowerCase();

  // Trigger rules from map JSON — AMXX LoadTriggerRulesFromConfig (reze_director.sma:382-456):
  // accepts `director.triggers.rules` object array OR `director.triggers` as a bare array
  let rawRules = cfg.get("director.triggers.rules", null);
  if (rawRules === null || rawRules === undefined) {
    const bare = cfg.get("director.triggers", null);
    if (Array.isArray(bare)) rawRules = bare;
  }
  triggerRules = [];
  if (Array.isArray(rawRules)) {
    for (const r of rawRules) {
      if (!r || typeof r !== "object" || !r.targetname) continue;
      triggerRules.push({
        targetname: String(r.targetname).toLowerCase(),
        label: String(r.label ?? r.message ?? r.targetname), // "message" alias (reze_director.sma:408-412)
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

  // Zero-config fallback: BSP profile-derived trigger rules only fill gaps —
  // manual map JSON rules always win per targetname
  const prof = mapprofile.ensureProfile();
  if (prof) {
    for (const pr of mapprofile.toTriggerRules(prof)) {
      if (!triggerRules.some((r) => r.targetname === pr.targetname)) triggerRules.push(pr);
    }
  }

  // Boss rules from map JSON (AMXX default hp_per_human 500, reze_director.sma:459-502)
  const rawBosses = cfg.get("director.bosses", []);
  mapBossRules = [];
  if (Array.isArray(rawBosses)) {
    for (const b of rawBosses) {
      if (!b || typeof b !== "object" || !b.targetname) continue;
      mapBossRules.push({
        targetname: String(b.targetname).toLowerCase(),
        name: String(b.name || b.targetname),
        baseHp: Number(b.base_hp ?? 5000),
        hpPerHuman: Number(b.hp_per_human ?? 500),
      });
    }
  }

  // Zero-config fallback: BSP profile-derived boss rules only fill gaps —
  // manual map JSON boss rules always win per targetname
  if (prof) {
    for (const pb of mapprofile.toBossRules(prof)) {
      if (!mapBossRules.some((b) => b.targetname === pb.targetname)) mapBossRules.push(pb);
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
  // Warm the zero-config map profile (idempotent, cheap) so loadDirectorConfig
  // can consume profile-derived rules on map changes
  mapprofile.ensureProfile();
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
  reze.state.set("director.escapeZoneIds", [...escapeZoneIds]);
}

function rebuildEscapeZones() {
  clearEscapeZones();
  let zones = cfg.get("director.escape_zones", []);
  if (!Array.isArray(zones)) zones = [];
  // Zero-config fallback: manual JSON escape zones always win; only when none
  // are configured, derive escape zones from the BSP map profile
  if (zones.length === 0) {
    const prof = mapprofile.ensureProfile();
    zones = prof ? mapprofile.toEscapeZones(prof) : [];
  }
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
  reze.state.set("director.escapeZoneIds", [...escapeZoneIds]);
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
 * Faithful port of AMXX ExtractDefendSeconds (reze_director.sma:1094-1190):
 * linear digit scan, 2..300 range, rejects "%"/"hp" suffixes, accepts explicit
 * s/sec/secs/second/seconds units OR any context word (hold/defend/open/...) —
 * unless preceded by a stage word (stage/level/lvl/act/part/round/phase).
 */
const DEFEND_CONTEXT_WORDS = [
  "hold", "defend", "open", "depart", "leav", "wait", "door", "gate", "lift",
  "elev", "heli", "boat", "train", "nuke", "bridge", "tele", "resist", "survive",
  "clear", "break", "activat",
];
const STAGE_PREFIX_WORDS = ["stage", "level", "lvl", "act", "part", "round", "phase"];

function isPrecededByStageWord(lower, numStart) {
  let end = numStart - 1;
  while (end >= 0 && (lower[end] === " " || lower[end] === ":" || lower[end] === "#" || lower[end] === "-")) end--;
  if (end < 0) return false;
  let start = end;
  while (start > 0 && /[a-z]/.test(lower[start - 1])) start--;
  const word = lower.slice(start, end + 1);
  return STAGE_PREFIX_WORDS.includes(word);
}

function parseDefendSecondsFromText(msg) {
  if (!msg) return 0;
  const lower = String(msg).toLowerCase();
  const len = lower.length;
  const hasContextWord = DEFEND_CONTEXT_WORDS.some((w) => lower.includes(w));

  let pos = 0;
  while (pos < len) {
    if (lower[pos] < "0" || lower[pos] > "9") {
      pos++;
      continue;
    }
    const numStart = pos;
    let val = 0;
    while (pos < len && lower[pos] >= "0" && lower[pos] <= "9") {
      val = val * 10 + (lower.charCodeAt(pos) - 48);
      pos++;
    }
    if (val < 2 || val > 300) continue;

    // Skip whitespace between number and unit
    let after = pos;
    while (after < len && (lower[after] === " " || lower[after] === "\t")) after++;

    // Reject explicit non-time units like "hp", "dmg", "%"
    if (after < len) {
      if (lower[after] === "%" || (lower[after] === "h" && after + 1 < len && lower[after + 1] === "p")) {
        continue;
      }
    }

    // Explicit seconds suffix: "s", "sec", "secs", "second", "seconds"
    let hasSecUnit = false;
    if (after < len && lower[after] === "s") {
      const next = after + 1;
      if (next >= len || !/[a-z]/.test(lower[next])) {
        hasSecUnit = true; // bare "s"
      } else if (lower.startsWith("sec", after)) {
        hasSecUnit = true; // "sec", "secs", "second", "seconds"
      }
    }
    if (hasSecUnit) return val;

    if (hasContextWord && !isPrecededByStageWord(lower, numStart)) {
      return val;
    }
  }
  return 0;
}

/** Port of AMXX SanitizeDefendLabel (reze_director.sma:1212-1235) */
function sanitizeDefendLabel(input, maxLen = 48) {
  let out = "";
  for (const ch of String(input || "")) {
    if (out.length >= maxLen) break;
    let c = ch;
    if (c === "\r" || c === "\n" || c === "\t") c = " ";
    if (c === " " && (out.length === 0 || out.endsWith(" "))) continue;
    out += c;
  }
  out = out.trim();
  return out.length > 0 ? out : "DEFEND";
}

function findTriggerRule(targetname) {
  if (!targetname) return null;
  const lower = targetname.toLowerCase();
  return triggerRules.find((r) => r.targetname === lower) || null;
}

function handleMapTrigger(ent, activatorId, kind) {
  if (!ent || !ent.valid) return;

  // Cancellable pre-hook: addons (e.g. boss_objectives holding a map timer
  // trigger for a boss fight) can cancel before any cooldown/announce/defend
  const preEv = { entity: ent, activatorId, kind, cancelled: false, cancel() { this.cancelled = true; } };
  core.emit("map_trigger_pre", preEv);
  if (preEv.cancelled) return;

  const now = reze.server.gameTime;
  const tn = ent.targetname || "";
  const rule = findTriggerRule(tn);
  const bspObj = tn ? bspObjectiveByTargetname.get(tn.toLowerCase()) : null;

  // AMXX requires a valid, ALIVE activator for rule triggers (reze_director.sma:900-903, 915-918)
  const activator =
    activatorId >= 1 && activatorId <= reze.server.maxPlayers
      ? reze.players.byId(activatorId)
      : null;
  const activatorAlive = Boolean(activator && activator.connected && activator.alive);

  // Dynamic escape zone check — AMXX EscapeZone_Touch requires alive human (reze_director.sma:1507-1521)
  if (escapeZoneIds.has(ent.id)) {
    if (activatorAlive && core.isHuman(activatorId)) {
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

  // Trigger callout announcement
  const label = rule
    ? rule.label
    : bspObj && bspObj.label
    ? bspObj.label
    : tn || (kind === "button" ? "Button" : "Trigger");

  // AMXX announce gating (reze_director.sma:920, 933-936): buttons need a non-empty
  // targetname for generic announce; trigger_once announces via announce_triggers alone
  const shouldAnnounce =
    rule !== null ||
    (kind === "button" && announceButtons && tn.length > 0) ||
    (kind === "trigger" && announceTriggers);

  if (shouldAnnounce) {
    if (activatorAlive) {
      reze.hud.chat(0, `^4[ReZE]^1 ^3${activator.name}^1 activated ^4${label}^1!`);
    } else {
      reze.hud.chat(0, `^4[ReZE]^1 Trigger activated: ^4${label}^1!`);
    }
  }

  // Emit trigger_activated (Economy listens to award trigger AP + XP!)
  core.emit("trigger_activated", {
    entityId: ent.id,
    activatorId: activatorAlive ? activator.id : 0,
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
    startDefend(label, defendSecs, activatorAlive ? activator.id : 0);
  }

  // Stage transition
  if (rule && rule.stage > 0) {
    setStage(rule.stage, rule.stageName || `Stage ${rule.stage}`);
  }

  // Escape win trigger (manual non-BSP rules always allowed; BSP auto-rules must not instant-win during defend timers)
  const manualEscape = Boolean(rule && rule.source !== "bsp" && rule.isEscape);
  const autoEscape = Boolean(((rule && rule.isEscape) || (bspObj && bspObj.isEscape)) && defendSecs <= 0);
  if (manualEscape || autoEscape) {
    if (activatorAlive && core.isHuman(activator.id)) {
      triggerEscapeWin(activator.id);
    }
  }
}

// ============================================================================
// Public Exported API
// ============================================================================

export function startDefend(label, seconds, activatorId = 0) {
  const secs = Number(seconds) || 0;
  // AMXX StartDefendInternal ignores duration <= 0 (reze_director.sma:1555-1557)
  if (secs <= 0) return;
  const dur = secs;
  defendActive = true;
  defendDuration = dur;
  defendEndTime = reze.server.gameTime + dur;
  defendLabel = sanitizeDefendLabel(label && String(label).trim() ? String(label) : defendDefaultLabel);

  core.emit("defend_start", {
    duration: dur,
    label: defendLabel,
    activatorId,
  });
}

export function stopDefend(completed = true) {
  if (!defendActive) return;
  const label = defendLabel;
  defendActive = false;
  defendEndTime = 0;
  defendDuration = 0;
  // AMXX fires reze_fw_defend_end ONLY on natural completion (reze_director.sma:1571-1588)
  if (completed) {
    core.emit("defend_end", { label });
  }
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

// AMXX reze_director_register_boss / ActivateAndScaleBoss (reze_director.sma:1300-1369):
// register with base_hp + hp_per_human, scaled immediately against alive humans
export function registerBoss(entOrId, name, baseHp, hpPerHuman = 0) {
  const id = Number(entOrId) || 0;
  if (id <= 0) return false;
  const isPlayer = id >= 1 && id <= reze.server.maxPlayers;
  const counts = core.getCounts();
  const scaledHp = Math.max(1, Number(baseHp) + Math.max(1, counts.aliveHumans) * Number(hpPerHuman || 0));

  bosses.set(id, {
    ent: id,
    name: String(name || "Boss"),
    isPlayer,
    baseHp: Number(baseHp) || 0,
    hpPerHuman: Number(hpPerHuman) || 0,
    maxHp: scaledHp,
    curHp: scaledHp,
    scaled: true,
    active: true,
    lastHit: reze.server.gameTime,
  });
  activeBossEnt = id;

  if (!isPlayer) {
    const e = reze.entities.byId(id);
    if (e && e.valid) {
      e.maxHealth = scaledHp;
      e.health = scaledHp;
    }
  } else {
    const p = reze.players.byId(id);
    if (p && p.connected) {
      p.maxHealth = scaledHp;
      p.health = scaledHp;
    }
  }

  core.emit("boss_spawn", { ent: id, name: String(name || "Boss"), maxHp: scaledHp });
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

// Stage flow is owner-defined only: manual map JSON rules (`source` is not "bsp").
// BSP profile-derived rules always carry stage=0 and never advance the stage.
function manualStageRules() {
  return triggerRules.filter((r) => r.stage > 0 && r.source !== "bsp");
}

/**
 * Owner-configured stage flow: { total, stages: [{ order, label, targetname }] }.
 * total = highest configured stage number (0 when the map JSON defines none —
 * in that case the stage HUD stays hidden and only defend/announce/escape
 * rules from the profile remain active).
 */
export function getStageFlow() {
  const rules = manualStageRules().slice().sort((a, b) => a.stage - b.stage);
  const total = rules.reduce((m, r) => Math.max(m, r.stage), 0);
  return {
    total,
    stages: rules.map((r) => ({
      order: r.stage,
      label: r.stageName || r.label,
      targetname: r.targetname,
    })),
  };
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
      totalStages: getStageFlow().total,
    });
  }
}

export function getLeader() {
  if (leaderId > 0) {
    const p = reze.players.byId(leaderId);
    // AMXX Native_GetLeader revalidates connected+alive+human (reze_director.sma:1943-1948)
    if (!p || !p.connected || !p.alive || !core.isHuman(leaderId)) {
      leaderId = 0;
    }
  }
  return leaderId;
}

export function setLeader(id) {
  const next = Number(id) || 0;
  if (next > 0) {
    const p = reze.players.byId(next);
    // AMXX SetLeaderInternal requires valid + connected + ALIVE + human (reze_director.sma:1612-1634)
    if (!p || !p.connected || !p.alive || !core.isHuman(next)) {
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

  const moved = p.unstuck();
  // AMXX applies the cooldown ONLY on success (reze_director.sma:1660)
  if (moved) {
    unstuckNextAllowed.set(id, now + unstuckCooldown);
    p.chat("^4[ReZE]^1 You have been unstuck!");
  } else {
    p.chat("^4[ReZE]^1 No free space found nearby — try again in a moment.");
  }
  return moved;
}

// AMXX reze_director_unstuck_player: cooldown-free unstuck (reze_director.sma:1957)
export function unstuckPlayer(id) {
  const p = reze.players.byId(id);
  if (!p || !p.connected || !p.alive) return false;
  return p.unstuck();
}

// AMXX reze_director_create_escape_zone (reze_director.sma:1905-1917)
export function createEscapeZone(mins, maxs, label = "ESCAPE") {
  const ent = reze.entities.createTriggerBox(mins, maxs, String(label || "ESCAPE"));
  if (ent && ent.valid) {
    escapeZoneIds.add(ent.id);
  }
  return ent && ent.valid ? ent.id : 0;
}

// AMXX reze_director_announce_trigger (reze_director.sma:1785-1817)
export function announceTrigger(activatorId, text, defendSecs = 0) {
  const label = sanitizeDefendLabel(text || "TRIGGER");
  const p = activatorId >= 1 ? reze.players.byId(activatorId) : null;
  if (p && p.connected && p.alive) {
    reze.hud.chat(0, `^4[ReZE]^1 ^3${p.name}^1 activated: ^4${label}^1`);
  } else {
    reze.hud.chat(0, `^4[ReZE]^1 Trigger activated: ^4${label}^1`);
  }
  if (defendSecs > 0) {
    startDefend(label, defendSecs, activatorId);
  }
  core.emit("trigger_activated", {
    entityId: 0,
    activatorId: p && p.alive ? activatorId : 0,
    targetname: "",
    message: label,
    reward: 0,
  });
}

// AMXX reze_director_get_afk_time (reze_director.sma:1965)
export function getAfkTime(id) {
  const st = afkState.get(id);
  return st ? st.seconds : 0;
}

export function triggerEscapeWin(activatorId = 0) {
  if (escapeTriggeredThisRound) return false;
  if (core.getState() !== core.State.ACTIVE) return false;

  const preEv = { activatorId, cancelled: false, cancel() { this.cancelled = true; } };
  core.emit("escape_pre", preEv);
  if (preEv.cancelled) {
    return false;
  }

  const ev = { activatorId, cancelled: false, cancel() { this.cancelled = true; } };
  core.emit("escape_triggered", ev);
  if (ev.cancelled) {
    return false;
  }
  escapeTriggeredThisRound = true;

  // AMXX TriggerEscapeInternal broadcasts a chat announce (reze_director.sma:1523-1548)
  const p = activatorId >= 1 ? reze.players.byId(activatorId) : null;
  if (p && p.connected) {
    reze.hud.chat(0, `^4[ReZE]^1 ^3${p.name}^1 triggered the escape! ^4Humans win!`);
  } else {
    reze.hud.chat(0, `^4[ReZE]^1 Escape triggered! ^4Humans win!`);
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
  // Restore escape zone entity ids across hot-reloads (reze_js_reload) so the
  // next rebuildEscapeZones() / map_start cleanly removes the old trigger boxes
  const savedEscapeZoneIds = reze.state.get("director.escapeZoneIds");
  if (Array.isArray(savedEscapeZoneIds)) {
    for (const rawId of savedEscapeZoneIds) {
      const entId = Number(rawId) || 0;
      if (entId <= 0) continue;
      const ent = reze.entities.byId(entId);
      if (ent && ent.valid) escapeZoneIds.add(entId);
    }
  }

  loadDirectorConfig();
  indexBspObjectives();
  syncAllSemiclipTeams();

  cfg.onReload(() => {
    loadDirectorConfig();
    indexBspObjectives();
  });

  reze.on("map_start", () => {
    // Build + cache the zero-config map profile before indexing BSP objectives
    // and rebuilding escape zones, so profile-derived rules are warm
    mapprofile.profileCurrentMap();
    currentStage = 1;
    currentStageName = "Stage 1";
    reze.state.set("director.stage", 1);
    reze.state.set("director.stageName", "Stage 1");
    indexBspObjectives();
    rebuildEscapeZones();
  });

  // Clear the active leader and notify addons (leader.js) via "leader_lost"
  function clearLeaderWithReason(reason) {
    if (leaderId <= 0) return;
    const prevLeader = leaderId;
    const prevName = reze.players.byId(prevLeader)?.name || "";
    setLeader(0);
    core.emit("leader_lost", { leaderId: prevLeader, name: prevName, reason });
  }

  // Core lifecycle hooks
  core.on("round_start", () => {
    stopDefend(false); // manual stop on round start: no defend_end event (AMXX reze_director.sma:593)
    clearBoss();
    entCooldowns.clear();
    entFiredThisRound.clear();
    escapeTriggeredThisRound = false;
    lateJoinQueue.clear();
    afkState.clear();
    registerConfiguredMapBosses();
    syncAllSemiclipTeams();
    // AMXX round_start leader validation (reze_director.sma:608-611)
    if (leaderId > 0) {
      const lp = reze.players.byId(leaderId);
      if (!lp || !lp.connected || !lp.alive || !core.isHuman(leaderId)) {
        setLeader(0);
      }
    }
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
      clearLeaderWithReason("infected");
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
    // AMXX: dead players leave the semiclip cache + leader cleared on death (reze_director.sma:672-676)
    reze.semiclip.setPlayerTeam(vid, 0);
    if (vid === leaderId) {
      clearLeaderWithReason("killed");
    }
    const b = bosses.get(vid);
    if (b && b.active) {
      b.active = false;
      if (activeBossEnt === vid) activeBossEnt = 0;
      // AMXX HandleBossDefeated broadcasts chat (reze_director.sma:1372-1390)
      const killer = aid >= 1 ? reze.players.byId(aid) : null;
      reze.hud.chat(
        0,
        `^4[ReZE]^1 BOSS ^3${b.name}^1 defeated by ^4${killer ? killer.name : "the humans"}^1!`
      );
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
      clearLeaderWithReason("disconnect");
    }
    if (bosses.has(ev.playerId)) {
      clearBoss(ev.playerId);
    }
  });

  // Map entity intelligence hooks
  reze.on("entity_use", (ev) => {
    if (!ev || ev.cancelled) return;
    if (!ev.entity || !ev.entity.valid) return;
    if (ev.entity.classname === "func_button") {
      handleMapTrigger(ev.entity, ev.activator, "button");
    }
  });

  reze.on("entity_touch", (ev) => {
    if (!ev || ev.cancelled) return;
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
    // AMXX 1.5s same-message dedupe (reze_director.sma:1041-1044)
    if (ev.message === lastGameTextMsg && now - lastGameTextTime < 1.5) {
      return;
    }
    lastGameTextMsg = ev.message;
    lastGameTextTime = now;

    const activatorId = ev.activator || 0;
    const activator = activatorId >= 1 ? reze.players.byId(activatorId) : null;

    // AMXX rule match on game_text targetname applies defend/stage/escape WITHOUT reward
    // and still fires trigger_activated (reze_director.sma:1061-1083)
    const rule = ev.targetname ? findTriggerRule(ev.targetname) : null;
    if (rule) {
      core.emit("trigger_activated", {
        entityId: ev.entity ? ev.entity.id : 0,
        activatorId: activator && activator.alive ? activatorId : 0,
        targetname: ev.targetname || "",
        message: rule.label,
        reward: 0, // game_text rules never pay the rule reward (AMXX)
      });
      if (rule.defendSeconds > 0) {
        startDefend(rule.label, rule.defendSeconds, activatorId);
      }
      if (rule.stage > 0) {
        setStage(rule.stage, rule.stageName || `Stage ${rule.stage}`);
      }
      if (rule.isEscape && activator && activator.alive && core.isHuman(activatorId)) {
        triggerEscapeWin(activatorId);
      }
      return;
    }

    const secs = parseDefendSecondsFromText(ev.message);
    if (secs > 0) {
      const label = sanitizeDefendLabel(ev.message);
      core.emit("trigger_activated", {
        entityId: ev.entity ? ev.entity.id : 0,
        activatorId: activator && activator.alive ? activatorId : 0,
        targetname: ev.targetname || "",
        message: label,
        reward: 0,
      });
      startDefend(label, secs, activatorId);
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
    // AMXX HandleBossDefeated chat broadcast (reze_director.sma:1372-1390)
    const killer = ev.attacker && ev.attacker.id >= 1 ? reze.players.byId(ev.attacker.id) : null;
    reze.hud.chat(
      0,
      `^4[ReZE]^1 BOSS ^3${b.name}^1 defeated by ^4${killer ? killer.name : "the humans"}^1!`
    );
    core.emit("boss_killed", {
      ent: ev.entity.id,
      killerId: ev.attacker ? ev.attacker.id : 0,
      name: b.name,
    });
    // AMXX ClearBossSlot active-slot promotion (reze_director.sma:1412-1430)
    if (activeBossEnt === 0) {
      for (const [eid, other] of bosses.entries()) {
        if (other.scaled && other.active && eid !== ev.entity.id) {
          activeBossEnt = eid;
          break;
        }
      }
    }
  });

  // 10Hz tick: Defend timer completion & Late-Join Auto-Zombie queue
  core.on("tick_10hz", ({ gameTime }) => {
    if (defendActive && gameTime >= defendEndTime) {
      stopDefend(true); // natural expiry -> defend_end fires
    }

    if (lateJoinQueue.size > 0) {
      for (const [pid, when] of lateJoinQueue.entries()) {
        if (gameTime < when) continue;
        lateJoinQueue.delete(pid);
        const p = reze.players.byId(pid);
        if (!p || !p.connected || p.alive || p.hltv) continue;
        if (core.getState() === core.State.ACTIVE) {
          // AMXX ProcessLateJoinRespawn (reze_director.sma:866-890): T/CT check, zombie respawn,
          // LATE_JOIN infect if previously human, non-bot chat message
          const wasHuman = core.getTeam(pid) === core.Team.HUMAN;
          const csTeam = p.team;
          if (csTeam !== reze.CsTeam.Terrorist && csTeam !== reze.CsTeam.CT) continue;
          core.respawn(pid, true);
          if (wasHuman) {
            core.infect(pid, 0, core.InfectReason.LATE_JOIN, false, true);
          }
          if (!p.bot) {
            p.chat("^4[ReZE]^1 You joined mid-round and spawned as a ^3Zombie^1!");
          }
        }
      }
    }
  });

  // 1Hz tick: AFK Monitor (alive humans during ACTIVE) + Boss liveness sweep
  core.on("tick_1hz", () => {
    // AMXX 1Hz boss liveness validation (reze_director.sma:738-752)
    if (activeBossEnt > 0) {
      getBossState();
    }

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

      // AMXX thresholds (reze_director.sma:790-800): dist > 2 (squared > 4) or |pitch|+|yaw| > 0.5
      const distSq = reze.vec.distance(curOrg, prev.origin) ** 2;
      const moved =
        distSq > 4.0 ||
        Math.abs(curAng.x - prev.angles.x) + Math.abs(curAng.y - prev.angles.y) > 0.5;

      if (moved) {
        prev.seconds = 0;
        prev.warned = false;
        prev.origin = curOrg;
        prev.angles = curAng;
        continue;
      }

      prev.seconds += 1;
      const remain = afkSeconds - prev.seconds;
      // AMXX warn timing: |remaining - warn_seconds| < 0.5 (reze_director.sma:806-810)
      if (!prev.warned && Math.abs(remain - afkWarnSeconds) < 0.5) {
        prev.warned = true;
        p.chat(`^4[ReZE]^1 AFK warning: Move within ^3${Math.ceil(remain)}s^1 or be infected!`);
      } else if (prev.seconds >= afkSeconds) {
        afkState.delete(p.id);
        if (afkAction === "spec") {
          // AMXX action "spec": silentkill + clear logical team + spectator + broadcast
          reze.semiclip.setPlayerTeam(p.id, 0);
          if (p.id === leaderId) clearLeaderWithReason("afk");
          reze.hud.chat(0, `^4[ReZE]^1 ^3${p.name}^1 was moved to spectators for being AFK.`);
          core.setSpectator(p.id, true);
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
