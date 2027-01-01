/**
 * Real-disk 32-player profile persistence benchmark & regression harness.
 *
 * Loads the real `modules/profiles.js` and `modules/economy.js` modules against
 * a real-disk background writer worker (`.tmp` + fsync + `.bak` copy + rename +
 * directory fsync) and verifies:
 *  - Median main-thread latency < 1 ms for 10s `tick_1hz`, 32-player `round_end`,
 *    and `player_disconnect`
 *  - Zero synchronous `writeFileAtomic` calls during gameplay saves
 *  - Exactly one write on `player_disconnect` with dirty economy + playtimeSec
 *  - Durable `.json` and `.bak` files verified on real disk after queue drain
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import vm from "node:vm";
import { Worker } from "node:worker_threads";

function loadModulesSingleContext(mocks) {
  const root = new URL("../native/scripts/", import.meta.url);
  const cache = new Map();

  function link(spec, parent) {
    const id = spec === "reze" ? spec : new URL(spec, parent?.identifier ?? root).href;
    if (cache.has(id)) return cache.get(id);
    const mock = mocks[id === "reze" ? id : id.slice(root.href.length)];
    const options = { identifier: id };
    const mod = mock
      ? new vm.SyntheticModule(Object.keys(mock), function () {
          for (const [key, value] of Object.entries(mock)) this.setExport(key, value);
        }, options)
      : new vm.SourceTextModule(fs.readFileSync(new URL(id), "utf8"), options);
    cache.set(id, mod);
    return mod;
  }

  return async (spec) => {
    const mod = link(spec);
    if (mod.status === "unlinked") await mod.link(link);
    if (mod.status === "linked") await mod.evaluate();
    return mod.namespace;
  };
}

function makeBus() {
  const handlers = new Map();
  return {
    on(name, fn) {
      if (!handlers.has(name)) handlers.set(name, new Set());
      const listeners = handlers.get(name);
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
        if (!listeners.size) handlers.delete(name);
      };
    },
    emit(name, event = {}) {
      const listeners = handlers.get(name);
      if (listeners) {
        for (const fn of listeners) fn(event);
      }
      return event;
    },
  };
}

const WORKER_SRC = `
const { parentPort, workerData } = require("node:worker_threads");
const fs = require("node:fs");
const path = require("node:path");

const signal = new Int32Array(workerData.signalBuf);
const pendingOrder = [];
const pendingByKey = new Map();
let processing = false;

function writeAtomicDisk(fullPath, content, keepBackup) {
  const dir = path.dirname(fullPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = fullPath + ".tmp";
  const fd = fs.openSync(tmpPath, "w", 0o600);
  try {
    fs.writeFileSync(fd, content, "utf8");
    if (keepBackup) fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  if (keepBackup) {
    const bakPath = fullPath + ".bak";
    if (fs.existsSync(fullPath) && fs.statSync(fullPath).size > 0) {
      fs.copyFileSync(fullPath, bakPath);
      fs.chmodSync(bakPath, 0o600);
    }
  }
  fs.renameSync(tmpPath, fullPath);
  if (keepBackup) {
    const dfd = fs.openSync(dir, "r");
    try {
      fs.fsyncSync(dfd);
    } finally {
      fs.closeSync(dfd);
    }
  }
}

function drainQueue() {
  if (processing) return;
  processing = true;
  try {
    while (pendingOrder.length > 0) {
      const key = pendingOrder.shift();
      const job = pendingByKey.get(key);
      if (!job) continue;
      pendingByKey.delete(key);
      writeAtomicDisk(job.fullPath, job.content, job.keepBackup);
    }
  } finally {
    processing = false;
  }
}

parentPort.on("message", (msg) => {
  if (msg.type === "writeBatch") {
    for (const item of msg.jobs) {
      const existing = pendingByKey.get(item.fullPath);
      if (existing) {
        existing.content = item.content;
        existing.keepBackup = existing.keepBackup || item.keepBackup;
      } else {
        pendingOrder.push(item.fullPath);
        pendingByKey.set(item.fullPath, {
          fullPath: item.fullPath,
          content: item.content,
          keepBackup: item.keepBackup,
        });
      }
    }
    drainQueue();
  } else if (msg.type === "drain") {
    drainQueue();
    Atomics.store(signal, 2, msg.seq);
    Atomics.notify(signal, 2);
  }
});
`;

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "reze-prof-bench-"));
const signalBuf = new SharedArrayBuffer(16);
const signal = new Int32Array(signalBuf);
const worker = new Worker(WORKER_SRC, {
  eval: true,
  workerData: { signalBuf },
});

const pendingBatch = new Map();
let batchScheduled = false;

function flushBatchToWorker() {
  batchScheduled = false;
  if (pendingBatch.size === 0) return;
  const jobs = [...pendingBatch.values()];
  pendingBatch.clear();
  worker.postMessage({ type: "writeBatch", jobs });
}

let drainSeq = 0;
function drainWorkerSync() {
  flushBatchToWorker();
  const seq = ++drainSeq;
  worker.postMessage({ type: "drain", seq });
  while (Atomics.load(signal, 2) < seq) {
    Atomics.wait(signal, 2, Atomics.load(signal, 2), 50);
  }
}

try {
  const nativeBus = makeBus();
  const coreBus = makeBus();
  const stateStore = new Map();
  const players = [];
  for (let i = 1; i <= 32; i++) {
    players.push({
      id: i,
      userId: 100 + i,
      connected: true,
      alive: true,
      bot: false,
      hltv: false,
      name: `Player_${i}`,
      ip: `192.0.2.${i}:27005`,
      authId: `STEAM_0:1:${10000 + i}`,
      getInfoKey: () => "",
      chat() {},
      clientCommand() {},
    });
  }

  const counters = {
    syncWrites: 0,
    asyncWrites: 0,
    flushes: 0,
    writesByPath: new Map(),
  };

  function resolveRel(relPath) {
    return path.join(tmpRoot, relPath);
  }

  function writeSyncDisk(fullPath, content, keepBackup) {
    const dir = path.dirname(fullPath);
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${fullPath}.tmp`;
    const fd = fs.openSync(tmpPath, "w", 0o600);
    try {
      fs.writeFileSync(fd, content, "utf8");
      if (keepBackup) fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    if (keepBackup && fs.existsSync(fullPath) && fs.statSync(fullPath).size > 0) {
      fs.copyFileSync(fullPath, `${fullPath}.bak`);
    }
    fs.renameSync(tmpPath, fullPath);
  }

  const rezeMock = {
    on: nativeBus.on,
    registerCommand() {},
    state: {
      get: (k) => stateStore.get(k),
      set: (k, v) => stateStore.set(k, v),
      del: (k) => stateStore.delete(k),
    },
    storage: {
      load: () => null,
      save: () => true,
    },
    players: {
      all: () => players,
      alive: () => players.filter((p) => p.connected && p.alive),
      byId: (id) => players[id - 1] || null,
    },
    server: {
      maxPlayers: 32,
      gameTime: 100,
      print() {},
      error(msg) {
        throw new Error(`unexpected server.error: ${msg}`);
      },
      sha256(text) {
        return createHash("sha256").update(String(text ?? "")).digest("hex");
      },
      listDir(rel) {
        drainWorkerSync();
        const dir = resolveRel(rel);
        if (!fs.existsSync(dir)) return [];
        return fs.readdirSync(dir).sort();
      },
      fileExists(rel) {
        drainWorkerSync();
        return fs.existsSync(resolveRel(rel));
      },
      readFile(rel) {
        drainWorkerSync();
        const full = resolveRel(rel);
        return fs.existsSync(full) ? fs.readFileSync(full, "utf8") : null;
      },
      deleteFile(rel) {
        drainWorkerSync();
        const full = resolveRel(rel);
        if (!fs.existsSync(full)) return false;
        fs.unlinkSync(full);
        return true;
      },
      writeFileAtomic(rel, content, keepBackup = true) {
        counters.syncWrites += 1;
        counters.writesByPath.set(rel, (counters.writesByPath.get(rel) || 0) + 1);
        drainWorkerSync();
        writeSyncDisk(resolveRel(rel), String(content), Boolean(keepBackup));
        return true;
      },
      writeFileAtomicAsync(rel, content, keepBackup = true) {
        counters.asyncWrites += 1;
        counters.writesByPath.set(rel, (counters.writesByPath.get(rel) || 0) + 1);
        const fullPath = resolveRel(rel);
        const prev = pendingBatch.get(fullPath);
        pendingBatch.set(fullPath, {
          fullPath,
          content: String(content),
          keepBackup: Boolean(keepBackup) || Boolean(prev?.keepBackup),
        });
        if (!batchScheduled) {
          batchScheduled = true;
          queueMicrotask(flushBatchToWorker);
        }
        return true;
      },
      flushFileWrites() {
        counters.flushes += 1;
        drainWorkerSync();
      },
    },
  };

  const coreMock = {
    on: coreBus.on,
    emit: coreBus.emit,
    State: { ACTIVE: 1 },
    Team: { NONE: 0, HUMAN: 1, ZOMBIE: 2 },
    WinReason: { HUMANS_ESCAPED: 1, HUMANS_SURVIVED: 2 },
    InfectReason: { CLAW: 1, GRENADE: 2 },
    getState: () => 1,
    getTeam: () => 1,
    isHuman: () => true,
  };

  const load = loadModulesSingleContext({
    reze: rezeMock,
    "core/config.js": {
      get: (_k, fb) => fb,
      onReload: () => () => {},
    },
    "core/engine.js": coreMock,
    "core/i18n.js": { t: (_id, key) => key },
  });

  const profiles = await load("modules/profiles.js");
  const economy = await load("modules/economy.js");

  // Match production init order: profiles before economy.
  profiles.initProfiles();
  economy.initEconomy();

  // Connect all 32 players and drain initial profile creation.
  for (const p of players) {
    nativeBus.emit("player_putinserver", p);
  }
  rezeMock.server.flushFileWrites();

  // Warmup + reset counters.
  counters.syncWrites = 0;
  counters.asyncWrites = 0;
  counters.flushes = 0;
  counters.writesByPath.clear();

  // 1. Measure 10-second tick_1hz flush (32 idle players: playtime increments, 0 writes).
  const tick10sLatencies = [];
  for (let iter = 0; iter < 5; iter++) {
    for (let s = 0; s < 9; s++) coreBus.emit("tick_1hz");
    const t0 = performance.now();
    coreBus.emit("tick_1hz");
    tick10sLatencies.push(performance.now() - t0);
  }
  assert.equal(counters.syncWrites, 0, "tick_1hz must never call synchronous writeFileAtomic");
  assert.equal(counters.asyncWrites, 0, "idle 1Hz playtimeSec ticks must not trigger periodic writes");

  // 2. Measure 32-player round_end (all 32 players earn escape credits + XP).
  for (let w = 0; w < 6; w++) {
    coreBus.emit("round_end", { reason: coreMock.WinReason.HUMANS_ESCAPED });
    rezeMock.server.flushFileWrites();
  }
  counters.syncWrites = 0;
  counters.asyncWrites = 0;
  const roundEndLatencies = [];
  for (let iter = 0; iter < 11; iter++) {
    const t0 = performance.now();
    coreBus.emit("round_end", { reason: coreMock.WinReason.HUMANS_ESCAPED });
    roundEndLatencies.push(performance.now() - t0);
    rezeMock.server.flushFileWrites();
  }
  assert.equal(counters.syncWrites, 0, "round_end must never call synchronous writeFileAtomic");
  assert.ok(counters.asyncWrites >= 32 * 11, "round_end must queue async profile writes for all 32 players");

  // 3. Measure player_disconnect with dirty economy + playtimeSec -> exactly 1 write.
  const disconnectLatencies = [];
  const samplePlayer = players[0];
  economy.addCredits(samplePlayer.id, 77, "bonus", false);
  economy.addXp(samplePlayer.id, 250, "bonus");
  const expectedCredits = economy.getCredits(samplePlayer.id);
  const expectedXp = economy.getXp(samplePlayer.id);
  const expectedLevel = economy.getLevel(samplePlayer.id);
  const profileBefore = profiles.getLoadedProfile(samplePlayer.id);
  const expectedPlaytime = profileBefore.playtimeSec;
  const targetRel = `addons/reze/data/profiles/${profileBefore.profileId}.json`;

  counters.syncWrites = 0;
  counters.asyncWrites = 0;
  counters.writesByPath.clear();
  const td0 = performance.now();
  nativeBus.emit("player_disconnect", { playerId: samplePlayer.id });
  disconnectLatencies.push(performance.now() - td0);

  assert.equal(counters.syncWrites, 0, "player_disconnect must not block on synchronous writeFileAtomic");
  assert.equal(
    counters.writesByPath.get(targetRel),
    1,
    "player_disconnect with dirty economy must emit exactly one profile write"
  );

  // Drain and verify durable .json and .bak on real disk.
  rezeMock.server.flushFileWrites();
  const persisted = JSON.parse(fs.readFileSync(resolveRel(targetRel), "utf8"));
  assert.equal(persisted.economy.credits, expectedCredits);
  assert.equal(persisted.economy.xp, expectedXp);
  assert.equal(persisted.economy.level, expectedLevel);
  assert.equal(persisted.playtimeSec, expectedPlaytime);
  assert.ok(
    fs.existsSync(resolveRel(`${targetRel}.bak`)),
    "durable .bak file must exist on disk after queue drain"
  );
  JSON.parse(fs.readFileSync(resolveRel(`${targetRel}.bak`), "utf8"));

  // 4. Verify map_end and snapshotProfiles deduplicate dirty-economy writes and drain synchronously.
  const mapEndPlayer = players[1];
  const mapEndProfile = profiles.getLoadedProfile(mapEndPlayer.id);
  const mapEndRel = `addons/reze/data/profiles/${mapEndProfile.profileId}.json`;
  economy.addCredits(mapEndPlayer.id, 33, "bonus", false);
  const expectedMapEndCredits = economy.getCredits(mapEndPlayer.id);
  counters.writesByPath.clear();
  const flushesBefore = counters.flushes;
  nativeBus.emit("map_end");
  assert.ok(counters.flushes > flushesBefore, "map_end must drain async file writes");
  assert.equal(
    counters.writesByPath.get(mapEndRel),
    1,
    "map_end with dirty economy must emit exactly one profile write"
  );
  const mapEndPersisted = JSON.parse(fs.readFileSync(resolveRel(mapEndRel), "utf8"));
  assert.equal(mapEndPersisted.economy.credits, expectedMapEndCredits);

  economy.addCredits(mapEndPlayer.id, 44, "bonus", false);
  const expectedSnapCredits = economy.getCredits(mapEndPlayer.id);
  counters.writesByPath.clear();
  const flushesBeforeSnap = counters.flushes;
  profiles.snapshotProfiles();
  assert.ok(counters.flushes > flushesBeforeSnap, "snapshotProfiles must drain async file writes");
  assert.equal(
    counters.writesByPath.get(mapEndRel),
    1,
    "snapshotProfiles with dirty economy must emit exactly one profile write"
  );
  const snapPersisted = JSON.parse(fs.readFileSync(resolveRel(mapEndRel), "utf8"));
  assert.equal(snapPersisted.economy.credits, expectedSnapCredits);

  const maxMs = Number(process.env.REZE_BENCH_MAX_MS || 1.0);
  const medTickMs = median(tick10sLatencies);
  const medRoundEndMs = median(roundEndLatencies);
  const medDisconnectMs = median(disconnectLatencies);

  assert.ok(medTickMs < maxMs, `tick_1hz median ${medTickMs.toFixed(3)}ms >= ${maxMs}ms`);
  assert.ok(medRoundEndMs < maxMs, `round_end median ${medRoundEndMs.toFixed(3)}ms >= ${maxMs}ms`);
  assert.ok(medDisconnectMs < maxMs, `player_disconnect median ${medDisconnectMs.toFixed(3)}ms >= ${maxMs}ms`);

  console.log(
    `PASS: bench_sync_profile_writes (tick_1hz=${medTickMs.toFixed(3)}ms, round_end_32p=${medRoundEndMs.toFixed(3)}ms, disconnect=${medDisconnectMs.toFixed(3)}ms)`
  );
} finally {
  await worker.terminate();
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
