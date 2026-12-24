import assert from "node:assert/strict";
import { setImmediate as settle } from "node:timers/promises";
import { eventBus, moduleLoader } from "./reze_vm_fixture.mjs";

const load = moduleLoader({
  reze: {},
  "core/i18n.js": { t: (id, key, args) => ({ recipient: id, key, ...args }) },
});
const { createProfileAccountApi } = await load("modules/profiles/auth.js");
const { registerProfileRuntime } = await load("modules/profiles/runtime.js");
const { makeDefaultProfile, isSafeProfileId, MAX_TOKEN_HASHES } = await load("modules/profiles/schema.js");

const password = "first pass";
const replacement = "second pass";
const hash = (pass, salt, rounds) => [pass, salt, rounds].join("|");

function fixture() {
  let nonce = 0;
  const clock = { now: 100 };
  const index = { byUsername: {}, byTokenHash: {} };
  const saved = [], commands = [], loaded = [], economies = [], chat = [];
  const players = ["Anna", "Ann", "Relay"].map((name, i) => ({
    id: i + 1, userId: 41 + i, connected: true, hltv: i === 2, name,
    ip: "192.0.2.1:1234", authId: "STEAM_0:1:" + (100 + i),
    clientCommand: (cmd) => commands.push([i + 1, cmd]),
    chat: (msg) => chat.push(msg),
  }));
  const profiles = new Map(players.map(p => ["p" + p.id, makeDefaultProfile("p" + p.id, p.name)]));
  const slots = new Map([[1, "p1"], [2, "p2"]]);
  const bySlot = id => profiles.get(slots.get(id));
  const server = {
    randomHex: n => (++nonce).toString(16).padStart(n * 2, "0"),
    sha256: token => "digest-" + token,
    hashPassword: hash,
    hashPasswordPbkdf2: hash,
    hashPasswordPbkdf2Async: async (...args) => hash(...args),
  };
  const deps = {
    reze: { server, players: { byId: id => players[id - 1], all: () => players } },
    getIndex: () => index,
    markIndexDirty: () => { index.dirty = true; },
    nowSec: () => clock.now,
    autoLoginKey: () => "_account",
    minPasswordLen: () => 6,
    isSafeProfileId,
    createOrLoadProfileById: pid => profiles.get(pid),
    getCachedProfile: pid => profiles.get(pid),
    loadProfileFile: () => null,
    markDirty: pid => { profiles.get(pid).dirty = true; },
    saveProfileNow: profile => saved.push(structuredClone(profile)),
    resolvePlayerProfile: p => bySlot(p.id),
    getProfileForPlayerId: bySlot,
    bindSlot: (id, pid) => slots.set(id, pid),
    reloadPlayerEconomy: id => economies.push(id),
    emitProfileLoaded: (...args) => loaded.push(args),
  };
  return {
    api: createProfileAccountApi(deps), deps, players, slots, server, clock, index,
    saved, commands, loaded, economies, chat, profile: bySlot(1), player: players[0],
  };
}

function failed(result, reason) {
  assert.equal(result.ok, false);
  assert.match(result.reason, reason);
}

function checkCredentials(f, pass) {
  const account = f.profile.account;
  assert.equal(account.kdf, "pbkdf2-sha256");
  assert.equal(account.iterations, 100000);
  assert.match(account.salt, /^[a-f0-9]{32}$/);
  assert.equal(account.passHash, hash(pass, account.salt, 100000));
  assert.deepEqual(f.saved.at(-1).account, structuredClone(account));
}

function checkToken(f, id) {
  const [slot, command] = f.commands.at(-1);
  assert.equal(slot, id);
  const [, token] = /^setinfo "_account" "([0-9a-f]{32})"$/.exec(command);
  const digest = f.server.sha256(token);
  assert.equal(f.profile.account.tokenHashes[0], digest);
  assert.equal(f.index.byTokenHash[digest], "p1");
  assert.equal(f.index.dirty, true);
  return digest;
}

// Run the same observable contract against both public implementations.
for (const suffix of ["", "Async"]) {
  const f = fixture();
  const register = f.api["registerAccount" + suffix];
  const login = f.api["loginAccount" + suffix];
  const change = f.api["changePassword" + suffix];
  const reset = f.api["resetPassword" + suffix];
  for (const flags of [{ bot: true }, { connected: false }, { hltv: true }]) {
    const original = { ...f.player, bot: false };
    Object.assign(f.player, flags);
    failed(await register(1, "Alice", password), /no connected player/);
    failed(await login(1, "Alice", password), /no connected player/);
    Object.assign(f.player, original);
  }
  failed(await change(1, password, replacement), /no_account/);
  failed(await register(1, "a b", password), /username must/);
  failed(await register(1, "Alice", "tiny"), /too short/);
  // A stale name entry is insufficient proof of a registered account.
  f.profile.account.username = "OldName";
  f.index.byUsername.oldname = "p1";
  failed(await login(1, "OldName", password), /invalid username or password/);
  const randomHex = f.server.randomHex;
  delete f.server.randomHex;
  await assert.rejects(async () => register(1, "Alice", password), /CSPRNG unavailable/);
  assert.equal(f.saved.length, 0);
  f.server.randomHex = randomHex;
  assert.ok((await register(1, " Alice ", password)).ok);
  assert.equal(f.profile.account.username, "Alice");
  assert.deepEqual(f.index.byUsername, { alice: "p1" });
  checkCredentials(f, password);
  const first = checkToken(f, 1);
  failed(await register(1, "Other", password), /already registered/);
  failed(await register(2, "ALICE", password), /already taken/);

  failed(await login(2, "missing", password), /invalid username or password/);
  for (let n = 0; n < 4; n++) {
    failed(await login(2, "alice", "wrong"), /invalid username or password/);
    f.clock.now++;
  }
  assert.equal(f.api.getLoginLockRemaining(2, "192.0.2.1:2345"), 29);
  assert.equal(f.api.getLoginLockRemaining(1, f.player.ip), 0);
  failed(await login(2, "Alice", password), /try again in 29s/);
  assert.equal(f.slots.get(2), "p2");
  assert.equal(f.commands.length, 1);
  f.clock.now += 29;
  assert.ok((await login(2, "ALICE", password)).ok);
  assert.equal(f.slots.get(2), "p1");
  assert.deepEqual(f.loaded, [[2, "p1"]]);
  assert.deepEqual(f.economies, [2]);
  assert.equal(f.profile.lastName, "Ann");
  assert.ok(f.profile.authIds.includes(f.players[1].authId));
  checkToken(f, 2);
  for (let i = 1; i < MAX_TOKEN_HASHES; i++) {
    assert.equal(f.index.byTokenHash[first], "p1");
    assert.ok((await login(2, "alice", password)).ok);
  }
  const account = f.profile.account;
  assert.equal(account.tokenHashes.length, MAX_TOKEN_HASHES);
  assert.equal(f.index.byTokenHash[first], undefined);
  assert.deepEqual(new Set(Object.keys(f.index.byTokenHash)), new Set(account.tokenHashes));

  const old = structuredClone(account);
  failed(await change(1, "wrong", replacement), /invalid_password/);
  failed(await change(1, password, "tiny"), /password_too_short_min_6/);
  assert.deepEqual(structuredClone(account), old);
  assert.ok((await change(1, password, replacement)).ok);
  assert.notEqual(account.salt, old.salt);
  checkCredentials(f, replacement);
  const fresh = checkToken(f, 1);
  assert.ok(!old.tokenHashes.includes(fresh));
  assert.deepEqual(Object.keys(f.index.byTokenHash), [fresh]);
  assert.deepEqual([...account.tokenHashes], [fresh]);

  failed(await reset("?", password), /invalid username/);
  failed(await reset("absent", password), /account not found/);
  failed(await reset("alice", "tiny"), /too short/);
  assert.ok((await reset(" ALICE ", password)).ok);
  checkCredentials(f, password);
  assert.deepEqual(f.index.byTokenHash, {});
  assert.equal(account.tokenHashes.length, 0);
  failed(await login(1, "Alice", replacement), /invalid username or password/);

  // Successful verification upgrades a legacy account in storage.
  Object.assign(account, { kdf: "", passHash: hash(password, account.salt, 2000) });
  assert.ok((await login(1, "Alice", password)).ok);
  checkCredentials(f, password);
}

{
  const { api, server, saved } = fixture();
  let release;
  server.hashPasswordPbkdf2Async = (...args) => new Promise(resolve => {
    release = () => resolve(hash(...args));
  });
  const pending = api.registerAccountAsync(1, "Alice", password);
  failed(await api.registerAccountAsync(1, "Bob", password), /auth already in progress/);
  failed(await api.loginAccountAsync(1, "Alice", password), /auth already in progress/);
  failed(await api.changePasswordAsync(1, password, replacement), /auth_in_progress/);
  failed(await api.registerProfileAccountAsync("p1", "Bob", password), /registration already/);
  failed(await api.registerAccountAsync(2, "ALICE", password), /username already taken/);
  assert.equal(saved.length, 0);
  release();
  assert.ok((await pending).ok);
  assert.equal(saved.length, 1);
}

// Change the slot before the worker promise's continuation can run.
for (const method of ["registerAccountAsync", "loginAccountAsync", "changePasswordAsync"]) {
  for (const change of [{ connected: false }, { userId: 999 }]) {
    const f = fixture();
    if (method !== "registerAccountAsync") assert.ok(f.api.registerAccount(1, "Alice", password).ok);
    const args = method === "changePasswordAsync" ? [password, replacement] : ["Alice", password];
    const snapshot = () => structuredClone([f.profile, f.index, f.saved, f.commands, f.loaded, f.economies]);
    const before = snapshot();
    const pending = f.api[method](1, ...args);
    Object.assign(f.player, change);
    failed(await pending, /player[ _]disconnected/);
    assert.deepEqual(snapshot(), before);
    Object.assign(f.player, { connected: true, userId: 41 });
    const worker = f.server.hashPasswordPbkdf2Async;
    f.server.hashPasswordPbkdf2Async = async () => { throw new Error("worker offline"); };
    await assert.rejects(f.api[method](1, ...args), /worker offline/);
    assert.deepEqual(snapshot(), before);
    f.server.hashPasswordPbkdf2Async = worker;
    assert.ok((await f.api[method](1, ...args)).ok);
  }
}

{
  const { api, index } = fixture();
  assert.ok(api.registerAccount(1, "Alice", password).ok);
  const login = api.loginAccountAsync(2, "Alice", password);
  const change = api.changePasswordAsync(1, password, replacement);
  assert.ok(api.resetPassword("alice", replacement).ok);
  failed(await login, /invalid username or password/);
  failed(await change, /password_changed_concurrently/);
  const reset = api.resetPasswordAsync("Alice", password);
  const duplicate = api.resetPasswordAsync("alice", password);
  index.byUsername.alice = "p2";
  failed(await duplicate, /reset already in progress/);
  failed(await reset, /account not found/);
}

{
  const { api, profile, loaded, saved } = fixture();
  assert.ok(api.registerAccount(1, "Alice", password).ok);
  const pending = api.loginAccountAsync(2, "Alice", password);
  for (let i = 0; i < 5; i++) {
    failed(api.loginAccount(2, "Alice", "wrong"), /invalid username or password/);
  }
  failed(await pending, /try again in 30s/);
  assert.deepEqual(loaded, []);

  const reset = api.resetPasswordAsync("Alice", replacement);
  profile.account.username = "";
  failed(await reset, /account not found/);
  assert.equal(saved.length, 1);
}

async function testRuntime() {
  const { deps, player, chat, slots, profile, saved, server } = fixture();
  const native = eventBus(), core = eventBus();
  const consoleCommands = new Map(), lastBoundProfile = new Map();
  const logs = [], errors = [], calls = [], flushes = [];
  let wait = 0, outcome = "ok";
  const operation = name => async (...args) => {
    calls.push([name, ...args]);
    if (outcome === "reject") throw new Error("offline");
    return outcome === "ok" ? { ok: true } : { ok: false, reason: "denied" };
  };
  server.print = msg => logs.push(msg);
  server.error = msg => errors.push(msg);
  const dispose = registerProfileRuntime({
    ...deps, core, slotToProfile: slots, lastBoundProfile,
    reze: {
      ...deps.reze, on: native.on,
      registerCommand: (name, fn) => consoleCommands.set(name, fn),
    },
    registerAccount: operation("register"),
    loginAccount: operation("login"),
    changePassword: operation("changepass"),
    resetPassword: operation("reset"),
    getLoginLockRemaining: () => wait,
    flushAllProfiles: count => flushes.push(count),
    backupAllProfiles: () => ({ ok: true, count: 2, backupDir: "backups" }),
    mergeProfiles: (src, dst) => ({ ok: src === "p1", targetProfileId: dst, reason: "missing" }),
    findProfileByKey: key => key === "p1" ? profile : null,
    isProfileLocked: p => p === profile,
    getLeaderboard: metric => metric === "empty" ? [] : [
      { name: "Ann", level: 2, xp: 11, escapes: 3, infects: 4, bossKills: 5, totalDamage: 6 },
    ],
  });
  function say(args, expected = true) {
    chat.length = 0;
    let cancelled = false;
    native.emit("client_command", {
      player, command: "say_team", args, cancel: () => { cancelled = true; },
    });
    assert.equal(cancelled, expected, args);
  }

  for (const text of ["hello", "/other", "!unknown"]) say(text, false);
  for (const cmd of ["register", "login", "changepass"]) {
    const count = calls.length;
    say("/" + cmd + " Alice");
    assert.equal(chat[0].key, "profiles.usage_" + cmd);
    assert.equal(calls.length, count);
    for (outcome of ["ok", "fail", "reject"]) {
      say("/" + cmd + " Alice first pass");
      assert.deepEqual(calls.at(-1), [cmd, 1, "Alice", password]);
      await settle();
      assert.equal(chat.length, 1);
      assert.equal(chat[0].key, "profiles." + cmd + (outcome === "ok" ? "_ok" : "_fail"));
      if (outcome === "fail") assert.equal(chat[0].reason, "denied");
      if (outcome === "reject") {
        assert.match(chat[0].reason, /offline/);
        assert.ok(errors.at(-1).includes(cmd + " error"));
      }
      say("!" + cmd + " Alice first pass");
      player.connected = false;
      await settle();
      assert.deepEqual(chat, []);
      player.connected = true;
      say("/" + cmd + " Alice first pass");
      player.userId++;
      await settle();
      assert.deepEqual(chat, []);
      player.userId = 41;
    }
  }
  wait = 12;
  const count = calls.length;
  say("/login Alice password");
  assert.deepEqual(chat, [{ recipient: 1, key: "profiles.login_throttled", seconds: 12 }]);
  assert.equal(calls.length, count);

  profile.playtimeSec = 3661;
  for (const [query, pid] of [["", "p1"], ["#42", "p2"], ["1", "p1"], ["ANN", "p2"], ["nn", "p1"]]) {
    say("/profile " + query);
    assert.equal(chat[0].key, "profiles.header");
    assert.equal(chat[0].id, pid);
    assert.equal(chat[2].account.key, pid === "p1" ? "profiles.account_locked" : "profiles.account_unlocked");
    if (pid === "p1") assert.equal(chat[1].playtime, "1h 1m 1s");
    assert.equal(chat[3].key, "profiles.line_career");
  }
  for (const arg of ['""', "#43", "3", "Relay", "missing"]) {
    say("/profile " + arg);
    assert.equal(chat[0].key, "profiles.player_not_found");
  }
  slots.delete(2);
  say("/profile 2");
  assert.equal(chat[0].key, "profiles.no_profile");
  for (const [metric, value] of Object.entries({ escapes: 3, infects: 4, bosses: 5, damage: 6, xp: 11 })) {
    say("/top " + metric);
    assert.equal(chat[1].value, value);
  }
  say("/top empty");
  assert.equal(chat[0].key, "profiles.no_profiles_yet");
  core.emit("show_top_players", { playerId: 1 });
  assert.equal(chat.at(-1).value, 2);

  const run = (name, ...args) => consoleCommands.get("reze_profile_" + name)(args);
  run("backup");
  assert.match(logs.at(-1), /backup ok: 2 profile.*backups/);
  run("merge", "p1", "p2");
  assert.match(logs.at(-1), /ok \(p2\)/);
  run("merge");
  assert.match(logs.at(-1), /failed \(missing\)/);
  run("inspect", "unknown");
  assert.match(logs.at(-1), /not found/);
  run("inspect", "p1");
  assert.equal(JSON.parse(logs.at(-1)).profileId, "p1");
  for (outcome of ["ok", "fail", "reject"]) {
    run("resetpass", "Alice", "first", "pass");
    await settle();
    assert.deepEqual(calls.at(-1), ["reset", "Alice", password]);
    assert.match(logs.at(-1), { ok: /'Alice': ok/, fail: /failed .*denied/, reject: /failed .*offline/ }[outcome]);
  }

  let cancellations = 0;
  const event = { playerId: 1, cancel: () => cancellations++ };
  core.emit("econ_load_pre", event);
  assert.equal(event.credits, profile.economy.credits);
  for (let n = 0; n < 10; n++) core.emit("tick_1hz");
  assert.equal(profile.playtimeSec, 3671);
  native.emit("player_disconnect", event);
  assert.equal(slots.has(1), false);
  assert.equal(lastBoundProfile.get(1), "p1");
  core.emit("econ_save_pre", { ...event, credits: 12.9, xp: 7.5, level: 0 });
  assert.equal(lastBoundProfile.size, 0);
  assert.deepEqual(saved.at(-1).economy, { credits: 12, xp: 7, level: 1 });
  assert.equal(cancellations, 2);
  // A late save with no binding must leave the disconnected slot alone.
  player.connected = false;
  core.emit("econ_save_pre", { ...event, credits: 99 });
  assert.equal(cancellations, 2);
  assert.equal(profile.economy.credits, 12);
  player.connected = true;
  lastBoundProfile.set(1, "p1");
  native.emit("player_putinserver", player);
  assert.equal(lastBoundProfile.size, 0);
  native.emit("map_end");
  assert.deepEqual(flushes, [6, 0]);
  dispose();
  dispose();
  native.assertEmpty();
  core.assertEmpty();
}

await testRuntime();
console.log("PASS: profiles_auth_runtime");
