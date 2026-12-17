import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { register } from "node:module";
import { fileURLToPath } from "node:url";
import { createMockPlayer, createRezeMock, CsTeam } from "../scripts/modder/mock_reze.mjs";

register("../scripts/modder/loader.mjs", import.meta.url);

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");
const LANGS = ["en", "es", "pt", "tr", "ro", "fr"];

function createI18nHarness() {
  const mock = createRezeMock({ mapName: "ze_i18n_test", gameTime: 100.0 });
  const globalChats = [];

  for (const fn of ["core.json", "weapons.json", "classes.json", "items.json", "rpg.json", "bots.json", "retention.json"]) {
    const raw = fs.readFileSync(path.join(REPO_ROOT, "configs/reze", fn), "utf8");
    mock.addVirtualFile(`addons/reze/configs/${fn}`, raw);
  }
  for (const lang of LANGS) {
    const raw = fs.readFileSync(path.join(REPO_ROOT, "configs/reze/lang", `${lang}.json`), "utf8");
    mock.addVirtualFile(`addons/reze/configs/lang/${lang}.json`, raw);
  }

  mock.server.realTime = 100.0;
  mock.server.apiVersions = { rehldsMajor: 3, rehldsMinor: 14, regameMajor: 5, regameMinor: 28 };
  mock.server.writeFileAtomic = (p, c) => mock.server.writeFile(p, c);
  mock.server.deleteFile = (p) => mock._files.delete(p);
  mock.server.sha256 = (s) => `sha256_${s}`;
  mock.hud = {
    chat(_id, msg) { globalChats.push(String(msg ?? "")); },
    centerText() {}, hud() {}, dhud() {}, barTime2() {}, scenarioIcon() {},
    statusIcon() {}, money() {}, screenFade() {}, screenShake() {}, statusText() {}, deathMessage() {},
  };
  mock.semiclip = { setMode() {}, getMode: () => "humans", setPlayerTeam() {} };
  mock.physics = { setFastBhop() {}, isFastBhop: () => false, setNoJumpSlowdown() {}, isNoJumpSlowdown: () => false, setDoubleJump() {} };
  mock.hide = { setMode() {}, getMode: () => ({ mode: "off", radius: 0 }), refresh() {} };
  mock.bsp = { getMapData: () => ({ valid: false, bspVersion: 30, entities: [], objectives: [], parseTimeMs: 0 }) };

  function makePlayer(opts) {
    const p = createMockPlayer(opts);
    p.userId = opts.id;
    p.ip = opts.ip || `10.0.0.${opts.id}`;
    p.hltv = Boolean(opts.hltv ?? false);
    p.origin = { x: 0, y: 0, z: 0 };
    p.velocity = { x: 0, y: 0, z: 0 };
    p.viewAngles = { x: 0, y: 0, z: 0 };
    p.infoKeys = {};
    p.getInfoKey = (k) => p.infoKeys[k] || "";
    p.hasItem = () => true;
    p.removeAllItems = () => true;
    p.forceJoinTeam = () => true;
    p.resetMaxSpeed = () => {};
    p.setNightVision = () => {};
    p.statusText = (_i, msg) => p.hudLog.push({ kind: "statusText", msg: String(msg ?? "") });
    p.statusIcon = () => {};
    p.barTime2 = () => {};
    p.money = () => {};
    return p;
  }

  return { mock, globalChats, makePlayer };
}

const harness = createI18nHarness();
globalThis.__REZE_MOCK__ = harness.mock;

const cfg = await import("../native/scripts/core/config.js");
const commands = await import("../native/scripts/core/commands.js");
const core = await import("../native/scripts/core/engine.js");
const i18n = await import("../native/scripts/core/i18n.js");
const profiles = await import("../native/scripts/modules/profiles.js");
const economy = await import("../native/scripts/modules/economy.js");
const admin = await import("../native/scripts/modules/admin.js");
const classes = await import("../native/scripts/modules/classes.js");
const director = await import("../native/scripts/modules/director.js");
const shop = await import("../native/scripts/modules/shop.js");
const hud = await import("../native/scripts/modules/hud.js");
const mapvote = await import("../native/scripts/addons/mapvote.js");
const retention = await import("../native/scripts/addons/retention.js");
const sdk = await import("../native/scripts/sdk/index.js");

cfg.loadConfig();
assert.deepEqual(cfg.getDiagnostics(), [], "core.json with i18n section validates cleanly");

core.initCore();
commands.initCommands();
profiles.initProfiles();
i18n.initI18n({ commands, core, profiles });
economy.initEconomy();
admin.initAdmin();
classes.initClasses();
director.initDirector();
shop.initShop();
hud.initHud();
mapvote.initMapVote();
retention.initRetention();

const p1 = harness.makePlayer({ id: 1, name: "Mateo", authId: "STEAM_0:0:101", team: CsTeam.CT });
const p2 = harness.makePlayer({ id: 2, name: "Emre", authId: "STEAM_0:0:202", team: CsTeam.CT });
harness.mock._players.push(p1, p2);
for (const p of [p1, p2]) {
  harness.mock.emit("player_connect", p);
  harness.mock.emit("player_putinserver", p);
}

// 1. Default English output & interpolation
assert.equal(i18n.getDefaultLang(), "en");
assert.deepEqual(i18n.getEnabledLangs(), LANGS);
assert.equal(i18n.t(p1.id, "hud.level_up", { level: 5 }), "LEVEL UP! Reached Level 5");
assert.equal(i18n.t("es", "hud.level_up", { level: 5 }), "SUBISTE DE NIVEL! Nivel 5");
assert.equal(i18n.t("pt", "hud.level_up", { level: 5 }), "SUBIU DE NIVEL! Nivel 5");
assert.equal(i18n.t("tr", "hud.level_up", { level: 5 }), "SEVIYE ATLADIN! Seviye 5");
assert.equal(i18n.t("ro", "hud.level_up", { level: 5 }), "NIVEL NOU! Ai ajuns la Nivelul 5");
assert.equal(i18n.t("fr", "hud.level_up", { level: 5 }), "NIVEAU SUPERIEUR ! Niveau 5");
assert.equal(i18n.t("en", "shop.cooldown_chat", { item: "Antidote", seconds: 0 }), "^4[ReZE]^1 ^3Antidote^1 is on cooldown (^30s^1 remaining).");
assert.equal(i18n.t("en", "missing.key.xyz"), "missing.key.xyz");
const englishProfileAccount = i18n.t("en", "profiles.line_account", {
  account: "unlocked", humanSp: 3, humanNodes: 2, zombieSp: 4, zombieNodes: 5,
});
assert.equal(
  englishProfileAccount,
  "^1 Account: ^3unlocked^1 | SP human ^43^1 (2 nodes) | zombie ^44^1 (5 nodes)",
  "English profile account output stays unchanged"
);
assert.ok(Buffer.byteLength(englishProfileAccount, "utf8") <= 185);
const englishProfileCareer = i18n.t("en", "profiles.line_career", {
  escapes: 10, kills: 12, headshots: 3, assists: 4, infects: 5,
  bestInfects: 6, bosses: 7, damage: 8, feats: 9,
});
assert.equal(
  englishProfileCareer,
  "^1 Career: escapes ^410^1 | kills ^412^1 (HS ^43^1) | assists ^44^1 | infects ^45^1 (best ^46^1) | bosses ^47^1 | dmg ^48^1 | feats ^49^1",
  "English profile career output stays unchanged"
);
assert.ok(Buffer.byteLength(englishProfileCareer, "utf8") <= 185);

// 2. Prototype-pollution safety
harness.mock.addVirtualFile(
  "addons/reze/configs/lang/es.local.json",
  '{"__proto__":{"polluted":"yes"},"constructor":{"bad":"1"},"custom":{"hello":"Hola {name}!","__proto__":"nope"}}'
);
cfg.reloadConfig();
assert.equal(({}).polluted, undefined, "Object.prototype must never be polluted");
assert.equal(i18n.t("es", "toString"), "toString");
assert.equal(i18n.t("es", "__proto__"), "__proto__");
assert.equal(i18n.t("es", "constructor"), "constructor");
assert.equal(i18n.t("es", "custom.hello", { name: "Mateo" }), "Hola Mateo!");

// 3. Fallback chain: player.lang -> core.i18n.default_lang -> "en" -> key
harness.mock.addVirtualFile(
  "addons/reze/configs/core.local.json",
  JSON.stringify({ i18n: { default_lang: "es", allow_player_override: true, enabled_langs: LANGS } })
);
harness.mock.addVirtualFile(
  "addons/reze/configs/lang/en.local.json",
  JSON.stringify({ fallback_test: { en_only: "Only in EN", es_only: "EN version" } })
);
harness.mock.addVirtualFile(
  "addons/reze/configs/lang/es.local.json",
  JSON.stringify({ fallback_test: { es_only: "Version ES" } })
);
cfg.reloadConfig();
assert.equal(i18n.getDefaultLang(), "es");
assert.equal(i18n.t({ lang: "tr" }, "fallback_test.es_only"), "Version ES", "player lang -> default_lang");
assert.equal(i18n.t({ lang: "tr" }, "fallback_test.en_only"), "Only in EN", "player lang -> default_lang -> en");
assert.equal(i18n.t({ lang: "tr" }, "fallback_test.nowhere"), "fallback_test.nowhere", "missing key -> key");

// Restore default core.local.json & remove temp local overrides
harness.mock._files.delete("addons/reze/configs/core.local.json");
harness.mock._files.delete("addons/reze/configs/lang/en.local.json");
harness.mock._files.delete("addons/reze/configs/lang/es.local.json");
cfg.reloadConfig();
assert.equal(i18n.getDefaultLang(), "en");

// 4. /lang command, interactive menu, invalid code, and profile persistence across reconnect
const menusBefore = p1.menus.length;
harness.mock.emit("client_command", {
  player: p1, command: "say", args: '"/lang"', cancelled: false, cancel() { this.cancelled = true; },
});
assert.equal(p1.menus.length, menusBefore + 1, "/lang opens language selector menu");
const langMenu = p1.menus.at(-1);
assert.equal(langMenu.spec.items.length, 6, "all 6 languages listed in /lang menu");
assert.match(langMenu.spec.items[0].label, /\[Active\]/);
langMenu.cb(1, "pt");
assert.equal(i18n.getPlayerLang(p1.id), "pt", "selecting menu item updates player language");

// Direct `/lang es` + invalid code check
p1.chatLog.length = 0;
harness.mock.emit("client_command", {
  player: p1, command: "say", args: '"/lang es"', cancelled: false, cancel() { this.cancelled = true; },
});
assert.equal(i18n.getPlayerLang(p1.id), "es");
assert.match(p1.chatLog.at(-1), /Espanol \(ES\)/);

p1.chatLog.length = 0;
harness.mock.emit("client_command", {
  player: p1, command: "say", args: '"/lang zz"', cancelled: false, cancel() { this.cancelled = true; },
});
assert.equal(i18n.getPlayerLang(p1.id), "es", "invalid lang keeps previous choice");
assert.match(p1.chatLog.at(-1), /Idioma no valido/);

// Profile persistence across disconnect + reconnect
const prof1 = profiles.getProfileForPlayerId(p1.id);
assert.equal(prof1.lang, "es", "profile.lang persisted immediately");
profiles.flushAllProfiles(0);
harness.mock.emit("player_disconnect", { playerId: p1.id });
assert.equal(i18n.getPlayerLang(p1.id), "en", "disconnected slot clears in-memory cache");
harness.mock.emit("player_putinserver", p1);
profiles.resolvePlayerProfile(p1);
assert.equal(i18n.getPlayerLang(p1.id), "es", "reconnected player restores profile.lang");

// 5. Mixed-language broadcastChat + localized HUD/shop/mapvote/retention output
assert.equal(i18n.setPlayerLang(p2.id, "tr"), true);
p1.chatLog.length = 0;
p2.chatLog.length = 0;
harness.globalChats.length = 0;
i18n.broadcastChat("director.button_by", { name: "Mateo", label: "Bridge Gate" });
assert.equal(harness.globalChats.length, 0, "mixed languages dispatch per player");
assert.match(p1.chatLog.at(-1), /activo \^4Bridge Gate/);
assert.match(p2.chatLog.at(-1), /etkinlestirdi: \^4Bridge Gate/);

// Single-language fast path uses reze.hud.chat(0, ...)
assert.equal(i18n.setPlayerLang(p1.id, "en"), true);
assert.equal(i18n.setPlayerLang(p2.id, "en"), true);
harness.globalChats.length = 0;
i18n.broadcastChat("director.button_by", { name: "Mateo", label: "Bridge Gate" });
assert.equal(harness.globalChats.length, 1);
assert.equal(harness.globalChats[0], "^4[ReZE]^1 ^3Mateo^1 activated ^4Bridge Gate^1!");

// Localized Shop, Class, Quests, MapVote, and HUD banners
assert.equal(i18n.setPlayerLang(p1.id, "pt"), true);
assert.equal(i18n.setPlayerLang(p2.id, "tr"), true);
shop.openMainMenu(p1.id);
assert.match(p1.menus.at(-1).spec.title, /Menu Principal ReZE/);
shop.openMainMenu(p2.id);
assert.match(p2.menus.at(-1).spec.title, /ReZE Ana Menu/);

classes.openClassMenu(p1.id, core.Team.ZOMBIE);
assert.equal(p1.menus.at(-1).spec.title, "[ReZE] Classes de Zumbi");

mapvote.openMapVoteHub(p2.id);
assert.equal(p2.menus.at(-1).spec.title, "\\yHarita Oylamasi");

retention.openQuestsMenu(p1.id);
assert.match(p1.menus.at(-1).spec.title, /Missoes ReZE/);

p1.hudLog.length = 0;
p2.hudLog.length = 0;
core.emit("round_end", { reason: core.WinReason.HUMANS_ESCAPED });
assert.ok(p1.hudLog.some((e) => e.msg === "HUMANOS ESCAPARAM!"), "PT HUD banner delivered to p1");
assert.ok(p2.hudLog.some((e) => e.msg === "INSANLAR KACTI!"), "TR HUD banner delivered to p2");

// 6. allow_player_override: false enforcement
harness.mock.addVirtualFile(
  "addons/reze/configs/core.local.json",
  JSON.stringify({ i18n: { default_lang: "ro", allow_player_override: false, enabled_langs: LANGS } })
);
cfg.reloadConfig();
assert.equal(i18n.isPlayerOverrideAllowed(), false);
assert.equal(i18n.getPlayerLang(p1.id), "ro", "override disabled forces default_lang");
assert.equal(i18n.setPlayerLang(p1.id, "es"), false, "setPlayerLang rejected when override disabled");
harness.mock._files.delete("addons/reze/configs/core.local.json");
cfg.reloadConfig();

// 7. Snapshot / restore across reze_js_reload & SDK contract
assert.equal(i18n.setPlayerLang(p1.id, "fr"), true);
i18n.snapshotI18n();
i18n.cleanupI18n();
i18n.initI18n({ commands, core, profiles });
i18n.restoreI18n();
assert.equal(i18n.getPlayerLang(p1.id), "fr", "snapshot/restore preserves slot language");

assert.equal(Object.isFrozen(sdk.i18n), true, "sdk.i18n namespace is frozen");
assert.equal(sdk.i18n.t(p1.id, "hud.go_run"), "GO ! COUREZ !");
assert.equal(sdk.i18n.getPlayerLang(p1.id), "fr");
assert.equal(sdk.i18n.getLangDisplayName("tr"), "Turkce");

// 8. Expanded full-surface coverage across weapons, skins, leader, RPG, admin, editor, items, classes
assert.equal(sdk.i18n.t("fr", "weapons.primary_title"), "\\yChoisir Arme Principale");
assert.equal(sdk.i18n.t("es", "skins.menu_title"), "\\yReZE Skins de Armas");
assert.equal(sdk.i18n.t("pt", "leader.vote_title"), "\\yVotar Lider Humano");
assert.equal(sdk.i18n.t("tr", "rpg.item_profile"), "\\wProfil Ozetim");
assert.equal(sdk.i18n.t("ro", "admin.title_root"), "Meniu Admin ReZE");
assert.equal(sdk.i18n.t("fr", "shop_items.anti_armor_name"), "Armure Anti-Infection");
assert.equal(sdk.i18n.t("es", "class_names.zm_fast"), "Zombi Rapido");
assert.equal(sdk.i18n.t("en", "editor.title_pick_bsp"), "Pick BSP Trigger");

retention.cleanupRetention();
i18n.cleanupI18n();
console.log("PASS: ReZE i18n Core, 6-Language Catalogs, /lang, Profile Persistence & SDK");
