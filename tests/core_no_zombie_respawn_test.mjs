import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { register } from "node:module";
import { fileURLToPath } from "node:url";
import { createMockPlayer, createRezeMock, CsTeam } from "../scripts/modder/mock_reze.mjs";

register("../scripts/modder/loader.mjs", import.meta.url);

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");

function extendPlayer(p) {
  p.viewAngles = { x: 0, y: 0, z: 0 };
  p.origin = { x: 0, y: 0, z: 0 };
  p.velocity = { x: 0, y: 0, z: 0 };
  p.frags = 0;
  p.account = 0;
  p.nextAttack = 0;
  p.nightVision = false;
  p.removeAllItems = () => {
    p.givenItems.length = 0;
  };
  p.hasItem = (name) => p.givenItems.includes(name);
  p.setNightVision = (has, active) => {
    p.nightVision = Boolean(has || active);
  };
  p.setFixangle = () => {};
  p.resetMaxSpeed = () => {
    p.maxSpeed = 250;
  };
  p.kill = () => {
    p.alive = false;
    p.health = 0;
  };
  p.respawn = () => {
    p.alive = true;
    p.health = p.maxHealth || 100;
    return true;
  };
  return p;
}

function createCoreTestMock() {
  const mock = createRezeMock({ mapName: "ze_no_respawn_test", gameTime: 100.0 });
  const endRoundCalls = [];

  for (const fn of ["core.json", "weapons.json", "classes.json", "items.json", "rpg.json", "bots.json"]) {
    const raw = fs.readFileSync(path.join(REPO_ROOT, "configs/reze", fn), "utf8");
    mock.addVirtualFile(`addons/reze/configs/${fn}`, raw);
  }
  const zePrefix = fs.readFileSync(path.join(REPO_ROOT, "configs/reze/maps/prefixes/ze_.json"), "utf8");
  mock.addVirtualFile("addons/reze/configs/maps/prefixes/ze_.json", zePrefix);

  mock.server.log = (msg) => mock._prints.push(String(msg ?? ""));
  mock.server.setCvarFloat = (k, v) => mock._cvars.set(k, String(v));
  mock.server.setCvarString = (k, v) => mock._cvars.set(k, String(v));
  mock.server.endRound = (status, scenEv, delay, banner) => {
    endRoundCalls.push({ status, scenEv, delay, banner });
    mock.emit("round_end", { status: Number(status ?? 0), scenarioEvent: scenEv });
  };
  mock.hud = {
    chat() {},
    centerText() {},
    hud() {},
    dhud() {},
    deathMessage() {},
  };
  mock.sound = {
    play() {},
    emit() {},
    sendAudio() {},
  };
  mock.bsp = {
    getMapData() {
      return { valid: true, mapName: mock.server.mapName, entities: [], bosses: [], triggers: [], escapeZones: [] };
    },
  };
  mock.perf = {
    begin() {
      return 0;
    },
    end() {},
    snapshot() {
      return {};
    },
    reset() {},
  };

  const p1 = extendPlayer(createMockPlayer({ id: 1, name: "Human1", team: CsTeam.CT, alive: true }));
  const p2 = extendPlayer(createMockPlayer({ id: 2, name: "Human2", team: CsTeam.CT, alive: true }));
  const p3 = extendPlayer(createMockPlayer({ id: 3, name: "Zombie1", team: CsTeam.CT, alive: true }));
  const p4 = extendPlayer(createMockPlayer({ id: 4, name: "Zombie2", team: CsTeam.CT, alive: true }));
  mock._players.push(p1, p2, p3, p4);

  return { mock, endRoundCalls, players: [p1, p2, p3, p4] };
}

function makeCanRespawnEvent(player) {
  return {
    player,
    canRespawn: false,
    cancelled: false,
    cancel() {
      this.cancelled = true;
    },
  };
}

function startActiveRound(mock, core, players) {
  // Ensure clean warmup -> round_start -> countdown -> active transition
  mock.emit("round_start_pre", { completeReset: true });
  for (const p of players) {
    p.team = CsTeam.CT;
    p.alive = true;
    p.health = 100;
    p.maxHealth = 100;
    mock.emit("player_spawn", p);
  }
  mock.emit("round_start", { completeReset: true });

  // Advance past warmup if needed
  if (core.getState() === core.State.WARMUP) {
    mock._gameTime += 20;
    mock.emit("tick_1hz", mock._gameTime);
    mock.emit("round_start_pre", { completeReset: false });
    for (const p of players) {
      p.team = CsTeam.CT;
      p.alive = true;
      mock.emit("player_spawn", p);
    }
    mock.emit("round_start", { completeReset: false });
  }

  assert.equal(core.getState(), core.State.COUNTDOWN, "expected COUNTDOWN after warmup");
  mock._gameTime += 30;
  mock.emit("tick_1hz", mock._gameTime);
  assert.equal(core.getState(), core.State.ACTIVE, "expected ACTIVE after countdown");
}

function setupActiveTeams(mock, core, allPlayers, zombiePlayers) {
  startActiveRound(mock, core, allPlayers);
  const zombieIds = new Set(zombiePlayers.map((p) => p.id));
  for (const p of zombiePlayers) {
    if (!core.isZombie(p.id)) {
      core.infect(p.id, 0, core.InfectReason.FIRST_ZOMBIE, true, true);
    }
  }
  for (const p of allPlayers) {
    if (!zombieIds.has(p.id) && core.isZombie(p.id)) {
      core.humanize(p.id, core.HumanReason.API, true);
    }
  }
}

// 1. Assert config files and schemas have no zombie_respawn key
{
  const coreCfg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "configs/reze/core.json"), "utf8"));
  const zeCfg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "configs/reze/maps/prefixes/ze_.json"), "utf8"));
  const coreSchema = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "configs/schemas/core.schema.json"), "utf8"));
  const mapSchema = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "configs/schemas/map.schema.json"), "utf8"));

  assert.equal("zombie_respawn" in coreCfg.core, false, "core.json must not contain core.zombie_respawn");
  assert.equal("zombie_respawn" in zeCfg.core, false, "ze_.json must not contain core.zombie_respawn");
  assert.equal("zombie_respawn" in coreSchema.properties.core.properties, false, "core.schema.json must not contain zombie_respawn");
  assert.equal("zombie_respawn" in mapSchema.properties.core.properties, false, "map.schema.json must not contain zombie_respawn");
}

const { mock, endRoundCalls, players } = createCoreTestMock();
globalThis.__REZE_MOCK__ = mock;

const core = await import("../native/scripts/core/engine.js");
const sdk = await import("../native/scripts/sdk/index.js");
const { initRounds } = await import("../native/scripts/addons/rounds.js");

core.initCore();
initRounds();

// 2. Assert API surface & registered modes omit zombie respawn controls
assert.equal(core.isModeRespawnAllowed, undefined, "core.isModeRespawnAllowed must be removed");
assert.equal(sdk.core.isModeRespawnAllowed, undefined, "sdk.core.isModeRespawnAllowed must be removed");
for (const mode of core.getModes()) {
  assert.equal("allowRespawn" in mode, false, `mode ${mode.key} must not carry allowRespawn`);
}

// 3. During ACTIVE: killing one of two zombies does NOT schedule respawn or end round;
//    killing the last zombie immediately ends the round; killing a human does NOT infect/respawn.
{
  const [h1, h2, z1, z2] = players;
  const roundEndEvents = [];
  core.on("round_end", (ev) => roundEndEvents.push(ev));

  setupActiveTeams(mock, core, players, [z1, z2]);
  endRoundCalls.length = 0;
  roundEndEvents.length = 0;

  // Kill first zombie (z1) while z2 is still alive
  z1.alive = false;
  z1.health = 0;
  mock.emit("player_killed", { victim: z1, attacker: h1, inflictor: null, headshot: false });

  assert.equal(core.isPendingRespawn(z1.id), false, "dead zombie must not have pending respawn");
  assert.equal(roundEndEvents.length, 0, "killing one of two zombies must not end round");

  const canRespawnDeadZm = makeCanRespawnEvent(z1);
  mock.emit("player_can_respawn", canRespawnDeadZm);
  assert.equal(canRespawnDeadZm.canRespawn, false, "player_can_respawn must stay false for dead zombie");

  // Advance time & tick_10hz multiple times — z1 must never respawn
  for (let i = 0; i < 50; i++) {
    mock._gameTime += 0.1;
    mock.emit("tick_10hz", mock._gameTime);
  }
  assert.equal(z1.alive, false, "dead zombie must remain dead after ticks");

  // Kill one human (h2) while h1 remains alive -> must NOT become zombie or schedule respawn
  h2.alive = false;
  h2.health = 0;
  mock.emit("player_killed", { victim: h2, attacker: z2, inflictor: null, headshot: false });
  assert.equal(core.isZombie(h2.id), false, "dead human must not be converted to zombie");
  assert.equal(core.isPendingRespawn(h2.id), false, "dead human must not be queued for respawn");

  // Kill last alive zombie (z2) -> must immediately end round with HUMANS_ELIMINATED_ZM
  z2.alive = false;
  z2.health = 0;
  mock.emit("player_killed", { victim: z2, attacker: h1, inflictor: null, headshot: false });
  assert.equal(roundEndEvents.length, 1, "killing last alive zombie must end round");
  assert.equal(roundEndEvents[0].reason, core.WinReason.HUMANS_ELIMINATED_ZM);
}

// 4. Humanizing, spectating, or disconnecting the last alive zombie during ACTIVE ends the round
{
  const [h1, h2, z1, z2] = players;
  const roundEndEvents = [];
  const unsub = core.on("round_end", (ev) => roundEndEvents.push(ev));

  // 4a. humanize() on last alive zombie
  setupActiveTeams(mock, core, players, [z1]);
  roundEndEvents.length = 0;
  assert.equal(core.humanize(z1.id, core.HumanReason.API, true), true);
  assert.equal(roundEndEvents.length, 1, "humanizing last zombie must end round");
  assert.equal(roundEndEvents[0].reason, core.WinReason.HUMANS_ELIMINATED_ZM);

  // 4b. setSpectator() on last alive zombie
  setupActiveTeams(mock, core, players, [z1]);
  roundEndEvents.length = 0;
  assert.equal(core.setSpectator(z1.id, true), true);
  assert.equal(roundEndEvents.length, 1, "moving last zombie to spectator must end round");
  assert.equal(roundEndEvents[0].reason, core.WinReason.HUMANS_ELIMINATED_ZM);

  // 4c. player_disconnect on last alive zombie
  setupActiveTeams(mock, core, players, [z2]);
  roundEndEvents.length = 0;
  z2.connected = false;
  z2.alive = false;
  mock.emit("player_disconnect", { playerId: z2.id });
  assert.equal(roundEndEvents.length, 1, "disconnecting last zombie must end round");
  assert.equal(roundEndEvents[0].reason, core.WinReason.HUMANS_ELIMINATED_ZM);

  z2.connected = true;
  unsub();
}

// 5. Explicit core.respawn() still works during ACTIVE and WARMUP human respawn still works
{
  const [h1, h2, z1] = players;
  setupActiveTeams(mock, core, players, [z1]);

  h2.alive = false;
  h2.health = 0;
  const evBefore = makeCanRespawnEvent(h2);
  mock.emit("player_can_respawn", evBefore);
  assert.equal(evBefore.canRespawn, false);

  assert.equal(core.respawn(h2.id, true), true, "explicit core.respawn must still work");
  const evAfter = makeCanRespawnEvent(h2);
  mock.emit("player_can_respawn", evAfter);
  assert.equal(evAfter.canRespawn, true, "explicit core.respawn sets pendingRespawnTeam for player_can_respawn");
  assert.equal(h2.alive, true, "explicit core.respawn must respawn player");

  // Warmup human respawn check: reset to WARMUP via map_start + round_start
  mock.emit("map_start");
  mock.emit("round_start_pre", { completeReset: true });
  for (const p of players) {
    p.team = CsTeam.CT;
    p.alive = true;
    mock.emit("player_spawn", p);
  }
  mock.emit("round_start", { completeReset: true });
  assert.equal(core.getState(), core.State.WARMUP);

  h1.alive = false;
  h1.health = 0;
  mock.emit("player_killed", { victim: h1, attacker: h2, inflictor: null, headshot: false });
  assert.equal(core.isPendingRespawn(h1.id), true, "WARMUP death must still schedule human respawn");

  mock._gameTime += 2.1;
  mock.emit("tick_10hz", mock._gameTime);
  assert.equal(h1.alive, true, "WARMUP human must respawn after 2s");
}

console.log("PASS: Zombie respawn completely removed across config, core, and round lifecycle");
