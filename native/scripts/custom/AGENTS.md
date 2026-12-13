# Custom Plugin & AI Agent Rules (`native/scripts/custom/`)

Read this file before creating or editing custom gameplay plugins or server
owner tweaks in this directory.

## 1. Upgrade-Safe Boundaries

- **Write custom code here:** `native/scripts/custom/<id>.js` (or `<id>/index.js`).
- **Write custom config here:** `configs/reze/custom/<id>.json` and `<id>.local.json`
  (plus `<domain>.local.json` and `configs/reze/maps/<map>.local.json`).
- **Write offline plugin tests here:** `tests/custom/<id>.test.mjs`.
- **Never edit** `native/scripts/core/`, `modules/`, `addons/`, or `main.js` for
  owner-specific features — updates reconcile those directories with
  `./scripts/deploy.sh --clean`, whereas `custom/` and `*.local.json` survive.

## 2. Standard Plugin Contract (`"reze/sdk"`)

Always import from `"reze/sdk"` and wrap lifecycle setup in `definePlugin(def)`:

```js
import { definePlugin, config } from "reze/sdk";

export default definePlugin({
  id: "my_plugin",
  version: "1.0.0",
  dependencies: [],
  configSchema: {
    type: "object",
    properties: {
      enabled: config.rules.boolean(),
    },
  },
  setup(ctx) {
    // Use ctx.* helpers so hot-reload (`reze_js_reload`) cleans up cleanly:
    //   ctx.on(event, fn)
    //   ctx.onCore(event, fn)
    //   ctx.setTimeout / ctx.setInterval / ctx.clearTimer
    //   ctx.registerCommand(spec)
    //   ctx.config.*      -> reads `custom.my_plugin.*`
    //   ctx.state.*       -> survives `reze_js_reload`
    //   ctx.storage.*     -> persisted JSON-backed namespace `plugin_my_plugin`
    //   ctx.playerState() -> auto-pruned on `player_disconnect`
    //   ctx.registerCleanup(unsub) -> for SDK registrations (shop/hud/bosses/profiles)
  },
});
```

- Check registered `plugins.json` keys (`autoDiscover`, `order`, `disabled`,
  `entries`) against `configs/schemas/plugins.schema.json`.
- Always pass unsubscribe callbacks from `bosses.registerBossAbility`,
  `bosses.registerBossPreset`, `hud.registerStatusSegmentProvider`,
  `shop.registerMainMenuItem`, `admin.registerAdminMenuItem`, or
  `profiles.registerExtension` to `ctx.registerCleanup(unsub)`.

## 3. QuickJS-ng & GoldSrc Runtime Rules

- **ES2023 + ReZE only:** no `node:*` imports, no npm packages, no `require()`,
  no `fetch()`, and no bare global `setTimeout`/`setInterval` (always use
  `ctx.setTimeout` / `ctx.setInterval`).
- **25 ms / 80 ms watchdog:** keep hot hooks (`player_take_damage`,
  `tick_10hz`) fast; precompute or cache config inside `ctx.config.onReload(...)`.
- **GoldSrc precache window:** declare custom models/sounds/sprites/WADs
  via `assets.declare({ models, sounds, generic })` before precache closes (in
  `setup` / `map_start`). Missing assets fall back safely without crashing.
- **Hot-reload safety:** store volatile reload-spanning values in `ctx.state`, or
  implement `snapshot(ctx)` and `restore(ctx)`.

## 4. Workflow Commands

```bash
# Scaffold a custom plugin + config + <100ms Node test
./scripts/reze-mod.sh new my_plugin --template basic
# Templates: basic | shop-item | command | boss-ability | hud-widget

# Validate syntax, ES module graph, QuickJS traps, and JSON schemas
./scripts/reze-mod.sh check

# Run offline tests without starting HLDS
./scripts/reze-mod.sh test

# Live file-watcher (validates + syncs to hlds/ on save)
./scripts/reze-mod.sh watch --deploy
```

On the running HLDS console / RCON:

- `reze_plugins` — inspect active/disabled/error status of `custom/` plugins
- `reze_precache_status` — inspect precache window state and blocked late calls
- `reze_reload` — reload JSON configs (`configs/reze/custom/*.json` + `*.local.json`)
- `reze_js_reload` — atomically hot-reload JS scripts (with rollback on error)
