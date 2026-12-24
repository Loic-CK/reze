import assert from "node:assert/strict";
import { eventBus, moduleLoader } from "./reze_vm_fixture.mjs";

const native = eventBus(), core = eventBus(), config = eventBus();
const commands = new Map(), entities = new Map(), timers = new Map();
const output = [], messages = [], chats = [], casts = [], defends = [], rewards = [], events = [];
const print = line => output.push(line);
const origin = { x: 0, y: 0, z: 36 };
const admin = { id: 1, connected: true, alive: true, origin, name: "Ann", consolePrint: print, chat: msg => chats.push(msg) };
const guest = { ...admin, id: 2, name: "Jay", origin: { ...origin, x: 900 } };
const prox = { id: "pit", origin, trigger_delay_sec: 2 };
const gate = { id: "gate", trigger: "bsp_trigger", bsp_targetname: "lift", hold_map_trigger: true };
const final = { id: "last", trigger: "final_hold", bsp_targetname: "dock" };
let saved = [prox, gate, final], editing = false, enabled = true, phase = "active";
let editor, summary, counter = 40, floorHit = true, busy = false;
function createEntity(data) {
  const id = counter++;
  const entity = { id, valid: true, ...data, remove: () => entities.delete(id) };
  entities.set(id, entity);
  return entity;
}
function fire(delay) {
  const entry = [...timers].find(([, timer]) => timer.delay === delay);
  assert.ok(entry, "missing timer " + delay);
  timers.delete(entry[0]);
  entry[1].fn();
}
const beams = [], holds = [];
const load = moduleLoader({
  reze: {
    on: native.on,
    registerCommand(key, fn) { assert.ok(!commands.has(key)); commands.set(key, fn); },
    server: { maxPlayers: 32, gameTime: 50, print, error: assert.fail,
      precacheModel: () => 1, precacheSound() {}, fileExists: () => true },
    players: { alive: () => [guest, admin], byId: id => [guest, admin].find(p => p.id === id) },
    entities: {
      byId: id => entities.get(id), createBoss: createEntity, destroyBoss: id => entities.delete(id),
      createTriggerBox: (mins, maxs, label) => createEntity({ mins, maxs, label }),
      traceLine: (a, b) => floorHit && b.z < a.z - 500
        ? { fraction: 0.2, endPos: { ...origin, z: 0 } } : { fraction: 1 },
    },
    vec: { distance: (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) },
    fx: { beamPointsTo: (...args) => beams.push(args), sparks() {}, beamCylinder() {}, dlight() {} },
    sound: { emitAt() {} },
    setTimeout(fn, delay) { const id = counter++; timers.set(id, { fn, delay }); return id; },
    clearTimer: id => timers.delete(id),
  },
  "core/config.js": {
    get: (key, fallback) => ({ "bosses.enabled": enabled, "bosses.zones": saved === null ? [gate] : [] })[key] ?? fallback,
    onReload: fn => config.on("reload", fn),
  },
  "core/engine.js": {
    on: core.on, State: { ACTIVE: "active", WAITING: "waiting" }, getState: () => phase,
    isHuman: id => id === 1 || id === 2, isZombie: () => false,
    emit(key, event) { events.push(key); return event; },
  },
  "core/i18n.js": { broadcastChat: key => messages.push(key) },
  "modules/admin.js": { isAdmin: id => id === 1 },
  "modules/economy.js": { addCredits: id => rewards.push(id), addXp: id => rewards.push(id) },
  "modules/director.js": { startDefend: (...args) => defends.push(args) },
  "modules/hud.js": {
    BannerPriority: { OBJECTIVE: 1 }, showBanner() {},
    registerBossSummaryProvider(fn) { summary = fn; },
  },
  "modules/zone_editor.js": {
    registerZoneType(key, spec) { assert.equal(key, "boss"); editor = spec; },
    loadZones() { if (!saved) throw new Error("storage unavailable"); return saved; },
    getRegisteredZoneTypes: () => ["boss"], isEditing: () => editing, enterEditor: () => true,
  },
  "addons/boss_objectives.js": {
    holdMapTriggerForZone: (zone, ent, id) => holds.push([zone.id, ent.id, id]),
    initBossObjectives() {}, normalizePatrolMode: mode => mode || "arena",
    normalizeWaypoints: points => points || [], normalizeGate: value => value ?? null,
    normalizeTeleportPoint: value => value ?? null, normalizeStructures: items => items || [],
    activateBossObjectives() {}, releaseAllBossObjectives() {}, releaseBossObjectives() {},
    onBossDefeatedObjectives() {}, renderObjectivesWireframe() {},
  },
  "addons/boss_ai.js": {
    initBossAiState() {}, cleanupBossAiState() {}, cleanupAllBossAiStates() {}, onBossDyingAi() {},
    getBossAiSnapshot: () => ({ state: "hunt", phase: 1, targetId: 1 }),
  },
  "addons/boss_abilities.js": {
    initBossAbilities() {}, cleanupAllBossAbilities() {}, cleanupBossAbilities() {},
    registerBossAbility() {}, getAbilityKeys: () => ["stomp"],
    triggerBossAbility(boss, key, player) { casts.push([boss.entId, key, player.id]); return !busy; },
    getBossAbilityState: () => ({ busy }),
  },
});
const b = await load("addons/bosses.js");
const active = () => b.getActiveBosses();
b.initBosses();
b.initBosses();
assert.equal(summary(), null);
assert.deepEqual([...editor.getTriggerModes()], [...b.TRIGGER_MODES]);
assert.equal(b.normalizeBossZone(null, 2).id, "zone_3");
const zone = b.normalizeBossZone({ ...gate, preset: "INVALID", arena_radius: 10, base_hp: -1,
  move_speed: 500, lock_escape: false, auto_win_on_kill: true, human_teleport: origin });
assert.equal(zone.arenaRadius, 160);
assert.equal(zone.baseHp, 500);
assert.equal(zone.moveSpeed, 420);
assert.equal(zone.preset, "gargantua");
const lines = editor.getSummaryLines(zone);
assert.match(lines[0], /target='lift'/);
assert.match(lines[2], /lockEscape: off.*autoWin: ON.*holdTimer: ON.*tp: H/);
const draft = b.createBossZoneFromTwoPoints(origin, [300, 400, 999]);
assert.equal(draft.id, "zone_4");
assert.equal(draft.arenaRadius, 500);
assert.equal(draft.origin.z, 8);
floorHit = false;
const fallback = b.createBossZoneFromTwoPoints([0, 0, 100], null, { existingCount: 0 });
assert.equal(fallback.floorZ, 64);
assert.equal(fallback.arenaRadius, 380);
floorHit = true;
const drawn = [];
b.renderBossZoneWireframe(1, draft, 1, true, (...args) => drawn.push(args));
assert.equal(drawn.length, 12 + 1 + 12);
assert.deepEqual(drawn[0][0], drawn[11][1]);
assert.equal(drawn[0][0].x, 500);
b.renderBossZoneWireframe(1, draft, 1, false);
assert.equal(beams.length, 9);
assert.equal(beams[0][0], 1);
const menu = [...editor.getFineTuneItems(draft), ...editor.getSettingsItems(draft)];
for (const [id, expected] of [["radius+", 532], ["floor+", 4], ["hp+", 8000], ["hph+", 950],
  ["speed+", 245], ["mode", "bsp_trigger"], ["delay+", 2], ["hold_trigger", true]]) {
  const { field, delta } = menu.find(item => item.id === id);
  assert.equal(b.nudgeBossZone(draft, field, delta)[field], expected);
}
assert.equal(draft.origin.z, 12);
b.nudgeBossZone(draft, "preset", "CONTROLLER");
assert.equal(draft.baseHp, b.PRESETS.controller.baseHp);
b.nudgeBossZone(draft, "preset", -1);
assert.equal(draft.preset, "gargantua");
b.nudgeBossZone(draft, "trigger", "manual");
b.nudgeBossZone(draft, "bspTargetname", "dock");
assert.equal(draft.trigger, "manual");
assert.equal(draft.bspTargetname, "dock");
assert.equal(b.nudgeBossZone(draft, "unknown", 1), null);

const box = () => [...entities.values()].find(ent => ent.label === "reze_boss_zone_pit");
const copy = b.getBossZones();
copy.pop();
assert.equal(b.getBossZones().length, 3);
const first = box();
assert.equal(first.mins.x, -380);
assert.equal(first.maxs.z, 128);
phase = "ended";
b.checkProximityBoxTriggers();
phase = "active";
editing = true;
b.checkProximityBoxTriggers();
editing = false;
admin.origin = { ...origin, z: 250 };
b.checkProximityBoxTriggers();
assert.equal(timers.size, 0);
admin.origin = origin;
b.checkProximityBoxTriggers();
b.checkProximityBoxTriggers();
assert.deepEqual(defends, [["BOSS INCOMING", 2, 0]]);
config.emit("reload");
assert.equal(timers.size, 0);
assert.ok(!entities.has(first.id));
native.emit("entity_touch", { entity: box(), other: 1 });
assert.deepEqual(defends.at(-1), ["BOSS INCOMING", 2, 1]);
fire(2000);
assert.equal(active()[0].zoneId, "pit");
b.reloadBossZones();
b.checkProximityBoxTriggers();
assert.equal(defends.length, 2);
core.emit("round_end");
assert.equal(entities.size, 0);
saved = null;
config.emit("reload");
assert.equal(JSON.parse(b.exportBossZonesJson()).bosses.zones[0].id, "gate");
saved = [prox, gate, final];
native.emit("map_start");
const lift = { id: 35, targetname: "LIFT" };
for (const name of ["entity_touch", "entity_use", "entity_breakable_killed"]) {
  core.emit("round_start");
  const ev = native.emit(name, { entity: lift, activator: 1, other: 1, attacker: admin,
    cancel() { this.cancelled = true; } });
  if (name !== "entity_breakable_killed") assert.ok(ev.cancelled);
  assert.equal(active()[0].zoneId, "gate");
}
assert.deepEqual(holds, [["gate", 35, 1], ["gate", 35, 1]]);
core.emit("trigger_activated", { targetname: "other" });
assert.equal(active().length, 1);
core.emit("trigger_activated", { targetname: "Dock" });
assert.equal(active()[1].zoneId, "last");
native.emit("before_reload");

function client(command, args = "", player = admin) {
  output.length = 0;
  const ev = native.emit("client_command", { player, command, args, cancel() { this.cancelled = true; } });
  assert.ok(ev.cancelled);
  return output.join("");
}
for (const cmd of ["start", "here", "stop", "cast"]) {
  assert.match(client("reze_boss_" + cmd, "", guest), /do not have access/);
}
assert.match(client("say", "/boss start", guest), /Active bosses: 0/);
assert.match(client("reze_boss_cast", "stomp"), /No active boss/);
commands.get("reze_boss_here")([]);
assert.match(output.at(-1), /in-game admin/);
enabled = false;
let aborted = 0;
for (const candidate of [null, draft]) editor.onTestZone(1, candidate, () => aborted++);
assert.equal(aborted, 2);
assert.equal(timers.size, 0);
assert.match(client("reze_boss_start", "pit"), /Could not spawn/);
assert.match(client("reze_boss_here"), /Could not spawn here/);
enabled = true;
assert.match(client("say", "!boss edit"), /editor opened/);
assert.match(client("say_team", '"/boss start pit"'), /Gargantua spawned/);
const boss = active()[0];
assert.equal(summary().hp, boss.maxHp);
assert.match(client("reze_boss_status"), /ai=hunt p1 tgt=#1/);
assert.match(chats.at(-1), /Bosses active: 1/);
assert.match(client("reze_boss_cast", "invalid"), /Unknown ability.*stomp/);
assert.equal(casts.length, 0);
assert.match(client("say", "/boss cast stomp 2"), /at Jay/);
assert.match(client("reze_boss_cast", "STOMP 99"), /at Ann/);
assert.deepEqual(casts, [[boss.entId, "stomp", 2], [boss.entId, "stomp", 1]]);
busy = true;
assert.match(client("reze_boss_cast", "stomp"), /cooldown/);
assert.match(client("say", "!boss stop"), /1 boss\(es\) despawned/);
assert.match(client("say", "!boss here controller"), /Xen Overlord spawned here/);
assert.match(client("reze_boss_stop"), /despawned/);
commands.get("reze_boss_start")(["controller"]);
assert.equal(active()[0].origin.x, 450);
commands.get("reze_boss_status")([]);
commands.get("reze_boss_cast")(["stomp"]);
commands.get("reze_boss_stop")([]);
commands.get("reze_boss_start")([]);
assert.equal(active()[0].zoneId, "pit");
core.emit("round_start");

// Kill and timeout both finish the editor test exactly once, without RPG credit.
let done = 0;
messages.length = 0;
editor.onTestZone(1, b.getZoneById("pit"), () => done++);
const test = active()[0];
assert.equal(test.testMode, true);
assert.equal(test.maxHp, 1500);
assert.match(client("say", "/boss"), /\(test\)/);
native.emit("boss_damage", { entity: test.entId, attacker: 1, damage: 1500, cancelled: true });
assert.equal(test.curHp, 1500);
native.emit("boss_damage", { entity: { id: test.entId }, attacker: admin, damage: 1500 });
assert.equal(done, 1);
assert.equal(test.damageByPlayer.size, 0);
assert.deepEqual(events, ["boss_damage_pre"]);
assert.deepEqual(rewards, []);
assert.deepEqual(messages, []);
assert.equal(summary(), null);
core.emit("round_start");
b.onTestZone(1, draft, () => done++);
fire(12000);
assert.equal(done, 2);
assert.equal(active().length, 0);
// A normal kill through the same event path must reach the reward hooks.
saved = [];
editor.onZonesChanged();
commands.get("reze_boss_start")([]);
const live = active()[0];
assert.equal(live.zoneId, null);
assert.equal(live.origin.x, 450);
native.emit("boss_damage", { entity: live.entId, attacker: 1, damage: live.maxHp });
assert.ok(events.includes("boss_defeated_participants"));
assert.ok(events.includes("boss_damage_post"));
assert.ok(rewards.includes(1));
assert.ok(messages.includes("events.boss_down"));
b.cleanupBosses();
assert.equal(timers.size, 0);
assert.equal(entities.size, 0);
for (const bus of [native, core, config]) bus.assertEmpty();
console.log("PASS: bosses_zones_runtime");
