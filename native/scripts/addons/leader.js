/**
 * ReZE Native — Human Team Leader Addon (`addons/leader.js`)
 *
 * Native implementation:
 * - Democratic `/leader`, `/voteleader`, `/vl` voting with `leader.vote_ratio` (AMXX formula)
 *   + admin `reze_setleader <target|clear>` gated by `admin.flag`
 * - Leader Menu (`/leader`, `/lmenu`): beacon ring toggle, gold glow toggle, 3 world markers,
 *   defend 15s/25s callouts, resign — re-opens after each action
 * - `/mark [defend|fallback|follow]` + radio `holdpos` / `fallback` / `followme` — persistent 12s
 *   world markers at the crosshair aim point (ring + vertical beam + glow sprite, 1Hz re-render)
 * - Defend callouts on defend_start / defend_end + 10s/5s countdown milestones
 * - Integrated with `director.getLeader()` / `director.setLeader(id)` + leader_changed announcements
 */

import { createSubscriptions } from "../core/lifecycle.js";
import * as reze from "reze";
import * as cfg from "../core/config.js";
import * as core from "../core/engine.js";
import * as i18n from "../core/i18n.js";
import { RENDER_FX_GLOWSHELL, RENDER_NORMAL } from "../core/constants.js";
import { getAimPoint as sharedGetAimPoint } from "../core/utils.js";
import * as director from "../modules/director.js";
import * as admin from "../modules/admin.js";
import * as hud from "../modules/hud.js";

const MARKER_DURATION = 12.0;
const MARKER_COOLDOWN = 3.0;
const SND_PING = "buttons/bell1.wav";
const SND_CALLOUT = "buttons/button9.wav";

const MARKER_KEYS = ["leader.marker_defend", "leader.marker_fallback", "leader.marker_follow"];
const MARKER_COLORS = [
  { r: 255, g: 200, b: 40 }, // Defend: Gold
  { r: 255, g: 70, b: 50 }, // Fall Back: Red
  { r: 60, g: 210, b: 255 }, // Follow: Cyan
];

let initialized = false;
let sprShockwave = 0;
let sprLaser = 0;
let sprGlow = 0;
let beaconEnabled = true;
let glowEnabled = true;
let voteRatio = 0.4;
const votes = new Int32Array(33); // voterId -> targetId
let lastMarkerTime = 0;

// Active persistent world marker
const marker = { active: false, pos: null, type: 0, expire: 0 };
let lastDefendCalloutSec = -1;

function precacheAssets() {
  sprShockwave = reze.server.precacheModel("sprites/shockwave.spr");
  sprLaser = reze.server.precacheModel("sprites/laserbeam.spr");
  sprGlow = reze.server.precacheModel("sprites/glow01.spr");
  reze.server.precacheSound(SND_PING);
  reze.server.precacheSound(SND_CALLOUT);
}

function loadConfig() {
  // AMXX LoadConfig (reze_addon_leader.sma:150): floatclamp(leader.vote_ratio, 0.10, 1.0)
  voteRatio = Math.min(1.0, Math.max(0.1, Number(cfg.get("leader.vote_ratio", 0.4))));
}

function clearLeaderGlow(id) {
  const p = reze.players.byId(id);
  if (p && p.connected) {
    p.setRendering(0, { r: 255, g: 255, b: 255 }, RENDER_NORMAL, 0);
  }
}

function applyLeaderGlow(id) {
  const p = reze.players.byId(id);
  if (p && p.connected && p.alive && glowEnabled) {
    // AMXX ApplyLeaderGlow (reze_addon_leader.sma:771-777): gold shell amt 20
    p.setRendering(RENDER_FX_GLOWSHELL, { r: 255, g: 210, b: 40 }, RENDER_NORMAL, 20);
  }
}

function countVotesFor(targetId) {
  let n = 0;
  for (let i = 1; i <= 32; i++) {
    if (votes[i] === targetId) n += 1;
  }
  return n;
}

function resetVotes() {
  votes.fill(0);
}

// AMXX vote threshold (reze_addon_leader.sma:436): humans <= 2 -> 1, else max(2, ceil(humans * vote_ratio))
function votesNeeded(humanCount) {
  if (humanCount <= 2) return 1;
  return Math.max(2, Math.ceil(humanCount * voteRatio));
}

function openVoteMenu(id) {
  const p = reze.players.byId(id);
  if (!p || !p.connected || p.bot) return;

  const humans = reze.players.alive().filter((h) => core.isHuman(h.id) && !h.bot);
  if (humans.length === 0) {
    p.chat(i18n.t(id, "leader.no_eligible"));
    return;
  }

  const needed = votesNeeded(humans.length);
  const currentLeader = director.getLeader();
  const curTag = ` ${i18n.t(id, "leader.tag_current")}`;
  const items = humans.map((h) => ({
    id: String(h.id),
    label: i18n.t(id, "leader.vote_item", {
      name: h.name,
      current: h.id === currentLeader ? curTag : "",
      votes: countVotesFor(h.id),
      needed,
    }),
    enabled: true,
  }));

  p.showMenu(
    {
      title: i18n.t(id, "leader.vote_title"),
      items,
      exitOption: true,
    },
    (_i, itemId) => {
      // Re-verify the voter and recompute the threshold from the CURRENT alive
      // non-bot humans: the menu may have been open across team changes,
      // deaths, disconnects, or joins since it was displayed.
      const voter = reze.players.byId(id);
      if (!voter || !voter.alive || !core.isHuman(id)) return;

      const targetId = Number(itemId);
      const target = reze.players.byId(targetId);
      if (!target || !target.alive || !core.isHuman(targetId)) return;

      const curHumans = reze.players.alive().filter((h) => core.isHuman(h.id) && !h.bot);
      const needed = votesNeeded(curHumans.length);

      votes[id] = targetId;
      const tally = countVotesFor(targetId);
      i18n.broadcastChat("leader.voted_for", {
        voter: voter.name,
        target: target.name,
        tally,
        needed,
      });

      if (tally >= needed) {
        resetVotes();
        director.setLeader(targetId);
      }
    }
  );
}

function clearActiveMarker() {
  if (!marker.active) return;
  marker.active = false;
  core.emit("leader_marker_cleared", {});
}

function activateMarker(id, pos, type) {
  marker.active = true;
  marker.type = type;
  marker.pos = { ...pos };
  marker.expire = reze.server.gameTime + MARKER_DURATION;

  const markerKind = type === 1 ? "fallback" : type === 2 ? "follow" : "defend";
  core.emit("leader_marker", {
    leaderId: id,
    type: markerKind,
    pos: { ...pos },
    expire: marker.expire,
  });

  const color = MARKER_COLORS[type];
  if (sprShockwave > 0) {
    reze.fx.beamCylinder(pos, 110, sprShockwave, { lifeTenths: 25, width: 24, color, brightness: 250 });
  }
  if (pos) {
    reze.sound.emitAt(pos, SND_PING, 0.85, 0.8, 0, 100);
  } else {
    reze.sound.emit(id, 0, 3, SND_PING, 0.85, 0.8, 0, 100); // CHAN_ITEM
  }

  const markerKey = MARKER_KEYS[type] || MARKER_KEYS[0];
  const leaderName = reze.players.byId(id)?.name || "Leader";

  // Notify all HUMANS with priority callout banner + chat
  for (const h of reze.players.all()) {
    if (h.bot || h.hltv || !core.isHuman(h.id)) continue;
    const label = i18n.t(h.id, markerKey);
    hud.showBanner(h.id, i18n.t(h.id, "leader.callout_banner", { label }), {
      priority: hud.BannerPriority.CALLOUT,
      r: color.r,
      g: color.g,
      b: color.b,
      holdTime: 2.5,
      fadeIn: 0.05,
      fadeOut: 0.35,
    });
    h.chat(i18n.t(h.id, "leader.callout_chat", { leader: leaderName, label }));
  }
}

// AMXX PlaceMarkerAtAim (reze_addon_leader.sma:691-712) / PlaceMarkerAtOrigin (:714+)
function placeMarker(id, type, atAim) {
  const leaderId = director.getLeader();
  const p = reze.players.byId(id);
  if (!p || !p.alive || leaderId !== id || !core.isHuman(id)) {
    if (p) p.chat(i18n.t(id, "leader.only_leader_marker"));
    return;
  }

  const now = reze.server.gameTime;
  if (now - lastMarkerTime < MARKER_COOLDOWN) {
    p.chat(i18n.t(id, "leader.marker_cooldown"));
    return;
  }
  lastMarkerTime = now;

  const typeIdx = type === "fallback" ? 1 : type === "follow" ? 2 : 0;
  const pos = atAim ? (sharedGetAimPoint(p, 8192, 8) || { ...p.origin }) : { ...p.origin };
  activateMarker(id, pos, typeIdx);
}

function clearLeader(announce) {
  const old = director.getLeader();
  director.setLeader(0);
  clearActiveMarker();
  if (announce && old > 0) {
    i18n.broadcastChat("leader.slot_open");
  }
}

function beaconGlowLabel(playerId) {
  if (beaconEnabled && glowEnabled) return i18n.t(playerId, "leader.beacon_lbl_both");
  if (beaconEnabled) return i18n.t(playerId, "leader.beacon_lbl_beacon");
  if (glowEnabled) return i18n.t(playerId, "leader.beacon_lbl_glow");
  return i18n.t(playerId, "leader.beacon_lbl_off");
}

function beaconGlowStateName(playerId) {
  if (beaconEnabled && glowEnabled) return i18n.t(playerId, "leader.beacon_state_both");
  if (beaconEnabled) return i18n.t(playerId, "leader.beacon_state_beacon");
  if (glowEnabled) return i18n.t(playerId, "leader.beacon_state_glow");
  return i18n.t(playerId, "hud.state_off");
}

function openLeaderMenu(id) {
  const p = reze.players.byId(id);
  if (!p || !p.connected || p.bot) return;
  if (director.getLeader() !== id) {
    p.chat(i18n.t(id, "leader.not_leader"));
    return;
  }

  // 7 items => 1 single GoldSrc page; Beacon & Glow share one cycling item.
  p.showMenu(
    {
      title: i18n.t(id, "leader.controls_title"),
      items: [
        { id: "beacon_glow", label: i18n.t(id, "leader.item_beacon_glow", { value: beaconGlowLabel(id) }), enabled: true },
        { id: "mark_defend", label: i18n.t(id, "leader.item_mark_defend"), enabled: true },
        { id: "mark_fallback", label: i18n.t(id, "leader.item_mark_fallback"), enabled: true },
        { id: "mark_follow", label: i18n.t(id, "leader.item_mark_follow"), enabled: true },
        { id: "defend_15", label: i18n.t(id, "leader.item_defend_15"), enabled: true },
        { id: "defend_25", label: i18n.t(id, "leader.item_defend_25"), enabled: true },
        { id: "resign", label: i18n.t(id, "leader.item_resign"), enabled: true },
      ],
      exitOption: true,
    },
    (_i, itemId) => {
      if (director.getLeader() !== id || !p.alive || !core.isHuman(id)) return;

      if (itemId === "beacon_glow") {
        // Cycle Both -> Beacon only -> Glow only -> OFF
        if (beaconEnabled && glowEnabled) {
          glowEnabled = false;
        } else if (beaconEnabled && !glowEnabled) {
          beaconEnabled = false;
          glowEnabled = true;
        } else if (!beaconEnabled && glowEnabled) {
          glowEnabled = false;
        } else {
          beaconEnabled = true;
          glowEnabled = true;
        }
        if (glowEnabled) applyLeaderGlow(id);
        else clearLeaderGlow(id);
        p.chat(i18n.t(id, "leader.beacon_toggled", { state: beaconGlowStateName(id) }));
        openLeaderMenu(id);
      } else if (itemId === "mark_defend") {
        placeMarker(id, "defend", true);
        openLeaderMenu(id);
      } else if (itemId === "mark_fallback") {
        placeMarker(id, "fallback", true);
        openLeaderMenu(id);
      } else if (itemId === "mark_follow") {
        placeMarker(id, "follow", false);
        openLeaderMenu(id);
      } else if (itemId === "defend_15") {
        director.startDefend("LEADER DEFEND", 15.0, id);
        reze.sound.sendAudio(0, SND_CALLOUT, 100);
        openLeaderMenu(id);
      } else if (itemId === "defend_25") {
        director.startDefend("LEADER DEFEND", 25.0, id);
        reze.sound.sendAudio(0, SND_CALLOUT, 100);
        openLeaderMenu(id);
      } else if (itemId === "resign") {
        clearLeader(true);
      }
    }
  );
}

/**
 * Open the leader-control menu for the current leader or the election menu for
 * any other slot.
 */
export function openLeaderOrVoteMenu(id) {
  if (director.getLeader() === id) openLeaderMenu(id);
  else openVoteMenu(id);
}

function resolveLeaderTarget(query) {
  const q = String(query || "").trim().toLowerCase();
  if (!q || q === "0" || q === "clear" || q === "none") return { clear: true };
  const byNum = Number(q);
  let target = Number.isInteger(byNum) && byNum > 0 ? reze.players.byId(byNum) : null;
  if (!target) {
    target = reze.players.all().find((pl) => pl.name.toLowerCase().includes(q)) || null;
  }
  return { clear: false, target };
}

// AMXX Cmd_AdminSetLeader (reze_addon_leader.sma:552-600): server console OR in-game admin with admin.flag
function cmdSetLeader(actorId, args) {
  if (actorId > 0 && !admin.isAdmin(actorId)) {
    const p = reze.players.byId(actorId);
    if (p) p.consolePrint("[ReZE] You do not have access to that command.");
    return;
  }
  const { clear, target } = resolveLeaderTarget(args[0]);
  if (clear) {
    clearLeader(true);
    reze.server.print("[ReZE Leader] Cleared active Human Leader.");
    return;
  }
  if (!target || !target.alive || !core.isHuman(target.id)) {
    reze.server.print(`[ReZE Leader] Target '${args[0]}' must be an alive Human.`);
    if (actorId > 0) {
      const p = reze.players.byId(actorId);
      if (p) p.consolePrint("[ReZE] Target must be an alive Human.");
    }
    return;
  }
  director.setLeader(target.id);
  reze.server.print(`[ReZE Leader] Assigned ${target.name} (#${target.id}) as Human Leader.`);
}

const { track, drain } = createSubscriptions();

export function cleanupLeader() {
  drain();
  initialized = false;
  resetVotes();
  marker.active = false;
  marker.pos = null;
  lastMarkerTime = 0;
  lastDefendCalloutSec = -1;
}

/**
 * Load leader configuration and register voting, marker, glow, defend, command,
 * and lifecycle handlers. Repeated calls are no-ops.
 */
export function initLeader() {
  if (initialized) return;
  drain();
  initialized = true;

  // Map changes reset gameTime: clear the marker cooldown, stale votes, and any
  // active marker so markers are never blocked for 10+ minutes after a change.
  function onMapStart() {
    precacheAssets();
    lastMarkerTime = 0;
    resetVotes();
    clearActiveMarker();
  }

  precacheAssets();
  loadConfig();
  track(reze.on("map_start", onMapStart));
  track(cfg.onReload(loadConfig));

  track(core.on("open_leader_menu", (ev) => {
    if (ev && ev.playerId) openLeaderOrVoteMenu(ev.playerId);
  }));

  track(reze.on("player_disconnect", (ev) => {
    const id = ev.playerId;
    votes[id] = 0;
    // Clear votes cast FOR the disconnecting player (AMXX client_disconnected:102-116)
    for (let i = 1; i <= 32; i++) {
      if (votes[i] === id) votes[i] = 0;
    }
    // Leader clearing on disconnect is handled by director.js, which emits
    // "leader_lost" (see core.on("leader_lost") below).
  }));

  track(core.on("round_start", () => {
    resetVotes();
    clearActiveMarker();
    lastDefendCalloutSec = -1;
    // Keep existing leader if still connected & human; otherwise clear (AMXX :172-181)
    const cur = director.getLeader();
    if (cur > 0) {
      const lp = reze.players.byId(cur);
      if (!lp || !lp.connected || !core.isHuman(cur)) {
        clearLeader(false);
      } else if (glowEnabled && lp.alive) {
        applyLeaderGlow(cur);
      }
    }
  }));

  track(core.on("player_spawn_post", (ev) => {
    // AMXX reze_fw_player_spawn_post (reze_addon_leader.sma:183-189): re-apply leader glow on spawn
    if (ev.id === director.getLeader() && ev.team === core.Team.HUMAN && glowEnabled && ev.player?.alive) {
      applyLeaderGlow(ev.id);
    }
  }));

  // director.js clears leaderId and emits "leader_lost" on infect/kill/disconnect
  track(core.on("leader_lost", (ev) => {
    clearActiveMarker();
    if (ev && ev.reason === "infected") {
      i18n.broadcastChat("leader.lost_infected", { name: ev.name || "?" });
    } else {
      i18n.broadcastChat("leader.slot_open");
    }
  }));

  track(core.on("leader_changed", (ev) => {
    // AMXX reze_fw_leader_changed (reze_addon_leader.sma:203-227)
    if (ev.oldLeader > 0) clearLeaderGlow(ev.oldLeader);
    if (ev.newLeader > 0) {
      beaconEnabled = true;
      glowEnabled = true;
      const np = reze.players.byId(ev.newLeader);
      if (np && np.connected && np.alive) applyLeaderGlow(ev.newLeader);
      resetVotes();
      i18n.broadcastChat("leader.elected", { name: np ? np.name : "?" });
    }
  }));

  // Defend callouts (AMXX reze_fw_defend_start / reze_fw_defend_end:229-268)
  track(core.on("defend_start", (ev) => {
    lastDefendCalloutSec = -1;
    const lid = director.getLeader();
    if (lid > 0) {
      const lp = reze.players.byId(lid);
      if (lp && lp.connected) {
        i18n.broadcastChat("leader.defend_start", {
          leader: lp.name,
          label: ev.label,
          seconds: Math.ceil(ev.duration),
        });
      }
    }
  }));

  track(core.on("defend_end", (ev) => {
    lastDefendCalloutSec = -1;
    const lid = director.getLeader();
    if (lid > 0) {
      const lp = reze.players.byId(lid);
      if (lp && lp.connected) {
        i18n.broadcastChat("leader.defend_end", { leader: lp.name, label: ev.label });
      }
    }
  }));

  // 1Hz: leader beacon ring + persistent marker re-render + defend countdown milestones
  track(core.on("tick_1hz", (ev) => {
    const now = ev.gameTime ?? reze.server.gameTime;

    // 1. Leader beacon ring (AMXX :283-291): ring radius 72 at origin z-28
    if (beaconEnabled && sprShockwave > 0) {
      const lid = director.getLeader();
      if (lid > 0) {
        const p = reze.players.byId(lid);
        if (p && p.alive && core.isHuman(lid)) {
          reze.fx.beamCylinder(
            { x: p.origin.x, y: p.origin.y, z: p.origin.z - 28 },
            72,
            sprShockwave,
            { lifeTenths: 8, width: 12, color: { r: 255, g: 215, b: 40 }, brightness: 210 }
          );
        }
      }
    }

    // 2. Persistent world marker (AMXX :294-318)
    if (marker.active) {
      if (now >= marker.expire) {
        clearActiveMarker();
      } else {
        const color = MARKER_COLORS[marker.type];
        const pos = marker.pos;
        if (sprShockwave > 0) {
          reze.fx.beamCylinder(pos, 95, sprShockwave, { lifeTenths: 10, width: 16, color, brightness: 230 });
        }
        const top = { x: pos.x, y: pos.y, z: pos.z + 140 };
        if (sprLaser > 0) {
          reze.fx.beamPoints(pos, top, sprLaser, 10, 6, color, 230);
        }
        if (sprGlow > 0) {
          reze.fx.tempSprite(top, sprGlow, 10, 220);
        }
      }
    }

    // 3. Defend countdown 10s/5s milestone callouts (AMXX :321-338)
    const lid = director.getLeader();
    if (lid > 0 && director.getDefendState().active) {
      const lp = reze.players.byId(lid);
      if (lp && lp.alive && core.isHuman(lid)) {
        const secsLeft = Math.ceil(director.getDefendState().remaining);
        if ((secsLeft === 10 || secsLeft === 5) && secsLeft !== lastDefendCalloutSec) {
          lastDefendCalloutSec = secsLeft;
          const label = director.getDefendState().label || "DEFEND";
          i18n.broadcastChat("leader.defend_remaining", {
            leader: lp.name,
            label,
            seconds: secsLeft,
          });
        }
      }
    }
  }));

  // Server console command (actorId 0 = server, always allowed)
  reze.registerCommand("reze_setleader", (args) => cmdSetLeader(0, args));

  track(reze.on("client_command", (ev) => {
    const cmd = String(ev.command || "").toLowerCase();
    const id = ev.player.id;

    // In-game admin path (AMXX concmd ADMIN_SLAY)
    if (cmd === "reze_setleader") {
      ev.cancel();
      cmdSetLeader(id, String(ev.args || "").trim().split(/\s+/));
      return;
    }
    if (cmd === "reze_leader") {
      ev.cancel();
      handleLeaderInfo(id);
      return;
    }
    if (cmd === "reze_voteleader") {
      ev.cancel();
      openVoteMenu(id);
      return;
    }
    if (cmd === "reze_mark") {
      ev.cancel();
      const arg = String(ev.args || "").trim().split(/\s+/)[0]?.toLowerCase() || "defend";
      placeMarker(id, arg === "fallback" || arg === "back" ? "fallback" : arg === "follow" ? "follow" : "defend", true);
      return;
    }

    // Radio shortcuts for the Leader (AMXX :93-96, 565-583) — NOT cancelled (PLUGIN_CONTINUE)
    if (cmd === "holdpos") {
      if (director.getLeader() === id) placeMarker(id, "defend", true);
      return;
    }
    if (cmd === "fallback") {
      if (director.getLeader() === id) placeMarker(id, "fallback", true);
      return;
    }
    if (cmd === "followme") {
      if (director.getLeader() === id) placeMarker(id, "follow", false);
      return;
    }

    if (cmd === "say" || cmd === "say_team") {
      const raw = String(ev.args || "").trim().replace(/^"|"$/g, "").trim();
      if (!raw.startsWith("/") && !raw.startsWith("!")) return;

      const parts = raw.slice(1).trim().split(/\s+/);
      const sub = (parts[0] || "").toLowerCase();
      const arg = (parts[1] || "").toLowerCase();

      if (sub === "vl" || sub === "voteleader") {
        ev.cancel();
        openVoteMenu(id);
      } else if (sub === "leader") {
        ev.cancel();
        handleLeaderInfo(id);
      } else if (sub === "lmenu") {
        ev.cancel();
        openLeaderMenu(id);
      } else if (sub === "mark") {
        ev.cancel();
        const kind = arg === "fallback" || arg === "back" ? "fallback" : arg === "follow" ? "follow" : "defend";
        placeMarker(id, kind, true); // AMXX /mark places at aim point
      }
    }
  }));
}

function handleLeaderInfo(id) {
  const lid = director.getLeader();
  const p = reze.players.byId(id);
  if (lid === id) {
    openLeaderMenu(id);
  } else if (lid > 0) {
    const lp = reze.players.byId(lid);
    if (p) p.chat(i18n.t(id, "leader.current_leader", { name: lp ? lp.name : i18n.t(id, "leader.none") }));
  } else {
    if (p) p.chat(i18n.t(id, "leader.no_leader"));
  }
}
