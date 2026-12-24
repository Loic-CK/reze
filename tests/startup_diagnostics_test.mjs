import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const core = new URL("../native/scripts/core/", import.meta.url);
const files = new Map();
const directories = new Map();
const settings = new Map();
const server = {
  fileExists: (path) => files.has(path),
  readFile: (path) => files.get(path),
  listDir: (path) => directories.get(path) ?? [],
};

function synthetic(exports) {
  return new vm.SyntheticModule(Object.keys(exports), function () {
    for (const [key, value] of Object.entries(exports)) this.setExport(key, value);
  });
}

const modules = new Map([["reze", synthetic({ server })]]);
function load(specifier, parent) {
  if (modules.has(specifier)) return modules.get(specifier);
  const url = new URL(specifier, parent?.identifier ?? core);
  if (!modules.has(url.href)) {
    modules.set(url.href, new vm.SourceTextModule(fs.readFileSync(url, "utf8"), {
      identifier: url.href,
    }));
  }
  return modules.get(url.href);
}

// Keep the real overlay rules, but bypass schema validation to test raw bot targets.
const config = load("./config.js");
await config.link(load);
await config.evaluate();
const { CONFIG_DIRS, DOMAINS, SAFE_LOCAL_CUSTOM_RE } = config.namespace;
modules.set("./config.js", synthetic({
  CONFIG_DIRS, DOMAINS, SAFE_LOCAL_CUSTOM_RE,
  get: (key, fallback) => settings.get(key) ?? fallback,
}));
const diagnostics = load("./startup_diagnostics.js");
await diagnostics.link(load);
await diagnostics.evaluate();
const { collectActiveLocalOverlays, countConfiguredAdmins, getEffectiveBotsTarget } =
  diagnostics.namespace;

assert.deepEqual(collectActiveLocalOverlays("ZE_Test", "EN"), []);
const [first, second] = CONFIG_DIRS;
for (const dir of CONFIG_DIRS) files.set(`${dir}/core.local.json`, "{}");
files.set(`${first}/maps/ze_test.local.json`, "{}");
files.set(`${second}/lang/en.local.json`, "{}");
files.set(`${second}/bots.local.json`, "{}");
directories.set(`${first}/custom`, ["a.local.json", "../bad.local.json", "base.json", null]);
directories.set(`${second}/custom`, ["B.local.json", "a.local.json", "bad.name.local.json"]);
assert.deepEqual(collectActiveLocalOverlays(" ZE_Test ", " EN "), [
  "bots.local.json",
  "core.local.json",
  "custom/B.local.json",
  "custom/a.local.json",
  "lang/en.local.json",
  "maps/ze_test.local.json",
]);

const users = "addons/amxmodx/configs/users.ini";
settings.set("admin.steamids", ["STEAM_0:1:1"]);
settings.set("admin.admins", ["STEAM_0:1:2", " steam_0:1:2 ", " "]);
files.set(users, 'steam_0:1:1 "" a ce');
assert.equal(countConfiguredAdmins(), 1, "steamids takes precedence");
files.delete(users);
settings.delete("admin.steamids");
assert.equal(countConfiguredAdmins(), 1, "fallback deduplicates normalized IDs");

files.set(users, `
  ; ignored a b
  // ignored a b
  # ignored a b
  incomplete password
  empty password ""
  default password z
`);
assert.equal(countConfiguredAdmins(), 1, "invalid and commented entries are ignored");
files.set(users, `
  steam_0:1:2 "" a e
  192.0.2.1 "" a e
  Alice password a
  ALICE password b
  Guest "" a e
`);
assert.equal(countConfiguredAdmins(), 3, "Steam ID, IP and passworded name");
files.set("addons/reze/configs/users.ini", 'Alice "" a ce\nAlice "" a de');
assert.equal(countConfiguredAdmins(), 5, "Steam, IP and name identities remain distinct");
settings.set("admin.allow_name_no_password", true);
assert.equal(countConfiguredAdmins(), 6, "passwordless name enabled");

assert.equal(getEffectiveBotsTarget(), 15);
for (const [raw, expected] of [[NaN, 15], [Infinity, 15], [-Infinity, 15], [-1, 0], [9.8, 9], [33, 32]]) {
  settings.set("bots.target_total", raw);
  assert.equal(getEffectiveBotsTarget(), expected, String(raw));
}

console.log("PASS: startup_diagnostics");
