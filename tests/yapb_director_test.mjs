import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { fixture } from "./yapb_director_fixture.mjs";

async function directorEventFixture() {
  const directorUrl = new URL("../native/scripts/modules/director.js", import.meta.url);
  const handlers = new Map();
  const emitted = [];
  const savedState = new Map();
  const player = {
    id: 1,
    name: "bot-1",
    connected: true,
    alive: true,
    hltv: false,
    bot: true,
  };
  const reze = {
    server: {
      gameTime: 100,
      roundElapsed: 0,
      maxPlayers: 32,
    },
    state: {
      get: (key) => savedState.get(key),
      set: (key, value) => savedState.set(key, value),
    },
    players: {
      all: () => [player],
      alive: () => [player],
      byId: (id) => id === player.id ? player : null,
    },
    bsp: {
      getMapData: () => ({
        valid: true,
        objectives: [{
          targetname: "gate_two",
          label: "Gate Two",
          defendSeconds: 0,
          isEscape: true,
        }],
      }),
    },
    entities: {
      byId: () => null,
      createTriggerBox: () => null,
      findByClass: () => [],
    },
    semiclip: {
      setMode() {},
      setPlayerTeam() {},
    },
    hud: {
      chat() {},
    },
    WinStatus: { CTs: 2 },
    on: (name, callback) => {
      if (!handlers.has(name)) handlers.set(name, []);
      handlers.get(name).push(callback);
    },
  };
  const cfg = {
    get: (_path, fallback) => fallback,
    onReload() {},
  };
  const core = {
    Team: { HUMAN: 1, ZOMBIE: 2 },
    State: { ACTIVE: "active" },
    WinReason: { HUMANS_ESCAPED: "humans_escaped" },
    InfectReason: { LATE_JOIN: "late_join" },
    on() {},
    emit: (name, event) => emitted.push({ name, event }),
    getTeam: () => core.Team.HUMAN,
    getState: () => core.State.ACTIVE,
    getCounts: () => ({ aliveHumans: 1, aliveZombies: 0 }),
    isHuman: () => true,
    isZombie: () => false,
    endRound: () => true,
  };
  const mapprofile = {
    ensureProfile: () => null,
    toTriggerRules: () => [],
    toBossRules: () => [],
    toEscapeZones: () => [],
    profileCurrentMap() {},
  };
  const context = vm.createContext({ console });
  const modules = new Map();
  const synthetic = (url, exports) => {
    if (modules.has(url)) return modules.get(url);
    const module = new vm.SyntheticModule(Object.keys(exports), function () {
      for (const [name, value] of Object.entries(exports)) this.setExport(name, value);
    }, { context, identifier: url });
    modules.set(url, module);
    return module;
  };
  const load = (specifier, referring) => {
    if (specifier === "reze") return synthetic("reze", reze);
    const url = new URL(specifier, referring.identifier);
    const mocks = new Map([
      [new URL("../core/config.js", directorUrl).href, cfg],
      [new URL("../core/engine.js", directorUrl).href, core],
      [new URL("./mapprofile.js", directorUrl).href, mapprofile],
    ]);
    const mock = mocks.get(url.href);
    if (mock) return synthetic(url.href, mock);
    const module = new vm.SourceTextModule(fs.readFileSync(url, "utf8"), {
      context,
      identifier: url.href,
      initializeImportMeta() {},
    });
    modules.set(url.href, module);
    return module;
  };
  const source = new vm.SourceTextModule(fs.readFileSync(directorUrl, "utf8"), {
    context,
    identifier: directorUrl.href,
  });
  await source.link(load);
  await source.evaluate();
  source.namespace.initDirector();
  return {
    emitted,
    emitEntityUse(entity) {
      for (const callback of handlers.get("entity_use") || []) {
        callback({ entity, activator: player.id, cancelled: false });
      }
    },
  };
}

{
  const f = await fixture({ targetTotal: 15 });
  assert.equal(f.quota, 14, "quota targets total players minus real players");
  assert.deepEqual([...f.commands.keys()], [
    "reze_bot_status",
    "reze_bot_diagnostic",
    "reze_bot_quota",
  ]);
  assert.equal(f.cvars.get("yb_user_follow_percent"), 0);
  assert.equal(f.cvars.get("yb_user_max_followers"), 0);
  assert.equal(f.cvars.get("yb_preferred_personality"), "rusher");
  assert.equal(f.cvars.get("yb_difficulty"), 3);
  assert.equal(f.cvars.get("yb_difficulty_auto"), 0);
  assert.equal(f.cvars.get("yb_difficulty_lock"), 0);
  assert.equal(f.cvars.get("yb_dont_shoot"), 0);
  assert.equal(f.cvars.get("yb_ignore_enemies"), 0);
  assert.equal(f.cvars.get("yb_ignore_enemies_after_spawn_time"), 0);
  assert.equal(f.cvars.get("yb_stab_close_enemies"), 1);
  assert.equal(f.cvars.get("yb_camping_allowed"), 0);
  assert.equal(f.cvars.get("yb_walking_allowed"), 0);
  assert.equal(f.cvars.get("yb_has_team_semiclip"), 1);
  assert.equal(f.cvars.get("yb_think_fps"), 60);
  assert.equal(f.cvars.get("yb_botbuy"), 0);
  assert.equal(f.cvars.get("yb_economics_rounds"), 0);
  assert.equal(f.cvars.get("yb_radio_mode"), 0);
  assert.equal(f.cvars.get("yb_check_darkness"), 0);
  assert.equal(f.cvars.get("yb_path_astar_post_smooth"), 0);
  assert.equal(f.cvars.get("yb_breakable_health_limit"), 500);
  assert.equal(f.cvars.get("yb_freeze_bots"), 0);
  assert.equal(f.cvars.get("yb_show_latency"), 1);
  assert.equal(f.cvars.get("yb_show_avatars"), 0);
  assert.equal(f.cvars.get("yb_join_after_player"), 0);
  assert.equal(f.cvars.get("yb_name_prefix"), "");
  const st = f.source.namespace.getStatus();
  assert.equal(st.seedingPreset, "transparent_dead_hour");
  assert.equal(st.transparent, true);
  assert.equal(st.showLatency, 1);
  assert.equal(st.showAvatars, 0);
  assert.equal(st.joinAfterPlayer, false);
  f.commands.get("reze_bot_status")();
  assert.match(
    f.prints.at(-1),
    /seeding=transparent_dead_hour transparent=1 latency=1 join_after=0/
  );
  assert.deepEqual(f.difficultySets, [
    { id: 1, difficulty: 3 },
    { id: 2, difficulty: 3 },
  ]);
  assert.deepEqual(f.personalitySets, [
    { id: 1, personality: 1 },
    { id: 2, personality: 1 },
  ]);
  assert.deepEqual(f.chatModeSets, [
    { id: 1, mode: "manual" },
    { id: 2, mode: "manual" },
  ]);
}

{
  const f = await fixture({ targetTotal: 15 });
  f.commands.get("reze_bot_quota")(["3"]);
  assert.equal(f.quota, 3, "manual quota applies when non-negative");
  f.commands.get("reze_bot_quota")(["-1"]);
  assert.equal(f.quota, 14, "minus one clears the override");
}

{
  const f = await fixture({ targetTotal: 99, maxPlayers: 8 });
  assert.equal(f.quota, 6, "quota leaves capacity for real players and one reserved slot");
}

{
  const f = await fixture({ available: false });
  assert.equal(f.quota, 0);
  assert.match(f.errors[0], /YaPB backend unavailable/);
  assert.equal(f.source.namespace.getStatus().available, false);
  f.emit("tick_1hz");
  assert.equal(f.errors.length, 1, "unavailable status is throttled");
}

{
  const f = await fixture();
  f.emit("round_start_pre");
  f.emit("stage_changed");
  f.emit("tick_1hz");
  assert.equal(f.goals.length, 1, "human bot receives one goal per stage/round");
  assert.deepEqual(f.goals[0], { id: 1, origin: { x: 100, y: 200, z: 36 } });
  f.players[0].id = 10;
  f.emit("stage_changed");
  assert.equal(f.goals.length, 1, "goals are not repeatedly reassigned");
}

{
  const f = await fixture({ targetTotal: 15 });
  f.commands.get("reze_bot_quota")(["4"]);
  f.source.namespace.snapshotBots();
  assert.equal(f.state.get("bots.yapb.quota_override"), 4, "manual quota is saved before reload");
  f.source.namespace.cleanupBots();
  assert.equal(f.reloadHandlers.length, 0, "cfg.onReload unsubscribed on cleanup");
  assert.equal([...f.handlers.values()].reduce((sum, list) => sum + list.length, 0), 0, "all listeners unsubscribed on cleanup");
  f.source.namespace.initBots();
  f.source.namespace.restoreBots();
  assert.equal(f.quota, 4, "manual quota is restored after reload");
  assert.equal(f.state.has("bots.yapb.quota_override"), false, "saved override is consumed");
}

{
  const f = await fixture();
  f.emit("stage_changed");
  assert.equal(f.goals.some((goal) => goal.id === 2), false, "zombies are never overridden");
  assert.deepEqual(
    Object.keys(f.source.namespace).sort(),
    ["cleanupBots", "getStatus", "initBots", "restoreBots", "snapshotBots"]
  );
}

{
  const f = await fixture();
  f.players[0].origin = { x: 130, y: 200, z: 36 };
  f.players[0].viewOfs = { x: 0, y: 0, z: 28 };
  f.emit("tick_10hz");
  f.emit("tick_10hz");
  assert.deepEqual(
    f.uses,
    [{ entityId: 40, activatorId: 1 }],
    "a visible nearby active-stage button is used once before retry cooldown"
  );
}

{
  const f = await fixture({ buttonClassname: "func_rot_button" });
  f.players[0].origin = { x: 130, y: 200, z: 36 };
  f.players[0].viewOfs = { x: 0, y: 0, z: 28 };
  f.emit("tick_10hz");
  assert.deepEqual(
    f.uses,
    [{ entityId: 40, activatorId: 1 }],
    "a rotating escape button is usable by a nearby human bot"
  );
}

{
  const f = await directorEventFixture();
  f.emitEntityUse({
    id: 40,
    valid: true,
    classname: "func_rot_button",
    targetname: "gate_two",
  });
  assert.equal(
    f.emitted.filter(({ name }) => name === "escape_triggered").length,
    1,
    "the real director processes rotating-button escape events"
  );
}

{
  const f = await fixture({
    stageFlow: { total: 0, stages: [] },
    objectives: [
      { bspIndex: 12, classname: "trigger_once", targetname: "exit_trigger", position: { x: 10, y: 10, z: 10 }, isEscape: true },
    ],
    causalButtons: [
      {
        bspIndex: 8,
        targetname: "exit_button",
        classname: "func_button",
        position: { x: 30, y: 40, z: 50 },
        method: "use",
        targetBspIndices: [12],
      },
    ],
  });
  f.emit("stage_changed");
  assert.deepEqual(
    f.goals,
    [{ id: 1, origin: { x: 30, y: 40, z: 50 } }],
    "a unique causal escape-button link is used as the fallback objective"
  );
}

{
  const f = await fixture({
    stageFlow: { total: 0, stages: [] },
    objectives: [
      { bspIndex: 10, classname: "func_button", targetname: "exit_a", position: { x: 10, y: 10, z: 10 }, isEscape: true },
      { bspIndex: 11, classname: "func_button", targetname: "exit_b", position: { x: 20, y: 20, z: 20 }, isEscape: true },
    ],
    causalButtons: [
      { bspIndex: 10, targetname: "exit_a", classname: "func_button", position: { x: 10, y: 10, z: 10 }, method: "use" },
      { bspIndex: 11, targetname: "exit_b", classname: "func_button", position: { x: 20, y: 20, z: 20 }, method: "use" },
    ],
  });
  f.emit("tick_10hz");
  assert.equal(f.goals.length, 0, "ambiguous escape buttons do not become fallback goals");
  assert.equal(f.uses.length, 0, "ambiguous escape buttons are never assisted");
}

{
  const f = await fixture({ taskById: { 1: 3, 2: 2 } });
  const goalsBefore = f.goals.length;
  f.emit("tick_1hz");
  assert.deepEqual(f.kicks, [], "first FollowUser tick re-assigns goal before kicking");
  assert.equal(f.goals.length, goalsBefore + 1, "first FollowUser tick re-assigns stage goal");
  f.emit("tick_1hz");
  assert.deepEqual(f.kicks, [1], "persisted FollowUser task is silent-kicked on second tick");
  assert.deepEqual(
    f.kickOptions,
    [{ id: 1, opts: { silent: true, reduceQuota: false } }],
    "FollowUser kick is silent and preserves quota"
  );
  f.emit("tick_1hz");
  assert.deepEqual(f.kicks, [1], "a retiring bot is only kicked once");
}

{
  const f = await fixture({ countdownHold: true });
  f.players[0].origin = { x: 130, y: 200, z: 36 };
  f.players[0].viewOfs = { x: 0, y: 0, z: 28 };
  f.emit("round_start");
  f.emit("tick_10hz");
  assert.equal(f.goals.length, 0, "goals are withheld during countdown hold");
  assert.equal(f.uses.length, 0, "buttons are not pressed during countdown hold");

  f.setCountdownHold(false);
  f.emit("countdown_tick");
  f.emit("tick_10hz");
  f.emit("tick_10hz");
  assert.equal(f.goals.length, 1, "goals assign once countdown hold releases");
  assert.equal(f.uses.length, 1, "button is usable once countdown hold releases");
  assert.equal(f.findByClassCalls, 1, "live stage button lookup is cached across 10Hz ticks");
}

{
  // Role loadout provider + multi-step causal progression
  const f = await fixture({
    stageFlow: { total: 0, stages: [] },
    customBotIds: [1, 2, 3],
    customPlayers: [
      { id: 1, connected: true, alive: true, bot: true, hltv: false, team: 2, origin: { x: 0, y: 0, z: 0 } },
      { id: 2, connected: true, alive: true, bot: true, hltv: false, team: 2, origin: { x: 50, y: 0, z: 0 } },
      { id: 3, connected: true, alive: true, bot: true, hltv: false, team: 1, origin: { x: 2000, y: 0, z: 0 } },
    ],
    objectives: [
      { bspIndex: 20, classname: "func_button", targetname: "door_btn", position: { x: 400, y: 0, z: 0 }, defendSeconds: 15, isEscape: false, order: 1 },
      { bspIndex: 30, classname: "trigger_once", targetname: "escape_trig", position: { x: 1200, y: 0, z: 0 }, isEscape: true, order: 2 },
    ],
    causalDoors: [
      { bspIndex: 21, targetname: "door_1", startOpen: false },
    ],
    causalButtons: [
      { bspIndex: 20, targetname: "door_btn", classname: "func_button", position: { x: 400, y: 0, z: 0 }, method: "use", targetBspIndices: [21] },
      { bspIndex: 29, targetname: "escape_btn", classname: "func_button", position: { x: 1100, y: 0, z: 0 }, method: "use", targetBspIndices: [30] },
    ],
  });
  assert.equal(typeof f.loadoutProvider, "function", "bot loadout provider is registered");
  f.emit("round_start");
  assert.ok(
    f.goals.some((g) => g.id === 1 && g.origin.x === 400),
    "intermediate door button is targeted before escape button"
  );
  const p1 = f.loadoutProvider(1);
  const p2 = f.loadoutProvider(2);
  assert.ok(p1.primaryKeys.includes("mp5") || p2.primaryKeys.includes("m249"), "bots receive role loadouts");

  f.emit("trigger_activated", { targetname: "door_btn", entityId: 99 });
  assert.ok(
    f.goals.some((g) => g.id === 1 && g.origin.x === 1100),
    "activating intermediate button advances progression to escape button"
  );
}

{
  // Defend -> Fallback tactical loop + careful personality + setLookAt + callouts
  const f = await fixture({
    customBotIds: [1, 2, 3],
    customPlayers: [
      { id: 1, connected: true, alive: true, bot: true, hltv: false, team: 2, origin: { x: 100, y: 200, z: 36 } },
      { id: 2, connected: true, alive: true, bot: true, hltv: false, team: 2, origin: { x: 120, y: 200, z: 36 } },
      { id: 3, connected: true, alive: true, bot: true, hltv: false, team: 1, origin: { x: 600, y: 200, z: 36 } },
    ],
    stateOverrides: {
      1: { personality: 1, enemy: 0 },
      2: { personality: 1, enemy: 0 },
      3: { personality: 1, enemy: 0 },
    },
  });
  f.emit("round_start_pre");
  f.emit("round_start");
  f.setDefendState({ active: true, label: "HOLD", remaining: 15, total: 15 });
  f.emit("defend_start", { duration: 15, label: "HOLD" });
  f.emit("tick_1hz");
  assert.ok(
    f.lookAts.some((entry) => entry.origin && entry.origin.x === 600),
    "defending bots orient toward approaching zombie"
  );
  assert.ok(
    f.personalitySets.some((entry) => entry.personality === 2),
    "defending bots switch to careful personality"
  );
  assert.ok(
    f.chats.some((c) => c.message.includes("Hold here")),
    "defend start sends team callout"
  );

  f.setGameTime(115);
  f.setDefendState({ active: true, label: "HOLD", remaining: 2, total: 15 });
  f.emit("tick_1hz");
  assert.ok(
    f.lookAts.some((entry) => entry.origin === null),
    "fallback lead time clears lookAt override"
  );
  assert.ok(
    f.chats.some((c) => c.message.includes("Fall back")),
    "fallback transition emits fall back callout"
  );
}

{
  // Leader marker overrides and clear
  const f = await fixture({
    customBotIds: [1],
    customPlayers: [
      { id: 1, connected: true, alive: true, bot: true, hltv: false, team: 2, origin: { x: 0, y: 0, z: 0 } },
      { id: 9, connected: true, alive: true, bot: false, hltv: false, team: 2, origin: { x: 777, y: 888, z: 0 } },
    ],
  });
  f.emit("leader_marker", { leaderId: 9, type: "fallback", pos: { x: 555, y: 666, z: 0 }, expire: 200 });
  assert.ok(
    f.goals.some((g) => g.id === 1 && g.origin.x === 555 && g.origin.y === 666),
    "leader fallback marker directs human bots to marker position"
  );
  f.emit("leader_marker_cleared");
  assert.ok(
    f.goals.some((g) => g.id === 1 && g.origin.x === 100 && g.origin.y === 200),
    "clearing leader marker restores stage progression goal"
  );
}

{
  // Zombie horde director: catch-up teleport vs direct hunt vs reachable enemy skip
  const f = await fixture({
    customBotIds: [2, 3],
    customPlayers: [
      { id: 1, connected: true, alive: true, bot: false, hltv: false, team: 2, origin: { x: 2000, y: 0, z: 0 } },
      { id: 2, connected: true, alive: true, bot: true, hltv: false, team: 1, origin: { x: 0, y: 0, z: 0 } },
      { id: 3, connected: true, alive: true, bot: true, hltv: false, team: 1, origin: { x: 1950, y: 0, z: 0 } },
    ],
    stateOverrides: {
      2: { origin: { x: 0, y: 0, z: 0 }, enemy: 0, enemyReachable: false },
      3: { origin: { x: 1950, y: 0, z: 0 }, enemy: 1, enemyReachable: true },
    },
    causalTeleports: [
      {
        triggerBspIndex: 55,
        hasDestination: true,
        startsDisabled: false,
        triggerOrigin: { x: 150, y: 0, z: 0 },
        destOrigin: { x: 1850, y: 0, z: 0 },
        activators: [],
      },
    ],
  });
  f.setGameState("active");
  f.emit("tick_1hz");
  assert.ok(
    f.goals.some((g) => g.id === 2 && g.origin.x === 150),
    "lagging zombie uses active catch-up teleport"
  );
  assert.equal(
    f.goals.some((g) => g.id === 3),
    false,
    "zombie with reachable enemy is not overridden"
  );
}

{
  // Periodic goal re-assertion when goal drifts past goalReassertSec
  const f = await fixture({
    customBotIds: [1],
    customPlayers: [
      { id: 1, connected: true, alive: true, bot: true, hltv: false, team: 2, origin: { x: 0, y: 0, z: 0 } },
    ],
    stateOverrides: { 1: { origin: { x: 0, y: 0, z: 0 }, goal: 5, pathLength: 4 } },
  });
  f.emit("round_start");
  const initialCount = f.goals.length;
  f.setGameTime(105);
  f.stateOverrides[1].goal = 99;
  f.emit("tick_1hz");
  assert.equal(f.goals.length, initialCount + 1, "drifted goal is re-asserted after cooldown");
}

{
  // Stuck recovery: Tier 1 reroute+jump, Tier 2 unstuckPlayer, skip defending bots
  const f = await fixture({
    customBotIds: [1, 2],
    customPlayers: [
      { id: 1, connected: true, alive: true, bot: true, hltv: false, team: 2, origin: { x: 0, y: 0, z: 0 }, flags: 1 << 9, velocity: { x: 0, y: 0, z: 0 } },
      { id: 2, connected: true, alive: true, bot: true, hltv: false, team: 2, origin: { x: 20, y: 0, z: 0 }, flags: 1 << 9, velocity: { x: 0, y: 0, z: 0 } },
    ],
    stateOverrides: {
      1: { origin: { x: 0, y: 0, z: 0 }, stuckTime: 3.0, moving: true },
      2: { origin: { x: 20, y: 0, z: 0 }, stuckTime: 6.0, moving: true },
    },
  });
  f.emit("tick_1hz");
  assert.ok(f.players[0].velocity.z >= 220, "Tier 1 stuck recovery nudges grounded bot upward");
  assert.deepEqual(f.unstucks, [2], "Tier 2 stuck recovery calls unstuckPlayer");
  assert.ok(f.source.namespace.getStatus().recoveries >= 2, "recoveries metric increments");

  // Defending bot is skipped by stuck recovery
  f.setDefendState({ active: true, label: "HOLD", remaining: 15, total: 15 });
  f.emit("defend_start");
  f.setGameTime(120);
  f.stateOverrides[2].stuckTime = 6.0;
  f.emit("tick_1hz");
  assert.deepEqual(f.unstucks, [2], "defending bot is not falsely unstuck");
}

{
  // Escape vehicle boarding & safe-deck staying
  const f = await fixture({
    stageFlow: { total: 0, stages: [] },
    customBotIds: [1, 2],
    customPlayers: [
      { id: 1, connected: true, alive: true, bot: true, hltv: false, team: 2, origin: { x: 900, y: 0, z: 36 } },
      { id: 2, connected: true, alive: true, bot: true, hltv: false, team: 2, origin: { x: 1005, y: 5, z: 36 } },
    ],
    stateOverrides: {
      1: { origin: { x: 900, y: 0, z: 36 }, personality: 1 },
      2: { origin: { x: 1005, y: 5, z: 36 }, personality: 1 },
    },
    causalVehicles: [
      {
        bspIndex: 70,
        classname: "func_tracktrain",
        targetname: "heli",
        isEscapeVehicle: true,
        boardingOrigin: { x: 1000, y: 0, z: 0 },
        safeDeckMins: { x: -64, y: -64, z: 8 },
        safeDeckMaxs: { x: 64, y: 64, z: 80 },
        activators: [],
      },
    ],
  });
  f.emit("tick_1hz");
  assert.ok(
    f.goals.some((g) => g.id === 1 && g.origin.x === 1000 && g.origin.y === 0),
    "nearby human bot boards active escape vehicle"
  );
  assert.ok(
    f.personalitySets.some((p) => p.id === 2 && p.personality === 2),
    "bot on safe deck switches to careful BOARD mode"
  );
}

{
  // Boss combat: scripted burst damage + dynamic breakable health limit elevation
  const f = await fixture({
    customBotIds: [1],
    customPlayers: [
      { id: 1, connected: true, alive: true, bot: true, hltv: false, team: 2, origin: { x: 100, y: 0, z: 36 }, viewOfs: { x: 0, y: 0, z: 28 } },
    ],
    stateOverrides: { 1: { origin: { x: 100, y: 0, z: 36 }, weapon: 22, clip: 30 } },
    extraEntities: {
      88: { id: 88, valid: true, classname: "info_target", targetname: "boss_garg", origin: { x: 500, y: 0, z: 36 } },
      89: { id: 89, valid: true, classname: "func_breakable", targetname: "wall_boss", origin: { x: 500, y: 0, z: 36 } },
    },
    scriptedBosses: { 88: { entId: 88 } },
    bossState: { active: true, ent: 88, name: "boss_garg", hp: 4000, maxHp: 4000 },
  });
  f.emit("tick_1hz");
  f.emit("tick_10hz");
  assert.ok(
    f.lookAts.some((l) => l.id === 1 && l.origin && l.origin.x === 500),
    "bot aims at active scripted boss"
  );
  assert.deepEqual(
    f.bossDamages,
    [{ entId: 88, attackerId: 1, dmg: 22 }],
    "engaging bot fires scripted boss burst"
  );

  // Switch to map func_breakable boss -> yb_breakable_health_limit elevated, then restored
  f.setBossState({ active: true, ent: 89, name: "wall_boss", hp: 5000, maxHp: 5000 });
  f.emit("tick_1hz");
  assert.equal(f.cvars.get("yb_breakable_health_limit"), 6000, "breakable boss elevates yb_breakable_health_limit");
  f.setBossState({ active: false, ent: 0, name: "", hp: 0, maxHp: 0 });
  f.emit("tick_1hz");
  assert.equal(f.cvars.get("yb_breakable_health_limit"), 500, "yb_breakable_health_limit restores after boss");
}

{
  // Laser gauntlet dodging: low beam jump + high beam duck and restore
  const f = await fixture({
    customBotIds: [1, 2],
    customPlayers: [
      { id: 1, connected: true, alive: true, bot: true, hltv: false, team: 2, origin: { x: 150, y: 0, z: 36 }, flags: 1 << 9, velocity: { x: 0, y: 0, z: 0 } },
      { id: 2, connected: true, alive: true, bot: true, hltv: false, team: 2, origin: { x: 150, y: 0, z: 36 }, flags: 1 << 9, velocity: { x: 0, y: 0, z: 0 } },
    ],
    hazardsOverrides: { laser_dodge_chance: 1.0 },
    activeLasers: [
      { id: 101, tag: "low", active: true, curA: { x: 100, y: -100, z: 20 }, curB: { x: 100, y: 100, z: 20 }, velocity: { x: 340, y: 0, z: 0 } },
    ],
  });
  f.emit("tick_10hz");
  assert.ok(f.players[0].velocity.z >= 270, "low laser triggers jump reaction");

  f.setLasers([
    { id: 102, tag: "high", active: true, curA: { x: 100, y: -100, z: 52 }, curB: { x: 100, y: 100, z: 52 }, velocity: { x: 340, y: 0, z: 0 } },
  ]);
  f.emit("tick_10hz");
  assert.ok((f.players[1].flags & (1 << 14)) !== 0, "high laser triggers ducking");
  assert.equal(f.players[1].origin.z, 18, "duck lowers player origin by 18u");

  f.setLasers([]);
  f.setGameTime(101);
  f.emit("tick_10hz");
  assert.equal(f.players[1].flags & (1 << 14), 0, "duck flag clears after laser dodge window");
  assert.equal(f.players[1].origin.z, 36, "origin.z restores after duck expiry");
}

{
  // Transparent dead-hour seeding: 0 real players fills up to target_total
  const f = await fixture({
    targetTotal: 15,
    customBotIds: [],
    customPlayers: [],
    seedingOverrides: { preset: "transparent_dead_hour" },
  });
  assert.equal(f.quota, 15, "transparent_dead_hour seeds 15 bots when 0 humans present");
  assert.equal(f.cvars.get("yb_join_after_player"), 0);
  assert.equal(f.cvars.get("yb_show_latency"), 1);
  assert.equal(f.cvars.get("yb_show_avatars"), 0);
}

{
  // human_triggered preset: 0 real players -> 0 bots, human join -> fills target_total
  const f = await fixture({
    targetTotal: 15,
    customBotIds: [],
    customPlayers: [],
    seedingOverrides: { preset: "human_triggered" },
  });
  assert.equal(f.quota, 0, "human_triggered keeps quota at 0 when 0 humans present");
  assert.equal(f.cvars.get("yb_join_after_player"), 1);
  f.players.push({ id: 5, connected: true, alive: true, bot: false, hltv: false, team: 2 });
  f.emit("tick_1hz");
  assert.equal(f.quota, 14, "human_triggered seeds bots once a human connects");
  assert.equal(f.cvars.get("yb_join_after_player"), 1);
}

{
  // off preset: 0 bots unless explicit reze_bot_quota override
  const f = await fixture({
    targetTotal: 15,
    customBotIds: [],
    customPlayers: [{ id: 3, connected: true, alive: true, bot: false, hltv: false, team: 2 }],
    seedingOverrides: { preset: "off" },
  });
  assert.equal(f.quota, 0, "off preset keeps quota at 0 even with humans present");
  f.commands.get("reze_bot_quota")(["4"]);
  assert.equal(f.quota, 4, "explicit reze_bot_quota overrides off preset");
  f.commands.get("reze_bot_quota")(["-1"]);
  assert.equal(f.quota, 0, "clearing override returns quota to 0 under off preset");
}

{
  // forbid_fake_ping blocks yb_show_latency 2 even if set externally or transparent_bot_tag=false
  const f1 = await fixture({
    seedingOverrides: { transparent_bot_tag: true, forbid_fake_ping: true },
  });
  f1.cvars.set("yb_show_latency", 2);
  f1.emit("tick_1hz");
  assert.equal(f1.cvars.get("yb_show_latency"), 1, "forbid_fake_ping clamps 2 back to 1");

  const f2 = await fixture({
    seedingOverrides: { transparent_bot_tag: false, forbid_fake_ping: true },
  });
  f2.cvars.set("yb_show_latency", 2);
  f2.emit("tick_1hz");
  assert.equal(f2.cvars.get("yb_show_latency"), 0, "forbid_fake_ping clamps 2 back to 0");

  const f3 = await fixture({
    seedingOverrides: { transparent_bot_tag: false, forbid_fake_ping: false },
  });
  f3.cvars.set("yb_show_latency", 2);
  f3.emit("tick_1hz");
  assert.equal(f3.cvars.get("yb_show_latency"), 2, "forbid_fake_ping=false allows operator cvar");
  assert.equal(f3.source.namespace.getStatus().transparent, false);
}

{
  // join_after_player override and name_prefix preservation (including trailing space)
  const f = await fixture({
    seedingOverrides: {
      preset: "transparent_dead_hour",
      join_after_player: true,
      name_prefix: "[BOT] ",
    },
  });
  assert.equal(f.cvars.get("yb_join_after_player"), 1);
  assert.equal(f.cvars.get("yb_name_prefix"), "[BOT] ");
  assert.equal(f.source.namespace.getStatus().joinAfterPlayer, true);

  // reload handler re-syncs seeding cvars & quota
  f.cvars.set("yb_show_latency", 2);
  f.triggerReload();
  assert.equal(f.cvars.get("yb_show_latency"), 1, "config reload enforces transparent latency");
}

console.log("PASS: YaPB director quota, combat, goals, buttons, and facade contract");
