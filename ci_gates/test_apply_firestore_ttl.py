#!/usr/bin/env python3
"""apply-firestore-ttl.sh --check must read Field.ttlConfig.state.

`gcloud firestore fields ttls list` and `describe --format=json` emit the
Firestore Admin v1 Field resource. Readiness is ttlConfig.state. The Field
resource has no top-level state (that field belongs to Index). Fixtures are
that list shape: an array of Field objects.
"""
from __future__ import annotations

import json
import os
import stat
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts" / "apply-firestore-ttl.sh"
FIXTURES = Path(__file__).resolve().parent / "fixtures" / "firestore-ttl"
GROUPS = (
    "idempotency_keys",
    "idempotency_effects",
    "rate_limits",
    "second_actor_approval_rates",
    "second_actor_approvals",
    "conflict_index_breaks",
    "counters",
    "whatsapp_outbound_keys",
    "upload_sessions",
)

# Composite indexes are the Index resource: top-level state is documented there.
_GCLOUD = """#!/usr/bin/env python3
import json, os, sys
from pathlib import Path
args = sys.argv[1:]
if "indexes" in args and "composite" in args and "list" in args:
    json.dump(
        [
            {
                "name": f"projects/p/databases/(default)/collectionGroups/matters/indexes/idx{i}",
                "queryScope": "COLLECTION",
                "state": "READY",
            }
            for i in range(60)
        ],
        sys.stdout,
    )
    raise SystemExit(0)
if "fields" in args and "ttls" in args and "list" in args:
    sys.stdout.write(Path(os.environ["TTL_FIXTURE"]).read_text(encoding="utf-8"))
    raise SystemExit(0)
sys.stderr.write("unexpected gcloud\\n")
raise SystemExit(99)
"""


def _run(ttl_rows: list) -> subprocess.CompletedProcess[str]:
    with tempfile.TemporaryDirectory() as tmp:
        directory = Path(tmp)
        fixture = directory / "ttls.json"
        fixture.write_text(json.dumps(ttl_rows), encoding="utf-8")
        gcloud = directory / "gcloud"
        gcloud.write_text(_GCLOUD, encoding="utf-8")
        gcloud.chmod(gcloud.stat().st_mode | stat.S_IEXEC)
        env = os.environ.copy()
        env["PATH"] = f"{directory}{os.pathsep}{env.get('PATH', '')}"
        env["TTL_FIXTURE"] = str(fixture)
        return subprocess.run(
            ["bash", str(SCRIPT), "--check", "--project", "sikander-legal-os-stg"],
            cwd=ROOT,
            env=env,
            capture_output=True,
            text=True,
            timeout=30,
            check=False,
        )


def _load(name: str) -> list:
    return json.loads((FIXTURES / name).read_text(encoding="utf-8"))


class FixtureShape(unittest.TestCase):
    def test_fixtures_are_field_resources(self) -> None:
        expected = {
            "active.json": "ACTIVE",
            "creating.json": "CREATING",
            "needs-repair.json": "NEEDS_REPAIR",
        }
        for name, state in expected.items():
            rows = _load(name)
            self.assertEqual(len(rows), 9, name)
            groups = []
            for row in rows:
                self.assertNotIn("state", row, name)
                self.assertIn("collectionGroups/", row["name"])
                self.assertTrue(row["name"].endswith("/fields/expiresAt"), row["name"])
                self.assertEqual(row["ttlConfig"]["state"], state)
                groups.append(row["name"].split("collectionGroups/", 1)[1].split("/", 1)[0])
            self.assertEqual(groups, list(GROUPS), name)

        missing = _load("missing.json")
        self.assertEqual(len(missing), 9)
        for row in missing:
            self.assertNotIn("state", row)
            self.assertNotIn("state", row["ttlConfig"])
            self.assertIn("expirationOffset", row["ttlConfig"])


class TtlCheck(unittest.TestCase):
    def test_active_fixture_passes(self) -> None:
        proc = _run(_load("active.json"))
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertIn("composite indexes READY", proc.stdout)
        self.assertIn("ttl policies ACTIVE", proc.stdout)
        self.assertNotIn("Traceback", proc.stderr)

    def test_creating_fixture_is_not_ready(self) -> None:
        proc = _run(_load("creating.json"))
        self.assertEqual(proc.returncode, 1, proc.stderr)
        self.assertIn("TTL field is not ACTIVE", proc.stderr)
        self.assertNotIn("missing state", proc.stderr)
        self.assertNotIn("state is unknown", proc.stderr)
        self.assertNotIn("ttl policies ACTIVE", proc.stdout)
        self.assertNotIn("Traceback", proc.stderr)

    def test_missing_state_fails_closed(self) -> None:
        proc = _run(_load("missing.json"))
        self.assertEqual(proc.returncode, 1, proc.stderr)
        self.assertIn("TTL record is missing state", proc.stderr)
        self.assertNotIn("ttl policies ACTIVE", proc.stdout)
        self.assertNotIn("Traceback", proc.stderr)

    def test_needs_repair_is_not_ready(self) -> None:
        proc = _run(_load("needs-repair.json"))
        self.assertEqual(proc.returncode, 1, proc.stderr)
        self.assertIn("TTL field is not ACTIVE", proc.stderr)
        self.assertNotIn("missing state", proc.stderr)
        self.assertNotIn("state is unknown", proc.stderr)
        self.assertNotIn("ttl policies ACTIVE", proc.stdout)
        self.assertNotIn("Traceback", proc.stderr)

    def test_unknown_state_fails_closed(self) -> None:
        for state in ("STATE_UNSPECIFIED", "READY", "INACTIVE"):
            rows = _load("active.json")
            rows[0]["ttlConfig"]["state"] = state
            proc = _run(rows)
            self.assertEqual(proc.returncode, 1, (state, proc.stderr))
            self.assertIn("TTL record state is unknown", proc.stderr)
            self.assertNotIn("ttl policies ACTIVE", proc.stdout)
            self.assertNotIn("Traceback", proc.stderr)

    def test_top_level_state_is_not_a_ttl_fallback(self) -> None:
        """Index.state is documented. Field has no top-level state, so it is not a fallback."""
        rows = _load("active.json")
        for row in rows:
            row.pop("ttlConfig")
            row["state"] = "ACTIVE"
        proc = _run(rows)
        self.assertEqual(proc.returncode, 1, proc.stderr)
        self.assertIn("TTL record is missing state", proc.stderr)
        self.assertNotIn("ttl policies ACTIVE", proc.stdout)

    def test_ttl_config_state_wins_when_a_top_level_state_is_also_present(self) -> None:
        rows = _load("active.json")
        rows[0]["ttlConfig"]["state"] = "CREATING"
        rows[0]["state"] = "ACTIVE"
        proc = _run(rows)
        self.assertEqual(proc.returncode, 1, proc.stderr)
        self.assertIn("TTL field is not ACTIVE", proc.stderr)
        self.assertNotIn("missing state", proc.stderr)
        self.assertNotIn("ttl policies ACTIVE", proc.stdout)

    def test_one_creating_policy_blocks_the_check(self) -> None:
        rows = _load("active.json")
        rows[-1]["ttlConfig"]["state"] = "CREATING"
        proc = _run(rows)
        self.assertEqual(proc.returncode, 1, proc.stderr)
        self.assertIn("TTL field is not ACTIVE", proc.stderr)
        self.assertNotIn("ttl policies ACTIVE", proc.stdout)


if __name__ == "__main__":
    unittest.main()
