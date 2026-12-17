/**
 * ReZE Native — Daily & Weekly Quests (`addons/retention/quests.js`)
 *
 * - Deterministic UTC daily (`YYYY-MM-DD`) and ISO week (`YYYY-Www`) selection
 * - Persistent `retention_quests` profile extension with automatic rollover
 * - Tracks `escapes`, `damage_dealt`, `infections`, `triggers`, `boss_kills`
 * - Interactive `/quests`, `/daily`, `/challenges` menu via `core/commands.js`
 */

import * as reze from "reze";
import * as cfg from "../../core/config.js";
import * as commands from "../../core/commands.js";
import * as core from "../../core/engine.js";
import * as i18n from "../../core/i18n.js";
import { FORBIDDEN_KEYS, isPlainObject, isValidPlayerId } from "../../core/utils.js";
import * as economy from "../../modules/economy.js";
import * as profiles from "../../modules/profiles.js";

const QUEST_EXTENSION_NS = "retention_quests";
const CONFIG_FALLBACK_FILES = [
  "addons/amxmodx/configs/reze/retention.json",
  "addons/reze/configs/retention.json",
  "addons/amxmodx/configs/reze/retention.local.json",
  "addons/reze/configs/retention.local.json",
];

let initialized = false;
let clockFn = null;
let unsubs = [];
let unregExtension = null;
const sessionQuestStates = new Map();
let questsConfigCache = null; // normalized config; invalidated only on cfg.onReload

function deepMergePlain(target, source) {
  const out = isPlainObject(target) ? { ...target } : {};
  if (!isPlainObject(source)) return out;
  for (const key of Object.keys(source)) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    const val = source[key];
    if (isPlainObject(val) && isPlainObject(out[key])) {
      out[key] = deepMergePlain(out[key], val);
    } else if (Array.isArray(val)) {
      out[key] = val.map((item) => (isPlainObject(item) ? deepMergePlain({}, item) : item));
    } else {
      out[key] = val;
    }
  }
  return out;
}

/** Override epoch-millisecond clock for deterministic tests; pass null to reset. */
export function setClockForTesting(fn) {
  clockFn = typeof fn === "function" ? fn : null;
}

/** Return current epoch milliseconds (honoring `setClockForTesting` when set). */
export function nowEpochMs() {
  if (clockFn) {
    const val = Number(clockFn());
    if (Number.isFinite(val)) return val;
  }
  return Date.now();
}

/**
 * Read a section (`quests`, `happy_hour`, `discord`) from `cfg.get("retention.*")`,
 * falling back to `retention.json` on disk/VFS when `retention` is not yet registered
 * in `core/config.js`'s domain list.
 */
export function readRetentionSection(section) {
  const fromCfg = cfg.get(`retention.${section}`, null);
  const hasDomainSection = cfg.has(`retention.${section}`);
  if (hasDomainSection && isPlainObject(fromCfg)) {
    // If core/config loaded retention.json (or another section exists), trust cfg directly.
    if (cfg.has("retention.quests") && cfg.has("retention.happy_hour")) {
      return fromCfg;
    }
  }

  let merged = {};
  for (const relPath of CONFIG_FALLBACK_FILES) {
    if (!reze.server?.fileExists?.(relPath)) continue;
    const raw = reze.server.readFile(relPath);
    if (!raw || raw.trim() === "") continue;
    try {
      const parsed = JSON.parse(raw);
      if (isPlainObject(parsed)) {
        merged = deepMergePlain(merged, parsed);
      }
    } catch {
      // Ignore invalid fallback layer; config.js diagnostics handle schema errors.
    }
  }

  const baseSection = isPlainObject(merged[section]) ? merged[section] : {};
  return isPlainObject(fromCfg) ? deepMergePlain(baseSection, fromCfg) : baseSection;
}

/** Format `nowMs` as UTC `YYYY-MM-DD`. */
export function getUtcDateKey(nowMs = nowEpochMs()) {
  const ms = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const d = new Date(ms);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** Format `nowMs` as UTC ISO 8601 week key `YYYY-Www`. */
export function getIsoWeekKey(nowMs = nowEpochMs()) {
  const ms = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const d = new Date(ms);
  const date = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dayNum = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - dayNum);
  const isoYear = date.getUTCFullYear();
  const yearStart = new Date(Date.UTC(isoYear, 0, 1));
  const weekNo = Math.ceil(((date - yearStart) / 86400000 + 1) / 7);
  return `${isoYear}-W${String(weekNo).padStart(2, "0")}`;
}

function fnv1a32(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function normalizeQuestSpec(raw) {
  if (!isPlainObject(raw)) return null;
  const id = String(raw.id || "").trim();
  const metric = String(raw.metric || "").trim().toLowerCase();
  const target = Math.floor(Number(raw.target) || 0);
  if (!id || !metric || target <= 0) return null;
  return {
    id,
    name: String(raw.name || id).trim() || id,
    metric,
    target,
    reward_ap: Math.max(0, Math.floor(Number(raw.reward_ap) || 0)),
    reward_xp: Math.max(0, Math.floor(Number(raw.reward_xp) || 0)),
  };
}

function getQuestsConfig() {
  // Cached normalized config: `damage_dealt` fires constantly and must never
  // deep-clone cfg.get() or re-read retention.json from disk. Invalidated on
  // cfg.onReload (and lazily computed on first read).
  if (questsConfigCache) return questsConfigCache;
  const raw = readRetentionSection("quests");
  const enabled = raw.enabled !== undefined ? Boolean(raw.enabled) : true;
  const dailyCount = Math.max(0, Math.floor(Number(raw.daily_count ?? 3) || 0));
  const weeklyCount = Math.max(0, Math.floor(Number(raw.weekly_count ?? 2) || 0));
  const notifyProgress = raw.notify_progress !== undefined ? Boolean(raw.notify_progress) : true;
  const dailyPool = Array.isArray(raw.daily_pool)
    ? raw.daily_pool.map(normalizeQuestSpec).filter(Boolean)
    : [];
  const weeklyPool = Array.isArray(raw.weekly_pool)
    ? raw.weekly_pool.map(normalizeQuestSpec).filter(Boolean)
    : [];
  questsConfigCache = { enabled, dailyCount, weeklyCount, notifyProgress, dailyPool, weeklyPool };
  return questsConfigCache;
}

function selectDeterministicQuests(pool, count, seedKey) {
  if (count <= 0 || pool.length === 0) return [];
  const copy = pool.map((q) => ({ ...q }));
  if (count >= copy.length) return copy;

  const rand = mulberry32(fnv1a32(seedKey));
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const tmp = copy[i];
    copy[i] = copy[j];
    copy[j] = tmp;
  }
  return copy.slice(0, count);
}

/** Return the active deterministic daily and weekly quests for `nowMs`. */
export function getActiveQuests(nowMs = nowEpochMs()) {
  const cfgObj = getQuestsConfig();
  const dateKey = getUtcDateKey(nowMs);
  const weekKey = getIsoWeekKey(nowMs);
  return {
    enabled: cfgObj.enabled,
    dateKey,
    weekKey,
    daily: selectDeterministicQuests(cfgObj.dailyPool, cfgObj.dailyCount, `daily:${dateKey}`),
    weekly: selectDeterministicQuests(cfgObj.weeklyPool, cfgObj.weeklyCount, `weekly:${weekKey}`),
  };
}

function defaultPeriodMap() {
  return { dailyKey: "", daily: {}, weeklyKey: "", weekly: {} };
}

function mergePeriodEntries(targetMap, sourceMap) {
  const out = {};
  for (const map of [sourceMap, targetMap]) {
    if (!isPlainObject(map)) continue;
    for (const [qid, entry] of Object.entries(map)) {
      if (FORBIDDEN_KEYS.has(qid) || !isPlainObject(entry)) continue;
      const cur = out[qid] || { progress: 0, completed: false };
      cur.progress = Math.max(cur.progress, Math.max(0, Number(entry.progress) || 0));
      cur.completed = Boolean(cur.completed || entry.completed);
      out[qid] = cur;
    }
  }
  return out;
}

function ensureQuestRollover(state, dateKey, weekKey) {
  let mutated = false;
  if (!isPlainObject(state)) {
    return {
      state: { dailyKey: dateKey, daily: {}, weeklyKey: weekKey, weekly: {} },
      mutated: true,
    };
  }
  if (state.dailyKey !== dateKey || !isPlainObject(state.daily)) {
    state.dailyKey = dateKey;
    state.daily = {};
    mutated = true;
  }
  if (state.weeklyKey !== weekKey || !isPlainObject(state.weekly)) {
    state.weeklyKey = weekKey;
    state.weekly = {};
    mutated = true;
  }
  return { state, mutated };
}

function resolveQuestStore(playerId) {
  const p = reze.players.byId(playerId);
  if (!p || !p.connected || p.bot || p.hltv) return null;

  let profile = typeof profiles.getLoadedProfile === "function"
    ? profiles.getLoadedProfile(playerId)
    : null;
  if (
    !profile &&
    typeof profiles.getProfileForPlayerId === "function" &&
    typeof reze.server?.writeFileAtomic === "function"
  ) {
    profile = profiles.getProfileForPlayerId(playerId);
  }

  if (profile) {
    let data = profiles.getExtension(profile, QUEST_EXTENSION_NS);
    if (!isPlainObject(data)) {
      data = defaultPeriodMap();
      profiles.setExtension(profile, QUEST_EXTENSION_NS, data);
      data = profiles.getExtension(profile, QUEST_EXTENSION_NS);
    }
    return {
      player: p,
      data,
      save(flushNow = false) {
        if (profile.profileId) profiles.markDirty(profile.profileId);
        if (flushNow && typeof reze.server?.writeFileAtomic === "function") {
          profiles.saveProfileNow(profile);
        }
      },
    };
  }

  let data = sessionQuestStates.get(playerId);
  if (!data) {
    data = defaultPeriodMap();
    sessionQuestStates.set(playerId, data);
  }
  return {
    player: p,
    data,
    save() {},
  };
}

/** Return active quest progress for a connected non-bot player, or `null`. */
export function getPlayerQuestProgress(playerId, nowMs = nowEpochMs()) {
  const store = resolveQuestStore(playerId);
  if (!store) return null;

  const active = getActiveQuests(nowMs);
  const { state, mutated } = ensureQuestRollover(store.data, active.dateKey, active.weekKey);
  if (mutated) store.save(false);

  const mapEntries = (quests, periodMap) =>
    quests.map((q) => {
      const rec = isPlainObject(periodMap[q.id]) ? periodMap[q.id] : null;
      const rawProgress = rec ? Math.max(0, Number(rec.progress) || 0) : 0;
      const completed = Boolean(rec && rec.completed);
      const progress = completed ? q.target : Math.min(q.target, Math.floor(rawProgress));
      return { ...q, progress, completed };
    });

  return {
    playerId,
    enabled: active.enabled,
    dateKey: active.dateKey,
    weekKey: active.weekKey,
    daily: mapEntries(active.daily, state.daily),
    weekly: mapEntries(active.weekly, state.weekly),
  };
}

function shouldNotifyMilestone(prev, next, target) {
  if (target <= 20) return Math.floor(next) > Math.floor(prev);
  const prevQuartile = Math.floor((prev / target) * 4);
  const nextQuartile = Math.floor((next / target) * 4);
  return nextQuartile > prevQuartile && nextQuartile < 4;
}

function advanceQuestList(playerId, player, quests, periodMap, period, metric, amount, notifyProgress) {
  let touched = false;
  let completedAny = false;

  for (const q of quests) {
    if (q.metric !== metric) continue;
    let entry = periodMap[q.id];
    if (!isPlainObject(entry)) {
      entry = { progress: 0, completed: false };
      periodMap[q.id] = entry;
      touched = true;
    }
    if (entry.completed) continue;

    const prev = Math.max(0, Number(entry.progress) || 0);
    const next = Math.min(q.target, prev + amount);
    if (next <= prev) continue;

    entry.progress = Number.isInteger(amount) ? Math.floor(next) : Math.round(next * 100) / 100;
    touched = true;

    if (entry.progress >= q.target) {
      entry.progress = q.target;
      entry.completed = true;
      completedAny = true;

      if (q.reward_ap > 0) economy.addCredits(playerId, q.reward_ap, "quest", true);
      if (q.reward_xp > 0) economy.addXp(playerId, q.reward_xp, "quest", true);

      const periodTag = i18n.t(
        playerId,
        period === "weekly" ? "retention.quests_weekly_tag" : "retention.quests_daily_tag"
      );
      player.chat?.(
        i18n.t(playerId, "retention.quest_completed", {
          period: periodTag,
          name: q.name,
          ap: q.reward_ap,
          xp: q.reward_xp,
        })
      );
      core.emit("quest_completed", {
        playerId,
        quest: { ...q },
        period,
      });
    } else if (notifyProgress && shouldNotifyMilestone(prev, entry.progress, q.target)) {
      player.chat?.(
        i18n.t(playerId, "retention.quest_progress", {
          name: q.name,
          progress: Math.floor(entry.progress),
          target: q.target,
        })
      );
    }
  }

  return { touched, completedAny };
}

function recordQuestMetric(playerId, metric, amount = 1, nowMs = nowEpochMs()) {
  if (!isValidPlayerId(playerId) || !(amount > 0)) return false;
  const cfgObj = getQuestsConfig();
  if (!cfgObj.enabled) return false;

  const store = resolveQuestStore(playerId);
  if (!store) return false;

  const active = getActiveQuests(nowMs);
  const { state, mutated } = ensureQuestRollover(store.data, active.dateKey, active.weekKey);
  const dailyRes = advanceQuestList(
    playerId,
    store.player,
    active.daily,
    state.daily,
    "daily",
    metric,
    amount,
    cfgObj.notifyProgress
  );
  const weeklyRes = advanceQuestList(
    playerId,
    store.player,
    active.weekly,
    state.weekly,
    "weekly",
    metric,
    amount,
    cfgObj.notifyProgress
  );

  if (mutated || dailyRes.touched || weeklyRes.touched) {
    store.save(dailyRes.completedAny || weeklyRes.completedAny);
  }
  return dailyRes.touched || weeklyRes.touched;
}

function resolveId(primary, fallback = 0) {
  const pick = (v) => {
    if (typeof v === "number") return Number.isInteger(v) ? v : 0;
    if (v && typeof v === "object" && typeof v.id === "number") {
      return Number.isInteger(v.id) ? v.id : 0;
    }
    return 0;
  };
  return pick(primary) || pick(fallback) || 0;
}

/** Open the interactive `/quests` menu for a connected non-bot player. */
export function openQuestsMenu(playerId, nowMs = nowEpochMs()) {
  const p = reze.players.byId(playerId);
  if (!p || !p.connected || p.bot || p.hltv) return false;

  const prog = getPlayerQuestProgress(playerId, nowMs);
  if (!prog || !prog.enabled) {
    p.chat?.(i18n.t(playerId, "retention.quests_disabled"));
    return false;
  }

  const items = [];
  const lookup = new Map();
  const doneTag = i18n.t(playerId, "retention.quests_done_tag");
  const addItems = (periodKey, tag, list) => {
    for (const q of list) {
      const id = `${periodKey}:${q.id}`;
      const status = q.completed ? doneTag : `\\y[${q.progress}/${q.target}]`;
      const reward = `\\d(+${q.reward_ap} AP, +${q.reward_xp} XP)`;
      items.push({
        id,
        label: `${q.completed ? "\\y" : "\\w"}[${tag}] ${q.name} ${status} ${reward}`,
        enabled: true,
      });
      lookup.set(id, { period: tag, quest: q });
    }
  };
  addItems("daily", i18n.t(playerId, "retention.quests_daily_tag"), prog.daily);
  addItems("weekly", i18n.t(playerId, "retention.quests_weekly_tag"), prog.weekly);

  if (items.length === 0) {
    p.chat?.(i18n.t(playerId, "retention.quests_empty"));
    return false;
  }

  p.showMenu(
    {
      title: i18n.t(playerId, "retention.quests_title", { dateKey: prog.dateKey, weekKey: prog.weekKey }),
      items,
      exitOption: true,
    },
    (_idx, itemId) => {
      const picked = lookup.get(itemId);
      if (!picked) return;
      const { period, quest } = picked;
      const status = quest.completed
        ? i18n.t(playerId, "retention.quests_chat_done")
        : `^3${quest.progress}/${quest.target}^1`;
      p.chat?.(
        i18n.t(playerId, "retention.quests_chat_detail", {
          period,
          name: quest.name,
          metric: quest.metric,
          status,
          ap: quest.reward_ap,
          xp: quest.reward_xp,
        })
      );
    }
  );
  return true;
}

/** Register quest profile extension, core progression listeners, and `/quests` commands. */
export function initQuests() {
  if (initialized) return;
  initialized = true;

  try {
    unregExtension = profiles.registerExtension(
      QUEST_EXTENSION_NS,
      defaultPeriodMap(),
      {
        merge(targetVal, sourceVal) {
          const dailyKey = getUtcDateKey();
          const weeklyKey = getIsoWeekKey();
          return {
            dailyKey,
            daily: mergePeriodEntries(
              targetVal?.dailyKey === dailyKey ? targetVal.daily : {},
              sourceVal?.dailyKey === dailyKey ? sourceVal.daily : {}
            ),
            weeklyKey,
            weekly: mergePeriodEntries(
              targetVal?.weeklyKey === weeklyKey ? targetVal.weekly : {},
              sourceVal?.weeklyKey === weeklyKey ? sourceVal.weekly : {}
            ),
          };
        },
      }
    );

    unsubs = [
      cfg.onReload(() => {
        questsConfigCache = null; // refresh normalized config on the next read
      }),
      core.on("damage_dealt", (ev) => {
        const attackerId = resolveId(ev?.attackerId, ev?.attacker);
        const victimId = resolveId(ev?.victimId, ev?.victim);
        const dmg = Number(ev?.damage || 0);
        if (!isValidPlayerId(attackerId) || attackerId === victimId || !(dmg > 0)) return;
        recordQuestMetric(attackerId, "damage_dealt", dmg);
      }),
      core.on("infect_post", (ev) => {
        const reason = ev?.reason ?? 0;
        if (reason !== core.InfectReason.CLAW && reason !== core.InfectReason.GRENADE) return;
        const attackerId = resolveId(ev?.attackerId, ev?.attacker);
        const victimId = resolveId(ev?.victimId, ev?.victim);
        if (!isValidPlayerId(attackerId) || attackerId === victimId) return;
        recordQuestMetric(attackerId, "infections", 1);
      }),
      core.on("round_end", (ev) => {
        const reason = ev?.reason;
        if (reason !== core.WinReason.HUMANS_ESCAPED && reason !== "humans_escaped") return;
        for (const p of reze.players.alive()) {
          if (core.isHuman(p.id)) {
            recordQuestMetric(p.id, "escapes", 1);
          }
        }
      }),
      core.on("trigger_activated", (ev) => {
        if (ev?.entityId !== undefined && !(Number(ev.entityId) > 0)) return;
        const activatorId =
          resolveId(ev?.activatorId, ev?.activator) || resolveId(ev?.playerId, ev?.player);
        if (!isValidPlayerId(activatorId)) return;
        const ap = reze.players.byId(activatorId);
        if (!ap || !ap.connected || !ap.alive) return;
        recordQuestMetric(activatorId, "triggers", 1);
      }),
      core.on("boss_killed", (ev) => {
        const killerId = resolveId(ev?.killerId, ev?.killer);
        if (isValidPlayerId(killerId)) {
          recordQuestMetric(killerId, "boss_kills", 1);
        }
      }),
      core.on("boss_defeated_participants", (ev) => {
        const participants = new Set();
        for (const rawId of ev?.participants || []) {
          const pid = resolveId(rawId);
          if (isValidPlayerId(pid)) participants.add(pid);
        }
        const killerId = resolveId(ev?.killerId, ev?.killer);
        if (participants.size === 0 && isValidPlayerId(killerId)) {
          participants.add(killerId);
        }
        for (const pid of participants) {
          recordQuestMetric(pid, "boss_kills", 1);
        }
      }),
      core.on("profile_loaded", (ev) => {
        const playerId = ev?.playerId;
        if (!playerId) return;
        // Merge any session-only progress earned before the profile finished
        // loading into the persisted profile BEFORE dropping the session entry.
        const sessionState = sessionQuestStates.get(playerId);
        sessionQuestStates.delete(playerId);
        if (!sessionState) return;
        const profile = typeof profiles.getLoadedProfile === "function"
          ? profiles.getLoadedProfile(playerId)
          : null;
        if (!profile) return;
        let data = profiles.getExtension(profile, QUEST_EXTENSION_NS);
        if (!isPlainObject(data)) {
          data = defaultPeriodMap();
          profiles.setExtension(profile, QUEST_EXTENSION_NS, data);
          data = profiles.getExtension(profile, QUEST_EXTENSION_NS);
        }
        const dateKey = getUtcDateKey();
        const weekKey = getIsoWeekKey();
        data.daily = mergePeriodEntries(
          data.daily,
          sessionState.dailyKey === dateKey ? sessionState.daily : {}
        );
        data.weekly = mergePeriodEntries(
          data.weekly,
          sessionState.weeklyKey === weekKey ? sessionState.weekly : {}
        );
        if (profile.profileId) profiles.markDirty(profile.profileId);
      }),
      reze.on("player_disconnect", (ev) => {
        if (ev?.playerId) sessionQuestStates.delete(ev.playerId);
      }),
      commands.registerCommand({
        id: "retention.quests",
        chat: ["quests", "daily", "challenges"],
        console: ["reze_quests"],
        description: "View your active Daily and Weekly quests",
        helpCategory: "rpg",
        handler({ player, playerId }) {
          if (!player) return false;
          return openQuestsMenu(playerId);
        },
      }),
    ];
  } catch (err) {
    cleanupQuests();
    throw err;
  }
}

/** Snapshot in-memory fallback quest progress across `reze_js_reload`. */
export function snapshotQuests() {
  return {
    sessionStates: [...sessionQuestStates.entries()],
  };
}

/** Restore in-memory fallback quest progress after `reze_js_reload`. */
export function restoreQuests(snap) {
  if (!isPlainObject(snap) || !Array.isArray(snap.sessionStates)) return;
  for (const entry of snap.sessionStates) {
    if (!Array.isArray(entry) || entry.length !== 2) continue;
    const [pid, state] = entry;
    if (isValidPlayerId(pid) && isPlainObject(state)) {
      sessionQuestStates.set(pid, state);
    }
  }
}

/** Unregister all quest listeners, commands, extension registration, and caches. */
export function cleanupQuests() {
  while (unsubs.length > 0) {
    const fn = unsubs.pop();
    if (typeof fn === "function") fn();
  }
  if (typeof unregExtension === "function") {
    unregExtension();
    unregExtension = null;
  }
  sessionQuestStates.clear();
  questsConfigCache = null;
  initialized = false;
}
