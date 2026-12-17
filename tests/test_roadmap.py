"""Unit tests for ReZE roadmap validation, docs generation, and GitLab sync."""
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
import sync_roadmap_gitlab as sync  # noqa: E402


class FakeGlabClient:
    """In-memory mock for GlabClient covering labels, milestones, and issues."""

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
        self._next_ms_id = 100
        self._next_iid = 1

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
                return [i for i in self.issues if "managed::roadmap" in (i.get("labels") or [])]
        elif method == "POST":
            if endpoint == "labels":
                rec = dict(fields or {})
                self.labels.append(rec)
                return rec
            if endpoint == "milestones":
                self._next_ms_id += 1
                rec = {"id": self._next_ms_id, "state": "active", **(fields or {})}
                self.milestones.append(rec)
                return rec
            if endpoint == "issues":
                iid = self._next_iid
                self._next_iid += 1
                ms_id = (fields or {}).get("milestone_id")
                rec = {
                    "iid": iid,
                    "title": (fields or {}).get("title", ""),
                    "description": (fields or {}).get("description", ""),
                    "labels": str((fields or {}).get("labels", "")).split(","),
                    "milestone": {"id": ms_id} if ms_id is not None else None,
                    "state": "opened",
                }
                self.issues.append(rec)
                return rec
        elif method == "PUT":
            if endpoint.startswith("milestones/"):
                ms_id = int(endpoint.split("/", 1)[1])
                for ms in self.milestones:
                    if ms["id"] == ms_id:
                        if fields and "title" in fields:
                            ms["title"] = fields["title"]
                        if fields and "description" in fields:
                            ms["description"] = fields["description"]
                        if fields and "state_event" in fields:
                            ms["state"] = "closed" if fields["state_event"] == "close" else "active"
                        return ms
            if endpoint.startswith("issues/"):
                iid = int(endpoint.split("/", 1)[1])
                for iss in self.issues:
                    if iss["iid"] == iid:
                        if fields and "title" in fields:
                            iss["title"] = fields["title"]
                        if fields and "description" in fields:
                            iss["description"] = fields["description"]
                        if fields and "labels" in fields:
                            iss["labels"] = str(fields["labels"]).split(",")
                        if fields and "state_event" in fields:
                            iss["state"] = "closed" if fields["state_event"] == "close" else "opened"
                        return iss
            return fields or {}
        raise AssertionError(f"Unhandled FakeGlabClient call: {method} {endpoint}")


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
            # Copy all valid specs first
            for item in data["items"]:
                if item["spec_path"]:
                    src = ROOT / item["spec_path"]
                    dst = tmp_root / item["spec_path"]
                    dst.write_text(src.read_text(encoding="utf-8"), encoding="utf-8")
            # Break one spec by stripping Non-Goals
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
        # Reset beta.3/beta.4 milestone states and item statuses so the test exercises
        # selector logic deterministically regardless of live roadmap completion progress.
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

        # Marking the first item done advances to the next unblocked spec-ready item
        for item in data["items"]:
            if item["id"] == "ops-eol-positioning":
                item["status"] = "done"
        res_next = gen.find_next_actionable(data)
        self.assertEqual(res_next["action"], "implement")
        self.assertEqual(res_next["item"]["id"], "nextclient-rsa-hwid")

        # Mark all beta.3 items done -> beta.4 has planned items needing JIT specs
        for item in data["items"]:
            if item["milestone"] == "v3.0.0-beta.3":
                item["status"] = "done"
        res2 = gen.find_next_actionable(data)
        self.assertEqual(res2["action"], "author_jit_specs")
        self.assertEqual(res2["milestone"], "v3.0.0-beta.4")
        self.assertIn("anti-grief-discord-loop", res2["planned"])


class TestRoadmapGitLabSync(unittest.TestCase):
    def test_dry_run_makes_no_mutations(self) -> None:
        data = copy.deepcopy(gen.load_roadmap(ROOT))
        client = FakeGlabClient()
        l_c, l_u, _ = sync.sync_labels(client, data["labels"], [], apply=False)
        ms_ids, m_c, m_u, _ = sync.sync_milestones(client, data["milestones"], [], apply=False)
        iss_iids, i_c, i_u, _ = sync.sync_issues(client, data, ROOT, ms_ids, [], apply=False)

        self.assertEqual(l_c, len(data["labels"]))
        self.assertEqual(m_c, len(data["milestones"]))
        self.assertEqual(i_c, len(data["items"]))
        self.assertEqual((l_u, m_u, i_u), (0, 0, 0))
        self.assertEqual(client.calls, [])
        self.assertEqual(iss_iids, {})

    def test_apply_is_idempotent_and_preserves_community_issues(self) -> None:
        data = copy.deepcopy(gen.load_roadmap(ROOT))
        community_issue = {
            "iid": 999,
            "title": "Community bug: crash on ze_custom_map",
            "description": "Unrelated user bug report",
            "labels": ["bug"],
            "milestone": None,
            "state": "opened",
        }
        client = FakeGlabClient(issues=[community_issue])

        # First apply: creates everything
        sync.sync_labels(client, data["labels"], client.api("labels"), apply=True)
        ms_ids, m_c, _, _ = sync.sync_milestones(client, data["milestones"], client.api("milestones"), apply=True)
        iss_iids, i_c, _, _ = sync.sync_issues(client, data, ROOT, ms_ids, client.api("issues"), apply=True)
        self.assertEqual(m_c, len(data["milestones"]))
        self.assertEqual(i_c, len(data["items"]))

        # Second apply: zero creates, zero updates
        l_c2, l_u2, l_n2 = sync.sync_labels(client, data["labels"], client.api("labels"), apply=True)
        _, m_c2, m_u2, m_n2 = sync.sync_milestones(client, data["milestones"], client.api("milestones"), apply=True)
        _, i_c2, i_u2, i_n2 = sync.sync_issues(client, data, ROOT, ms_ids, client.api("issues"), apply=True)
        self.assertEqual((l_c2, l_u2, l_n2), (0, 0, len(data["labels"])))
        self.assertEqual((m_c2, m_u2, m_n2), (0, 0, len(data["milestones"])))
        self.assertEqual((i_c2, i_u2, i_n2), (0, 0, len(data["items"])))

        # Community issue untouched
        self.assertEqual(community_issue["title"], "Community bug: crash on ze_custom_map")
        self.assertEqual(community_issue["state"], "opened")

        # Write-back persists IDs and regenerates ROADMAP.md cleanly
        with tempfile.TemporaryDirectory() as tmp:
            tmp_root = Path(tmp)
            (tmp_root / "roadmap").mkdir(parents=True)
            (tmp_root / "docs").mkdir(parents=True)
            changed = sync.write_back_ids(tmp_root, data, ms_ids, iss_iids)
            self.assertTrue(changed)
            saved = json.loads((tmp_root / "roadmap" / "roadmap.json").read_text(encoding="utf-8"))
            self.assertIsNotNone(saved["milestones"][0]["gitlab_id"])
            self.assertIsNotNone(saved["items"][0]["gitlab_iid"])
            md = (tmp_root / "docs" / "ROADMAP.md").read_text(encoding="utf-8")
            self.assertIn(f"#{saved['items'][0]['gitlab_iid']}", md)


if __name__ == "__main__":
    unittest.main()
