/**
 * ReZE Native — Map Vote Addon (`addons/mapvote.js`)
 *
 * - Map pool discovery: `mapvote.maps` config list + `mapcycle.txt` +
 *   `addons/amxmodx/configs/maps.ini`, comment-stripped, validated against
 *   `maps/<name>.bsp`, deduplicated case-insensitively.
 * - Rock The Vote (`/rtv`, `!rtv`, `reze_rtv`): after `rtv_delay_sec` on the
 *   current map, `rtv_ratio` of connected humans triggers a map vote.
 * - Nominations (`/nominate <map>`, `!nom`, `reze_nominate`): exact or
 *   substring match against the pool, paginated picker menu for ambiguity,
 *   max `max_nominations` with own-nomination replacement.
 * - Map vote: nominated maps first + random fill up to `max_vote_options`
 *   (`__extend__` fallback option on tiny pools), `vote_duration_sec` tally,
 *   winner stored in `reze.state` under `mapvote.nextMap` and changed after
 *   `change_delay_sec`.
 * - Map info (`/timeleft`, `/currentmap`, `/nextmap`) + hub menu wired to the
 *   `open_mapvote_menu` core event; `reze_maps` server command prints the pool.
 */

import { createSubscriptions } from "../core/lifecycle.js";
import * as reze from "reze";
import * as cfg from "../core/config.js";
import * as core from "../core/engine.js";
import * as i18n from "../core/i18n.js";
import { stripQuotes } from "../core/utils.js";

// ============================================================================
// Constants
// ============================================================================

const EXTEND_MAP = "__extend__";
const MAP_NAME_RE = /^[a-z0-9_\-]+$/i;
const MAX_MENU_ITEMS = 7; // GoldSrc menu page hard limit, nav buttons included
const MAP_SOURCES = ["mapcycle.txt", "addons/amxmodx/configs/maps.ini"];

// ============================================================================
// Cached Config
// ============================================================================

let enabled = true;
let rtvRatio = 0.6;
let rtvMinPlayers = 1;
let rtvDelaySec = 30;
let voteDurationSec = 15;
let maxNominations = 5;
let maxVoteOptions = 5;
let changeDelaySec = 4;

function loadConfig() {
  enabled = cfg.getBool("mapvote.enabled", true);
  rtvRatio = Math.min(1.0, Math.max(0.05, Number(cfg.get("mapvote.rtv_ratio", 0.6))));
  rtvMinPlayers = Math.max(1, cfg.getInt("mapvote.rtv_min_players", 1));
  rtvDelaySec = Math.max(0, Number(cfg.get("mapvote.rtv_delay_sec", 30)));
  voteDurationSec = Math.max(5, Number(cfg.get("mapvote.vote_duration_sec", 15)));
  maxNominations = Math.max(1, cfg.getInt("mapvote.max_nominations", 5));
  maxVoteOptions = Math.max(2, cfg.getInt("mapvote.max_vote_options", 5));
  changeDelaySec = Math.max(0, Number(cfg.get("mapvote.change_delay_sec", 4)));
}

// ============================================================================
// State
// ============================================================================

const rtvVotes = new Set(); // playerId
const nominations = []; // map names, in nomination order
const playerNomination = new Map(); // playerId -> mapName
let voteActive = false;
let voteEndAt = 0;
const ballots = new Map(); // playerId -> vote option index
let voteOptions = []; // [{ label, map }]
let mapStartTime = 0;
let changingMap = false;
let voteEndTimer = 0;
let changeMapTimer = 0;
let initialized = false;

// ============================================================================
// Helpers
// ============================================================================

function currentMapLower() {
  return String(reze.server.mapName || "").toLowerCase();
}

function connectedHumans() {
  const out = [];
  for (const p of reze.players.all()) {
    if (!p || !p.connected || p.bot || p.hltv) continue;
    out.push(p);
  }
  return out;
}

function formatDuration(totalSec) {
  const s = Math.max(0, Math.floor(totalSec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, "0")}`;
}

// ============================================================================
// Map Pool Discovery
// ============================================================================

/**
 * Discover and deduplicate valid BSP names from config, `mapcycle.txt`, and
 * AMXX `maps.ini`, in source order. Falls back to the current map when none
 * validate. The result preserves original token casing.
 */
export function getAvailableMaps() {
  const sources = [];
  const cfgMaps = cfg.get("mapvote.maps", []);
  if (Array.isArray(cfgMaps)) {
    for (const m of cfgMaps) sources.push(String(m));
  }
  for (const rel of MAP_SOURCES) {
    const raw = reze.server.readFile(rel);
    if (raw) sources.push(raw);
  }

  const seen = new Set();
  const out = [];
  for (const src of sources) {
    const lines = String(src).split(/\r?\n/);
    for (const line of lines) {
      // Strip `;`, `//` and `#` comments at their first occurrence
      let cut = -1;
      for (const marker of [";", "//", "#"]) {
        const idx = line.indexOf(marker);
        if (idx >= 0 && (cut === -1 || idx < cut)) cut = idx;
      }
      const cleaned = (cut === -1 ? line : line.slice(0, cut)).trim();
      if (!cleaned) continue;
      const token = cleaned.split(/\s+/)[0];
      if (!MAP_NAME_RE.test(token)) continue;
      const key = token.toLowerCase();
      if (seen.has(key)) continue;
      if (!reze.server.fileExists("maps/" + token + ".bsp")) continue;
      seen.add(key);
      out.push(token);
    }
  }

  if (out.length === 0) {
    const cur = String(reze.server.mapName || "");
    if (cur && MAP_NAME_RE.test(cur)) out.push(cur);
  }
  return out;
}

// ============================================================================
// Exported API
// ============================================================================

/**
 * Return the persisted winner of the most recent map vote, or an empty string.
 */
export function getNextMap() {
  return String(reze.state.get("mapvote.nextMap") || "");
}

/**
 * Snapshot RTV vote progress, required client count, and anti-rush delay.
 * Needed votes scale from currently connected non-bot clients.
 */
export function getRtvStatus() {
  let humanCount = 0;
  for (const p of reze.players.all()) {
    if (!p || !p.connected || p.bot || p.hltv) continue;
    humanCount += 1;
  }
  const needed = Math.max(rtvMinPlayers, Math.ceil(humanCount * rtvRatio));
  const delayRemainingSec = Math.max(0, rtvDelaySec - (reze.server.gameTime - mapStartTime));
  return { active: voteActive, votes: rtvVotes.size, needed, delayRemainingSec };
}

/**
 * Cast one connected non-bot client's RTV vote, respecting enablement, active
 * votes, and the post-map delay. Reaching the threshold starts a map vote.
 * @returns Whether this call added a new RTV vote.
 */
export function castRtv(playerId) {
  const p = reze.players.byId(playerId);
  if (!p || !p.connected || p.bot || p.hltv) return false;
  if (!enabled) {
    p.chat(i18n.t(playerId, "mapvote.rtv_disabled"));
    return false;
  }
  if (voteActive || changingMap) {
    p.chat(i18n.t(playerId, "mapvote.vote_in_progress"));
    return false;
  }
  const st = getRtvStatus();
  if (st.delayRemainingSec > 0) {
    p.chat(i18n.t(playerId, "mapvote.rtv_delay", { seconds: Math.ceil(st.delayRemainingSec) }));
    return false;
  }
  if (rtvVotes.has(playerId)) {
    p.chat(i18n.t(playerId, "mapvote.rtv_already", { votes: st.votes, needed: st.needed }));
    return false;
  }

  rtvVotes.add(playerId);
  i18n.broadcastChat("mapvote.rtv_broadcast", {
    name: p.name,
    votes: rtvVotes.size,
    needed: st.needed,
  });
  if (rtvVotes.size >= st.needed) {
    startMapVote(false);
  }
  return true;
}

function doNominate(playerId, mapName) {
  const p = reze.players.byId(playerId);
  if (!p || !p.connected || p.bot || p.hltv) return false;
  if (mapName.toLowerCase() === currentMapLower()) {
    p.chat(i18n.t(playerId, "mapvote.nom_current_map"));
    return false;
  }
  // Reject maps already nominated by another player: duplicate entries would
  // desync `nominations` from `playerNomination`.
  const existing = nominations.find((m) => m.toLowerCase() === mapName.toLowerCase());
  if (existing !== undefined) {
    const mine = playerNomination.get(playerId);
    if (!mine || mine.toLowerCase() !== mapName.toLowerCase()) {
      p.chat(i18n.t(playerId, "mapvote.nom_already", { map: existing }));
      return false;
    }
  }
  // Replacing your own nomination is always allowed
  if (!playerNomination.has(playerId) && nominations.length >= maxNominations) {
    p.chat(i18n.t(playerId, "mapvote.nom_full", { max: maxNominations }));
    return false;
  }
  if (playerNomination.has(playerId)) {
    const old = playerNomination.get(playerId);
    const idx = nominations.indexOf(old);
    if (idx >= 0) nominations.splice(idx, 1);
  }
  nominations.push(mapName);
  playerNomination.set(playerId, mapName);
  i18n.broadcastChat("mapvote.nom_broadcast", {
    name: p.name,
    map: mapName,
    count: nominations.length,
    max: maxNominations,
  });
  return true;
}

/**
 * Nominate one exact or uniquely matching pool map. Ambiguous queries open a
 * picker; an empty query opens the full nomination menu and returns `false`.
 * @returns `true` when a nomination or picker action was accepted.
 */
export function nominateMap(playerId, query) {
  const p = reze.players.byId(playerId);
  if (!p || !p.connected || p.bot || p.hltv) return false;
  if (!enabled) {
    p.chat(i18n.t(playerId, "mapvote.nom_disabled"));
    return false;
  }
  const q = String(query || "").trim().toLowerCase();
  if (!q) {
    openNominateMenu(playerId);
    return false;
  }
  if (q === currentMapLower()) {
    p.chat(i18n.t(playerId, "mapvote.nom_current_map"));
    return false;
  }

  const pool = getAvailableMaps();
  const exact = pool.find((m) => m.toLowerCase() === q);
  const matches = exact ? [exact] : pool.filter((m) => m.toLowerCase().includes(q));

  if (matches.length === 0) {
    p.chat(i18n.t(playerId, "mapvote.nom_no_match", { query }));
    return false;
  }
  if (matches.length > 1) {
    openMapPickerMenu(
      playerId,
      matches,
      i18n.t(playerId, "mapvote.nom_matching_title", { query: q }),
      0,
      (m) => doNominate(playerId, m)
    );
    return true;
  }
  return doNominate(playerId, matches[0]);
}

// ============================================================================
// Menus
// ============================================================================

// Paginated GoldSrc picker: at most MAX_MENU_ITEMS entries per page, with the
// Back/Prev/Next navigation buttons counted inside that limit.
function openMapPickerMenu(playerId, maps, title, page, onPick) {
  const p = reze.players.byId(playerId);
  if (!p || !p.connected || p.bot) return false;
  if (!maps || maps.length === 0) {
    p.chat(i18n.t(playerId, "mapvote.no_maps"));
    return false;
  }

  const multi = maps.length > MAX_MENU_ITEMS - 1;
  const pageSize = multi ? MAX_MENU_ITEMS - 3 : MAX_MENU_ITEMS - 1; // reserve Back (+Prev/Next)
  const pageCount = Math.max(1, Math.ceil(maps.length / pageSize));
  const cur = Math.min(Math.max(page || 0, 0), pageCount - 1);
  const slice = maps.slice(cur * pageSize, cur * pageSize + pageSize);

  const nomTag = i18n.t(playerId, "mapvote.nom_tag");
  const items = slice.map((m) => ({
    id: "map:" + m,
    label: `${nominations.includes(m) ? nomTag : "\\w"}${m}`,
    enabled: true,
  }));
  if (multi) {
    items.push({ id: "nav:prev", label: i18n.t(playerId, "mapvote.nav_prev"), enabled: cur > 0 });
    items.push({ id: "nav:next", label: i18n.t(playerId, "mapvote.nav_next"), enabled: cur < pageCount - 1 });
  }
  items.push({ id: "nav:back", label: i18n.t(playerId, "mapvote.nav_back"), enabled: true });

  p.showMenu(
    {
      title: i18n.t(playerId, "mapvote.picker_page", {
        title,
        page: cur + 1,
        pages: pageCount,
        count: maps.length,
      }),
      items,
      exitOption: true,
    },
    (_i, itemId) => {
      if (itemId === "nav:back") {
        core.emit("open_mapvote_menu", { playerId });
        return;
      }
      if (itemId === "nav:prev") {
        openMapPickerMenu(playerId, maps, title, cur - 1, onPick);
        return;
      }
      if (itemId === "nav:next") {
        openMapPickerMenu(playerId, maps, title, cur + 1, onPick);
        return;
      }
      if (typeof itemId === "string" && itemId.startsWith("map:")) {
        onPick(itemId.slice(4));
      }
    }
  );
  return true;
}

/**
 * Open a paginated nomination picker excluding the current map.
 * Returns whether the menu was shown.
 */
export function openNominateMenu(playerId, page = 0) {
  const current = currentMapLower();
  const maps = getAvailableMaps().filter((m) => m.toLowerCase() !== current);
  return openMapPickerMenu(
    playerId,
    maps,
    i18n.t(playerId, "mapvote.nom_menu_title"),
    page,
    (m) => doNominate(playerId, m)
  );
}

function optionLabelFor(playerId, opt) {
  return opt.map === EXTEND_MAP ? i18n.t(playerId, "mapvote.extend_map") : opt.label;
}

function openVoteMenu(playerId) {
  const p = reze.players.byId(playerId);
  if (!p || !p.connected || p.bot || p.hltv) return;
  const items = voteOptions.map((o, i) => ({
    id: "opt:" + i,
    label: `\\w${i + 1}. ${optionLabelFor(playerId, o)}`,
    enabled: true,
  }));
  const left = Math.max(0, Math.ceil(voteEndAt - reze.server.gameTime));
  p.showMenu(
    {
      title: i18n.t(playerId, "mapvote.vote_menu_title", { left, votes: ballots.size }),
      items,
      exitOption: true,
    },
    (_i, itemId) => {
      if (!voteActive) return;
      if (typeof itemId !== "string" || !itemId.startsWith("opt:")) return;
      const idx = Number(itemId.slice(4));
      if (!Number.isInteger(idx) || idx < 0 || idx >= voteOptions.length) return;
      ballots.set(playerId, idx);
      p.chat(i18n.t(playerId, "mapvote.vote_counted", { label: optionLabelFor(playerId, voteOptions[idx]) }));
    }
  );
}

/**
 * Open the RTV, nomination, map-info, and main-menu hub for a connected non-bot.
 * Returns whether the menu was shown.
 */
export function openMapVoteHub(playerId) {
  const p = reze.players.byId(playerId);
  if (!p || !p.connected || p.bot) return false;
  const st = getRtvStatus();
  p.showMenu(
    {
      title: i18n.t(playerId, "mapvote.hub_title"),
      items: [
        {
          id: "rtv",
          label: i18n.t(playerId, "mapvote.hub_rtv", { votes: st.votes, needed: st.needed }),
          enabled: !st.active && !changingMap && st.delayRemainingSec <= 0,
        },
        { id: "nominate", label: i18n.t(playerId, "mapvote.hub_nominate"), enabled: true },
        { id: "info", label: i18n.t(playerId, "mapvote.hub_info"), enabled: true },
        { id: "back", label: i18n.t(playerId, "mapvote.hub_back"), enabled: true },
      ],
      exitOption: true,
    },
    (_i, itemId) => {
      if (itemId === "rtv") castRtv(playerId);
      else if (itemId === "nominate") openNominateMenu(playerId);
      else if (itemId === "info") printMapInfo(playerId);
      else if (itemId === "back") core.emit("open_main_menu", { playerId });
    }
  );
  return true;
}

// ============================================================================
// Vote Lifecycle
// ============================================================================

/**
 * Start a timed vote from nominations and random pool entries. Mutates vote
 * state, opens menus, and schedules tallying/change; `forcedByAdmin` only
 * changes the public announcement.
 * @returns Whether a vote was started.
 */
export function startMapVote(forcedByAdmin = false) {
  if (!enabled) return false;
  if (voteActive || changingMap) return false;

  const current = currentMapLower();
  const pool = getAvailableMaps().filter((m) => m.toLowerCase() !== current);

  const options = [];
  const seenOpt = new Set();

  // Nominated maps first (validated against the pool, current map excluded)
  for (const n of nominations) {
    const key = String(n).toLowerCase();
    if (key === current || seenOpt.has(key)) continue;
    if (!pool.some((m) => m.toLowerCase() === key)) continue;
    seenOpt.add(key);
    options.push({ label: String(n), map: String(n) });
    if (options.length >= maxVoteOptions) break;
  }

  if (pool.length <= 1) {
    // Tiny pool (0 or 1 other map): let RTV extend the current map cleanly
    options.push({ label: "Extend current map", map: EXTEND_MAP });
  } else {
    const rest = pool.filter((m) => !seenOpt.has(m.toLowerCase()));
    while (options.length < maxVoteOptions && rest.length > 0) {
      const idx = Math.floor(Math.random() * rest.length);
      const m = rest.splice(idx, 1)[0];
      seenOpt.add(m.toLowerCase());
      options.push({ label: m, map: m });
    }
  }

  if (options.length === 0) return false;

  voteOptions = options;
  ballots.clear();
  rtvVotes.clear();
  voteActive = true;
  voteEndAt = reze.server.gameTime + voteDurationSec;

  const list = options.map((o, i) => `${i + 1}.${o.label}`).join("  ");
  i18n.broadcastChat(forcedByAdmin ? "mapvote.vote_started_admin" : "mapvote.vote_started", {
    seconds: voteDurationSec,
    list,
  });
  for (const p of connectedHumans()) {
    openVoteMenu(p.id);
  }

  if (voteEndTimer) reze.clearTimer(voteEndTimer);
  voteEndTimer = reze.setTimeout(() => endMapVote(), voteDurationSec * 1000);
  return true;
}

function endMapVote() {
  if (!voteActive) return;
  voteActive = false;
  voteEndTimer = 0;

  const counts = new Array(voteOptions.length).fill(0);
  let total = 0;
  for (const idx of ballots.values()) {
    if (idx >= 0 && idx < counts.length) {
      counts[idx] += 1;
      total += 1;
    }
  }
  ballots.clear();

  if (total === 0) {
    // Nobody voted: keep the current map instead of forcing option 0.
    i18n.broadcastChat("mapvote.vote_no_votes", { map: reze.server.mapName });
    return;
  }

  // Break ties randomly instead of always favoring the first option
  let maxVotes = 0;
  for (const c of counts) if (c > maxVotes) maxVotes = c;
  const tied = [];
  for (let i = 0; i < counts.length; i++) {
    if (counts[i] === maxVotes) tied.push(i);
  }
  const bestIdx = tied[Math.floor(Math.random() * tied.length)];
  const winner = voteOptions[bestIdx] || { label: "Extend current map", map: EXTEND_MAP };

  const nextMapName = winner.map === EXTEND_MAP ? String(reze.server.mapName || "") : winner.map;
  reze.state.set("mapvote.nextMap", nextMapName);

  if (winner.map === EXTEND_MAP) {
    i18n.broadcastChat("mapvote.vote_extend_wins", {
      votes: counts[bestIdx],
      total,
      map: reze.server.mapName,
    });
  } else {
    i18n.broadcastChat("mapvote.vote_map_wins", {
      map: winner.map,
      votes: counts[bestIdx],
      total,
      delay: changeDelaySec,
    });
    changingMap = true;
    // Tracked so map_start / before_reload can cancel a stale pending change
    // (e.g. an admin changelevel must not be overridden by this timer).
    changeMapTimer = reze.setTimeout(() => {
      changeMapTimer = 0;
      changingMap = false;
      reze.server.changeMap(winner.map);
    }, changeDelaySec * 1000);
  }
}

// ============================================================================
// Map Info
// ============================================================================

function printMapInfo(playerId) {
  const p = reze.players.byId(playerId);
  if (!p || !p.connected) return;
  const current = reze.server.mapName || "(none)";
  const elapsed = Math.max(0, reze.server.gameTime - mapStartTime);
  const timelimit = reze.server.getCvarFloat("mp_timelimit");
  let timeleft = "";
  if (timelimit > 0) {
    timeleft = i18n.t(playerId, "mapvote.info_timeleft", {
      remaining: formatDuration(timelimit * 60 - elapsed),
    });
  }
  const next = getNextMap();
  p.chat(
    i18n.t(playerId, "mapvote.info_line", {
      map: current,
      elapsed: formatDuration(elapsed),
      timeleft,
    })
  );
  p.chat(
    next
      ? i18n.t(playerId, "mapvote.info_next_set", { map: next })
      : i18n.t(playerId, "mapvote.info_next_unset")
  );
}

// ============================================================================
// Initialization
// ============================================================================

const { track, drain } = createSubscriptions();

export function cleanupMapVote() {
  drain();
  initialized = false;
  resetVoteState();
}

function resetVoteState() {
  rtvVotes.clear();
  nominations.length = 0;
  playerNomination.clear();
  ballots.clear();
  voteOptions = [];
  voteActive = false;
  voteEndAt = 0;
  changingMap = false;
  if (voteEndTimer) {
    reze.clearTimer(voteEndTimer);
    voteEndTimer = 0;
  }
  if (changeMapTimer) {
    reze.clearTimer(changeMapTimer);
    changeMapTimer = 0;
  }
}

/**
 * Load map-vote configuration and register map, player, menu, command, and chat
 * lifecycle handlers. Repeated calls are no-ops.
 */
export function initMapVote() {
  if (initialized) return;
  drain();
  initialized = true;

  loadConfig();
  track(cfg.onReload(loadConfig));
  mapStartTime = reze.server.gameTime;

  track(reze.on("map_start", () => {
    mapStartTime = reze.server.gameTime;
    resetVoteState();
    reze.state.set("mapvote.nextMap", "");
  }));

  track(reze.on("before_reload", () => {
    if (changeMapTimer) {
      reze.clearTimer(changeMapTimer);
      changeMapTimer = 0;
    }
    changingMap = false;
  }));

  track(reze.on("player_disconnect", (ev) => {
    const id = ev.playerId;
    rtvVotes.delete(id);
    ballots.delete(id);
    if (playerNomination.has(id)) {
      const m = playerNomination.get(id);
      playerNomination.delete(id);
      const idx = nominations.indexOf(m);
      if (idx >= 0) nominations.splice(idx, 1);
    }
    // Fewer humans connected can lower the needed vote count; re-check so a
    // disconnect can push the remaining RTV votes over the threshold.
    if (rtvVotes.size >= getRtvStatus().needed) {
      startMapVote(false);
    }
  }));

  // Hub entry point emitted by other menus (e.g. main menu "Map Vote" entry)
  track(core.on("open_mapvote_menu", (ev) => {
    const id = ev ? ev.playerId ?? ev.id : 0;
    if (id) openMapVoteHub(Number(id));
  }));

  reze.registerCommand("reze_maps", () => {
    const pool = getAvailableMaps();
    const st = getRtvStatus();
    reze.server.print(
      `[ReZE MapVote] Available maps (${pool.length}): ${pool.join(", ") || "(none)"}`
    );
    reze.server.print(
      `[ReZE MapVote] Current: ${reze.server.mapName} | RTV ${st.votes}/${st.needed}` +
        ` | vote ${voteActive ? "ACTIVE" : "idle"} | nominations: ${nominations.join(", ") || "none"}` +
        ` | nextMap: ${getNextMap() || "(none)"}`
    );
  });

  track(reze.on("client_command", (ev) => {
    const p = ev.player;
    if (!p || !p.connected || p.bot) return;
    const id = p.id;
    const cmd = String(ev.command || "").toLowerCase();

    if (cmd === "reze_rtv") {
      ev.cancel();
      castRtv(id);
      return;
    }
    if (cmd === "reze_nominate") {
      ev.cancel();
      const arg = String(ev.args || "").trim();
      if (arg) nominateMap(id, arg);
      else openNominateMenu(id);
      return;
    }
    if (cmd === "reze_mapvote") {
      ev.cancel();
      openMapVoteHub(id);
      return;
    }

    if (cmd === "say" || cmd === "say_team") {
      const raw = stripQuotes(ev.args || "").trim();
      if (!raw.startsWith("/") && !raw.startsWith("!")) return;
      const parts = raw.slice(1).trim().split(/\s+/);
      const sub = (parts[0] || "").toLowerCase();
      const arg = parts.slice(1).join(" ").trim();

      if (sub === "rtv") {
        ev.cancel();
        castRtv(id);
      } else if (sub === "nominate" || sub === "nom") {
        ev.cancel();
        if (arg) nominateMap(id, arg);
        else openNominateMenu(id);
      } else if (sub === "mapvote") {
        ev.cancel();
        openMapVoteHub(id);
      } else if (sub === "timeleft" || sub === "currentmap" || sub === "nextmap") {
        ev.cancel();
        printMapInfo(id);
      }
    }
  }));

  reze.server.log("[ReZE MapVote] RTV / Nominate / map info initialized.");
}
