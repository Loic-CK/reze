import assert from "node:assert/strict";
import { eventBus, moduleLoader } from "./reze_vm_fixture.mjs";

const native = eventBus(), core = eventBus();
const forwards = [], syncs = [], modes = [], commands = [], cleared = [];
const timers = new Map();
let nextTimer = 1, attached = true, result = 0, phase = "waiting";
const players = [
  { id: 1, name: "One", authId: "STEAM_0:1:123" },
  { id: 2, name: "Two", bot: true, authId: "BOT" },
  { id: 3, name: "Relay", hltv: true },
  { id: 4, name: "Four", authId: "VALVE_ID_PENDING" },
].map(p => ({ ...p, connected: true, clientCommand: cmd => commands.push([p.id, cmd]) }));
let living = [players[0], players[1]];
const load = moduleLoader({
  reze: {
    on: native.on, server: { gameTime: 42 },
    players: { all: () => players, alive: () => living },
    ezCompat: {
      isAttached: () => attached,
      fireForward(...args) {
        forwards.push(args);
        return result;
      },
      syncXVars: vars => syncs.push({ ...vars }),
      setGamemodeState: (...args) => modes.push(args),
      getGamemodes: () => ({ nextId: 7 }),
    },
    setInterval(fn, ms) {
      const id = nextTimer++;
      timers.set(id, { fn, ms });
      return id;
    },
    clearTimer(id) {
      cleared.push(id);
      timers.delete(id);
    },
  },
  "core/engine.js": {
    on: core.on,
    State: { ACTIVE: "active", COUNTDOWN: "countdown" },
    WinReason: {
      HUMANS_ESCAPED: "escape", HUMANS_SURVIVED: "survive", HUMANS_ELIMINATED_ZM: "eliminate",
      ZOMBIES_INFECTED_ALL: "infect", DRAW: "draw",
    },
    getState: () => phase, getRoundNumber: () => 3, getRoundElapsed: () => 12.8,
    isFirstZombieFrozen: id => id === 2,
    isHuman: id => id === 1 || id === 4, isZombie: id => id === 2,
  },
  "addons/ez_compat/gamemodes.js": {
    resolveEzGamemodeIdForRezeMode: mode => mode === "swarm" ? 7 : -1,
    startEzGamemode: assert.fail,
  },
  "core/config.js": {}, "core/i18n.js": {},
  "modules/admin.js": {}, "modules/classes.js": {}, "modules/director.js": {},
  "modules/economy.js": {}, "modules/hud.js": {}, "modules/shop.js": {},
  "addons/grenades.js": {}, "addons/weapons.js": {}, "addons/items.js": { isMadnessActive: assert.fail },
});
const { registerEzEventForwarders, clearAmbienceTimer } = await load("addons/ez_compat/events.js");
const { ezState: state, ZE_STOP, ZE_BREAK } = await load("addons/ez_compat/state.js");
const { handleEzAction } = await load("addons/ez_compat/actions.js");
const dispose = registerEzEventForwarders();
const { emit } = core;

function expectForwards(...expected) {
  assert.deepEqual(forwards.splice(0), expected);
}

function testPlayers() {
  for (const p of players) native.emit("player_putinserver", p);
  expectForwards(
    ["ze_user_authorized", 1, "STEAM_0:1:123", 0, 0, 0],
    ["ze_user_authorized", 2, "BOT", 1, 0, 0],
    ["ze_user_authorized", 3, "", 2, 1, 0],
    ["ze_user_authorized", 4, "VALVE_ID_PENDING", 0, 1, 0],
  );
  assert.equal(state.playerJoinTime[1], 42);
  players[0].name = "Renamed";
  state.playerLastName[2] = "";
  emit("tick_1hz");
  emit("tick_1hz");
  expectForwards(["ze_user_namechanged", 1, "Renamed", "One"]);
  assert.equal(state.playerLastName[2], "Two");
  native.emit("player_disconnect", { playerId: 3 });
  expectForwards(["ze_user_disconnected", 3]);
  assert.equal(state.playerLastName[3], "");
  assert.equal(state.playerJoinTime[3], 0);
}

function testRounds() {
  state.playerIsNemesis[2] = state.playerIsSurvivor[1] = 1;
  emit("round_start_pre");
  assert.equal(state.playerIsNemesis[2], 0);
  assert.equal(state.playerIsSurvivor[1], 0);
  assert.deepEqual(modes.at(-1), [-1, 7]);
  assert.deepEqual(syncs.at(-1), {
    roundNum: 3, roundTime: 12, gameStarted: 0, gameChosen: 0, respawnAsZombie: 0, freezeZombie: 1,
  });
  phase = "countdown";
  emit("round_start");
  assert.equal(syncs.at(-1).gameStarted, 1);
  assert.equal(syncs.at(-1).gameChosen, 0);
  phase = "active";
  emit("state_changed");
  assert.equal(syncs.at(-1).gameChosen, 1);
  emit("mode_start", { mode: "unknown" });
  emit("mode_start", { mode: "swarm" });
  assert.deepEqual(modes.at(-1), [7, -1]);
  emit("zombie_appear", { zombies: [2] });
  emit("zombie_release");
  expectForwards(
    ["ze_game_started_pre"], ["ze_game_started"], ["ze_gamemode_chosen", 7, 0],
    ["ze_zombie_appear", [2]], ["ze_zombie_release"],
  );
  for (const [reason, team] of [["escape", 2], ["survive", 2], ["eliminate", 2], ["infect", 1], ["draw", 0]]) {
    emit("round_end", { reason });
    expectForwards(["ze_roundend", team]);
  }
}

function testSurvivors() {
  emit("player_spawn_post", { id: 1 });
  emit("player_killed_post", { victim: 4, attacker: 2, headshot: true });
  emit("player_killed_post", { victim: 4, gibMode: 2 });
  expectForwards(
    ["ze_user_spawn_post", 1], ["ze_user_killed_post", 4, 2, 1],
    ["ze_user_last_human", 1], ["ze_user_last_zombie", 2], ["ze_user_killed_post", 4, 0, 2],
  );
  living = [players[0], players[3]];
  state.playerIsNemesis[4] = 1;
  emit("humanize_post", { id: 4 });
  assert.equal(syncs.at(-1).freezeZombie, 0);
  assert.equal(state.playerIsNemesis[4], 0);
  living = [players[0], players[1]];
  state.playerIsSurvivor[2] = 1;
  emit("infect_post", { victim: 2 });
  assert.equal(state.playerIsSurvivor[2], 0);
  expectForwards(
    ["ze_user_humanized", 4], ["ze_user_infected", 2, 0], ["ze_user_infected_ex", 2, 0, 0],
    ["ze_user_last_human", 1], ["ze_user_last_zombie", 2],
  );
}

function testVetoes() {
  const cases = [
    ["infect_pre", { victim: 1, attacker: 2 }, ["ze_user_infected_pre", 1, 2, 0]],
    ["humanize_pre", { id: 2 }, ["ze_user_humanized_pre", 2]],
    ["frost_freeze_pre", { id: 1 }, ["ze_frost_freeze_start", 1]],
    ["frost_freeze_end_pre", { id: 1 }, ["ze_frost_freeze_end", 1]],
    ["fire_burn_pre", { id: 2 }, ["ze_fire_burn_start", 2]],
    ["fire_burn_end_pre", { id: 2 }, ["ze_fire_burn_end", 2]],
    ["mode_select_pre", { mode: "swarm" }, ["ze_gamemode_chosen_pre", 7, 0, 0]],
  ];
  for (const [name, event, forward] of cases) {
    for (result of [ZE_STOP, ZE_BREAK, 0]) {
      let cancelled = 0;
      emit(name, { ...event, cancel: () => cancelled++ });
      expectForwards(forward);
      assert.equal(cancelled, result ? 1 : 0, name);
    }
  }
  state.suppressInfectForward = state.suppressHumanizeForward = true;
  emit("infect_pre", { victim: 1 });
  emit("humanize_pre", { id: 1 });
  state.suppressInfectForward = state.suppressHumanizeForward = false;
  emit("mode_select_pre", { mode: "unknown" });
  expectForwards();
}

function testPhysics() {
  const origin = { x: 1, y: 2, z: 3 };
  emit("grenade_exploded", { entId: 33, nadeType: 2, origin });
  expectForwards(["ze_grenade_exploded", 33, 2, origin]);
  for (const [code, z, overridden] of [[ZE_STOP, 9, false], [0, 3.005, false], [0, 9, true]]) {
    result = { result: code, velocity: { ...origin, z } };
    let cancelled = false;
    const event = emit("knockback_pre", {
      victimId: 1, attackerId: 2, velocity: origin, cancel: () => { cancelled = true; },
    });
    expectForwards(["ze_take_knockback", 1, 2, origin]);
    assert.equal(cancelled, code === ZE_STOP);
    assert.equal(Boolean(event.velocityOverridden), overridden);
    assert.equal(event.velocity, overridden ? result.velocity : origin);
  }
  result = 0;
}

function testAmbience() {
  clearAmbienceTimer();
  assert.deepEqual(cleared, []);
  state.playerAmbianceSounds[4] = 0;
  const fire = () => { for (const timer of timers.values()) timer.fn(); };
  for (const stop of [clearAmbienceTimer, () => native.emit("map_end"), () => emit("round_start_pre")]) {
    commands.length = 0;
    assert.equal(handleEzAction("int", "ambience_play", 0, 1, 2, 0, "wind.wav"), 1);
    const id = state.ambienceTimerId;
    assert.equal(timers.get(id).ms, 2000);
    assert.deepEqual(commands, [[1, 'spk "wind.wav"']]);
    fire();
    assert.deepEqual(commands, [[1, 'spk "wind.wav"'], [1, 'spk "wind.wav"']]);
    stop();
    assert.equal(state.ambienceTimerId, 0);
    assert.equal(cleared.at(-1), id);
    fire();
    assert.equal(commands.length, 2);
    clearAmbienceTimer();
  }
  assert.equal(cleared.length, 3);
  assert.equal(timers.size, 0);
  expectForwards(["ze_game_started_pre"]);
}

testPlayers();
testRounds();
testSurvivors();
testVetoes();
testPhysics();
testAmbience();
attached = false;
const count = syncs.length;
emit("tick_1hz");
emit("state_changed");
native.emit("player_disconnect", { playerId: 1 });
assert.equal(state.playerLastName[1], "");
assert.equal(syncs.length, count);
expectForwards();
dispose();
dispose();
native.assertEmpty();
core.assertEmpty();
console.log("PASS: ez_compat_events");
