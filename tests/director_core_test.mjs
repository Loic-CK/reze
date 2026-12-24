import assert from "node:assert/strict";
import { eventBus, moduleLoader } from "./reze_vm_fixture.mjs";

const engine = eventBus(), native = eventBus(), config = eventBus();
const server = { gameTime: 100, maxPlayers: 3 };
const state = new Map();
const zero = { x: 0, y: 0, z: 0 };
const chat = [], broadcasts = [], events = [], wins = [], respawns = [], penalties = [];
const teams = new Map();
const human = {
  id: 1, name: "Ann", connected: true, alive: true, team: 2, origin: zero, viewAngles: zero,
  chat: key => chat.push(key), unstuck: () => true,
};
const zombie = { ...human, id: 2, name: "Z", team: 1, kill() { this.alive = false; } };
const entrant = { ...human, id: 3, alive: false };
const players = {
  all: () => [human, zombie, entrant], alive: () => players.all().filter(p => p.alive),
  byId: id => players.all().find(p => p.id === id),
};
const wall = { id: 40, valid: true, targetname: "WALL" };
const entities = new Map([[wall.id, wall]]);
let nextId = 50, mode, veto, phase = "active";
const settings = {
  "director.afk.seconds": 3, "director.afk.warn_seconds": 1,
  "director.bosses": [{ targetname: "wall", name: "Gate", base_hp: 500, hp_per_human: 100 }],
  "director.triggers.rules": [
    { targetname: "boat", stage: 3, stage_name: "Boat", is_escape: true, reward: 20, defend: 4 },
    { targetname: "lift", stage: 2, label: "Lift", reward: 10, once_per_round: true },
  ],
};
const mocks = {
  reze: {
    server, players, state, on: native.on, WinStatus: { CTs: "ct" }, CsTeam: { CT: 2, Terrorist: 1 },
    semiclip: { setMode(value) { mode = value; }, setPlayerTeam: (id, team) => teams.set(id, team) },
    bsp: { getMapData: () => ({ valid: true, objectives: [{ targetname: "DOOR", defendSeconds: 7 }] }) },
    entities: {
      byId: id => entities.get(id), findByClass: cls => cls === "func_breakable" ? [wall] : [],
      createTriggerBox(mins, maxs, label) {
        const id = nextId++;
        const box = { id, mins, maxs, label, valid: true, remove() { entities.delete(id); } };
        entities.set(id, box);
        return box;
      },
    },
  },
  "core/config.js": {
    get: (key, fallback) => settings[key] ?? fallback, onReload: fn => config.on("reload", fn),
  },
  "core/engine.js": {
    on: engine.on, State: { ACTIVE: "active" }, getState: () => phase,
    Team: { HUMAN: 2, ZOMBIE: 1 }, getTeam: id => players.byId(id)?.team,
    isHuman: id => players.byId(id)?.team === 2, isZombie: id => players.byId(id)?.team === 1,
    getCounts: () => ({ aliveHumans: players.alive().filter(p => p.team === 2).length }),
    emit(name, event) {
      events.push({ name, event });
      if (name === veto) event.cancel();
    },
    WinReason: { HUMANS_ESCAPED: "escaped" },
    endRound(...args) { wins.push(args); return true; },
    respawn: (...args) => respawns.push(args),
    InfectReason: { AFK: "idle" }, infect: (...args) => penalties.push(args),
    setSpectator: (...args) => penalties.push(args),
  },
  "core/i18n.js": { t: (_, key) => key, broadcastChat: key => broadcasts.push(key) },
  "modules/mapprofile.js": {
    ensureProfile: () => ({}), profileCurrentMap() {}, toBossRules: () => [],
    toTriggerRules: () => [{ targetname: "auto", source: "bsp", stage: 9 }],
    toEscapeZones: () => [{ mins: [1, 2, 3], maxs: [4, 5, 6] }],
  },
};
const loadDirector = () => moduleLoader(mocks)("modules/director.js");
let d = await loadDirector();
const emitted = name => events.filter(e => e.name === name).map(e => e.event);
function advance(seconds) {
  server.gameTime += seconds;
  engine.emit("tick_10hz", { gameTime: server.gameTime });
}
function cleanup() {
  d.cleanupDirector();
  for (const bus of [engine, native, config]) bus.assertEmpty();
}

d.initDirector();
d.initDirector();
assert.equal(teams.get(1), 1);
assert.equal(teams.get(2), 2);
for (const [input, expected] of [["none", "off"], ["HUMANS", "humans"], ["all", "all"]]) {
  d.setSemiclipMode(input);
  assert.equal(mode, expected);
  assert.equal(d.getSemiclipMode(), expected);
}
native.emit("map_start");
const [firstZone] = state.get("director.escapeZoneIds");
assert.equal(entities.get(firstZone).mins.z, 3);
assert.equal(d.getStageFlow().total, 3);
assert.deepEqual(Array.from(d.getStageFlow().stages, s => s.label), ["Lift", "Boat"]);
d.setStage(-2);
assert.equal(d.getStage(), 1);
engine.emit("round_start");
d.startDefend("ignored", 0);
assert.equal(d.getDefendState().active, false);
d.announceTrigger(1, "  Hold\n  gate ", 5);
assert.equal(d.getDefendState().label, "Hold gate");
advance(4);
assert.equal(d.getDefendState().remaining, 1);
advance(1);
assert.equal(emitted("defend_end").length, 1);
d.announceTrigger(0, "");
assert.equal(broadcasts.at(-1), "director.trigger_anon");
native.emit("entity_touch", { entity: { valid: true, id: 9, classname: "trigger_once", targetname: "door" }, other: 1 });
assert.equal(d.getDefendState().total, 7);
engine.emit("round_start");
assert.equal(emitted("defend_end").length, 1);
assert.equal(d.getDefendState().active, false);
const button = { valid: true, id: 10, classname: "func_button", targetname: "LIFT" };
native.emit("entity_use", { entity: button, activator: 1 });
assert.equal(d.getStage(), 2);
assert.equal(emitted("trigger_activated").at(-1).reward, 10);
const count = emitted("trigger_activated").length;
advance(10);
native.emit("entity_use", { entity: button, activator: 1 });
assert.equal(emitted("trigger_activated").length, count);
for (let i = 0; i < 2; i++) native.emit("game_text", { message: "Stage 3 - defend for 12s" });
assert.equal(d.getDefendState().total, 12);
assert.equal(emitted("trigger_activated").length, count + 1);
native.emit("game_text", { message: "Depart", targetname: "boat", activator: 1 });
assert.equal(d.getStageName(), "Boat");
assert.equal(emitted("stage_changed").at(-1).oldStage, 2);
assert.equal(emitted("trigger_activated").at(-1).reward, 0);
assert.equal(d.getDefendState().total, 4);
assert.deepEqual(wins, [["ct", "escaped"]]);
assert.equal(zombie.alive, false);
assert.equal(d.triggerEscapeWin(1), false);
zombie.alive = true;
engine.emit("round_start");

native.emit("entity_breakable_damage", { entity: wall, damage: 5, attacker: human });
assert.equal(wall.health, 600);
wall.health = 123;
native.emit("entity_breakable_damage", { entity: wall, damage: 477, attacker: human });
assert.equal(d.getBossState().hp, 123);
native.emit("entity_breakable_killed", { entity: wall, attacker: human });
assert.equal(emitted("boss_killed").at(-1).killerId, 1);
assert.equal(d.getBossState().active, false);
assert.equal(d.registerBoss(2, "Brute", 200, 30), true);
assert.equal(d.getBossState().hp, 230);
engine.emit("player_killed_post", { victim: 2, attacker: 1 });
assert.equal(d.getBossState().active, false);
d.registerBoss(2, "Brute", 200);
native.emit("player_disconnect", { playerId: 2 });
assert.equal(d.getBossState().active, false);
assert.equal(d.setBoss("Gate", 40, 123, 600), true);
assert.equal(d.getBossState().maxHp, 600);
d.clearBoss(40);
assert.equal(d.getBossState().active, false);

assert.equal(d.setLeader(2), false);
for (const [name, reason] of [["infect_post", "infected"], ["player_killed_post", "killed"], ["player_disconnect", "disconnect"]]) {
  assert.ok(d.setLeader(1));
  if (name === "player_disconnect") native.emit(name, { playerId: 1 });
  else engine.emit(name, { victimId: 1 });
  assert.equal(d.getLeader(), 0);
  assert.equal(emitted("leader_lost").at(-1).reason, reason);
}
d.setLeader(1);
human.alive = false;
assert.equal(d.getLeader(), 0);
assert.equal(d.tryUnstuck(1), false);
human.alive = true;
engine.emit("humanize_post", { id: 1 });
engine.emit("player_spawn_post", { playerId: 1 });
d.setLeader(1);
human.alive = false;
engine.emit("round_start");
assert.equal(state.get("director.leader"), 0);
human.alive = true;
assert.ok(d.tryUnstuck(1));
assert.equal(d.tryUnstuck(1), false);
assert.equal(chat.at(-1), "director.unstuck_cooldown");
assert.ok(d.unstuckPlayer(1));
advance(6);
human.unstuck = () => false;
for (const command of ["say_team", "reze_unstuck"]) {
  const event = native.emit("client_command", { command, player: human, args: '"/stuck"', cancel() { this.cancelled = true; } });
  assert.ok(event.cancelled);
  assert.equal(chat.at(-1), "director.unstuck_failed");
}

engine.emit("state_changed", { newState: "active" });
native.emit("player_putinserver", entrant);
advance(11);
assert.deepEqual(respawns, []);
native.emit("player_putinserver", entrant);
advance(1);
assert.deepEqual(respawns, []);
advance(1);
assert.deepEqual(respawns, [[3, true]]);
assert.equal(chat.at(-1), "director.late_join_zombie");
native.emit("player_putinserver", entrant);
entrant.alive = true;
advance(2);
entrant.alive = false;
entrant.team = 0;
native.emit("player_putinserver", entrant);
advance(16);
entrant.team = 2;
advance(1);
assert.equal(respawns.length, 1);

function idle(seconds) {
  for (let i = 0; i < seconds; i++) {
    advance(1);
    engine.emit("tick_1hz");
  }
}
idle(2);
assert.equal(d.getAfkTime(1), 1);
human.viewAngles = { ...zero, y: 2 };
idle(1);
assert.equal(d.getAfkTime(1), 0);
idle(2);
assert.equal(chat.at(-1), "director.afk_warning");
idle(1);
assert.deepEqual(penalties, [[1, 0, "idle", false]]);
settings["director.afk.action"] = "spec";
settings["director.unstuck.enabled"] = false;
settings["director.escape_zones"] = [{ mins: zero, maxs: human.viewAngles, label: "Pier" }];
config.emit("reload");
assert.ok(!entities.has(firstZone));
assert.equal(d.tryUnstuck(1), false);
assert.equal(chat.at(-1), "director.unstuck_disabled");
d.setLeader(1);
idle(4);
assert.deepEqual(penalties.at(-1), [1, true]);
assert.equal(emitted("leader_lost").at(-1).reason, "afk");

const id = d.createEscapeZone(zero, { x: 5, y: 6, z: 7 });
const touch = other => native.emit("entity_touch", { entity: entities.get(id), other });
touch(2);
phase = "waiting";
assert.equal(d.triggerEscapeWin(1), false);
phase = "active";
for (veto of ["escape_pre", "escape_triggered"]) touch(1);
assert.equal(wins.length, 1);
veto = null;
d.setLeader(1);
state.set("director.escapeZoneIds", [...state.get("director.escapeZoneIds"), -1, "bad"]);
d.snapshotDirector();
const saved = new Map(state);
assert.equal(saved.get("director.escapeZoneIds").length, 2);
d.setStage(1);
d.setLeader(0);
for (const [key, value] of saved) state.set(key, value);
d.restoreDirector();
assert.equal(d.getStage(), 3);
assert.equal(d.getLeader(), 1);
d.startDefend("Gate", 8);
d.registerBoss(2, "Brute", 100);
cleanup();
assert.equal(d.getBossState().active, false);
assert.equal(d.getDefendState().active, false);
d = await loadDirector();
d.initDirector();
assert.equal(d.getLeader(), 1);
assert.equal(d.getStageName(), "Boat");
touch(1);
assert.equal(wins.length, 2);
cleanup();
console.log("PASS: director_core");
