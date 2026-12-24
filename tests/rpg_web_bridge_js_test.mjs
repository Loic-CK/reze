import assert from "node:assert/strict";
import { eventBus, moduleLoader } from "./reze_vm_fixture.mjs";

const bus = eventBus();
const root = "addons/reze/data/rpg_bridge";
const sessions = root + "/sessions";
const pathFor = token => sessions + "/" + token + ".json";
const files = new Map();
const errors = [], messages = [], menus = [], mutations = [], auth = [];
const options = {};
let enabled = true, download = "", serial = 0, polls = 0, finished = 0;
const profile = { profileId: "a", economy: { level: 4, xp: 10, credits: 6 },
  featsUnlocked: ["door"], account: { username: "Ann" } };
let current = profile;
let html;
const player = {
  connected: true, userId: 11, ip: "[::ffff:192.0.2.7]:1234",
  chat: text => messages.push(text), showMotd: (_, content) => { html = content; },
};
const server = {
  mapName: "ze_dock", getCvarString: () => download,
  error: msg => errors.push(msg),
  randomHex: n => (++serial).toString(16).padStart(n * 2, "0"),
  listDir(dir) {
    return [...files.keys()].filter(path => path.slice(0, path.lastIndexOf("/")) === dir)
      .map(path => path.slice(dir.length + 1));
  },
  readFile(path) {
    if (!files.has(path) || files.get(path) === null) throw new Error("unreadable");
    return files.get(path);
  },
  deleteFile: path => files.delete(path),
  writeFileAtomic(path, body) { files.set(path, body); },
};
function mutation(action) {
  return (...args) => {
    mutations.push([action, ...args]);
    if (args[1] === "broken") throw new Error("tree unavailable");
    return { ok: true, reason: action };
  };
}
const load = moduleLoader({
  reze: {
    server, on: bus.on, players: { byId: id => id === 1 ? player : null },
    perf: { begin: () => ++polls, end: token => { assert.equal(token, polls); finished++; } },
  },
  "core/config.js": { get: (key, fallback) => options[key] ?? fallback },
  "core/i18n.js": { t: (_, key) => key },
  "modules/economy.js": { getNextLevelXp: () => 400 },
  "modules/profiles.js": {
    getProfile: id => id === 1 ? current : null,
    isProfileLocked: () => false, getLeaderboard: key => [key],
    async registerAccountAsync(...args) { auth.push(args); return { ok: true }; },
    async loginAccountAsync(id, username, password) {
      auth.push([id, username, password]);
      if (username === "error") throw new Error("offline");
      if (username !== "Ann") return { ok: false, reason: "denied" };
      return { ok: true, profile: current };
    },
    async registerProfileAccountAsync(...args) { auth.push(args); return { ok: true }; },
    async verifyAccountLoginAsync(username) { return { ok: username === "Ann", profile }; },
  },
  "addons/rpg/config.js": {
    getFeatDefs: () => [{ id: "door" }], getRpgConfig: () => ({ respec: {} }),
    isRpgEnabled: () => enabled, num: (value, fallback) => value ?? fallback,
  },
  "addons/rpg/menu.js": { openRpgMenu: (...args) => { menus.push(args); return true; } },
  "addons/rpg/progression.js": {
    allocateNode: mutation("allocate"), refundNode: mutation("refund"), respecTree: mutation("respec"),
    ensureProfileShape() {}, canRespecNow: () => ({ ok: true }),
    getFeatProgress: () => 3, treeSnapshot: (_, tree) => ({ tree }),
    respecApCost: (_, type) => type === "full" ? 50 : 10,
  },
});
const web = await load("addons/rpg/web.js");
const origin = ip => web.resolveWebBaseUrl({ ip });
const live = root + "/web_base_url.txt";
assert.equal(origin("localhost"), "http://127.0.0.1:8080");
download = "http://10.0.0.5:8081/maps";
assert.equal(origin("[::1]:2345"), "http://127.0.0.1:8081");
assert.equal(origin(player.ip), "");
assert.equal(web.createWebSession(1), null);
assert.equal(web.openRpgMotd(1), true);
assert.deepEqual(menus, [[1, "root", 0]]);
options["rpg.web.allow_http_ip"] = true;
assert.equal(origin(player.ip), "http://10.0.0.5:8081");
download = "http://cdn.example:8080/maps";
assert.equal(origin(player.ip), "");
files.set(live, "http://localhost:8080/assets");
assert.equal(origin("loopback"), "http://localhost:8080");
assert.equal(origin(player.ip), "http://cdn.example:8080");
options["rpg.web.allow_http_ip"] = false;
files.set(live, "https://live.example/files");
assert.equal(origin(player.ip), "https://live.example");
options["rpg.web.base_url"] = 'https://web.example/a&"<b>///';
assert.equal(web.openRpgMotd(9), false);
enabled = false;
assert.equal(web.openRpgMotd(1), false);
assert.equal(messages.at(-1), "rpg.disabled");
enabled = true;
assert.equal(web.openRpgMotd(1), true);
assert.match(html, /a&amp;&quot;&lt;b&gt;\/rpg#t=/);
assert.ok(html.includes("\\u003cb>"));
assert.equal(messages.at(-1), "rpg.web_opened");
assert.equal(web.buildWebSnapshot(9), null);
assert.equal(web.createWebSession(9), null);
const session = web.createWebSession(1);
assert.ok(html.includes(session.token));
assert.equal(serial, 1);
const saved = JSON.parse(files.get(pathFor(session.token)));
assert.equal(saved.clientIp, "192.0.2.7");
assert.equal(saved.snapshot.profile.economy.nextLevelXp, 400);
assert.equal(saved.snapshot.respec.fullCostAp, 50);
assert.equal(saved.snapshot.feats[0].progress, 3);
assert.equal(saved.snapshot.zombie.tree, "zombie");
assert.deepEqual(saved.snapshot.leaderboard.bosses, ["bosses"]);

files.set(sessions + "/expired.json", '{"expiresAt":1}');
files.set(sessions + "/broken.json", "{");
files.set(sessions + "/valid.json", JSON.stringify({ expiresAt: session.expiresAt }));
files.set(root + "/req_short.json", "{}");
files.set(root + "/req_readfail.json", null);
web.registerRpgWebListeners();
web.registerRpgWebListeners();
bus.emit("tick_10hz");
bus.emit("tick_10hz");
assert.equal(polls, 1);
assert.equal(files.has(root + "/req_readfail.json"), false);
assert.ok(files.has(root + "/req_short.json"));
assert.deepEqual(server.listDir(sessions), [session.token + ".json", "valid.json"]);

let token = session.token;
async function request(action, extra = {}) {
  const req = root + "/req_12345678.json";
  const res = root + "/res_12345678.json";
  files.delete(res);
  files.set(req, action === null ? "{" : JSON.stringify({ action, token, ...extra }));
  web.pollWebBridge();
  assert.ok(!files.has(req));
  await new Promise(resolve => setImmediate(resolve));
  return JSON.parse(files.get(res));
}
const invalid = { ok: false, reason: "invalid_or_expired_session", snapshot: null };
assert.equal((await request(null)).reason, "bad_request");
assert.deepEqual(await request("refresh", { token: "missing" }), invalid);
player.connected = false;
assert.deepEqual(await request("allocate"), invalid);
player.connected = true;
assert.equal((await request("unknown")).reason, "unknown_action");
assert.equal((await request("refresh")).reason, "refreshed");
current = { ...profile, profileId: "b" };
for (const action of ["allocate", "refresh", "refund", "respec"]) {
  assert.equal((await request(action)).reason, "profile_mismatch");
}
assert.deepEqual(mutations, []);
current = profile;
for (const action of ["allocate", "refund", "respec"]) {
  assert.equal((await request(action, { treeKey: "zombie", nodeId: "claw" })).ok, true);
}
assert.deepEqual(mutations, [
  ["allocate", 1, "zombie", "claw"], ["refund", 1, "zombie", "claw"], ["respec", 1, "zombie"],
]);
assert.equal((await request("allocate", { treeKey: "broken" })).reason, "internal_error");
assert.equal((await request("login", { username: "error" })).reason, "internal_error");
assert.equal(errors.length, 2);
const denied = await request("login", { username: "unknown" });
assert.equal(denied.reason, "denied");
assert.equal(denied.newToken, undefined);

const credentials = { username: "Ann", password: "fixture" };
async function rotate(action) {
  const old = token;
  const response = await request(action, credentials);
  assert.equal(response.ok, true);
  token = response.newToken;
  assert.match(token, /^[a-f0-9]{48}$/);
  assert.ok(!files.has(pathFor(old)));
  assert.ok(files.has(pathFor(token)));
  assert.deepEqual(await request("refresh", { token: old }), invalid);
}
await rotate("register");
assert.deepEqual(auth.at(-1), [1, "Ann", "fixture"]);
current = { ...profile, profileId: "b" };
await rotate("login");
assert.equal(JSON.parse(files.get(pathFor(token))).profileId, "b");
const pending = request("login", credentials);
player.userId++;
assert.deepEqual(await pending, invalid);
bus.emit("player_disconnect", { playerId: 1 });
assert.ok(!files.has(pathFor(token)));
assert.deepEqual(await request("refresh"), invalid);

player.bot = true;
assert.equal(web.openRpgMotd(1), false);
token = web.createWebSession(1).token;
assert.equal(JSON.parse(files.get(pathFor(token))).clientIp, "127.0.0.1");
await rotate("register");
assert.deepEqual(auth.at(-1), ["b", "Ann", "fixture"]);
assert.equal((await request("login")).reason, "login_failed");
await rotate("login");
const interrupted = request("login", credentials);
web.cleanupRpgWebSessions();
assert.deepEqual(await interrupted, invalid);
assert.ok(!files.has(pathFor(token)));
assert.equal(polls, finished);
bus.assertEmpty();
console.log("PASS: rpg_web_bridge_js");
