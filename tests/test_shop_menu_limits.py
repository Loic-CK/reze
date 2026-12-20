#!/usr/bin/env python3
"""Regression tests for the P0 GoldSrc ShowMenu 512-byte overflow fix.

Covers both layers:
- JS layer: executes createShopMenus() from native/scripts/modules/shop/menus.js
  against the real human & zombie shop catalogs across all 6 shipped language
  files, verifying redundant leading color codes and verbose descriptions are
  omitted while status tags, extraText, and enabled states remain intact.
- C++ layer: extracts the pure BuildMenuPage helper from
  native/src/bridge/regame_support.cpp (plus Utf8ChunkLen from
  regame_internal.h), compiles it with g++ -std=c++20 -Wall -Wextra -Werror,
  and verifies every rendered page across real catalogs, oversized 627B+
  multi-page menus, multi-byte UTF-8 payloads, huge single items/titles,
  color-code deduplication, chunk reassembly, and Back/Next/item indexing.
"""

import base64
import json
import os
import pathlib
import re
import shutil
import subprocess
import tempfile
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]
BRIDGE = ROOT / "native" / "src" / "bridge"
MENUS_JS = ROOT / "native" / "scripts" / "modules" / "shop" / "menus.js"
LANG_DIR = ROOT / "configs" / "reze" / "lang"
WEAPONS_JSON = ROOT / "configs" / "reze" / "weapons.json"

# Real human & zombie shop item metadata matching addons/items.js,
# addons/grenades.js, and configs/reze/weapons.json (custom_weapons).
CORE_HUMAN_ITEMS = [
    {"key": "anti_armor", "name": "Anti-Infection Armor", "desc": "+100 Kevlar shield against zombie claws", "cost": 15, "team": "human"},
    {"key": "adrenaline", "name": "Adrenaline Shot", "desc": "+25% speed & low gravity for 10s", "cost": 18, "team": "human"},
    {"key": "nade_pack", "name": "Fire & Frost Nade Pack", "desc": "Refills 1 Fire Nade + 1 Frost Nade", "cost": 12, "team": "human"},
    {"key": "kb_boost", "name": "High-Power Rounds", "desc": "+50% knockback & +35% damage for 15s", "cost": 25, "team": "human"},
    {"key": "low_grav", "name": "Low-Gravity Boots", "desc": "55% gravity for high jumps (15s)", "cost": 15, "team": "human"},
    {"key": "napalm_grenade", "name": "Napalm Grenade", "desc": "Ignites & slows zombies on detonation", "cost": 8, "team": "human"},
    {"key": "frost_grenade", "name": "Frost Grenade", "desc": "Freezes zombies in an icy blast", "cost": 10, "team": "human"},
]

CORE_ZOMBIE_ITEMS = [
    {"key": "madness", "name": "Zombie Madness", "desc": "85% knockback resist & +20% speed for 6s", "cost": 25, "team": "zombie"},
    {"key": "hp_surge", "name": "HP Surge (+4000 HP)", "desc": "Restores +4000 Zombie HP up to max HP", "cost": 15, "team": "zombie"},
    {"key": "jump_bomb", "name": "Jump Bomb", "desc": "Impact impulse grenade that launches zombies!", "cost": 10, "team": "zombie"},
    {"key": "infect_bomb", "name": "Infection Bomb", "desc": "Infects all humans in blast radius", "cost": 25, "team": "zombie"},
]


def _load_custom_weapon_items():
    data = json.loads(WEAPONS_JSON.read_text(encoding="utf-8"))
    items = []
    for spec in data.get("custom_weapons", []):
        if not spec.get("enabled") or spec.get("cost", 0) <= 0:
            continue
        parts = []
        dmg = spec.get("damage_mult", 1.0)
        kb = spec.get("knockback_mult", 1.0)
        if dmg != 1.0:
            parts.append(f"{round(dmg * 100)}% DMG")
        if kb != 1.0:
            parts.append(f"{round(kb * 100)}% KB")
        if spec.get("alt_fire"):
            parts.append(f"RMB: {spec['alt_fire']}")
        items.append({
            "key": f"cw_{spec['key']}",
            "name": spec["name"],
            "desc": " | ".join(parts) or spec.get("base_weapon", ""),
            "cost": spec["cost"],
            "team": "human",
        })
    return items


def _extract_between(source, start_marker, end_marker):
    start = source.find(start_marker)
    if start < 0:
        raise AssertionError(f"start marker not found: {start_marker}")
    end = source.find(end_marker, start)
    if end < 0:
        raise AssertionError(f"end marker not found: {end_marker}")
    return source[start:end]


def _extract_function(source, signature):
    idx = source.find(signature)
    if idx < 0:
        raise AssertionError(f"function not found: {signature}")
    brace = source.find("{", idx)
    depth = 0
    for i in range(brace, len(source)):
        if source[i] == "{":
            depth += 1
        elif source[i] == "}":
            depth -= 1
            if depth == 0:
                return source[idx : i + 1]
    raise AssertionError(f"unbalanced braces for: {signature}")


def _run_js_catalog_capture(items, lang_code, balance=999, extra_state=None):
    node = shutil.which("node")
    if not node:
        raise AssertionError("Node.js is required")
    lang_data = json.loads((LANG_DIR / f"{lang_code}.json").read_text(encoding="utf-8"))
    payload = json.dumps({
        "items": items,
        "lang": lang_data,
        "balance": balance,
        "extraState": extra_state or {},
    })
    menus_src = MENUS_JS.read_text(encoding="utf-8")
    stripped_menus = re.sub(r"^import[^\n]*\n", "", menus_src, flags=re.MULTILINE)
    module_src = (
        "const flagsBitsToString = () => '';\n"
        + stripped_menus
    )
    menus_url = "data:text/javascript;base64," + base64.b64encode(
        module_src.encode("utf-8")
    ).decode("ascii")
    script = f"""
import assert from "node:assert/strict";
import {{ createShopMenus }} from {json.dumps(menus_url)};

const cfg = {payload};
function lookup(obj, path) {{
  let cur = obj;
  for (const part of path.split(".")) {{
    if (!cur || typeof cur !== "object" || !(part in cur)) return undefined;
    cur = cur[part];
  }}
  return typeof cur === "string" ? cur : undefined;
}}
const i18n = {{
  t(_id, key, vars = {{}}) {{
    let s = lookup(cfg.lang, key);
    if (s === undefined) return key;
    for (const [k, v] of Object.entries(vars)) {{
      s = s.replaceAll(`{{${{k}}}}`, String(v));
    }}
    return s;
  }},
}};

let captured = null;
const player = {{
  id: 1,
  connected: true,
  bot: false,
  alive: true,
  chat(msg) {{ throw new Error(`unexpected chat: ${{msg}}`); }},
  showMenu(spec) {{ captured = spec; }},
}};

const state = {{
  shopEnabled: true,
  items: cfg.items.map((it) => ({{
    ...it,
    enabled: true,
    category: "weapon",
    adminOnly: Boolean(it.adminOnly),
    adminFlags: it.adminFlags || 0,
    minLevel: it.minLevel || 0,
    limitGlobalRound: it.limitGlobalRound || 0,
    limitPerRound: it.limitPerRound || 0,
    limitPerMap: it.limitPerMap || 0,
    menuState: it.extraText ? () => ({{ extraText: it.extraText }}) : null,
  }})),
  globalRoundBuys: new Map(Object.entries(cfg.extraState.globalRoundBuys || {{}})),
  playerRoundBuys: new Map(Object.entries(cfg.extraState.playerRoundBuys || {{}})),
  playerMapBuys: new Map(Object.entries(cfg.extraState.playerMapBuys || {{}})),
  adminFlagsCheckerProvider: () => Boolean(cfg.extraState.hasFlags),
}};

const menus = createShopMenus({{
  reze: {{ players: {{ byId: () => player }} }},
  core: {{ emit() {{}} }},
  i18n,
  classes: {{}},
  director: {{}},
  econ: {{
    getCurrencyName: () => "AP",
    getCredits: () => cfg.balance,
    getLevel: () => cfg.extraState.level ?? 10,
    getXp: () => 0,
    getNextLevelXp: () => 100,
  }},
  state,
  playerMatchesTeam: () => true,
  isPlayerAdmin: () => Boolean(cfg.extraState.isAdmin),
  canChooseGuns: () => true,
  getPlayerLimitKey: () => "p1",
  getCooldownLeft: (_id, key) => Number(cfg.extraState.cooldowns?.[key] || 0),
  buyItem() {{}},
}});

assert.equal(menus.openShopMenu(1), true);
assert.ok(captured, "showMenu must be called");
console.log(JSON.stringify(captured));
"""
    res = subprocess.run(
        [node, "--no-warnings", "--input-type=module", "--eval", script],
        cwd=ROOT,
        capture_output=True,
        text=True,
        timeout=30,
    )
    if res.returncode != 0:
        raise AssertionError(f"Node harness failed:\n{res.stdout}\n{res.stderr}")
    return json.loads(res.stdout)


def _cpp_escape(s):
    out = []
    for b in s.encode("utf-8"):
        if b == 0x5C:
            out.append("\\\\")
        elif b == 0x22:
            out.append('\\"')
        elif b == 0x0A:
            out.append("\\n")
        elif 0x20 <= b <= 0x7E:
            out.append(chr(b))
        else:
            out.append(f"\\x{b:02x}")
    return '"' + "".join(out) + '"'


class ShopMenuJsTests(unittest.TestCase):
    def test_open_catalog_omits_redundant_prefix_and_descriptions(self):
        human_items = CORE_HUMAN_ITEMS + _load_custom_weapon_items()
        for lang_path in sorted(LANG_DIR.glob("*.json")):
            lang_code = lang_path.stem
            spec = _run_js_catalog_capture(human_items, lang_code, balance=999)
            self.assertEqual(len(spec["items"]), len(human_items))
            for item in spec["items"]:
                label = item["label"]
                self.assertFalse(
                    label.startswith("\\w") or label.startswith("\\d"),
                    f"{lang_code} item {item['id']} kept redundant leading prefix: {label!r}",
                )
                self.assertNotIn(
                    "\\d- ",
                    label,
                    f"{lang_code} item {item['id']} kept verbose desc suffix: {label!r}",
                )
                self.assertIn("\\y[", label)
                self.assertTrue(item["enabled"])

    def test_open_catalog_preserves_status_tags_and_extra_text(self):
        items = [
            {**CORE_HUMAN_ITEMS[0], "extraText": "\\y(x2)"},
            {**CORE_HUMAN_ITEMS[1], "cost": 100},
            {**CORE_HUMAN_ITEMS[2]},
            {**CORE_HUMAN_ITEMS[3], "adminOnly": True},
            {**CORE_HUMAN_ITEMS[4], "cost": 0},
        ]
        spec = _run_js_catalog_capture(
            items,
            "en",
            balance=20,
            extra_state={"cooldowns": {"nade_pack": 4.2}},
        )
        by_id = {it["id"]: it for it in spec["items"]}
        self.assertTrue(by_id["anti_armor"]["enabled"])
        self.assertIn("\\y(x2)", by_id["anti_armor"]["label"])
        self.assertFalse(by_id["adrenaline"]["enabled"])
        self.assertIn("\\r[100 AP]", by_id["adrenaline"]["label"])
        self.assertFalse(by_id["nade_pack"]["enabled"])
        self.assertIn("\\r[5s]", by_id["nade_pack"]["label"])
        self.assertFalse(by_id["kb_boost"]["enabled"])
        self.assertIn("[VIP]", by_id["kb_boost"]["label"])
        self.assertTrue(by_id["low_grav"]["enabled"])
        self.assertIn("[FREE]", by_id["low_grav"]["label"])


def _strip_cpp_comments(source):
    pattern = re.compile(
        r'"(?:\\.|[^"\\])*"|\'(?:\\.|[^\'\\])*\'|//[^\n]*|/\*.*?\*/',
        re.DOTALL,
    )
    return pattern.sub(lambda m: m.group(0) if m.group(0)[0] in ('"', "'") else " ", source)


class ShopMenuCppTests(unittest.TestCase):
    def test_bridge_sources_wire_shared_page_builder(self):
        support = _strip_cpp_comments((BRIDGE / "regame_support.cpp").read_text(encoding="utf-8"))
        lifecycle = _strip_cpp_comments((BRIDGE / "regame_lifecycle.cpp").read_text(encoding="utf-8"))

        for fn_name, src in (
            ("HandlePlayerMenuChoice", lifecycle),
            ("SendMenuPage", support),
        ):
            fn_body = _extract_function(src, f"{fn_name}(")
            self.assertRegex(
                fn_body,
                r"\bBuildMenuPage\s*\(",
                f"{fn_name} must delegate pagination to BuildMenuPage()",
            )
            self.assertNotRegex(
                fn_body,
                r"\bperPage\s*=\s*\d+",
                f"{fn_name} must not hardcode a fixed perPage limit",
            )

    def test_cpp_menu_builder_enforces_limits_and_pagination(self):
        gpp = shutil.which("g++")
        self.assertIsNotNone(gpp, "g++ is required for C++ menu pagination test")

        internal_src = (BRIDGE / "regame_internal.h").read_text(encoding="utf-8")
        support_src = (BRIDGE / "regame_support.cpp").read_text(encoding="utf-8")

        utf8_fn = _extract_function(internal_src, "inline size_t Utf8ChunkLen(")
        layout_struct = _extract_function(internal_src, "struct MenuPageLayout") + ";"
        builder_code = _extract_between(
            support_src,
            "constexpr size_t kMenuMaxItemsPerPage",
            "void SendMenuPage(",
        )

        # Build real captured catalogs across all 6 languages so the C++ test
        # exercises the exact output produced by openCatalogMenu().
        human_items = CORE_HUMAN_ITEMS + _load_custom_weapon_items()
        catalog_cases = []
        for lang_path in sorted(LANG_DIR.glob("*.json")):
            lang_code = lang_path.stem
            h_spec = _run_js_catalog_capture(human_items, lang_code, balance=999)
            z_spec = _run_js_catalog_capture(CORE_ZOMBIE_ITEMS, lang_code, balance=999)
            catalog_cases.append((f"human_{lang_code}", h_spec))
            catalog_cases.append((f"zombie_{lang_code}", z_spec))

        # Also include the pre-fix ~627B human Extra Items page (with verbose
        # descriptions + leading \w) to guarantee C++ alone prevents overflow.
        legacy_items = [
            {
                "id": it["key"],
                "label": f"\\w{it['name']} \\y[{it['cost']} AP] \\d- {it['desc']}",
                "enabled": True,
            }
            for it in human_items
        ]
        catalog_cases.append((
            "legacy_human_with_descs",
            {"title": "\\yReZE Shop \\w| \\y999 AP", "items": legacy_items, "exitOption": True},
        ))

        case_stmts = []
        for name, spec in catalog_cases:
            items_init = ",\n        ".join(
                f"{{{_cpp_escape(it['id'])}, {_cpp_escape(it['label'])}, {'true' if it['enabled'] else 'false'}}}"
                for it in spec["items"]
            )
            case_stmts.append(f"""
    {{
        reze::MenuSpec s{{{_cpp_escape(spec['title'])}, {{{items_init}}}, 0, {'true' if spec.get('exitOption', True) else 'false'}}};
        verifyMenu({json.dumps(name)}, s);
    }}""")

        harness_cpp = f"""
#include <algorithm>
#include <cassert>
#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <iostream>
#include <string>
#include <vector>

namespace reze {{
struct MenuItemSpec {{
    std::string id;
    std::string label;
    bool enabled = true;
}};
struct MenuSpec {{
    std::string title;
    std::vector<MenuItemSpec> items;
    int timeoutSec = 30;
    bool exitOption = true;
}};
}} // namespace reze

namespace reze::regame_bridge {{
{utf8_fn}
{layout_struct}
{builder_code}
static_assert(kMaxMenuBodyBytes <= 500, "kMaxMenuBodyBytes must stay safely below GoldSrc g_szMenuString[512]");
}} // namespace reze::regame_bridge

using namespace reze::regame_bridge;

static bool isValidUtf8(const std::string& s) {{
    size_t i = 0;
    while (i < s.size()) {{
        unsigned char c = static_cast<unsigned char>(s[i]);
        size_t need = 0;
        if (c < 0x80) need = 1;
        else if ((c & 0xE0) == 0xC0) need = 2;
        else if ((c & 0xF0) == 0xE0) need = 3;
        else if ((c & 0xF8) == 0xF0) need = 4;
        else return false;
        if (i + need > s.size()) return false;
        for (size_t k = 1; k < need; ++k) {{
            if ((static_cast<unsigned char>(s[i + k]) & 0xC0) != 0x80) return false;
        }}
        i += need;
    }}
    return true;
}}

static bool hasDanglingEscape(const std::string& s) {{
    size_t backslashes = 0;
    for (size_t i = s.size(); i > 0 && s[i - 1] == '\\\\'; --i) ++backslashes;
    return (backslashes & 1u) != 0u;
}}

static void verifyMenu(const char* name, const reze::MenuSpec& spec) {{
    const MenuPageLayout p0 = BuildMenuPage(spec, 0);
    assert(p0.totalPages >= 1);

    size_t expectedNextStart = 0;
    std::vector<std::string> visitedIds;
    for (size_t p = 0; p < p0.totalPages; ++p) {{
        const MenuPageLayout layout = BuildMenuPage(spec, static_cast<int>(p));
        assert(layout.page == static_cast<int>(p));
        assert(layout.totalPages == p0.totalPages);
        assert(layout.startIdx == expectedNextStart);
        assert(layout.count <= kMenuMaxItemsPerPage);
        assert(layout.hasBack == (p > 0));
        assert(layout.hasNext == (p + 1 < p0.totalPages));
        if (spec.items.empty()) {{
            assert(layout.count == 0);
        }} else {{
            assert(layout.count >= 1);
        }}

        // Hard GoldSrc g_szMenuString[512] safety invariants.
        if (layout.body.size() > kMaxMenuBodyBytes || layout.body.size() >= 512) {{
            std::cerr << "FAIL " << name << " page " << p << " size=" << layout.body.size() << "\\n";
            std::abort();
        }}
        assert(isValidUtf8(layout.body));
        assert(!hasDanglingEscape(layout.body));

        // Verify chunking matches SendMenuPage (<= 170B UTF-8 chunks) and
        // reassembles to the exact page body.
        std::string reassembled;
        size_t pos = 0;
        while (pos < layout.body.size()) {{
            const size_t len = Utf8ChunkLen(layout.body, pos, kMenuChunkBytes);
            assert(len > 0 && len <= kMenuChunkBytes);
            std::string chunk = layout.body.substr(pos, len);
            assert(isValidUtf8(chunk));
            reassembled += chunk;
            pos += len;
        }}
        assert(reassembled == layout.body);
        assert(reassembled.size() <= 511);

        // Verify Back / Next / Exit labels and key bits.
        if (layout.hasBack) {{
            assert(layout.body.find("\\\\r8. \\\\wBack\\n") != std::string::npos);
            assert((layout.keys & (1 << 7)) != 0);
        }} else {{
            assert((layout.keys & (1 << 7)) == 0);
        }}
        if (layout.hasNext) {{
            assert(layout.body.find("\\\\r9. \\\\wNext\\n") != std::string::npos);
            assert((layout.keys & (1 << 8)) != 0);
        }} else {{
            assert((layout.keys & (1 << 8)) == 0);
        }}
        if (spec.exitOption) {{
            assert(layout.body.find("\\\\r0. \\\\wExit\\n") != std::string::npos);
            assert((layout.keys & (1 << 9)) != 0);
        }}

        // Verify exact slot -> item mapping and enabled key bits.
        for (size_t off = 0; off < layout.count; ++off) {{
            const size_t idx = layout.startIdx + off;
            assert(idx < spec.items.size());
            visitedIds.push_back(spec.items[idx].id);
            const bool bit = (layout.keys & (1 << off)) != 0;
            assert(bit == spec.items[idx].enabled);
        }}
        for (size_t off = layout.count; off < 7; ++off) {{
            assert((layout.keys & (1 << off)) == 0);
        }}

        expectedNextStart += layout.count;
    }}

    assert(expectedNextStart == spec.items.size());
    assert(visitedIds.size() == spec.items.size());
    for (size_t i = 0; i < spec.items.size(); ++i) {{
        assert(visitedIds[i] == spec.items[i].id);
    }}

    // Out-of-range page clamping.
    assert(BuildMenuPage(spec, -5).page == 0);
    assert(BuildMenuPage(spec, 9999).page == static_cast<int>(p0.totalPages - 1));
}}

int main() {{
    {"".join(case_stmts)}

    // 1. Empty menu
    {{
        reze::MenuSpec empty{{"Empty", {{}}, 0, true}};
        verifyMenu("empty", empty);
        const auto l = BuildMenuPage(empty, 0);
        assert(l.totalPages == 1 && l.count == 0 && l.keys == (1 << 9));
    }}

    // 2. Single-page fast path (7 compact items fit comfortably)
    {{
        reze::MenuSpec compact{{"\\\\yCompact", {{}}, 0, true}};
        for (int i = 0; i < 7; ++i) {{
            compact.items.push_back({{"i" + std::to_string(i), "Item " + std::to_string(i), true}});
        }}
        verifyMenu("compact_7", compact);
        assert(BuildMenuPage(compact, 0).totalPages == 1);
    }}

    // 3. Color-code deduplication (title, enabled \\w / \\y, disabled \\d)
    {{
        reze::MenuSpec colors{{
            "\\\\yAlready Colored",
            {{
                {{"a", "\\\\wWhite Item", true}},
                {{"b", "\\\\yYellow Item", true}},
                {{"c", "\\\\dDim Disabled", false}},
                {{"d", "Plain Item", true}},
            }},
            0,
            true,
        }};
        verifyMenu("color_dedup", colors);
        const auto l = BuildMenuPage(colors, 0);
        assert(l.body.find("\\\\y\\\\y") == std::string::npos);
        assert(l.body.find("\\\\w\\\\w") == std::string::npos);
        assert(l.body.find("\\\\w\\\\y") == std::string::npos);
        assert(l.body.find("\\\\d3. \\\\d") == std::string::npos);
        assert(l.body.find("\\\\r1. \\\\wWhite Item\\n") != std::string::npos);
        assert(l.body.find("\\\\r2. \\\\yYellow Item\\n") != std::string::npos);
        assert(l.body.find("\\\\d3. Dim Disabled\\\\w\\n") != std::string::npos);
        assert(l.body.find("\\\\r4. \\\\wPlain Item\\n") != std::string::npos);
    }}

    // 4. Huge multi-byte UTF-8 single item + huge title + navigation intact
    {{
        std::string utf8Big;
        for (int i = 0; i < 200; ++i) utf8Big += "\\xc3\\xa9\\xc5\\x9f"; // "éş" (4 bytes)
        std::string hugeTitle;
        for (int i = 0; i < 150; ++i) hugeTitle += "\\xc3\\xa7\\xc4\\x9f"; // "çğ" (4 bytes)
        reze::MenuSpec huge{{
            hugeTitle,
            {{
                {{"prev", "First", true}},
                {{"big", utf8Big + "\\\\w", true}},
                {{"next", "Last", true}},
            }},
            0,
            true,
        }};
        verifyMenu("huge_utf8_and_title", huge);
        const auto p1 = BuildMenuPage(huge, 1);
        assert(p1.hasBack && p1.hasNext);
        assert(p1.body.size() <= kMaxMenuBodyBytes);
    }}

    // 5. Trailing backslash truncation safety
    {{
        std::string pad(300, 'x');
        assert(!hasDanglingEscape(TruncateMenuLine(pad + "\\\\w", 301)));
        assert(TruncateMenuLine("\\xc3\\xa9", 1).empty());
    }}

    std::cout << "ALL PASS\\n";
    return 0;
}}
"""
        flags = [gpp, "-std=c++20", "-Wall", "-Wextra", "-Werror"]
        with tempfile.TemporaryDirectory() as tmp:
            src = os.path.join(tmp, "menu_limits_test.cpp")
            exe = os.path.join(tmp, "menu_limits_test")
            pathlib.Path(src).write_text(harness_cpp, encoding="utf-8")
            cc = subprocess.run(flags + [src, "-o", exe], capture_output=True, text=True)
            self.assertEqual(cc.returncode, 0, f"Compile failed:\n{cc.stdout}\n{cc.stderr}")
            run = subprocess.run([exe], capture_output=True, text=True, timeout=60)
            self.assertEqual(run.returncode, 0, f"Test failed:\n{run.stdout}\n{run.stderr}")
            self.assertIn("ALL PASS", run.stdout)


if __name__ == "__main__":
    unittest.main()
