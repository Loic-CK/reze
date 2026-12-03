import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const sourceUrl = new URL(
  "../native/scripts/modules/profiles/leaderboard.js",
  import.meta.url
);
const context = vm.createContext({ console });
vm.runInContext(
  "globalThis.__sortCalls = 0;" +
    "const __nativeSort = Array.prototype.sort;" +
    "Array.prototype.sort = function () {" +
    "  __sortCalls += 1;" +
    "  return __nativeSort.apply(this, arguments);" +
    "};",
  context
);
const module = new vm.SourceTextModule(fs.readFileSync(sourceUrl, "utf8"), {
  context,
  identifier: sourceUrl.href,
});
await module.link(() => {
  throw new Error("leaderboard module must not import dependencies");
});
await module.evaluate();

let now = 1000;
const store = module.namespace.createLeaderboardStore({
  listProfileIds: () => [],
  loadProfile: () => null,
  nowMs: () => now,
});
for (let i = 1; i <= 200; i++) {
  store.index({
    profileId: `profile_${i}`,
    lastName: `Player ${i}`,
    economy: { level: i % 25, xp: i * 11 },
    career: {
      escapes: i % 17,
      infects: i % 13,
      bossKills: i % 7,
      totalDamage: i * 19,
    },
  });
}

const metrics = ["level", "escapes", "infects", "bosses", "damage"];
for (const metric of metrics) store.query(metric, 10);
assert.equal(context.__sortCalls, metrics.length, "snapshot's five metrics sort once each");
for (const metric of metrics) store.query(metric, 10);
assert.equal(context.__sortCalls, metrics.length, "per-metric cache avoids repeated full sorts");
store.query("level", 5);
assert.equal(
  context.__sortCalls,
  metrics.length + 1,
  "different limits have independent cache entries"
);

store.index({
  profileId: "profile_1",
  lastName: "Player 1",
  economy: { level: 99, xp: 999999 },
  career: { escapes: 99, infects: 99, bossKills: 99, totalDamage: 999999 },
});
store.query("level", 10);
assert.equal(context.__sortCalls, metrics.length + 2, "profile writes invalidate metric caches");
assert.equal(store.query("level", 10)[0].profileId, "profile_1");
now += 15001;
store.query("escapes", 10);
assert.equal(context.__sortCalls, metrics.length + 3, "expired metric cache entries are rebuilt");

console.log("PASS: leaderboard performance cache");
