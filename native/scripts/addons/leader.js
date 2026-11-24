/**
 * ReZE Native v2 — Human Team Leader Addon (`addons/leader.js`)
 *
 * 100% parity with `src/addons/reze_addon_leader.sma`:
 * - Democratic `/leader`, `/voteleader`, `/vl` voting + admin `reze_setleader <target>`
 * - Leader Menu (`/lmenu`): toggle gold beacon ring, world markers (Defend / Fall-Back / Follow),
 *   and quick team defend callouts
 * - `/mark [defend|fallback|follow]` world beacon markers (`reze.fx.beamCylinder` + DHUD)
 * - Integrated directly with `director.getLeader()` / `director.setLeader(id)`
 */

import * as reze from "reze";
import * as core from "../core/engine.js";
import * as director from "../modules/director.js";

const RENDER_FX_GLOWSHELL = 19;
const RENDER_NORMAL = 0;
const SND_MARKER = "buttons/blip1.wav";

let initialized = false;
let sprShockwave = 0;
let beaconEnabled = true;
const votes = new Int32Array(33); // voterId -> targetId
let lastMarkerTime = 0;

function precacheAssets() {
  sprShockwave = reze.server.precacheModel("sprites/shockwave.spr");
  reze.server.precacheSound(SND_MARKER);
}

function clearLeaderVisual(id) {
  const p = reze.players.byId(id);
  if (p && p.connected) {
    p.setRendering(0, { r: 255, g: 255, b: 255 }, RENDER_NORMAL, 255);
  }
}

function applyLeaderVisual(id) {
  const p = reze.players.byId(id);
  if (p && p.alive && beaconEnabled) {
    p.setRendering(RENDER_FX_GLOWSHELL, { r: 255, g: 210, b: 40 }, RENDER_NORMAL, 16);
  }
}

function countVotesFor(targetId) {
  let n = 0;
  for (let i = 1; i <= 32; i++) {
    if (votes[i] === targetId) n += 1;
  }
  return n;
}

function openVoteLeaderMenu(id) {
  const p = reze.players.byId(id);
  if (!p || !p.connected || p.bot) return;

  const humans = reze.players.alive().filter((h) => core.isHuman(h.id) && !h.bot);
  if (humans.length === 0) {
    p.chat("^4[ReZE]^1 No eligible human players to nominate as Leader.");
    return;
  }

  const needed = Math.max(1, Math.ceil(humans.length / 2));
  const items = humans.slice(0, 7).map((h) => ({
    id: String(h.id),
    label: `${h.name} \\y(${countVotesFor(h.id)}/${needed} votes)`,
    enabled: true,
  }));

  p.showMenu(
    {
      title: "\\yVote for Human Leader",
      items,
      exitOption: true,
    },
    (_i, itemId) => {
      const targetId = Number(itemId);
      const target = reze.players.byId(targetId);
      if (!target || !target.alive || !core.isHuman(targetId)) return;

      votes[id] = targetId;
      const tally = countVotesFor(targetId);
      reze.hud.chat(0, `^4[ReZE]^1 ^3${p.name}^1 voted for ^4${target.name}^1 as Leader (^3${tally}/${needed}^1).`);

      if (tally >= needed) {
        votes.fill(0);
        director.setLeader(targetId);
        reze.hud.chat(0, `^4[ReZE]^1 ^4${target.name}^1 has been elected Human Leader! Type ^3/lmenu^1 for commands.`);
      }
    }
  );
}

function placeMarker(id, type) {
  const leaderId = director.getLeader();
  const p = reze.players.byId(id);
  if (!p || !p.alive || leaderId !== id) {
    if (p) p.chat("^4[ReZE]^1 Only the active Human Leader can place markers.");
    return;
  }

  const now = reze.server.gameTime;
  if (now - lastMarkerTime < 3.0) {
    p.chat("^4[ReZE]^1 Wait a moment before placing another marker.");
    return;
  }
  lastMarkerTime = now;

  const pos = p.origin;
  let color = { r: 40, g: 220, b: 255 };
  let label = "DEFEND HERE!";
  if (type === "fallback") {
    color = { r: 255, g: 75, b: 40 };
    label = "FALL BACK!";
  } else if (type === "follow") {
    color = { r: 60, g: 255, b: 100 };
    label = "FOLLOW LEADER!";
  }

  if (sprShockwave > 0) {
    reze.fx.beamCylinder(pos, 180, sprShockwave, {
      lifeTenths: 15,
      width: 24,
      color,
      brightness: 240,
    });
  }
  reze.fx.dlight({ x: pos.x, y: pos.y, z: pos.z + 24 }, 28, color, 20, 10);
  reze.sound.sendAudio(0, SND_MARKER, 110);

  reze.hud.dhud(
    0,
    { r: color.r, g: color.g, b: color.b, x: -1.0, y: 0.22, holdTime: 2.5 },
    `[LEADER] ${p.name}: ${label}`
  );
  reze.hud.chat(0, `^4[LEADER]^1 ^3${p.name}^1: ^4${label}^1`);
}

function openLeaderMenu(id) {
  const p = reze.players.byId(id);
  if (!p || !p.connected || p.bot) return;
  if (director.getLeader() !== id) {
    p.chat("^4[ReZE]^1 You are not the current Leader. Use ^4/vl^1 to vote.");
    return;
  }

  p.showMenu(
    {
      title: "\\yReZE Leader Controls",
      items: [
        { id: "beacon", label: `Toggle Gold Beacon ${beaconEnabled ? "\\y[ON]" : "\\d[OFF]"}`, enabled: true },
        { id: "defend", label: "Marker: \\yDEFEND HERE", enabled: true },
        { id: "fallback", label: "Marker: \\rFALL BACK!", enabled: true },
        { id: "follow", label: "Marker: \\wFOLLOW ME", enabled: true },
        { id: "callout", label: "Callout: Defend 15s", enabled: true },
        { id: "resign", label: "\\rResign as Leader", enabled: true },
      ],
      exitOption: true,
    },
    (_i, itemId) => {
      if (itemId === "beacon") {
        beaconEnabled = !beaconEnabled;
        if (beaconEnabled) applyLeaderVisual(id);
        else clearLeaderVisual(id);
        p.chat(`^4[ReZE]^1 Leader beacon ${beaconEnabled ? "^4ENABLED" : "^3DISABLED"}^1.`);
      } else if (itemId === "defend" || itemId === "fallback" || itemId === "follow") {
        placeMarker(id, itemId);
      } else if (itemId === "callout") {
        director.startDefend("LEADER DEFEND CALLOUT", 15.0, id);
        reze.hud.chat(0, `^4[LEADER]^1 ^3${p.name}^1 called a ^415s DEFEND^1!`);
      } else if (itemId === "resign") {
        director.setLeader(0);
        reze.hud.chat(0, `^4[ReZE]^1 ^3${p.name}^1 resigned as Human Leader.`);
      }
    }
  );
}

export function initLeader() {
  if (initialized) return;
  initialized = true;

  precacheAssets();
  reze.on("map_start", precacheAssets);

  reze.on("player_disconnect", (ev) => {
    votes[ev.playerId] = 0;
  });

  core.on("round_start", () => {
    votes.fill(0);
    const cur = director.getLeader();
    if (cur > 0) applyLeaderVisual(cur);
  });

  core.on("leader_changed", (ev) => {
    if (ev.oldLeader > 0) clearLeaderVisual(ev.oldLeader);
    if (ev.newLeader > 0) applyLeaderVisual(ev.newLeader);
  });

  // 1Hz gold beacon ring around active leader
  core.on("tick_1hz", () => {
    if (!beaconEnabled || sprShockwave <= 0) return;
    const lid = director.getLeader();
    if (lid <= 0) return;
    const p = reze.players.byId(lid);
    if (!p || !p.alive || !core.isHuman(lid)) return;

    reze.fx.beamCylinder(p.origin, 65, sprShockwave, {
      lifeTenths: 8,
      width: 12,
      color: { r: 255, g: 210, b: 40 },
      brightness: 210,
    });
  });

  // Server command: `reze_setleader <id|name|0>`
  reze.registerCommand("reze_setleader", (args) => {
    const query = String(args[0] || "").trim().toLowerCase();
    if (!query || query === "0" || query === "none") {
      director.setLeader(0);
      reze.server.print("[ReZE Leader] Cleared active Human Leader.");
      return;
    }
    const byNum = Number(query);
    let target = Number.isInteger(byNum) && byNum > 0 ? reze.players.byId(byNum) : null;
    if (!target) {
      target = reze.players.all().find((pl) => pl.name.toLowerCase().includes(query)) || null;
    }
    if (!target || !target.alive || !core.isHuman(target.id)) {
      reze.server.print(`[ReZE Leader] Target '${query}' must be an alive Human.`);
      return;
    }
    director.setLeader(target.id);
    reze.server.print(`[ReZE Leader] Assigned ${target.name} (#${target.id}) as Human Leader.`);
  });

  reze.on("client_command", (ev) => {
    const cmd = String(ev.command || "").toLowerCase();
    const id = ev.player.id;

    if (cmd === "say" || cmd === "say_team") {
      const raw = String(ev.args || "").trim().replace(/^"|"$/g, "").trim();
      if (!raw.startsWith("/") && !raw.startsWith("!")) return;

      const parts = raw.slice(1).trim().split(/\s+/);
      const sub = (parts[0] || "").toLowerCase();
      const arg = (parts[1] || "").toLowerCase();

      if (sub === "vl" || sub === "voteleader") {
        ev.cancel();
        openVoteLeaderMenu(id);
      } else if (sub === "leader") {
        ev.cancel();
        const lid = director.getLeader();
        if (lid === id) {
          openLeaderMenu(id);
        } else if (lid > 0) {
          const lp = reze.players.byId(lid);
          ev.player.chat(`^4[ReZE]^1 Current Human Leader: ^4${lp ? lp.name : "None"}^1. Type ^3/vl^1 to vote.`);
        } else {
          openVoteLeaderMenu(id);
        }
      } else if (sub === "lmenu") {
        ev.cancel();
        openLeaderMenu(id);
      } else if (sub === "mark") {
        ev.cancel();
        const kind = arg === "fallback" || arg === "back" ? "fallback" : arg === "follow" ? "follow" : "defend";
        placeMarker(id, kind);
      }
    }
  });
}
