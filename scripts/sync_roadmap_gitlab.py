#!/usr/bin/env python3
"""One-way idempotent sync from roadmap/roadmap.json -> GitLab Milestones, Labels & Issues.

Uses the locally authenticated `glab` CLI (OS keyring) — zero tokens in files,
zero GitLab shared-runner compute minutes consumed.

Safety guarantees:
  - Defaults to --dry-run unless --apply is explicitly passed.
  - NEVER modifies or closes community issues: only touches issues matching a
    recorded `gitlab_iid` or carrying BOTH the `managed::roadmap` label AND the
    embedded `<!-- reze-roadmap-id: <id> -->` marker.
  - Validates roadmap/roadmap.json via generate_roadmap.validate_roadmap first.
  - With --apply --write-ids, persists assigned GitLab milestone/issue IDs back
    to roadmap/roadmap.json and regenerates docs/ROADMAP.md.

Usage:
  python3 -B scripts/sync_roadmap_gitlab.py --dry-run
  python3 -B scripts/sync_roadmap_gitlab.py --apply --write-ids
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


class GlabClient:
    """Thin wrapper around `glab api` for REST v4 calls."""

    def __init__(self, project: str) -> None:
        self.project = project
        self.encoded_project = urllib.parse.quote(project, safe="")

    def api(
        self,
        endpoint: str,
        method: str = "GET",
        fields: dict[str, Any] | None = None,
        paginate: bool = False,
    ) -> Any:
        url = f"projects/{self.encoded_project}/{endpoint.lstrip('/')}"
        cmd = ["glab", "api", url, "-X", method]
        if paginate:
            cmd.append("--paginate")
        payload_input: str | None = None
        if fields:
            body = {key: val for key, val in fields.items() if val is not None}
            if body:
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
            raise RuntimeError(f"glab api {method} {url} failed (rc={proc.returncode}): {err}")
        raw = proc.stdout.strip()
        if not raw:
            return None
        # `glab api --paginate` may emit concatenated JSON arrays across pages.
        if paginate and "][" in raw:
            merged: list[Any] = []
            for chunk in raw.split("]["):
                text = chunk
                if not text.startswith("["):
                    text = "[" + text
                if not text.endswith("]"):
                    text = text + "]"
                merged.extend(json.loads(text))
            return merged
        return json.loads(raw)


def build_issue_labels(item: dict[str, Any]) -> list[str]:
    return [
        "managed::roadmap",
        f"horizon::{item['horizon']}",
        f"area::{item['area']}",
        f"status::{item['status']}",
    ]


def build_issue_description(item: dict[str, Any], data: dict[str, Any], root: Path) -> str:
    gitlab_url = data["gitlab_url"].rstrip("/")
    marker = f"{MARKER_PREFIX}{item['id']} -->"
    deps = ", ".join(f"`{d}`" for d in item["depends_on"]) if item["depends_on"] else "None"
    playtest = "Required before closing" if item["playtest_required"] else "Automated checks only"

    lines = [
        marker,
        "<!-- Managed one-way by scripts/sync_roadmap_gitlab.py from roadmap/roadmap.json. -->",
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
        spec_url = f"{gitlab_url}/-/blob/main/{item['spec_path']}"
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


def extract_roadmap_id(description: str | None) -> str | None:
    if not description:
        return None
    match = MARKER_RE.search(description)
    return match.group(1) if match else None


def sync_labels(
    client: GlabClient,
    desired_labels: list[dict[str, Any]],
    existing_labels: list[dict[str, Any]],
    apply: bool,
) -> tuple[int, int, int]:
    by_name = {lbl["name"]: lbl for lbl in existing_labels}
    created = updated = unchanged = 0

    for lbl in desired_labels:
        name = lbl["name"]
        color = lbl["color"].upper()
        desc = lbl["description"]
        cur = by_name.get(name)
        if cur is None:
            print(f"[LABEL CREATE] {name} ({color})")
            created += 1
            if apply:
                client.api("labels", method="POST", fields={"name": name, "color": color, "description": desc})
        else:
            cur_color = str(cur.get("color", "")).upper()
            cur_desc = str(cur.get("description") or "")
            if cur_color != color or cur_desc != desc:
                print(f"[LABEL UPDATE] {name} ({cur_color}->{color})")
                updated += 1
                if apply:
                    client.api(
                        f"labels/{urllib.parse.quote(name, safe='')}",
                        method="PUT",
                        fields={"color": color, "description": desc},
                    )
            else:
                unchanged += 1
    return created, updated, unchanged


def sync_milestones(
    client: GlabClient,
    desired_milestones: list[dict[str, Any]],
    existing_milestones: list[dict[str, Any]],
    apply: bool,
) -> tuple[dict[str, int], int, int, int]:
    by_id = {m["id"]: m for m in existing_milestones}
    by_title = {m["title"]: m for m in existing_milestones}
    by_prefix = {}
    for m in existing_milestones:
        prefix = str(m["title"]).split(" ", 1)[0]
        by_prefix[prefix] = m

    resolved_ids: dict[str, int] = {}
    created = updated = unchanged = 0

    for ms in desired_milestones:
        cur = None
        if ms.get("gitlab_id") in by_id:
            cur = by_id[ms["gitlab_id"]]
        elif ms["title"] in by_title:
            cur = by_title[ms["title"]]
        elif ms["id"] in by_prefix:
            cur = by_prefix[ms["id"]]

        if cur is None:
            print(f"[MILESTONE CREATE] {ms['title']} (state={ms['state']})")
            created += 1
            if apply:
                res = client.api(
                    "milestones",
                    method="POST",
                    fields={"title": ms["title"], "description": ms["description"]},
                )
                resolved_ids[ms["id"]] = int(res["id"])
                if ms["state"] == "closed":
                    client.api(
                        f"milestones/{res['id']}",
                        method="PUT",
                        fields={"state_event": "close"},
                    )
        else:
            resolved_ids[ms["id"]] = int(cur["id"])
            needs_update = (
                cur.get("title") != ms["title"]
                or str(cur.get("description") or "") != ms["description"]
                or cur.get("state") != ms["state"]
            )
            if needs_update:
                print(f"[MILESTONE UPDATE] #{cur['id']} {ms['title']} (state={ms['state']})")
                updated += 1
                if apply:
                    fields: dict[str, Any] = {
                        "title": ms["title"],
                        "description": ms["description"],
                    }
                    if cur.get("state") != ms["state"]:
                        fields["state_event"] = "close" if ms["state"] == "closed" else "activate"
                    client.api(f"milestones/{cur['id']}", method="PUT", fields=fields)
            else:
                unchanged += 1

    return resolved_ids, created, updated, unchanged


def sync_issues(
    client: GlabClient,
    data: dict[str, Any],
    root: Path,
    milestone_ids: dict[str, int],
    existing_managed_issues: list[dict[str, Any]],
    apply: bool,
) -> tuple[dict[str, int], int, int, int]:
    by_iid = {int(iss["iid"]): iss for iss in existing_managed_issues}
    by_roadmap_id: dict[str, dict[str, Any]] = {}
    for iss in existing_managed_issues:
        rid = extract_roadmap_id(iss.get("description"))
        if rid:
            by_roadmap_id[rid] = iss

    resolved_iids: dict[str, int] = {}
    created = updated = unchanged = 0

    for item in data["items"]:
        cur = None
        if item.get("gitlab_iid") in by_iid:
            cur = by_iid[item["gitlab_iid"]]
        elif item["id"] in by_roadmap_id:
            cur = by_roadmap_id[item["id"]]

        desired_title = item["title"]
        desired_desc = build_issue_description(item, data, root)
        desired_labels = build_issue_labels(item)
        desired_state = "closed" if item["status"] == "done" else "opened"
        desired_ms_id = milestone_ids.get(item["milestone"])

        if cur is None:
            print(
                f"[ISSUE CREATE] [{item['milestone']}] {item['id']}: {desired_title} "
                f"labels={','.join(desired_labels)}"
            )
            created += 1
            if apply:
                fields: dict[str, Any] = {
                    "title": desired_title,
                    "description": desired_desc,
                    "labels": ",".join(desired_labels),
                }
                if desired_ms_id is not None:
                    fields["milestone_id"] = desired_ms_id
                res = client.api("issues", method="POST", fields=fields)
                iid = int(res["iid"])
                resolved_iids[item["id"]] = iid
                if desired_state == "closed":
                    client.api(f"issues/{iid}", method="PUT", fields={"state_event": "close"})
        else:
            iid = int(cur["iid"])
            resolved_iids[item["id"]] = iid
            cur_labels = sorted(cur.get("labels") or [])
            cur_ms_id = (cur.get("milestone") or {}).get("id")
            cur_state = cur.get("state")
            needs_update = (
                cur.get("title") != desired_title
                or (cur.get("description") or "").strip() != desired_desc.strip()
                or cur_labels != sorted(desired_labels)
                or (desired_ms_id is not None and cur_ms_id != desired_ms_id)
                or cur_state != desired_state
            )
            if needs_update:
                print(f"[ISSUE UPDATE] #{iid} {item['id']}: {desired_title}")
                updated += 1
                if apply:
                    fields = {
                        "title": desired_title,
                        "description": desired_desc,
                        "labels": ",".join(desired_labels),
                    }
                    if desired_ms_id is not None:
                        fields["milestone_id"] = desired_ms_id
                    if cur_state != desired_state:
                        fields["state_event"] = "close" if desired_state == "closed" else "reopen"
                    client.api(f"issues/{iid}", method="PUT", fields=fields)
            else:
                unchanged += 1

    return resolved_iids, created, updated, unchanged


def write_back_ids(
    root: Path,
    data: dict[str, Any],
    milestone_ids: dict[str, int],
    issue_iids: dict[str, int],
) -> bool:
    changed = False
    for ms in data["milestones"]:
        new_id = milestone_ids.get(ms["id"])
        if new_id is not None and ms.get("gitlab_id") != new_id:
            ms["gitlab_id"] = new_id
            changed = True
    for item in data["items"]:
        new_iid = issue_iids.get(item["id"])
        if new_iid is not None and item.get("gitlab_iid") != new_iid:
            item["gitlab_iid"] = new_iid
            changed = True

    if changed:
        roadmap_path = root / "roadmap" / "roadmap.json"
        roadmap_path.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
        docs_path = root / "docs" / "ROADMAP.md"
        docs_path.write_text(render_roadmap_markdown(data), encoding="utf-8")
    return changed


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="One-way sync from roadmap/roadmap.json to GitLab Milestones, Labels & Issues via glab."
    )
    parser.add_argument(
        "--root",
        type=Path,
        default=Path(__file__).resolve().parent.parent,
        help="Repository root directory",
    )
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--dry-run", action="store_true", help="Preview changes without mutating GitLab (default)")
    mode.add_argument("--apply", action="store_true", help="Apply creations/updates to GitLab")
    parser.add_argument(
        "--write-ids",
        action="store_true",
        help="With --apply, write resolved GitLab milestone/issue IDs back to roadmap.json and regenerate docs/ROADMAP.md",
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

    client = GlabClient(data["project"])
    mode_label = "APPLY" if apply else "DRY-RUN"
    print(f"[sync-roadmap] Mode: {mode_label} | Project: {data['project']}")

    existing_labels = client.api("labels?per_page=100", paginate=True) or []
    existing_milestones = client.api("milestones?per_page=100", paginate=True) or []
    existing_managed_issues = (
        client.api("issues?labels=managed::roadmap&state=all&per_page=100", paginate=True) or []
    )

    l_c, l_u, l_n = sync_labels(client, data["labels"], existing_labels, apply)
    ms_ids, m_c, m_u, m_n = sync_milestones(client, data["milestones"], existing_milestones, apply)
    iss_iids, i_c, i_u, i_n = sync_issues(client, data, root, ms_ids, existing_managed_issues, apply)

    print(
        f"[sync-roadmap] Summary ({mode_label}): "
        f"labels +{l_c}/~{l_u}/={l_n} | milestones +{m_c}/~{m_u}/={m_n} | issues +{i_c}/~{i_u}/={i_n}"
    )

    if apply and args.write_ids:
        updated = write_back_ids(root, data, ms_ids, iss_iids)
        if updated:
            print("[sync-roadmap] Updated gitlab_id / gitlab_iid in roadmap/roadmap.json and regenerated docs/ROADMAP.md.")
        else:
            print("[sync-roadmap] roadmap/roadmap.json IDs already up to date.")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
