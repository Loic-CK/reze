import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const entryUrl = new URL("../native/scripts/addons/bots.js", import.meta.url);

async function runBypassFixture() {
  const handlers = new Map();
  const goals = [];
  const combatOverrides = [];
  const players = [
    { id: 1, connected: true, alive: true, bot: false, hltv: false, team: 2, origin: { x: 160, y: -1060, z: -200 } }, // Perched high
    { id: 2, connected: true, alive: true, bot: true, hltv: false, team: 2, origin: { x: 576, y: -2000, z: -470 } }, // Reachable human ahead
    { id: 3, connected: true, alive: true, bot: true, hltv: false, team: 1, origin: { x: 160, y: -1060, z: -470 } }, // Zombie directly underneath #1
  ];
  const nodes = [
    { x: 160, y: -1060, z: -470 },  // 0: ground below perch
    { x: 320, y: -1300, z: -470 },  // 1: next path node along route
    { x: 576, y: -2000, z: -470 },  // 2: reachable human's node
  ];
  const stateById = {
    2: { alive: true, origin: players[1].origin, task: 2, goal: 2, node: 2, pathLength: 2 },
    3: { alive: true, origin: players[2].origin, task: 1 /* AttackEnemy */, enemy: 1, enemyReachable: false, node: 0, pathLength: 4 },
  };
  let gameTime = 100;

  const reze = {
    bots: {
      available: () => true,
      version: () => "4.8.1432",
      quota: () => 2,
      setQuota() {},
      list: () => [2, 3],
      count: () => 2,
      isBot: (id) => id === 2 || id === 3,
      hasGraph: () => true,
      nodeCount: () => nodes.length,
      getNodeOrigin: (n) => nodes[n] || null,
      findNearestNode: (org) => {
        let best = 0;
        let bestD = Infinity;
        nodes.forEach((n, i) => {
          const d = Math.hypot(n.x - org.x, n.y - org.y, n.z - org.z);
          if (d < bestD) { bestD = d; best = i; }
        });
        return best;
      },
      isNodeReachable: () => true,
      getPathNode: (id, off) => (id === 3 && off === 1 ? 1 : -1),
      setGoal: (id, origin) => goals.push({ id, origin: { ...origin } }),
      setLookAt() {},
      setCombatOverride: (id, spec) => combatOverrides.push({ id, spec: spec ? { ...spec } : null }),
      setDifficulty() {},
      setPersonality() {},
      setChatMode() {},
      getChatMode: () => "manual",
      getState: (id) => stateById[id] || null,
    },
    players: {
      all: () => players,
      byId: (id) => players.find((p) => p.id === id) || null,
    },
    bsp: {
      getObjectives: () => [{ targetname: "esc_end", isEscape: true, position: nodes[2] }],
      getCausalGraph: () => ({ buttons: [], doors: [], teleports: [], vehicles: [] }),
      getEntities: () => [],
    },
    entities: { findByClass: () => [], traceLine: () => ({ fraction: 1, hitEnt: 0 }) },
    server: {
      realTime: 100,
      get gameTime() { return gameTime; },
      maxPlayers: 32,
      print() {},
      error() {},
      getCvarFloat: () => 0,
      getCvarString: () => "rusher",
      setCvarFloat() {},
      setCvarString() {},
    },
    registerCommand() {},
    state: { get() {}, set() {}, del() {} },
    on: () => {},
  };

  const core = {
    State: { ACTIVE: "active" },
    getState: () => "active",
    isCountdownHold: () => false,
    isZombie: (id) => id === 3,
    on: (name, cb) => {
      if (!handlers.has(name)) handlers.set(name, []);
      handlers.get(name).push(cb);
    },
  };

  const mocks = new Map([
    [new URL("../core/config.js", entryUrl).href, { get: (_p, d) => d, getDomain: () => ({ backend: "yapb", target_total: 15 }) }],
    [new URL("../core/engine.js", entryUrl).href, core],
    [new URL("../modules/director.js", entryUrl).href, { getStageFlow: () => null, getDefendState: () => ({ active: false }), getBossState: () => ({ active: false }) }],
    [new URL("../addons/weapons.js", entryUrl).href, { setBotLoadoutProvider() {} }],
    [new URL("../addons/bosses.js", entryUrl).href, { damageBoss: () => false, getBoss: () => null, getActiveBosses: () => [] }],
  ]);
  const ctx = vm.createContext({ console });
  const mods = new Map();
  const syn = (url, ex) => {
    if (mods.has(url)) return mods.get(url);
    const m = new vm.SyntheticModule(Object.keys(ex), function () { for (const [k, v] of Object.entries(ex)) this.setExport(k, v); }, { context: ctx, identifier: url });
    mods.set(url, m);
    return m;
  };
  const load = (spec, ref) => {
    if (spec === "reze") return syn("reze", reze);
    const u = new URL(spec, ref.identifier);
    if (mods.has(u.href)) return mods.get(u.href);
    if (mocks.has(u.href)) return syn(u.href, mocks.get(u.href));
    const m = new vm.SourceTextModule(fs.readFileSync(u, "utf8"), { context: ctx, identifier: u.href, initializeImportMeta() {} });
    mods.set(u.href, m);
    return m;
  };
  const root = new vm.SourceTextModule(fs.readFileSync(entryUrl, "utf8"), { context: ctx, identifier: entryUrl.href });
  await root.link(load);
  await root.evaluate();
  root.namespace.initBots();

  for (const cb of handlers.get("tick_1hz") || []) cb();
  const zmGoal = goals.filter((g) => g.id === 3).at(-1);
  assert.equal(zmGoal?.origin?.x, 576, "zombie ignores perched overhead human (#1) and targets reachable human (#2)");

  for (const cb of handlers.get("tick_10hz") || []) cb();
  const ov = combatOverrides.filter((o) => o.id === 3).at(-1)?.spec;
  assert.ok(ov && ov.moveGoal.x === 320 && ov.fire === false, "applies anti-stare bypass override along route node");

  // Once zombie walks >360u past the perched spot, bypass override releases cleanly
  players[2].origin = { x: 500, y: -1500, z: -470 };
  stateById[3].origin = players[2].origin;
  gameTime = 100.5;
  for (const cb of handlers.get("tick_10hz") || []) cb();
  assert.equal(combatOverrides.filter((o) => o.id === 3).at(-1)?.spec, null, "releases bypass override once clear of perch");
}

await runBypassFixture();
console.log("PASS: YaPB zombie inaccessible-perch bypass");
