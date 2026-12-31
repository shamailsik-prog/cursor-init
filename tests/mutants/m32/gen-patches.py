#!/usr/bin/env python3
"""Regenerate tests/mutants/m32/*.patch from edit specs."""
from __future__ import annotations

import os
import subprocess
import tempfile
import shutil

_HERE = os.path.abspath(__file__)
ROOT = os.path.abspath(os.path.join(os.path.dirname(_HERE), "..", "..", ".."))
os.chdir(ROOT)

MUTANTS: dict[str, list[tuple[str, str, str]]] = {}

l4_old = """        const maxCit =
          row.maxCitationClassification && typeof row.maxCitationClassification === "string"
            ? storedLabel({ classification: row.maxCitationClassification })
            : stored
        const merged = maxCit !== null ? maxClassification(stored, maxCit) : stored"""

MUTANTS["L2"] = [
    (
        "functions/src/d5/internalDiscovery/access.ts",
        "    if (live === null) return null",
        "    if (live === null) continue",
    )
]
MUTANTS["L3"] = [
    (
        "functions/src/d5/internalDiscovery/catalog.ts",
        "      async (_id, row) => foldMatterLabels(caller, noteMatterIds(row), storedLabel(row), cache)",
        '      async (_id, row) => foldMatterLabels(caller, noteMatterIds(row), "confidential", cache)',
    )
]
MUTANTS["L4"] = [("functions/src/d5/internalDiscovery/catalog.ts", l4_old, "        const merged = stored")]
MUTANTS["A2"] = [
    (
        "functions/src/d5/internalDiscovery/membership.ts",
        '  if (!Object.prototype.hasOwnProperty.call(row, "active")) return true\n  return row.active === true',
        "  return true",
    )
]
MUTANTS["R1"] = [
    (
        "functions/src/d5/internalDiscovery/access.ts",
        """  await requireResearch(caller, matterId)
  if (!(await activeMember(caller, matterId))) throw notFound()
  return loadMatterLabel(caller, matterId)""",
        """  if (!(await activeMember(caller, matterId))) throw notFound()
  const snap = await adminDb().collection("matters").doc(matterId).get()
  const data = snap.data()
  if (!data || data.firmId !== caller.firmId || !isKnownClassification(data.classification)) throw notFound()
  return data.classification""",
    )
]
MUTANTS["F1"] = [
    (
        "functions/src/d5/internalDiscovery/catalog.ts",
        "    if (!row || row.firmId !== caller.firmId || !(await visibleResearchNote(caller, row))) throw new Error(\"hidden\")",
        "    if (!row || !(await visibleResearchNote(caller, row))) throw new Error(\"hidden\")",
    ),
    (
        "functions/src/d5/internalDiscovery/access.ts",
        "  if (note.firmId !== caller.firmId) return false",
        "  if (note.firmId !== caller.firmId) return true",
    ),
    (
        "functions/src/d5/internalDiscovery/reuse.ts",
        """  await requireResearch(caller, sourceMatterId)
  await loadMatterLabel(caller, sourceMatterId)
  const sourceLabel = await effectiveSourceLabel(caller, artifactType, artifactId, loaded.row, loaded.matterIds)
  if (sourceLabel === null) throw notFound()
  if (rankOf(targetLabel) < rankOf(sourceLabel)) throw notFound()
  if (!(await activeMember(caller, sourceMatterId))) throw notFound()""",
        """  void sourceMatterId
  const sourceLabel = await effectiveSourceLabel(caller, artifactType, artifactId, loaded.row, loaded.matterIds)
  if (sourceLabel === null) throw notFound()
  if (rankOf(targetLabel) < rankOf(sourceLabel)) throw notFound()
  void sourceMatterId""",
    ),
]
MUTANTS["F2"] = [
    (
        "functions/src/d5/internalDiscovery/catalog.ts",
        '    const base = adminDb().collection(NOTES).where("firmId", "==", caller.firmId)',
        "    const base = adminDb().collection(NOTES)",
    ),
    (
        "functions/src/d5/internalDiscovery/access.ts",
        "  if (note.firmId !== caller.firmId) return false",
        "  if (note.firmId !== caller.firmId) return true",
    ),
]
MUTANTS["V1"] = [
    (
        "functions/src/d5/internalDiscovery/text.ts",
        "  return markUnverifiedExcerpt(slice.trim())",
        "  return slice.trim()",
    )
]
vf_old = """  const version = typeof row.currentVersion === "number" ? row.currentVersion : 1
  const vSnap = await adminDb().collection("draft_versions").doc(versionId(draftId, version)).get()
  const vRow = vSnap.data()
  if (!vRow || vRow.firmId !== caller.firmId) return null
  const versionLabel = storedLabel(vRow)
  if (versionLabel === null || !withinClearance(versionLabel, caller.clearanceLevel)) return null
  const artifactLabel = maxClassification(stored, versionLabel)"""
MUTANTS["VF"] = [
    ("functions/src/d5/internalDiscovery/access.ts", vf_old, "  const artifactLabel = stored"),
    (
        "functions/src/d5/internalDiscovery/catalog.ts",
        "  if (label === null || !withinClearance(label, caller.clearanceLevel)) return \"\"",
        "  if (label === null) return \"\"",
    ),
]
MUTANTS["PB"] = [
    (
        "functions/src/d5/internalDiscovery/access.ts",
        """  if (note.firmId !== caller.firmId) return false
  const label = storedLabel(note)
  if (label === null) return false""",
        """  if (note.firmId !== caller.firmId) return false
  if (caller.role === "partner") return true
  const label = storedLabel(note)
  if (label === null) return false""",
    )
]
MUTANTS["RH"] = [
    (
        "functions/src/http/routerRuntime.ts",
        """              replayAccessHook:
                route.method === "POST" && route.path === "/api/d5/internal-discovery/reuseArtifact"
                  ? internalDiscoveryReuseReplayHook
                  : undefined,
""",
        "",
    )
]


def make_patch(name: str, edits: list[tuple[str, str, str]]) -> None:
    paths = sorted({p for p, _, _ in edits})
    originals = {p: open(p, encoding="utf-8").read() for p in paths}
    mutated = dict(originals)
    for path, old, new in edits:
        if old not in mutated[path]:
            raise SystemExit(f"{name}: edit not found in {path}")
        mutated[path] = mutated[path].replace(old, new, 1)
    tmp = tempfile.mkdtemp()
    try:
        chunks: list[str] = []
        for p in paths:
            a_path = os.path.join(tmp, p.replace("/", "__"))
            open(a_path, "w", encoding="utf-8").write(originals[p])
            open(p, "w", encoding="utf-8").write(mutated[p])
            proc = subprocess.run(
                ["diff", "-u", "--label", f"a/{p}", "--label", f"b/{p}", a_path, p],
                capture_output=True,
                text=True,
            )
            if proc.returncode != 1:
                raise SystemExit(f"{name}: diff failed for {p}: {proc.stdout}{proc.stderr}")
            chunks.append(proc.stdout)
        out = f"tests/mutants/m32/{name}.patch"
        with open(out, "w", encoding="utf-8") as f:
            f.write("".join(chunks))
    finally:
        for p, text in originals.items():
            open(p, "w", encoding="utf-8").write(text)
        shutil.rmtree(tmp)


def main() -> None:
    for name, edits in MUTANTS.items():
        make_patch(name, edits)
        print("wrote", name)


if __name__ == "__main__":
    main()