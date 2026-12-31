"""Unit tests for ReZE roadmap validation, docs generation, and GitHub sync."""
from __future__ import annotations

import copy
import json
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))

import generate_roadmap as gen  # noqa: E402
import sync_roadmap_github as sync  # noqa: E402


class FakeGhClient:
    """In-memory mock for GhClient covering labels, milestones, and issues."""

    def __init__(
        self,
        labels: list[dict] | None = None,
        milestones: list[dict] | None = None,
        issues: list[dict] | None = None,
    ) -> None:
        self.labels = list(labels or [])
        self.milestones = list(milestones or [])
        self.issues = list(issues or [])
        self.calls: list[tuple[str, str, dict | None]] = []
        self._next_ms_num = 1
        self._next_issue_num = 1

    def api(
        self,
        endpoint: str,
        method: str = "GET",
        fields: dict | None = None,
        paginate: bool = False,
    ):
        self.calls.append((method, endpoint, fields))
        if method == "GET":
            if endpoint.startswith("labels"):
                return list(self.labels)
            if endpoint.startswith("milestones"):
                return list(self.milestones)
            if endpoint.startswith("issues"):
                return [
                    i for i in self.issues
                    if any(
                        (lbl.get("name") if isinstance(lbl, dict) else lbl) == "managed::roadmap"
                        for lbl in (i.get("labels") or [])
                    )
                ]
        elif method == "POST":
            if endpoint == "labels":
                rec = dict(fields or {})
                self.labels.append(rec)
                return rec
            if endpoint == "milestones":
                num = self._next_ms_num
                self._next_ms_num += 1
                rec = {"number": num, "state": "open", **(fields or {})}
                self.milestones.append(rec)
                return rec
            if endpoint == "issues":
                num = self._next_issue_num
                self._next_issue_num += 1
                ms_num = (fields or {}).get("milestone")
                rec = {
                    "number": num,
                    "title": (fields or {}).get("title", ""),
                    "body": (fields or {}).get("body", ""),
                    "labels": [{"name": n} for n in ((fields or {}).get("labels") or [])],
                    "milestone": {"number": ms_num} if ms_num is not None else None,
                    "state": "open",
                }
                self.issues.append(rec)
                return rec
        elif method == "PATCH":
            if endpoint.startswith("milestones/"):
                num = int(endpoint.split("/", 1)[1])
                for ms in self.milestones:
                    if ms["number"] == num:
                        ms.update(fields or {})
                        return ms
            if endpoint.startswith("issues/"):
                num = int(endpoint.split("/", 1)[1])
                for iss in self.issues:
                    if iss["number"] == num:
                        if fields and "title" in fields:
                            iss["title"] = fields["title"]
                        if fields and "body" in fields:
                            iss["body"] = fields["body"]
                        if fields and "labels" in fields:
                            iss["labels"] = [{"name": n} for n in fields["labels"]]
                        if fields and "state" in fields:
                            iss["state"] = fields["state"]
                        return iss
            return fields or {}
        raise AssertionError(f"Unhandled FakeGhClient call: {method} {endpoint}")


class TestRoadmapValidationAndGeneration(unittest.TestCase):
    def test_repo_roadmap_is_valid_and_in_sync(self) -> None:
        data = gen.load_roadmap(ROOT)
        errors = gen.validate_roadmap(data, ROOT)
        self.assertEqual(errors, [], f"Expected zero roadmap errors, got: {errors}")

        expected_md = gen.render_roadmap_markdown(data)
        actual_md = (ROOT / "docs" / "ROADMAP.md").read_text(encoding="utf-8")
        self.assertEqual(actual_md, expected_md, "docs/ROADMAP.md must stay in sync with roadmap.json")

    def test_rejects_milestone_over_max_items_cap(self) -> None:
        data = copy.deepcopy(gen.load_roadmap(ROOT))
        data["milestones"][0]["max_items"] = 2
        errors = gen.validate_roadmap(data, ROOT)
        self.assertTrue(any("exceeding max_items cap" in e for e in errors), errors)

    def test_rejects_dependency_cycle(self) -> None:
        data = copy.deepcopy(gen.load_roadmap(ROOT))
        data["items"][0]["depends_on"] = [data["items"][1]["id"]]
        data["items"][1]["depends_on"] = [data["items"][0]["id"]]
        errors = gen.validate_roadmap(data, ROOT)
        self.assertTrue(any("Dependency cycle detected" in e for e in errors), errors)

    def test_rejects_spec_ready_without_spec_path(self) -> None:
        data = copy.deepcopy(gen.load_roadmap(ROOT))
        data["items"][0]["status"] = "spec-ready"
        data["items"][0]["spec_path"] = None
        errors = gen.validate_roadmap(data, ROOT)
        self.assertTrue(any("requires a Just-in-Time spec_path" in e for e in errors), errors)

    def test_rejects_spec_missing_required_section(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_root = Path(tmp)
            (tmp_root / "roadmap" / "specs").mkdir(parents=True)
            data = copy.deepcopy(gen.load_roadmap(ROOT))
            for item in data["items"]:
                if item["spec_path"]:
                    src = ROOT / item["spec_path"]
                    dst = tmp_root / item["spec_path"]
                    dst.write_text(src.read_text(encoding="utf-8"), encoding="utf-8")
            broken = tmp_root / data["items"][0]["spec_path"]
            broken.write_text("# Incomplete Spec\n## 1. Goal\nOnly goal.\n", encoding="utf-8")
            errors = gen.validate_roadmap(data, tmp_root)
            self.assertTrue(any("## 2. Non-Goals" in e for e in errors), errors)

    def test_rejects_invalid_milestone_semver(self) -> None:
        data = copy.deepcopy(gen.load_roadmap(ROOT))
        data["milestones"][0]["id"] = "phase-1"
        errors = gen.validate_roadmap(data, ROOT)
        self.assertTrue(any("invalid SemVer tag" in e for e in errors), errors)

    def test_find_next_actionable_picks_first_unblocked_and_detects_promotion(self) -> None:
        data = copy.deepcopy(gen.load_roadmap(ROOT))
        for ms in data["milestones"]:
            if ms["id"] in ("v3.0.0-beta.3", "v3.0.0-beta.4"):
                ms["state"] = "active"
        for item in data["items"]:
            if item["milestone"] == "v3.0.0-beta.3":
                item["status"] = "spec-ready"
            elif item["milestone"] == "v3.0.0-beta.4":
                item["status"] = "planned"
                item["spec_path"] = None

        res = gen.find_next_actionable(data)
        self.assertEqual(res["action"], "implement")
        self.assertEqual(res["milestone"], "v3.0.0-beta.3")
        self.assertEqual(res["item"]["id"], "ops-eol-positioning")

        for item in data["items"]:
            if item["id"] == "ops-eol-positioning":
                item["status"] = "done"
        res_next = gen.find_next_actionable(data)
        self.assertEqual(res_next["action"], "implement")
        self.assertEqual(res_next["item"]["id"], "nextclient-rsa-hwid")

        for item in data["items"]:
            if item["milestone"] == "v3.0.0-beta.3":
                item["status"] = "done"
        res2 = gen.find_next_actionable(data)
        self.assertEqual(res2["action"], "author_jit_specs")
        self.assertEqual(res2["milestone"], "v3.0.0-beta.4")
        self.assertIn("anti-grief-discord-loop", res2["planned"])


class TestRoadmapGitHubSync(unittest.TestCase):
    def test_dry_run_makes_no_mutations(self) -> None:
        data = copy.deepcopy(gen.load_roadmap(ROOT))
        client = FakeGhClient()
        l_c, l_u, _ = sync.sync_labels(client, data["labels"], [], apply=False)
        ms_nums, m_c, m_u, _ = sync.sync_milestones(client, data["milestones"], [], apply=False)
        iss_nums, i_c, i_u, _ = sync.sync_issues(client, data, ROOT, ms_nums, [], apply=False)

        self.assertEqual(l_c, len(data["labels"]))
        self.assertEqual(m_c, len(data["milestones"]))
        self.assertEqual(i_c, len(data["items"]))
        self.assertEqual((l_u, m_u, i_u), (0, 0, 0))
        self.assertEqual(client.calls, [])
        self.assertEqual(iss_nums, {})

    def test_apply_is_idempotent_and_preserves_community_issues_and_ignores_prs(self) -> None:
        data = copy.deepcopy(gen.load_roadmap(ROOT))
        # Reset persisted IDs so the fake in-memory client assigns sequential IDs deterministically.
        for ms in data["milestones"]:
            ms["github_milestone"] = None
        for item in data["items"]:
            item["github_issue"] = None
        community_issue = {
            "number": 999,
            "title": "Community bug: crash on ze_custom_map",
            "body": "Unrelated user bug report",
            "labels": [{"name": "bug"}],
            "milestone": None,
            "state": "open",
        }
        pr_entry = {
            "number": 1000,
            "title": "PR carrying managed label",
            "body": "<!-- reze-roadmap-id: ops-eol-positioning -->",
            "labels": [{"name": "managed::roadmap"}],
            "pull_request": {"url": "https://api.github.com/repos/Loic-CK/reze/pulls/1000"},
            "state": "open",
        }
        client = FakeGhClient(issues=[community_issue, pr_entry])

        sync.sync_labels(client, data["labels"], client.api("labels"), apply=True)
        ms_nums, m_c, _, _ = sync.sync_milestones(client, data["milestones"], client.api("milestones"), apply=True)
        iss_nums, i_c, _, _ = sync.sync_issues(client, data, ROOT, ms_nums, client.api("issues"), apply=True)
        self.assertEqual(m_c, len(data["milestones"]))
        self.assertEqual(i_c, len(data["items"]))

        l_c2, l_u2, l_n2 = sync.sync_labels(client, data["labels"], client.api("labels"), apply=True)
        _, m_c2, m_u2, m_n2 = sync.sync_milestones(client, data["milestones"], client.api("milestones"), apply=True)
        _, i_c2, i_u2, i_n2 = sync.sync_issues(client, data, ROOT, ms_nums, client.api("issues"), apply=True)
        self.assertEqual((l_c2, l_u2, l_n2), (0, 0, len(data["labels"])))
        self.assertEqual((m_c2, m_u2, m_n2), (0, 0, len(data["milestones"])))
        self.assertEqual((i_c2, i_u2, i_n2), (0, 0, len(data["items"])))

        self.assertEqual(community_issue["title"], "Community bug: crash on ze_custom_map")
        self.assertEqual(community_issue["state"], "open")
        self.assertEqual(pr_entry["title"], "PR carrying managed label")

        with tempfile.TemporaryDirectory() as tmp:
            tmp_root = Path(tmp)
            (tmp_root / "roadmap").mkdir(parents=True)
            (tmp_root / "docs").mkdir(parents=True)
            changed = sync.write_back_ids(tmp_root, data, ms_nums, iss_nums)
            self.assertTrue(changed)
            saved = json.loads((tmp_root / "roadmap" / "roadmap.json").read_text(encoding="utf-8"))
            self.assertIsNotNone(saved["milestones"][0]["github_milestone"])
            self.assertIsNotNone(saved["items"][0]["github_issue"])
            md = (tmp_root / "docs" / "ROADMAP.md").read_text(encoding="utf-8")
            self.assertIn(f"#{saved['items'][0]['github_issue']}", md)

    def test_gh_client_paginate_handles_brackets_inside_json_strings(self) -> None:
        from unittest import mock

        payload = (
            json.dumps([{"number": 1, "body": "ref [a][b] and matrix[0][1]"}])
            + json.dumps([{"number": 2, "body": "page two"}])
        )
        fake_proc = mock.Mock(returncode=0, stdout=payload, stderr="")
        with mock.patch.object(sync.subprocess, "run", return_value=fake_proc):
            client = sync.GhClient("Loic-CK/reze")
            result = client.api("issues?per_page=1", paginate=True)
        self.assertEqual(len(result), 2)
        self.assertEqual(result[0]["body"], "ref [a][b] and matrix[0][1]")
        self.assertEqual(result[1]["number"], 2)


if __name__ == "__main__":
    unittest.main()
