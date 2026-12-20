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
import * as i18n from "../core/i18n.js";
import { INTERACTIVE_BUTTON_CLASSNAMES } from "../core/constants.js";
import * as mapprofile from "./mapprofile.js";
import { createBossTracker } from "./director/boss.js";
import { readDirectorConfig } from "./director/config.js";
import { createDefendController } from "./director/defend.js";
import { createEscapeController } from "./director/escape.js";
import { parseDefendSecondsFromText, sanitizeDefendLabel, stripQuotes } from "./director/text.js";
import { createTriggerProcessor } from "./director/triggers.js";

let initialized = false;
let directorUnsubs = [];

function trackSub(unsub) {
  if (typeof unsub === "function") directorUnsubs.push(unsub);
}

// Semiclip config
let semiclipEnabled = true;
let semiclipMode = "all"; // "off" | "humans" | "all"

let defendDefaultLabel = "DEFEND POSITION";

// Stage state (preserved across hot-reloads via reze.state)
let currentStage = 1;
let currentStageName = "Stage 1";

// Human Team Leader
let leaderId = 0;

let mapBossRules = []; // { targetname, name, baseHp, hpPerHuman }

// Trigger & BSP rules
let triggerRules = []; // { targetname, label, defendSeconds, stage, stageName, isEscape, oncePerRound, cooldown, reward }
const bspObjectiveByTargetname = new Map(); // lower targetname -> BspObjectiveInfo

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
const lateJoinQueue = new Map(); // playerId -> { dueAt, expiresAt }
let activePhaseStartedAt = 0; // gameTime when the current ACTIVE phase began

// QoL: 1Hz AFK Monitor
let afkEnabled = true;
let afkIgnoreBots = true;
let afkSeconds = 35.0;
let afkWarnSeconds = 10.0;
let afkAction = "infect"; // "infect" | "spec"
const afkState = new Map(); // playerId -> { seconds, warned, origin, angles }

const bossTracker = createBossTracker({ reze, core, i18n });
const defendController = createDefendController({
  reze,
  core,
  getDefaultLabel: () => defendDefaultLabel,
  sanitizeLabel: sanitizeDefendLabel,
});
const escapeController = createEscapeController({ reze, core, i18n });
const triggerProcessor = createTriggerProcessor({
  reze,
  core,
  i18n,
  getRules: () => triggerRules,
  getBspObjective: (targetname) => bspObjectiveByTargetname.get(targetname) || null,
  isEscapeZone: (entId) => escapeController.contains(entId),
  getAnnounceButtons: () => announceButtons,
  getAnnounceTriggers: () => announceTriggers,
  getDefaultCooldown: () => defaultTriggerCooldown,
  startDefend,
  setStage,
  triggerEscapeWin,
});

function loadDirectorConfig({ rebuildZones = true } = {}) {
  const loaded = readDirectorConfig({
    get: cfg.get,
    ensureProfile: mapprofile.ensureProfile,
    toTriggerRules: mapprofile.toTriggerRules,
    toBossRules: mapprofile.toBossRules,
    applySemiclip: (enabled, mode) => {
      semiclipEnabled = enabled;
      semiclipMode = mode;
      applySemiclipMode();
    },
  });
  announceButtons = loaded.announceButtons;
  announceTriggers = loaded.announceTriggers;
  autoParseGameText = loaded.autoParseGameText;
  defaultTriggerCooldown = loaded.defaultTriggerCooldown;
  defendDefaultLabel = loaded.defendDefaultLabel;
  unstuckEnabled = loaded.unstuckEnabled;
  unstuckCooldown = loaded.unstuckCooldown;
  lateJoinEnabled = loaded.lateJoinEnabled;
  lateJoinGrace = loaded.lateJoinGrace;
  afkEnabled = loaded.afkEnabled;
  afkIgnoreBots = loaded.afkIgnoreBots;
  afkSeconds = loaded.afkSeconds;
  afkWarnSeconds = loaded.afkWarnSeconds;
  afkAction = loaded.afkAction;
  triggerRules = loaded.triggerRules;
  mapBossRules = loaded.mapBossRules;

  // Dynamic escape zones from map JSON (skip during initDirector reload
  // preparation so restored live trigger boxes are not removed mid-reload;
  // map_start and cfg.onReload rebuild them safely in the active context).
  if (rebuildZones) rebuildEscapeZones();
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

function rebuildEscapeZones() {
  escapeController.clear();
  let zones = cfg.get("director.escape_zones", []);
  if (!Array.isArray(zones)) zones = [];
  if (zones.length === 0) {
    const prof = mapprofile.ensureProfile();
    zones = prof ? mapprofile.toEscapeZones(prof) : [];
  }
  escapeController.rebuild(zones, false);
}

// ============================================================================
// Public Exported API
// ============================================================================

/**
 * Start or replace the active defend objective; the controller emits lifecycle
 * events and attributes the activation to `activatorId`.
 */
export function startDefend(label, seconds, activatorId = 0) {
  defendController.start(label, seconds, activatorId);
}

/**
 * Stop the active defend objective. `completed` controls the completion state
 * emitted to listeners.
 */
export function stopDefend(completed = true) {
  defendController.stop(completed);
}

/**
 * Return the defend controller's live state snapshot for HUD and addon consumers.
 */
export function getDefendState() {
  return defendController.getState();
}

/**
 * Set or replace the director boss state with explicit health values.
 * @returns Whether a positive entity/player ID was accepted.
 */
export function setBoss(name, entOrId, hp, maxHp = hp, hpPerHuman = 0) {
  return bossTracker.set(name, entOrId, hp, maxHp, hpPerHuman);
}

// AMXX reze_director_register_boss / ActivateAndScaleBoss (reze_director.sma:1300-1369):
// register with base_hp + hp_per_human, scaled immediately against alive humans
/**
 * Register a boss and scale its maximum health from the alive-human count.
 * @returns Whether a positive entity/player ID was accepted.
 */
export function registerBoss(entOrId, name, baseHp, hpPerHuman = 0) {
  return bossTracker.register(entOrId, name, baseHp, hpPerHuman);
}

/**
 * Clear one tracked boss, or all bosses when `entId` is zero.
 */
export function clearBoss(entId = 0) {
  bossTracker.clear(entId);
}

/**
 * Return the current boss tracker summary; callers receive the tracker-owned
 * snapshot rather than a new persistent object contract.
 */
export function getBossState() {
  return bossTracker.getState();
}

/**
 * Return the persisted current stage number (minimum 1).
 */
export function getStage() {
  return currentStage;
}

/**
 * Return the current display name for the stage.
 */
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

/**
 * Set and persist the current stage. A changed numeric stage emits
 * `stage_changed`; the name defaults to `Stage <number>`.
 */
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

/**
 * Return the current leader slot, invalidating it first when the player is no
 * longer connected, alive, and human.
 */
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

/**
 * Assign a leader after validating a positive slot as a connected, alive human.
 * Slot 0 always clears the leader. Returns whether the assignment was accepted.
 */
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

/**
 * Return the effective native semiclip mode: `off`, `humans`, or `all`.
 */
export function getSemiclipMode() {
  return semiclipEnabled ? semiclipMode : "off";
}

/**
 * Apply a semiclip mode immediately. Unknown non-off values normalize to `all`.
 */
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

/**
 * Attempt `/unstuck` for a connected alive player, enforcing configuration and
 * per-player cooldown and sending status chat. Returns whether the player moved.
 */
export function tryUnstuck(id) {
  const p = reze.players.byId(id);
  if (!p || !p.connected) return false;
  if (!unstuckEnabled) {
    p.chat(i18n.t(id, "director.unstuck_disabled"));
    return false;
  }
  if (!p.alive) {
    p.chat(i18n.t(id, "director.unstuck_alive"));
    return false;
  }

  const now = reze.server.gameTime;
  const nextAllowed = unstuckNextAllowed.get(id) || 0;
  if (now < nextAllowed) {
    p.chat(i18n.t(id, "director.unstuck_cooldown", { seconds: Math.ceil(nextAllowed - now) }));
    return false;
  }

  const moved = p.unstuck();
  // AMXX applies the cooldown ONLY on success (reze_director.sma:1660)
  if (moved) {
    unstuckNextAllowed.set(id, now + unstuckCooldown);
    p.chat(i18n.t(id, "director.unstuck_success"));
  } else {
    p.chat(i18n.t(id, "director.unstuck_failed"));
  }
  return moved;
}

// AMXX reze_director_unstuck_player: cooldown-free unstuck (reze_director.sma:1957)
/**
 * Native API helper that attempts one unstuck move without chat or cooldown.
 * Returns `false` for invalid, disconnected, or dead players.
 */
export function unstuckPlayer(id) {
  const p = reze.players.byId(id);
  if (!p || !p.connected || !p.alive) return false;
  return p.unstuck();
}

// AMXX reze_director_create_escape_zone (reze_director.sma:1905-1917)
/**
 * Create a runtime trigger-box escape zone and return its valid entity ID, or
 * `0` if the native entity could not be created.
 */
export function createEscapeZone(mins, maxs, label = "ESCAPE") {
  return escapeController.create(mins, maxs, label);
}

// AMXX reze_director_announce_trigger (reze_director.sma:1785-1817)
/**
 * Broadcast a sanitized manual trigger activation, optionally start a defend
 * timer, and emit `trigger_activated` with the resolved activator.
 */
export function announceTrigger(activatorId, text, defendSecs = 0) {
  const label = sanitizeDefendLabel(text || "TRIGGER");
  const p = activatorId >= 1 ? reze.players.byId(activatorId) : null;
  if (p && p.connected && p.alive) {
    i18n.broadcastChat("director.trigger_by", { name: p.name, label });
  } else {
    i18n.broadcastChat("director.trigger_anon", { label });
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
/**
 * Return the currently accumulated AFK seconds for a slot, or zero if untracked.
 */
export function getAfkTime(id) {
  const st = afkState.get(id);
  return st ? st.seconds : 0;
}

/**
 * Trigger the escape-win lifecycle for `activatorId` through the shared
 * controller. Returns the controller's acceptance result.
 */
export function triggerEscapeWin(activatorId = 0) {
  return escapeController.triggerWin(activatorId);
}

/**
 * Persist director stage, leader, and escape-zone IDs across hot-reloads.
 */
export function snapshotDirector() {
  reze.state.set("director.stage", currentStage);
  reze.state.set("director.stageName", currentStageName);
  reze.state.set("director.leader", leaderId);
  const zoneIds = reze.state.get("director.escapeZoneIds");
  if (Array.isArray(zoneIds)) {
    reze.state.set(
      "director.escapeZoneIds",
      zoneIds.map((id) => Number(id) || 0).filter((id) => id > 0)
    );
  }
}

/**
 * Restore director stage/leader/escape-zone IDs and re-sync semiclip logical
 * teams after a hot-reload. The "core" module restores teams before this runs
 * (dependency order), so mid-round reloads re-apply the native semiclip cache.
 */
export function restoreDirector() {
  const savedStage = reze.state.get("director.stage");
  if (typeof savedStage === "number" && savedStage >= 1) {
    currentStage = savedStage;
    currentStageName = String(reze.state.get("director.stageName") || `Stage ${savedStage}`);
  }
  const savedLeader = reze.state.get("director.leader");
  if (typeof savedLeader === "number" && savedLeader >= 0) {
    leaderId = savedLeader;
  }
  escapeController.restore(reze.state.get("director.escapeZoneIds"));
  syncAllSemiclipTeams();
}

/**
 * Unsubscribe all director listeners and clear transient round/player trackers.
 * Escape zone entities and persisted `reze.state` keys are intentionally left
 * intact so hot-reloads preserve active trigger boxes.
 */
export function cleanupDirector() {
  while (directorUnsubs.length > 0) {
    const fn = directorUnsubs.pop();
    if (typeof fn === "function") fn();
  }
  stopDefend(false);
  clearBoss();
  triggerProcessor.resetRound();
  escapeController.resetRound();
  bspObjectiveByTargetname.clear();
  unstuckNextAllowed.clear();
  lateJoinQueue.clear();
  afkState.clear();
  lastGameTextTime = 0;
  lastGameTextMsg = "";
  activePhaseStartedAt = 0;
  initialized = false;
}

/**
 * Initialize director state, restore hot-reload values, and register map,
 * config, player, command, and round lifecycle handlers. Repeated calls are no-ops.
 */
export function initDirector() {
  if (initialized) return;
  initialized = true;
  directorUnsubs = [];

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
  escapeController.restore(savedEscapeZoneIds);

  loadDirectorConfig({ rebuildZones: false });
  indexBspObjectives();
  syncAllSemiclipTeams();

  trackSub(cfg.onReload(() => {
    loadDirectorConfig();
    indexBspObjectives();
  }));

  trackSub(reze.on("map_start", () => {
    // Build + cache the zero-config map profile before indexing BSP objectives
    // and rebuilding escape zones, so profile-derived rules are warm
    mapprofile.profileCurrentMap();
    currentStage = 1;
    currentStageName = "Stage 1";
    reze.state.set("director.stage", 1);
    reze.state.set("director.stageName", "Stage 1");
    indexBspObjectives();
    rebuildEscapeZones();
  }));

  // Clear the active leader and notify addons (leader.js) via "leader_lost"
  function clearLeaderWithReason(reason) {
    if (leaderId <= 0) return;
    const prevLeader = leaderId;
    const prevName = reze.players.byId(prevLeader)?.name || "";
    setLeader(0);
    core.emit("leader_lost", { leaderId: prevLeader, name: prevName, reason });
  }

  // Track when the ACTIVE phase begins so late-join grace is measured against
  // active-phase time, not roundElapsed (which includes the countdown).
  if (core.getState() === core.State.ACTIVE) {
    activePhaseStartedAt = reze.server.gameTime;
  }
  trackSub(core.on("state_changed", (ev) => {
    if (ev && ev.newState === core.State.ACTIVE) {
      activePhaseStartedAt = reze.server.gameTime;
    }
  }));

  // Core lifecycle hooks
  trackSub(core.on("round_start", () => {
    stopDefend(false); // manual stop on round start: no defend_end event (AMXX reze_director.sma:593)
    clearBoss();
    triggerProcessor.resetRound();
    escapeController.resetRound();
    lateJoinQueue.clear();
    afkState.clear();
    bossTracker.registerConfigured(mapBossRules);
    syncAllSemiclipTeams();
    // AMXX round_start leader validation (reze_director.sma:608-611)
    if (leaderId > 0) {
      const lp = reze.players.byId(leaderId);
      if (!lp || !lp.connected || !lp.alive || !core.isHuman(leaderId)) {
        setLeader(0);
      }
    }
  }));

  trackSub(core.on("player_spawn_post", (ev) => {
    const pid = ev.id ?? ev.playerId ?? 0;
    syncPlayerSemiclipTeam(pid);
    afkState.delete(pid);
  }));

  trackSub(core.on("infect_post", (ev) => {
    const vid = ev.victim ?? ev.victimId ?? 0;
    syncPlayerSemiclipTeam(vid);
    afkState.delete(vid);
    if (vid === leaderId) {
      clearLeaderWithReason("infected");
    }
  }));

  trackSub(core.on("humanize_post", (ev) => {
    const pid = ev.id ?? ev.playerId ?? 0;
    syncPlayerSemiclipTeam(pid);
    afkState.delete(pid);
  }));

  trackSub(core.on("player_killed_post", (ev) => {
    const vid = ev.victim ?? ev.victimId ?? 0;
    const aid = ev.attacker ?? ev.attackerId ?? 0;
    // AMXX: dead players leave the semiclip cache + leader cleared on death (reze_director.sma:672-676)
    reze.semiclip.setPlayerTeam(vid, 0);
    if (vid === leaderId) {
      clearLeaderWithReason("killed");
    }
    bossTracker.handlePlayerKilled(vid, aid);
  }));

  trackSub(reze.on("player_putinserver", (player) => {
    syncPlayerSemiclipTeam(player.id);
    if (
      lateJoinEnabled &&
      !player.hltv &&
      core.getState() === core.State.ACTIVE &&
      reze.server.gameTime - activePhaseStartedAt > lateJoinGrace
    ) {
      const now = reze.server.gameTime;
      // Retry on later ticks while the player is still unassigned to a CS
      // team; only drop after the bounded 15s window expires.
      lateJoinQueue.set(player.id, { dueAt: now + 1.5, expiresAt: now + 15.0 });
    }
  }));

  trackSub(reze.on("player_disconnect", (ev) => {
    reze.semiclip.setPlayerTeam(ev.playerId, 0);
    unstuckNextAllowed.delete(ev.playerId);
    lateJoinQueue.delete(ev.playerId);
    afkState.delete(ev.playerId);
    if (ev.playerId === leaderId) {
      clearLeaderWithReason("disconnect");
    }
    if (bossTracker.has(ev.playerId)) {
      clearBoss(ev.playerId);
    }
  }));

  // Map entity intelligence hooks
  trackSub(reze.on("entity_use", (ev) => {
    if (!ev || ev.cancelled) return;
    if (!ev.entity || !ev.entity.valid) return;
    if (INTERACTIVE_BUTTON_CLASSNAMES.includes(String(ev.entity.classname).toLowerCase())) {
      triggerProcessor.handle(ev.entity, ev.activator, "button");
    }
  }));

  trackSub(reze.on("entity_touch", (ev) => {
    if (!ev || ev.cancelled) return;
    if (!ev.entity || !ev.entity.valid) return;
    const cls = ev.entity.classname;
    if (
      escapeController.contains(ev.entity.id) ||
      cls === "trigger_once" ||
      cls === "trigger_multiple"
    ) {
      triggerProcessor.handle(ev.entity, ev.other, "trigger");
    }
  }));

  trackSub(reze.on("game_text", (ev) => {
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
    const rule = ev.targetname ? triggerProcessor.findRule(ev.targetname) : null;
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
  }));

  trackSub(reze.on("entity_breakable_damage", (ev) => {
    bossTracker.handleDamage(ev);
  }));

  trackSub(reze.on("entity_breakable_killed", (ev) => {
    bossTracker.handleBreakableKilled(ev);
  }));

  // 10Hz tick: Defend timer completion & Late-Join Auto-Zombie queue
  trackSub(core.on("tick_10hz", ({ gameTime }) => {
    defendController.tick(gameTime);

    if (lateJoinQueue.size > 0) {
      const isActive = core.getState() === core.State.ACTIVE;
      for (const [pid, entry] of lateJoinQueue.entries()) {
        if (!entry || gameTime < entry.dueAt) continue;
        const p = reze.players.byId(pid);
        if (!p || !p.connected || p.alive || p.hltv) {
          lateJoinQueue.delete(pid);
          continue;
        }
        if (!isActive) continue;
        // AMXX ProcessLateJoinRespawn (reze_director.sma:866-890): T/CT check,
        // zombie respawn, non-bot chat message. While the player is still
        // Unassigned to a CS team, retry until the bounded timeout expires.
        const csTeam = p.team;
        if (csTeam !== reze.CsTeam.Terrorist && csTeam !== reze.CsTeam.CT) {
          if (gameTime >= entry.expiresAt) {
            lateJoinQueue.delete(pid);
          }
          continue;
        }
        lateJoinQueue.delete(pid);
        // respawn(id, true) already assigns the zombie team/role, so the old
        // follow-up core.infect(LATE_JOIN) was dead code and is removed.
        core.respawn(pid, true);
        if (!p.bot) {
          p.chat(i18n.t(pid, "director.late_join_zombie"));
        }
      }
    }
  }));

  // 1Hz tick: AFK Monitor (alive humans during ACTIVE) + Boss liveness sweep
  trackSub(core.on("tick_1hz", () => {
    // AMXX 1Hz boss liveness validation (reze_director.sma:738-752)
    bossTracker.sweep();

    if (!afkEnabled || core.getState() !== core.State.ACTIVE) return;

    const maxSlots = Math.min(32, reze.server.maxPlayers || 32);
    for (let id = 1; id <= maxSlots; id++) {
      // Bail on non-humans via O(1) JS team lookup before crossing into C++ players.byId().
      if (!core.isHuman(id)) continue;
      const p = reze.players.byId(id);
      if (!p || !p.connected || !p.alive) continue;
      if (afkIgnoreBots && p.bot) continue;

      const curOrg = p.origin;
      const curAng = p.viewAngles;
      const prev = afkState.get(id);

      if (!prev) {
        afkState.set(id, { seconds: 0, warned: false, origin: curOrg, angles: curAng });
        continue;
      }

      // AMXX thresholds (reze_director.sma:790-800): dist > 2 (squared > 4) or |pitch|+|yaw| > 0.5
      const dx = curOrg.x - prev.origin.x;
      const dy = curOrg.y - prev.origin.y;
      const dz = curOrg.z - prev.origin.z;
      const distSq = dx * dx + dy * dy + dz * dz;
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
        p.chat(i18n.t(id, "director.afk_warning", { seconds: Math.ceil(remain) }));
      } else if (prev.seconds >= afkSeconds) {
        afkState.delete(id);
        if (afkAction === "spec") {
          // AMXX action "spec": silentkill + clear logical team + spectator + broadcast
          reze.semiclip.setPlayerTeam(id, 0);
          if (id === leaderId) clearLeaderWithReason("afk");
          i18n.broadcastChat("director.afk_spec", { name: p.name });
          core.setSpectator(id, true);
        } else {
          i18n.broadcastChat("director.afk_infected", { name: p.name });
          core.infect(id, 0, core.InfectReason.AFK, false);
        }
      }
    }
  }));

  // Client commands: /unstuck, !unstuck, /stuck, reze_unstuck
  trackSub(reze.on("client_command", (ev) => {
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
  }));
}
