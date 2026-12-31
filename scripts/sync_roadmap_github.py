#!/usr/bin/env python3
"""One-way idempotent sync from roadmap/roadmap.json -> GitHub Milestones, Labels & Issues.

Uses the locally authenticated `gh` CLI — zero tokens in files, zero wasted
GitHub Actions compute minutes.

Safety guarantees:
  - Defaults to --dry-run unless --apply is explicitly passed.
  - NEVER modifies or closes community issues: only touches issues matching a
    recorded `github_issue` or carrying BOTH the `managed::roadmap` label AND the
    embedded `<!-- reze-roadmap-id: <id> -->` marker.
  - Validates roadmap/roadmap.json via generate_roadmap.validate_roadmap first.
  - With --apply --write-ids, persists assigned GitHub milestone/issue numbers back
    to roadmap/roadmap.json and regenerates docs/ROADMAP.md.

Usage:
  python3 -B scripts/sync_roadmap_github.py --dry-run
  python3 -B scripts/sync_roadmap_github.py --apply --write-ids
"""
from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
import urllib.parse
from pathlib import Path
from typing import Any

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))

from generate_roadmap import (  # noqa: E402
    HORIZON_DISPLAY,
    STATUS_DISPLAY,
    load_roadmap,
    render_roadmap_markdown,
    validate_roadmap,
)

MARKER_PREFIX = "<!-- reze-roadmap-id: "
MARKER_RE = re.compile(r"<!--\s*reze-roadmap-id:\s*([a-z0-9-]+)\s*-->")


class GhClient:
    """Thin wrapper around `gh api` for GitHub REST calls."""

    def __init__(self, project: str) -> None:
        self.project = project

    def api(
        self,
        endpoint: str,
        method: str = "GET",
        fields: dict[str, Any] | None = None,
        paginate: bool = False,
    ) -> Any:
        url = f"repos/{self.project}/{endpoint.lstrip('/')}"
        cmd = ["gh", "api", url, "-X", method]
        if paginate:
            cmd.append("--paginate")
        payload_input: str | None = None
        if fields is not None:
            body = {key: val for key, val in fields.items() if val is not None}
            cmd.extend(["-H", "Content-Type: application/json", "--input", "-"])
            payload_input = json.dumps(body)
        proc = subprocess.run(
            cmd,
            input=payload_input,
            capture_output=True,
            text=True,
            check=False,
        )
        if proc.returncode != 0:
            err = (proc.stderr or proc.stdout).strip()
            raise RuntimeError(f"gh api {method} {url} failed (rc={proc.returncode}): {err}")
        raw = proc.stdout.strip()
        if not raw:
            return None
        # `gh api --paginate` emits concatenated JSON arrays across pages;
        # use JSONDecoder.raw_decode so literal "][" inside issue bodies never splits.
        if paginate:
            decoder = json.JSONDecoder()
            merged: list[Any] = []
            idx = 0
            length = len(raw)
            while idx < length:
                while idx < length and raw[idx].isspace():
                    idx += 1
                if idx >= length:
                    break
                obj, idx = decoder.raw_decode(raw, idx)
                if isinstance(obj, list):
                    merged.extend(obj)
                else:
                    merged.append(obj)
            return merged
        return json.loads(raw)


def build_issue_labels(item: dict[str, Any]) -> list[str]:
    return [
        "managed::roadmap",
        f"horizon::{item['horizon']}",
        f"area::{item['area']}",
        f"status::{item['status']}",
    ]


def build_issue_body(item: dict[str, Any], data: dict[str, Any], root: Path) -> str:
    github_url = data["github_url"].rstrip("/")
    marker = f"{MARKER_PREFIX}{item['id']} -->"
    deps = ", ".join(f"`{d}`" for d in item["depends_on"]) if item["depends_on"] else "None"
    playtest = "Required before closing" if item["playtest_required"] else "Automated checks only"

    lines = [
        marker,
        "<!-- Managed one-way by scripts/sync_roadmap_github.py from roadmap/roadmap.json. -->",
        "",
        f"**Milestone:** `{item['milestone']}` · **Horizon:** {HORIZON_DISPLAY[item['horizon']]} · **Area:** `{item['area']}`",
        f"**Status:** {STATUS_DISPLAY[item['status']]} · **Dependencies:** {deps} · **Playtest Gate:** {playtest}",
        "",
        "### Summary",
        "",
        item["summary"],
        "",
    ]

    if item["spec_path"]:
        spec_url = f"{github_url}/blob/main/{item['spec_path']}"
        lines.extend([
            "### Just-in-Time AI Execution Spec",
            "",
            f"Canonical spec: [`{item['spec_path']}`]({spec_url})",
            "",
            "<details>",
            "<summary>Expanded spec snapshot</summary>",
            "",
            (root / item["spec_path"]).read_text(encoding="utf-8").strip(),
            "",
            "</details>",
            "",
        ])
    else:
        lines.extend([
            "### Specification Status",
            "",
            "_Queued in a future milestone. A full Just-in-Time AI execution spec (`roadmap/specs/"
            f"{item['id']}.md`) will be authored before promoting this item to `status::spec-ready`._",
            "",
        ])

    return "\n".join(lines).strip() + "\n"


def extract_roadmap_id(body: str | None) -> str | None:
    if not body:
        return None
    match = MARKER_RE.search(body)
    return match.group(1) if match else None


def _gh_milestone_state(state: str) -> str:
    return "open" if state == "active" else "closed"


def _norm_milestone_state(gh_state: str | None) -> str:
    return "active" if gh_state == "open" else "closed"


def sync_labels(
    client: GhClient,
    desired_labels: list[dict[str, Any]],
    existing_labels: list[dict[str, Any]],
    apply: bool,
) -> tuple[int, int, int]:
    by_name = {lbl["name"]: lbl for lbl in existing_labels}
    created = updated = unchanged = 0

    for lbl in desired_labels:
        name = lbl["name"]
        color = lbl["color"].lstrip("#").lower()
        desc = lbl["description"]
        cur = by_name.get(name)
        if cur is None:
            print(f"[LABEL CREATE] {name} (#{color})")
            created += 1
            if apply:
                client.api("labels", method="POST", fields={"name": name, "color": color, "description": desc})
        else:
            cur_color = str(cur.get("color", "")).lstrip("#").lower()
            cur_desc = str(cur.get("description") or "")
            if cur_color != color or cur_desc != desc:
                print(f"[LABEL UPDATE] {name} (#{cur_color}->#{color})")
                updated += 1
                if apply:
                    client.api(
                        f"labels/{urllib.parse.quote(name, safe='')}",
                        method="PATCH",
                        fields={"color": color, "description": desc},
                    )
            else:
                unchanged += 1
    return created, updated, unchanged


def sync_milestones(
    client: GhClient,
    desired_milestones: list[dict[str, Any]],
    existing_milestones: list[dict[str, Any]],
    apply: bool,
) -> tuple[dict[str, int], int, int, int]:
    by_num = {int(m["number"]): m for m in existing_milestones}
    by_title = {m["title"]: m for m in existing_milestones}
    by_prefix = {str(m["title"]).split(" ", 1)[0]: m for m in existing_milestones}

    resolved_nums: dict[str, int] = {}
    created = updated = unchanged = 0

    for ms in desired_milestones:
        cur = None
        if ms.get("github_milestone") in by_num:
            cur = by_num[ms["github_milestone"]]
        elif ms["title"] in by_title:
            cur = by_title[ms["title"]]
        elif ms["id"] in by_prefix:
            cur = by_prefix[ms["id"]]

        desired_gh_state = _gh_milestone_state(ms["state"])
        if cur is None:
            print(f"[MILESTONE CREATE] {ms['title']} (state={ms['state']})")
            created += 1
            if apply:
                res = client.api(
                    "milestones",
                    method="POST",
                    fields={
                        "title": ms["title"],
                        "description": ms["description"],
                        "state": desired_gh_state,
                    },
                )
                resolved_nums[ms["id"]] = int(res["number"])
        else:
            num = int(cur["number"])
            resolved_nums[ms["id"]] = num
            cur_state = _norm_milestone_state(cur.get("state"))
            needs_update = (
                cur.get("title") != ms["title"]
                or str(cur.get("description") or "") != ms["description"]
                or cur_state != ms["state"]
            )
            if needs_update:
                print(f"[MILESTONE UPDATE] #{num} {ms['title']} (state={ms['state']})")
                updated += 1
                if apply:
                    client.api(
                        f"milestones/{num}",
                        method="PATCH",
                        fields={
                            "title": ms["title"],
                            "description": ms["description"],
                            "state": desired_gh_state,
                        },
                    )
            else:
                unchanged += 1

    return resolved_nums, created, updated, unchanged


def _issue_label_names(issue: dict[str, Any]) -> list[str]:
    raw_labels = issue.get("labels") or []
    names = []
    for entry in raw_labels:
        if isinstance(entry, dict) and isinstance(entry.get("name"), str):
            names.append(entry["name"])
        elif isinstance(entry, str):
            names.append(entry)
    return sorted(names)


def sync_issues(
    client: GhClient,
    data: dict[str, Any],
    root: Path,
    milestone_nums: dict[str, int],
    existing_managed_issues: list[dict[str, Any]],
    apply: bool,
) -> tuple[dict[str, int], int, int, int]:
    only_issues = [iss for iss in existing_managed_issues if "pull_request" not in iss]
    by_num = {int(iss["number"]): iss for iss in only_issues}
    by_roadmap_id: dict[str, dict[str, Any]] = {}
    for iss in only_issues:
        rid = extract_roadmap_id(iss.get("body"))
        if rid:
            by_roadmap_id[rid] = iss

    resolved_nums: dict[str, int] = {}
    created = updated = unchanged = 0

    for item in data["items"]:
        cur = None
        if item.get("github_issue") in by_num:
            cur = by_num[item["github_issue"]]
        elif item["id"] in by_roadmap_id:
            cur = by_roadmap_id[item["id"]]

        desired_title = item["title"]
        desired_body = build_issue_body(item, data, root)
        desired_labels = build_issue_labels(item)
        desired_state = "closed" if item["status"] == "done" else "open"
        desired_ms_num = milestone_nums.get(item["milestone"])

        if cur is None:
            print(
                f"[ISSUE CREATE] [{item['milestone']}] {item['id']}: {desired_title} "
                f"labels={','.join(desired_labels)}"
            )
            created += 1
            if apply:
                fields: dict[str, Any] = {
                    "title": desired_title,
                    "body": desired_body,
                    "labels": desired_labels,
                }
                if desired_ms_num is not None:
                    fields["milestone"] = desired_ms_num
                res = client.api("issues", method="POST", fields=fields)
                num = int(res["number"])
                resolved_nums[item["id"]] = num
                if desired_state == "closed":
                    client.api(f"issues/{num}", method="PATCH", fields={"state": "closed"})
        else:
            num = int(cur["number"])
            resolved_nums[item["id"]] = num
            cur_labels = _issue_label_names(cur)
            cur_ms_num = (cur.get("milestone") or {}).get("number")
            cur_state = cur.get("state")
            needs_update = (
                cur.get("title") != desired_title
                or (cur.get("body") or "").strip() != desired_body.strip()
                or cur_labels != sorted(desired_labels)
                or (desired_ms_num is not None and cur_ms_num != desired_ms_num)
                or cur_state != desired_state
            )
            if needs_update:
                print(f"[ISSUE UPDATE] #{num} {item['id']}: {desired_title}")
                updated += 1
                if apply:
                    fields = {
                        "title": desired_title,
                        "body": desired_body,
                        "labels": desired_labels,
                        "state": desired_state,
                    }
                    if desired_ms_num is not None:
                        fields["milestone"] = desired_ms_num
                    client.api(f"issues/{num}", method="PATCH", fields=fields)
            else:
                unchanged += 1

    return resolved_nums, created, updated, unchanged


def write_back_ids(
    root: Path,
    data: dict[str, Any],
    milestone_nums: dict[str, int],
    issue_nums: dict[str, int],
) -> bool:
    changed = False
    for ms in data["milestones"]:
        new_num = milestone_nums.get(ms["id"])
        if new_num is not None and ms.get("github_milestone") != new_num:
            ms["github_milestone"] = new_num
            changed = True
    for item in data["items"]:
        new_num = issue_nums.get(item["id"])
        if new_num is not None and item.get("github_issue") != new_num:
            item["github_issue"] = new_num
            changed = True

    if changed:
        roadmap_path = root / "roadmap" / "roadmap.json"
        roadmap_path.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
        docs_path = root / "docs" / "ROADMAP.md"
        docs_path.write_text(render_roadmap_markdown(data), encoding="utf-8")
    return changed


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="One-way sync from roadmap/roadmap.json to GitHub Milestones, Labels & Issues via gh."
    )
    parser.add_argument(
        "--root",
        type=Path,
        default=Path(__file__).resolve().parent.parent,
        help="Repository root directory",
    )
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--dry-run", action="store_true", help="Preview changes without mutating GitHub (default)")
    mode.add_argument("--apply", action="store_true", help="Apply creations/updates to GitHub")
    parser.add_argument(
        "--write-ids",
        action="store_true",
        help="With --apply, write resolved GitHub milestone/issue numbers back to roadmap.json and regenerate docs/ROADMAP.md",
    )
    args = parser.parse_args(argv)
    root = args.root.resolve()
    apply = bool(args.apply)

    if args.write_ids and not apply:
        print("[FAIL] --write-ids requires --apply", file=sys.stderr)
        return 2

    data = load_roadmap(root)
    errors = validate_roadmap(data, root)
    if errors:
        for err in errors:
            print(f"[FAIL] {err}", file=sys.stderr)
        return 1

    client = GhClient(data["project"])
    mode_label = "APPLY" if apply else "DRY-RUN"
    print(f"[sync-roadmap] Mode: {mode_label} | Project: {data['project']}")

    existing_labels = client.api("labels?per_page=100", paginate=True) or []
    existing_milestones = client.api("milestones?state=all&per_page=100", paginate=True) or []
    existing_managed_issues = (
        client.api("issues?labels=managed::roadmap&state=all&per_page=100", paginate=True) or []
    )

    l_c, l_u, l_n = sync_labels(client, data["labels"], existing_labels, apply)
    ms_nums, m_c, m_u, m_n = sync_milestones(client, data["milestones"], existing_milestones, apply)
    iss_nums, i_c, i_u, i_n = sync_issues(client, data, root, ms_nums, existing_managed_issues, apply)

    print(
        f"[sync-roadmap] Summary ({mode_label}): "
        f"labels +{l_c}/~{l_u}/={l_n} | milestones +{m_c}/~{m_u}/={m_n} | issues +{i_c}/~{i_u}/={i_n}"
    )

    if apply and args.write_ids:
        updated = write_back_ids(root, data, ms_nums, iss_nums)
        if updated:
            print("[sync-roadmap] Updated github_milestone / github_issue in roadmap/roadmap.json and regenerated docs/ROADMAP.md.")
        else:
            print("[sync-roadmap] roadmap/roadmap.json IDs already up to date.")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
