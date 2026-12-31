#!/usr/bin/env python3
"""Validate roadmap/roadmap.json and generate docs/ROADMAP.md.

Mirrors ReZE's JSON + generated-Markdown discipline (like scripts/generate_reze_api.py):
  - Enforces schema-level and semantic invariants on roadmap/roadmap.json:
      * unique label, milestone, and item IDs
      * valid enum values & SemVer milestone IDs
      * milestone max_items caps (anti-bloat guard)
      * acyclic depends_on graph referencing real items
      * Just-in-Time AI spec contract: any item with status in
        {spec-ready, in-progress, needs-playtest} MUST have a spec_path on disk
        containing all 6 required contract headings
  - Renders docs/ROADMAP.md deterministically.
  - With --check, fails non-zero if validation fails or docs/ROADMAP.md has drifted.

Usage:
  python3 -B scripts/generate_roadmap.py [--root <dir>] [--check | --next]
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path
from typing import Any

sys.dont_write_bytecode = True

RE_PROJECT = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")
RE_GITHUB_URL = re.compile(r"^https://github\.com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")
RE_LABEL = re.compile(r"^[a-z0-9_-]+::[a-z0-9_-]+$")
RE_HEX_COLOR = re.compile(r"^#[0-9A-Fa-f]{6}$")
RE_MILESTONE_ID = re.compile(
    r"^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-(beta|rc)\.(0|[1-9][0-9]*))?$"
)
RE_ITEM_ID = re.compile(r"^[a-z0-9]+(-[a-z0-9]+)*$")
RE_SPEC_PATH = re.compile(r"^roadmap/specs/[a-z0-9]+(-[a-z0-9]+)*\.md$")
RE_PR_URL = re.compile(r"^https://github\.com/.+/pull/[0-9]+$")

VALID_MILESTONE_STATES = frozenset({"active", "closed"})
VALID_MILESTONE_HORIZONS = frozenset({"present-proof", "future-proof", "mixed"})
VALID_TARGET_KINDS = frozenset({"beta", "rc", "stable", "minor"})
VALID_ITEM_HORIZONS = frozenset({"present-proof", "future-proof"})
VALID_AREAS = frozenset({"native", "js", "ops", "migration", "website"})
VALID_STATUSES = frozenset({"planned", "spec-ready", "in-progress", "needs-playtest", "done"})
SPEC_REQUIRED_STATUSES = frozenset({"spec-ready", "in-progress", "needs-playtest"})

REQUIRED_SPEC_HEADINGS = (
    "## 1. Goal",
    "## 2. Non-Goals",
    "## 3. Affected Files",
    "## 4. Implementation Plan",
    "## 5. Automated Verification",
    "## 6. Human Playtest Gate",
)

STATUS_DISPLAY = {
    "planned": "Planned",
    "spec-ready": "Spec Ready",
    "in-progress": "In Progress",
    "needs-playtest": "Needs Playtest",
    "done": "Done",
}

HORIZON_DISPLAY = {
    "present-proof": "Present-Proof (2026)",
    "future-proof": "Future-Proof (2027+)",
    "mixed": "Present + Future",
}


def load_roadmap(root: Path) -> dict[str, Any]:
    path = root / "roadmap" / "roadmap.json"
    with path.open("r", encoding="utf-8") as fh:
        data = json.load(fh)
    if not isinstance(data, dict):
        raise ValueError("roadmap/roadmap.json must be a JSON object")
    return data


def _detect_cycles(deps: dict[str, list[str]]) -> list[str]:
    state: dict[str, int] = {}  # 0=unvisited, 1=visiting, 2=done
    errors: list[str] = []

    def dfs(node: str, trail: list[str]) -> None:
        state[node] = 1
        for nxt in deps.get(node, []):
            if nxt not in deps:
                continue
            st = state.get(nxt, 0)
            if st == 1:
                cycle = " -> ".join(trail[trail.index(nxt) :] + [nxt])
                errors.append(f"Dependency cycle detected: {cycle}")
            elif st == 0:
                dfs(nxt, trail + [nxt])
        state[node] = 2

    for item_id in deps:
        if state.get(item_id, 0) == 0:
            dfs(item_id, [item_id])
    return errors


def validate_roadmap(data: dict[str, Any], root: Path) -> list[str]:
    """Validate roadmap.json schema & semantic invariants; return list of error strings."""
    errors: list[str] = []

    if data.get("schema_version") != 1:
        errors.append(f"schema_version must be 1 (got {data.get('schema_version')!r})")

    project = data.get("project")
    if not isinstance(project, str) or not RE_PROJECT.match(project):
        errors.append(f"Invalid project slug: {project!r}")

    github_url = data.get("github_url")
    if not isinstance(github_url, str) or not RE_GITHUB_URL.match(github_url):
        errors.append(f"Invalid github_url: {github_url!r}")

    # Labels
    labels = data.get("labels")
    label_names: set[str] = set()
    if not isinstance(labels, list) or not labels:
        errors.append("labels must be a non-empty array")
    else:
        for idx, lbl in enumerate(labels):
            if not isinstance(lbl, dict):
                errors.append(f"labels[{idx}] must be an object")
                continue
            name = lbl.get("name")
            color = lbl.get("color")
            desc = lbl.get("description")
            if not isinstance(name, str) or not RE_LABEL.match(name):
                errors.append(f"labels[{idx}].name invalid scoped label: {name!r}")
            elif name in label_names:
                errors.append(f"Duplicate label name: {name!r}")
            else:
                label_names.add(name)
            if not isinstance(color, str) or not RE_HEX_COLOR.match(color):
                errors.append(f"labels[{idx}].color invalid hex color: {color!r}")
            if not isinstance(desc, str) or len(desc.strip()) < 4:
                errors.append(f"labels[{idx}].description must be a non-empty string")

    required_labels = {
        "managed::roadmap",
        *(f"horizon::{h}" for h in VALID_ITEM_HORIZONS),
        *(f"area::{a}" for a in VALID_AREAS),
        *(f"status::{s}" for s in VALID_STATUSES),
    }
    missing_labels = sorted(required_labels - label_names)
    if missing_labels:
        errors.append(f"Missing required scoped labels in roadmap.json: {', '.join(missing_labels)}")

    # Milestones
    milestones = data.get("milestones")
    milestone_map: dict[str, dict[str, Any]] = {}
    if not isinstance(milestones, list) or not milestones:
        errors.append("milestones must be a non-empty array")
    else:
        for idx, ms in enumerate(milestones):
            if not isinstance(ms, dict):
                errors.append(f"milestones[{idx}] must be an object")
                continue
            ms_id = ms.get("id")
            if not isinstance(ms_id, str) or not RE_MILESTONE_ID.match(ms_id):
                errors.append(f"milestones[{idx}].id invalid SemVer tag: {ms_id!r}")
                continue
            if ms_id in milestone_map:
                errors.append(f"Duplicate milestone id: {ms_id!r}")
                continue
            milestone_map[ms_id] = ms
            if ms.get("state") not in VALID_MILESTONE_STATES:
                errors.append(f"Milestone {ms_id}: invalid state {ms.get('state')!r}")
            if ms.get("horizon") not in VALID_MILESTONE_HORIZONS:
                errors.append(f"Milestone {ms_id}: invalid horizon {ms.get('horizon')!r}")
            if ms.get("target_kind") not in VALID_TARGET_KINDS:
                errors.append(f"Milestone {ms_id}: invalid target_kind {ms.get('target_kind')!r}")
            max_items = ms.get("max_items")
            if not isinstance(max_items, int) or isinstance(max_items, bool) or not (1 <= max_items <= 8):
                errors.append(f"Milestone {ms_id}: max_items must be an int in 1..8")
            gmid = ms.get("github_milestone")
            if gmid is not None and (not isinstance(gmid, int) or isinstance(gmid, bool) or gmid < 1):
                errors.append(f"Milestone {ms_id}: github_milestone must be null or positive int")

    # Items
    items = data.get("items")
    item_ids: set[str] = set()
    counts_per_ms: dict[str, int] = {ms_id: 0 for ms_id in milestone_map}
    dep_graph: dict[str, list[str]] = {}
    if not isinstance(items, list) or not items:
        errors.append("items must be a non-empty array")
    else:
        for idx, item in enumerate(items):
            if not isinstance(item, dict):
                errors.append(f"items[{idx}] must be an object")
                continue
            item_id = item.get("id")
            if not isinstance(item_id, str) or not RE_ITEM_ID.match(item_id) or not (3 <= len(item_id) <= 48):
                errors.append(f"items[{idx}].id invalid slug: {item_id!r}")
                continue
            if item_id in item_ids:
                errors.append(f"Duplicate item id: {item_id!r}")
                continue
            item_ids.add(item_id)

            ms_id = item.get("milestone")
            if ms_id not in milestone_map:
                errors.append(f"Item {item_id}: unknown milestone {ms_id!r}")
            else:
                counts_per_ms[ms_id] += 1

            if item.get("horizon") not in VALID_ITEM_HORIZONS:
                errors.append(f"Item {item_id}: invalid horizon {item.get('horizon')!r}")
            if item.get("area") not in VALID_AREAS:
                errors.append(f"Item {item_id}: invalid area {item.get('area')!r}")
            status = item.get("status")
            if status not in VALID_STATUSES:
                errors.append(f"Item {item_id}: invalid status {status!r}")

            title = item.get("title")
            if not isinstance(title, str) or not (5 <= len(title.strip()) <= 120):
                errors.append(f"Item {item_id}: title must be 5..120 chars")
            summary = item.get("summary")
            if not isinstance(summary, str) or not (12 <= len(summary.strip()) <= 360):
                errors.append(f"Item {item_id}: summary must be 12..360 chars")

            if not isinstance(item.get("playtest_required"), bool):
                errors.append(f"Item {item_id}: playtest_required must be a boolean")

            gissue = item.get("github_issue")
            if gissue is not None and (not isinstance(gissue, int) or isinstance(gissue, bool) or gissue < 1):
                errors.append(f"Item {item_id}: github_issue must be null or positive int")

            pr_url = item.get("pr_url")
            if pr_url is not None and (not isinstance(pr_url, str) or not RE_PR_URL.match(pr_url)):
                errors.append(f"Item {item_id}: pr_url must be null or valid GitHub PR URL")

            spec_path = item.get("spec_path")
            if status in SPEC_REQUIRED_STATUSES and not spec_path:
                errors.append(
                    f"Item {item_id}: status={status!r} requires a Just-in-Time spec_path under roadmap/specs/"
                )
            if spec_path is not None:
                if not isinstance(spec_path, str) or not RE_SPEC_PATH.match(spec_path):
                    errors.append(f"Item {item_id}: invalid spec_path {spec_path!r}")
                else:
                    full_spec = root / spec_path
                    if not full_spec.is_file():
                        errors.append(f"Item {item_id}: spec_path does not exist on disk: {spec_path}")
                    else:
                        spec_text = full_spec.read_text(encoding="utf-8")
                        for heading in REQUIRED_SPEC_HEADINGS:
                            if heading not in spec_text:
                                errors.append(
                                    f"Item {item_id}: spec {spec_path} missing required section '{heading}'"
                                )

            deps = item.get("depends_on")
            if not isinstance(deps, list) or len(deps) != len(set(deps)):
                errors.append(f"Item {item_id}: depends_on must be a unique list of item IDs")
                dep_graph[item_id] = []
            else:
                dep_graph[item_id] = [d for d in deps if isinstance(d, str)]

        # Cross-item dependency checks
        for item_id, deps in dep_graph.items():
            for dep in deps:
                if dep == item_id:
                    errors.append(f"Item {item_id}: cannot depend on itself")
                elif dep not in item_ids:
                    errors.append(f"Item {item_id}: unknown depends_on target {dep!r}")
        errors.extend(_detect_cycles(dep_graph))

        # Milestone anti-bloat cap checks
        for ms_id, ms in milestone_map.items():
            cap = ms.get("max_items", 5)
            count = counts_per_ms.get(ms_id, 0)
            if isinstance(cap, int) and count > cap:
                errors.append(f"Milestone {ms_id}: has {count} items, exceeding max_items cap ({cap})")

    return errors


def _escape_md_cell(text: str) -> str:
    return text.replace("|", "\\|").replace("\n", " ").strip()


def render_roadmap_markdown(data: dict[str, Any]) -> str:
    """Render deterministic docs/ROADMAP.md from roadmap/roadmap.json."""
    github_url = data["github_url"].rstrip("/")
    milestones = data["milestones"]
    items = data["items"]

    by_ms: dict[str, list[dict[str, Any]]] = {m["id"]: [] for m in milestones}
    for item in items:
        by_ms[item["milestone"]].append(item)

    total = len(items)
    done = sum(1 for i in items if i["status"] == "done")
    spec_ready = sum(1 for i in items if i["status"] == "spec-ready")
    in_prog = sum(1 for i in items if i["status"] in ("in-progress", "needs-playtest"))
    present_cnt = sum(1 for i in items if i["horizon"] == "present-proof")
    future_cnt = sum(1 for i in items if i["horizon"] == "future-proof")

    lines: list[str] = [
        "<!-- AUTO-GENERATED by scripts/generate_roadmap.py from roadmap/roadmap.json. Do not edit directly. -->",
        "",
        "# ReZE Roadmap",
        "",
        "Canonical release roadmap for **ReZE** (Present-Proof `v3.0.0` GA launch + Future-Proof `v3.1+` / `v3.2+` resilience). "
        "Authored in Git (`roadmap/roadmap.json` + Just-in-Time AI specs under `roadmap/specs/`), synced one-way to "
        f"[GitHub Milestones & Issues]({github_url}/issues?q=label%3Amanaged%3A%3Aroadmap), and published at "
        "[reze.lolocloud.xyz/roadmap](https://reze.lolocloud.xyz/roadmap).",
        "",
        "## Snapshot",
        "",
        f"- **Tracked items:** {total} ({done} done · {in_prog} active · {spec_ready} spec-ready · {total - done - in_prog - spec_ready} planned)",
        f"- **Horizon mix:** {present_cnt} Present-Proof (2026 adoption) · {future_cnt} Future-Proof (2027+ resilience)",
        "- **Milestone discipline:** Beta milestones are capped at 3–5 feature-sized items. Only the active/next milestone carries full AI execution specs (`roadmap/specs/<id>.md`) to prevent spec rot.",
        "- **Delivery flow:** Feature branch (`feat/<id>`) → GitHub PR (`Closes #<issue>`) → GitHub Actions verification → maintainer review & playtest sign-off.",
        "",
        "## Milestones Overview",
        "",
        "| Milestone | Horizon | Channel | Scope | Progress |",
        "| --- | --- | --- | --- | --- |",
    ]

    for ms in milestones:
        ms_items = by_ms[ms["id"]]
        ms_done = sum(1 for i in ms_items if i["status"] == "done")
        anchor = re.sub(r"[^a-z0-9-]+", "", ms["title"].lower().replace(" ", "-").replace("—", ""))
        lines.append(
            f"| [`{ms['id']}`](#{anchor}) | {HORIZON_DISPLAY[ms['horizon']]} | `{ms['target_kind']}` | "
            f"{len(ms_items)} / {ms['max_items']} max | {ms_done}/{len(ms_items)} done |"
        )

    lines.append("")

    for ms in milestones:
        ms_items = by_ms[ms["id"]]
        lines.extend([
            "---",
            "",
            f"## {ms['title']}",
            "",
            f"> {ms['description']}",
            "",
            "| Item | Area | Horizon | Status | Spec / Issue |",
            "| --- | --- | --- | --- | --- |",
        ])
        for item in ms_items:
            refs: list[str] = []
            if item["spec_path"]:
                refs.append(f"[Spec](../{item['spec_path']})")
            if item["github_issue"]:
                refs.append(f"[#{item['github_issue']}]({github_url}/issues/{item['github_issue']})")
            if item["pr_url"]:
                refs.append(f"[PR]({item['pr_url']})")
            ref_cell = " · ".join(refs) if refs else "Summary only (JIT)"

            deps_note = ""
            if item["depends_on"]:
                deps_note = " *(depends on: " + ", ".join(f"`{d}`" for d in item["depends_on"]) + ")*"
            playtest_tag = " · *Playtest gate*" if item["playtest_required"] else ""

            lines.append(
                f"| **`{item['id']}`** — {_escape_md_cell(item['title'])}{deps_note}{playtest_tag} "
                f"| `{item['area']}` | `{item['horizon']}` | {STATUS_DISPLAY[item['status']]} | {ref_cell} |"
            )
        lines.append("")

    lines.extend([
        "---",
        "",
        "## How This Roadmap Works",
        "",
        "1. **Edit `roadmap/roadmap.json`** (and add a Just-in-Time spec under `roadmap/specs/<id>.md` before setting an item to `spec-ready`).",
        "2. **Regenerate `docs/ROADMAP.md`:** `python3 -B scripts/generate_roadmap.py` (enforced automatically by `.githooks/pre-commit` and `scripts/gitops-check.sh`).",
        "3. **Preview & sync to GitHub:** `python3 -B scripts/sync_roadmap_github.py --dry-run`, then `--apply --write-ids` via authenticated `gh`.",
        "4. **Community issues stay separate:** External bug reports and feature requests use `.github/ISSUE_TEMPLATE/` without the `managed::roadmap` label, and graduate into `roadmap/roadmap.json` only after triage.",
        "",
    ])
    return "\n".join(lines)


def find_next_actionable(data: dict[str, Any]) -> dict[str, Any]:
    """Return the next unblocked spec-ready item, or a status hint if none are ready."""
    items_by_id = {item["id"]: item for item in data["items"]}
    active_milestones = [ms for ms in data["milestones"] if ms["state"] == "active"]

    for ms in active_milestones:
        ms_items = [item for item in data["items"] if item["milestone"] == ms["id"]]
        if not ms_items or all(i["status"] == "done" for i in ms_items):
            continue

        # 1. Look for an unblocked spec-ready item in this milestone
        for item in ms_items:
            if item["status"] != "spec-ready":
                continue
            unmet = [d for d in item["depends_on"] if items_by_id[d]["status"] != "done"]
            if not unmet:
                return {"action": "implement", "milestone": ms["id"], "item": item}

        # 2. Check if items are already in flight (in-progress / needs-playtest)
        in_flight = [i["id"] for i in ms_items if i["status"] in ("in-progress", "needs-playtest")]
        if in_flight:
            return {
                "action": "wait_in_flight",
                "milestone": ms["id"],
                "in_flight": in_flight,
            }

        # 3. Otherwise the milestone has planned items that need Just-in-Time specs
        planned = [i["id"] for i in ms_items if i["status"] == "planned"]
        if planned:
            return {
                "action": "author_jit_specs",
                "milestone": ms["id"],
                "planned": planned,
            }

    return {"action": "all_done"}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Validate roadmap/roadmap.json and generate docs/ROADMAP.md.")
    parser.add_argument(
        "--root",
        type=Path,
        default=Path(__file__).resolve().parent.parent,
        help="Repository root directory (default: parent of scripts/)",
    )
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument(
        "--check",
        action="store_true",
        help="Validate roadmap.json and verify docs/ROADMAP.md is up to date without writing",
    )
    mode.add_argument(
        "--next",
        action="store_true",
        help="Print the next unblocked spec-ready roadmap item (or milestone promotion hint)",
    )
    args = parser.parse_args(argv)
    root = args.root.resolve()

    try:
        data = load_roadmap(root)
    except Exception as exc:
        print(f"[FAIL] Unable to load roadmap/roadmap.json: {exc}", file=sys.stderr)
        return 1

    errors = validate_roadmap(data, root)
    if errors:
        for err in errors:
            print(f"[FAIL] {err}", file=sys.stderr)
        return 1

    if args.next:
        result = find_next_actionable(data)
        action = result["action"]
        if action == "implement":
            item = result["item"]
            print(f"NEXT_ACTION=implement")
            print(f"MILESTONE={result['milestone']}")
            print(f"ITEM_ID={item['id']}")
            print(f"TITLE={item['title']}")
            print(f"AREA={item['area']}")
            print(f"GITHUB_ISSUE={item['github_issue'] or ''}")
            print(f"SPEC_PATH={item['spec_path']}")
            print(f"PLAYTEST_REQUIRED={'true' if item['playtest_required'] else 'false'}")
        elif action == "wait_in_flight":
            print("NEXT_ACTION=wait_in_flight")
            print(f"MILESTONE={result['milestone']}")
            print(f"IN_FLIGHT={','.join(result['in_flight'])}")
        elif action == "author_jit_specs":
            print("NEXT_ACTION=author_jit_specs")
            print(f"MILESTONE={result['milestone']}")
            print(f"PLANNED={','.join(result['planned'])}")
        else:
            print("NEXT_ACTION=all_done")
        return 0

    rendered = render_roadmap_markdown(data)
    out_path = root / "docs" / "ROADMAP.md"

    if args.check:
        if not out_path.is_file():
            print("[FAIL] docs/ROADMAP.md is missing; run python3 -B scripts/generate_roadmap.py", file=sys.stderr)
            return 1
        existing = out_path.read_text(encoding="utf-8")
        if existing != rendered:
            print(
                "[FAIL] docs/ROADMAP.md is out of sync with roadmap/roadmap.json; "
                "run python3 -B scripts/generate_roadmap.py",
                file=sys.stderr,
            )
            return 1
        print(f"[OK] Roadmap valid ({len(data['milestones'])} milestones, {len(data['items'])} items) and docs/ROADMAP.md is up to date.")
        return 0

    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(rendered, encoding="utf-8")
    print(f"[OK] Generated {out_path.relative_to(root)} ({len(data['milestones'])} milestones, {len(data['items'])} items).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
