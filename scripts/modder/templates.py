"""Plugin scaffolding templates for `scripts/reze_mod.py`."""

from __future__ import annotations

import json

TEMPLATES = ("basic", "shop-item", "command", "boss-ability", "hud-widget")


def render_plugin_js(plugin_id: str, template: str = "basic") -> str:
    """Render an ES2023 custom plugin module using `definePlugin` and `reze/sdk`."""
    if template not in TEMPLATES:
        raise ValueError(f"Unknown template '{template}' (expected one of {', '.join(TEMPLATES)})")

    if template == "shop-item":
        return f"""import {{ definePlugin, config, shop, classes }} from "reze/sdk";

export default definePlugin({{
  id: "{plugin_id}",
  name: "{plugin_id}",
  version: "1.0.0",
  description: "Custom shop active skill plugin",
  configSchema: {{
    type: "object",
    properties: {{
      enabled: config.rules.boolean(),
      cost: config.rules.nonNegativeInteger(),
      speedMultiplier: config.rules.positiveNumber(),
      durationSec: config.rules.positiveNumber(),
    }},
  }},
  setup(ctx) {{
    const enabled = () => ctx.config.getBool("enabled", true);
    const getCost = () => ctx.config.getInt("cost", 12);
    const getMult = () => ctx.config.getFloat("speedMultiplier", 1.35);
    const getDur = () => ctx.config.getFloat("durationSec", 6.0);

    shop.registerSkill({{
      key: "{plugin_id}",
      name: "{plugin_id} Surge",
      desc: "Temporary speed boost",
      cost: getCost(),
      team: "human",
      cooldown: 25.0,
      canBuy: () => enabled(),
      onBuy(playerId) {{
        classes.addModifier(
          playerId,
          classes.Stat.SPEED,
          "custom_{plugin_id}",
          classes.ModOp.MUL,
          getMult(),
          getDur()
        );
        return true;
      }},
    }});

    ctx.config.onReload(() => {{
      shop.updateItemMeta("{plugin_id}", {{ cost: getCost(), enabled: enabled() }});
    }});
  }},
}});
"""

    if template == "command":
        return f"""import {{ definePlugin, config }} from "reze/sdk";

export default definePlugin({{
  id: "{plugin_id}",
  name: "{plugin_id}",
  version: "1.0.0",
  description: "Custom chat/console/server command plugin",
  configSchema: {{
    type: "object",
    properties: {{
      enabled: config.rules.boolean(),
      cooldownSec: config.rules.nonNegativeNumber(),
      bannerText: config.rules.string(),
    }},
  }},
  setup(ctx) {{
    ctx.registerCommand({{
      id: "{plugin_id}.info",
      chat: "{plugin_id}",
      console: "reze_{plugin_id}",
      server: true,
      description: "Show custom plugin status",
      helpCategory: "custom",
      cooldown: ctx.config.getFloat("cooldownSec", 2.0),
      handler(cmd) {{
        if (!ctx.config.getBool("enabled", true)) {{
          cmd.reply("[{plugin_id}] Disabled in config.");
          return false;
        }}
        const text = ctx.config.getString("bannerText", "Hello from {plugin_id}!");
        const suffix = cmd.args.length ? ` (${{cmd.args.join(" ")}})` : "";
        cmd.reply(`${{text}}${{suffix}}`);
        return true;
      }},
    }});
  }},
}});
"""

    if template == "boss-ability":
        return f"""import {{ definePlugin, config, bosses }} from "reze/sdk";

export default definePlugin({{
  id: "{plugin_id}",
  name: "{plugin_id}",
  version: "1.0.0",
  description: "Custom boss ability plugin",
  configSchema: {{
    type: "object",
    properties: {{
      enabled: config.rules.boolean(),
      pushForce: config.rules.positiveNumber(),
    }},
  }},
  setup(ctx) {{
    const unsub = bosses.registerBossAbility("{plugin_id}", {{
      presets: ["gargantua"],
      score: () => (ctx.config.getBool("enabled", true) ? 10 : 0),
      start(boss, target) {{
        if (!target || !boss) return;
        const force = ctx.config.getFloat("pushForce", 220.0);
        target.applyKnockback({{ x: 0, y: 0, z: force }});
        target.chat?.(`[{plugin_id}] Hit by boss shockwave!`);
      }},
    }});
    ctx.registerCleanup(unsub);
  }},
}});
"""

    if template == "hud-widget":
        return f"""import {{ definePlugin, config, hud }} from "reze/sdk";

export default definePlugin({{
  id: "{plugin_id}",
  name: "{plugin_id}",
  version: "1.0.0",
  description: "Custom HUD status widget plugin",
  configSchema: {{
    type: "object",
    properties: {{
      enabled: config.rules.boolean(),
      label: config.rules.string(),
    }},
  }},
  setup(ctx) {{
    const counts = ctx.playerState(() => ({{ spawns: 0 }}));

    ctx.on("player_spawn", (player) => {{
      if (!player) return;
      const cur = counts.get(player.id);
      counts.set(player.id, {{ spawns: (cur.spawns || 0) + 1 }});
    }});

    const unsub = hud.registerStatusSegmentProvider((playerId) => {{
      if (!ctx.config.getBool("enabled", true)) return null;
      const label = ctx.config.getString("label", "{plugin_id}");
      return `${{label}}:${{counts.get(playerId).spawns || 0}}`;
    }});
    ctx.registerCleanup(unsub);
  }},
}});
"""

    # default: basic
    return f"""import {{ definePlugin, config }} from "reze/sdk";

export default definePlugin({{
  id: "{plugin_id}",
  name: "{plugin_id}",
  version: "1.0.0",
  description: "Custom ReZE plugin",
  configSchema: {{
    type: "object",
    properties: {{
      enabled: config.rules.boolean(),
      welcomeMessage: config.rules.string(),
    }},
  }},
  setup(ctx) {{
    const stats = ctx.playerState(() => ({{ spawns: 0 }}));

    ctx.on("player_spawn", (player) => {{
      if (!player || !ctx.config.getBool("enabled", true)) return;
      const next = (stats.get(player.id).spawns || 0) + 1;
      stats.set(player.id, {{ spawns: next }});
      if (next === 1) {{
        player.chat(ctx.config.getString("welcomeMessage", "Welcome! [{plugin_id}]"));
      }}
    }});

    ctx.registerCommand({{
      id: "{plugin_id}.status",
      chat: "{plugin_id}",
      console: "reze_{plugin_id}",
      server: true,
      description: "Show {plugin_id} spawn count",
      helpCategory: "custom",
      handler(cmd) {{
        if (!cmd.player) {{
          cmd.reply("[{plugin_id}] active");
          return;
        }}
        const n = stats.get(cmd.playerId).spawns || 0;
        cmd.reply(`[{plugin_id}] spawns=${{n}}`);
      }},
    }});
  }},
}});
"""


def render_plugin_config_json(plugin_id: str, template: str = "basic") -> str:
    """Render starter JSON config matching the template's `configSchema`."""
    payloads = {
        "basic": {"enabled": True, "welcomeMessage": f"Welcome! [{plugin_id}]"},
        "shop-item": {"enabled": True, "cost": 12, "speedMultiplier": 1.35, "durationSec": 6.0},
        "command": {"enabled": True, "cooldownSec": 2.0, "bannerText": f"Hello from {plugin_id}!"},
        "boss-ability": {"enabled": True, "pushForce": 220.0},
        "hud-widget": {"enabled": True, "label": plugin_id},
    }
    return json.dumps(payloads.get(template, payloads["basic"]), indent=2) + "\n"


def render_plugin_test_mjs(plugin_id: str, template: str, testing_import: str) -> str:
    """Render an offline `node:test` file for the scaffolded plugin."""
    if template == "shop-item":
        action_block = f"""  const item = rt.sdk.shop.findItem("{plugin_id}");
  assert.ok(item, "shop skill should be registered");
  assert.equal(item.cost, 12);
"""
    elif template == "command":
        action_block = f"""  const res = rt.chat(p, "/{plugin_id} ok");
  assert.equal(res.replies.length, 1);
  assert.match(res.replies[0], /{plugin_id}/);
"""
    elif template == "boss-ability":
        action_block = f"""  assert.ok(rt.sdk.bosses.getAbilityKeys().includes("{plugin_id}"));
"""
    elif template == "hud-widget":
        action_block = f"""  rt.spawn(p);
  assert.equal(rt.sdk.hud.isHudEnabled !== undefined, true);
"""
    else:
        action_block = f"""  rt.spawn(p);
  assert.equal(p.chatLog.length, 1);
  const res = rt.chat(p, "/{plugin_id}");
  assert.match(res.replies[0], /spawns=1/);
"""

    return f"""import {{ test }} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {{ fileURLToPath }} from "node:url";
import {{ createTestRuntime }} from {json.dumps(testing_import)};

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..");

test("{plugin_id} plugin loads, handles simulation, and survives hotReload", async () => {{
  const cfgPath = path.join(ROOT, "configs/reze/custom/{plugin_id}.json");
  const cfgObj = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
  const rt = await createTestRuntime();
  try {{
    await rt.loadPlugin(path.join(ROOT, "native/scripts/custom/{plugin_id}.js"), {{
      id: "{plugin_id}",
      config: cfgObj,
    }});
    const p = rt.addPlayer({{ id: 1, name: "Tester" }});
{action_block}    await rt.hotReload();
    assert.ok(rt.mock._errors.length === 0, "no errors after hotReload");
  }} finally {{
    rt.dispose();
  }}
}});
"""
