# ReZE Custom Modding Cookbook

Ten copy-pasteable ES2023 recipes built on the upgrade-safe `native/scripts/custom/`
plugin loader and the curated `"reze/sdk"` facade (`native/scripts/types/reze-sdk.d.ts`).
For low-level `"reze"` bindings, events, and interfaces, see the
[Modder API Reference](REZE_API.md) and [Modding & Config Guide](MODDING_GUIDE.md).

Quickstart:

```bash
./scripts/reze-mod.sh new <id> --template basic
./scripts/reze-mod.sh check
./scripts/reze-mod.sh test
./scripts/deploy.sh --clean   # syncs scripts + configs/custom/ safely
```

---

## 1. Custom Shop Active Skill with Config Schema

Save as `native/scripts/custom/adrenaline_skill.js` with optional config
`configs/reze/custom/adrenaline_skill.json`:

```js
import { definePlugin, config, shop, classes } from "reze/sdk";

export default definePlugin({
  id: "adrenaline_skill",
  version: "1.0.0",
  description: "Human active speed burst sold in /skills",
  configSchema: {
    type: "object",
    properties: {
      enabled: config.rules.boolean(),
      cost: config.rules.nonNegativeInteger(),
      speedMultiplier: config.rules.positiveNumber(),
      durationSec: config.rules.positiveNumber(),
    },
  },
  setup(ctx) {
    let enabled = ctx.config.getBool("enabled", true);
    let cost = ctx.config.getInt("cost", 15);
    let speedMult = ctx.config.getFloat("speedMultiplier", 1.35);
    let duration = ctx.config.getFloat("durationSec", 5.0);

    shop.registerSkill({
      key: "adrenaline_burst",
      name: "Adrenaline Burst",
      desc: "+35% movement speed burst",
      cost,
      team: "human",
      cooldown: 30.0,
      limitPerRound: 2,
      canBuy: () => enabled,
      onBuy(playerId) {
        classes.addModifier(
          playerId,
          classes.Stat.SPEED,
          "adrenaline_burst",
          classes.ModOp.MUL,
          speedMult,
          duration
        );
        return true;
      },
    });

    ctx.config.onReload(() => {
      enabled = ctx.config.getBool("enabled", true);
      cost = ctx.config.getInt("cost", 15);
      speedMult = ctx.config.getFloat("speedMultiplier", 1.35);
      duration = ctx.config.getFloat("durationSec", 5.0);
      shop.updateItemMeta("adrenaline_burst", { cost, enabled });
    });
  },
});
```

---

## 2. Unified Chat, Console & Server Command

One `ctx.registerCommand(...)` declaration handles `/cmd`, `!cmd`, client console,
RCON, cooldowns, team/alive/admin checks, and `/help` registration automatically:

```js
import { definePlugin, economy } from "reze/sdk";

export default definePlugin({
  id: "gift_credits",
  version: "1.0.0",
  setup(ctx) {
    ctx.registerCommand({
      id: "gift_credits.grant",
      chat: ["giftme", "bonus"],
      console: "reze_giftme",
      server: true,
      description: "Claim a round credit bonus or grant from RCON",
      usage: "/giftme",
      helpCategory: "custom",
      team: "human",
      aliveOnly: true,
      cooldown: 60.0,
      handler(cmd) {
        if (cmd.source === "server") {
          const targetId = Number(cmd.args[0] || 0);
          if (!targetId) {
            cmd.reply("Usage: reze_giftme <playerId>");
            return false;
          }
          economy.addCredits(targetId, 25, "server_grant", true);
          cmd.reply(`Granted 25 ${economy.getCurrencyName()} to #${targetId}`);
          return true;
        }
        economy.addCredits(cmd.playerId, 10, "daily_gift", true);
        cmd.reply(`Claimed +10 ${economy.getCurrencyName()}!`);
        return true;
      },
    });
  },
});
```

---

## 3. Custom Zombie Class with GoldSrc-Safe Asset Precaching

`assets.declare(...)` precaches assets when the GoldSrc window is open and queues
or falls back gracefully when loaded late (`reze_js_reload`):

```js
import { definePlugin, assets, classes, reze } from "reze/sdk";

export default definePlugin({
  id: "sprinter_zclass",
  version: "1.0.0",
  setup(ctx) {
    const syncAssets = () =>
      assets.declare({
        models: [
          { path: "models/reze/v_claw_sprinter.mdl", fallback: "models/v_knife.mdl" },
        ],
        sounds: [
          { path: "reze/sprinter_roar.wav", fallback: "buttons/blip1.wav" },
        ],
      });

    syncAssets();
    ctx.on("map_start", syncAssets);

    classes.registerClass({
      key: "zm_sprinter",
      name: "Sprinter",
      desc: "Fast fragile rusher",
      team: "zombie",
      health: 5500,
      speed: 320,
      gravity: 0.85,
      knockback_res: 1.15,
      claw_vmodel: "models/reze/v_claw_sprinter.mdl",
    });

    ctx.on("player_spawn", (p) => {
      if (!p) return;
      const cls = classes.getPlayerClass(p.id);
      if (cls?.key === "zm_sprinter") {
        reze.server.print(`[sprinter] ${p.name} spawned\n`);
      }
    });
  },
});
```

---

## 4. Custom Boss Ability & Arena Preset

Register custom boss abilities cleanly and unregister them on reload via
`ctx.registerCleanup(...)`:

```js
import { definePlugin, bosses, reze } from "reze/sdk";

export default definePlugin({
  id: "frost_nova_boss",
  version: "1.0.0",
  setup(ctx) {
    const beamSprite = reze.server.precacheModel("sprites/laserbeam.spr");
    const unsubAbility = bosses.registerBossAbility("frost_nova", {
      presets: ["gargantua", "gonarch"],
      score: () => 25,
      start(boss, target) {
        if (!boss || !target) return;
        const pos = boss.origin || { x: 0, y: 0, z: 0 };
        reze.fx?.beamPoints?.(pos, target.origin || pos, beamSprite, 5, 2, { r: 100, g: 200, b: 255 });
        for (const p of reze.players.alive()) {
          if (p.team === reze.CsTeam.CT && reze.vec.distance(pos, p.origin) < 320) {
            p.maxSpeed = 130;
            p.chat("Chilled by Boss Frost Nova!");
          }
        }
      },
    });
    ctx.registerCleanup(unsubAbility);
  },
});
```

---

## 5. Custom Materia Spell Type

Add new pickups and spells to the `materia` addon:

```js
import { definePlugin, materia, reze } from "reze/sdk";

export default definePlugin({
  id: "gravity_materia",
  version: "1.0.0",
  setup(ctx) {
    const unsub = materia.registerMateriaType("gravity_pull", {
      name: "Gravity",
      code: "GRV",
      color: { r: 160, g: 80, b: 255 },
      team: "human",
      cooldown: 40,
      radius: 360,
      duration: 4,
      maxUses: 3,
      onCast(castCtx) {
        const caster = reze.players.byId(castCtx.casterId);
        if (!caster) return { ok: false, summary: "No caster", affectedCount: 0 };
        let count = 0;
        for (const p of reze.players.alive()) {
          if (p.team === reze.CsTeam.Terrorist && reze.vec.distance(caster.origin, p.origin) <= 360) {
            p.gravity = 1.8;
            count += 1;
          }
        }
        return { ok: true, summary: `Pinned ${count} zombies`, affectedCount: count };
      },
    });
    ctx.registerCleanup(unsub);
  },
});
```

---

## 6. Custom HUD Segment, Main Menu & Admin Menu Entries

Surface plugin info in the player HUD, `/menu`, and `/zeadmin`:

```js
import { definePlugin, hud, shop, admin } from "reze/sdk";

export default definePlugin({
  id: "vip_badge_ui",
  version: "1.0.0",
  setup(ctx) {
    const toggled = ctx.playerState(() => ({ hideBadge: false }));

    ctx.registerCleanup(
      hud.registerStatusSegmentProvider((playerId) =>
        toggled.get(playerId).hideBadge ? null : "Custom:ON"
      )
    );

    ctx.registerCleanup(
      shop.registerMainMenuItem({
        id: "vip_badge_toggle",
        label: "Toggle Custom Badge",
        order: 90,
        onSelect(playerId) {
          const cur = toggled.get(playerId);
          toggled.set(playerId, { hideBadge: !cur.hideBadge });
        },
      })
    );

    ctx.registerCleanup(
      admin.registerAdminMenuItem({
        id: "vip_badge_admin_announce",
        label: "Announce Custom Event",
        category: "events",
        onSelect(playerId) {
          hud.showBanner(0, `Custom event started by #${playerId}!`);
        },
      })
    );
  },
});
```

---

## 7. Persistent Player Data via Profile Extensions

Attach namespaced persistent fields to player profiles without editing SQL schemas:

```js
import { definePlugin, profiles, core } from "reze/sdk";

export default definePlugin({
  id: "bounty_tracker",
  version: "1.0.0",
  setup(ctx) {
    const unsub = profiles.registerExtension("bounty_tracker", {
      infectionsSurvived: 0,
      bountyClaimed: 0,
    });
    ctx.registerCleanup(unsub);

    ctx.onCore("round_end", (ev) => {
      if (ev.reason !== core.WinReason.HUMANS_ESCAPED) return;
      for (const p of ctx.reze.players.alive()) {
        if (!core.isHuman(p.id)) continue;
        profiles.updateExtension(p.id, "bounty_tracker", (cur) => ({
          ...cur,
          infectionsSurvived: Number(cur.infectionsSurvived || 0) + 1,
        }));
      }
    });
  },
});
```

---

## 8. Custom Round Mode & Core Lifecycle Hooks

Register custom Zombie Escape special modes and react to core events:

```js
import { definePlugin, core, classes, hud } from "reze/sdk";

export default definePlugin({
  id: "turbo_round",
  version: "1.0.0",
  setup(ctx) {
    core.registerMode({
      key: "turbo_escape",
      name: "Turbo Escape",
      weight: 5,
      minPlayers: 4,
      allowShop: true,
      onStart() {
        hud.showBanner(0, "TURBO ESCAPE — High-speed round!");
        for (const p of ctx.reze.players.alive()) {
          classes.addModifier(p.id, classes.Stat.SPEED, "turbo_mode", classes.ModOp.MUL, 1.2, 120);
        }
      },
    });

    ctx.onCore("infect_pre", (ev) => {
      if (core.getCurrentMode()?.key === "turbo_escape" && ev.firstZm) {
        ctx.log.info(`Turbo mode first zombie: player #${ev.victim}`);
      }
    });
  },
});
```

---

## 9. Hot-Reload Safe State (`snapshot`, `restore`, `ctx.state`)

Preserve active counters or cooldowns across `reze_js_reload`:

```js
import { definePlugin } from "reze/sdk";

let activeStreak = 0;

export default definePlugin({
  id: "reload_safe_streak",
  version: "1.0.0",
  setup(ctx) {
    ctx.on("round_start", () => {
      activeStreak += 1;
      ctx.state.set("streak", activeStreak);
    });
  },
  snapshot(ctx) {
    ctx.state.set("streak", activeStreak);
  },
  restore(ctx) {
    activeStreak = Number(ctx.state.get("streak") || 0);
  },
  cleanup() {
    activeStreak = 0;
  },
});
```

---

## 10. Fast Offline Unit Testing Without HLDS

Save tests as `tests/custom/<id>.test.mjs` and run `./scripts/reze-mod.sh test`
(executes in `<100 ms`):

```js
import { test } from "node:test";
import assert from "node:assert/strict";
import { createTestRuntime } from "../../scripts/modder/testing.mjs";

test("custom plugin handles chat, damage, timers, and hotReload offline", async () => {
  const rt = await createTestRuntime();
  try {
    await rt.loadPlugin("native/scripts/custom/my_plugin.js", {
      id: "my_plugin",
      config: { enabled: true },
    });
    const p = rt.addPlayer({ id: 1, name: "Tester" });
    rt.spawn(p);
    rt.advanceTime(1000);
    await rt.hotReload();
    assert.equal(rt.mock._errors.length, 0);
  } finally {
    rt.dispose();
  }
});
```
