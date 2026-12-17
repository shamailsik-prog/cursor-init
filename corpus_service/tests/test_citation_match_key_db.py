"""Exact citation lookup against disposable Postgres.

The stored citation is the raw extracted string. The lookup folds that string and
the query with one match key, so case, spacing, dots, a ``(CS)`` suffix, and the
Karachi/Sindh alias compare equal. Two published rows that share a key are 409.
Eighty partial rows that an id-ordered search would page through first do not
hide the exact row. Synthetic year 2099 only.
"""

import uuid

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text

from scraper import public_corpus as pc

EMBEDDING = "[" + ",".join(["0"] * 1536) + "]"
TRUSTED = "PakistanLawSite"
EXACT_ID = uuid.UUID("ffffffff-ffff-4fff-8fff-ffffffffffff")


def _exec(corpus_db, sql, rows):
    import asyncio

    async def go():
        eng = corpus_db.engine_for(corpus_db.url)
        try:
            async with eng.begin() as conn:
                await conn.execute(text(sql), rows)
        finally:
            await eng.dispose()

    asyncio.run(go())


def _insert(corpus_db, rows):
    sql = (
        "INSERT INTO case_law_master (id, citation, case_title, court, year, reporter, full_text, "
        "source_site, source_url, is_promoted, embedding) VALUES (:id, :citation, 'Synthetic', "
        "'Synthetic Court', 2099, :reporter, 'Synthetic text.', :site, 'https://example.invalid/j', "
        ":promoted, CAST(CAST(:embedding AS text) AS vector))"
    )
    _exec(corpus_db, sql, rows)


@pytest.fixture
def client(corpus_db):
    proc = corpus_db.migrate()
    assert proc.returncode == 0, proc.stderr[-2000:]
    rows = []
    for index in range(80):
        rows.append(
            {
                "id": uuid.UUID(f"00000000-0000-4000-8000-{index:012d}"),
                "citation": f"2099 SCMR {1000 + index}",
                "reporter": "SCMR",
                "site": TRUSTED,
                "promoted": True,
                "embedding": EMBEDDING,
            }
        )
    rows.append(
        {
            "id": EXACT_ID,
            "citation": "2099 SCMR 5",
            "reporter": "SCMR",
            "site": TRUSTED,
            "promoted": True,
            "embedding": EMBEDDING,
        }
    )
    rows.append(
        {
            "id": uuid.uuid4(),
            "citation": "2099 PLC(CS) 45",
            "reporter": "PLC",
            "site": TRUSTED,
            "promoted": True,
            "embedding": EMBEDDING,
        }
    )
    rows.append(
        {
            "id": uuid.uuid4(),
            "citation": "PLD 2099 Karachi 5",
            "reporter": "PLD",
            "site": TRUSTED,
            "promoted": True,
            "embedding": EMBEDDING,
        }
    )
    rows.append(
        {
            "id": uuid.UUID("10000000-0000-4000-8000-000000000001"),
            "citation": "PLD 2099 Lahore 1",
            "reporter": "PLD",
            "site": TRUSTED,
            "promoted": True,
            "embedding": EMBEDDING,
        }
    )
    rows.append(
        {
            "id": uuid.UUID("10000000-0000-4000-8000-000000000002"),
            "citation": "PLD 2099 Lahore 2",
            "reporter": "PLD",
            "site": TRUSTED,
            "promoted": True,
            "embedding": EMBEDDING,
        }
    )
    rows.append(
        {
            "id": uuid.uuid4(),
            "citation": "2099 PLC(CS) 77",
            "reporter": "PLC",
            "site": TRUSTED,
            "promoted": True,
            "embedding": EMBEDDING,
        }
    )
    rows.append(
        {
            "id": uuid.uuid4(),
            "citation": "2099 PLC (C.S.) 77",
            "reporter": "PLC",
            "site": TRUSTED,
            "promoted": True,
            "embedding": EMBEDDING,
        }
    )
    rows.append(
        {
            "id": uuid.uuid4(),
            "citation": "2099 SCMR 8",
            "reporter": "SCMR",
            "site": TRUSTED,
            "promoted": False,
            "embedding": EMBEDDING,
        }
    )
    _insert(corpus_db, rows)
    with corpus_db.app_engine_as(*corpus_db.runtime_role(corpus_writer="none")):
        from scraper.main import app

        with TestClient(app, raise_server_exceptions=False) as test_client:
            yield test_client


def test_match_key_variants_and_the_real_lookup(client):
    exact = client.get("/cases/by-citation", params={"citation": "  2099   scmr   5 "})
    assert exact.status_code == 200, exact.text
    assert exact.json()["id"] == str(EXACT_ID)
    spaced = client.get("/cases/by-citation", params={"citation": "2099 PLC (C.S.) 45"})
    assert spaced.status_code == 200, spaced.text
    assert spaced.json()["citation"] == "2099 PLC(CS) 45"
    lower = client.get("/cases/by-citation", params={"citation": "2099 plc(cs) 45"})
    assert lower.status_code == 200
    assert lower.json()["citation"] == "2099 PLC(CS) 45"
    sindh = client.get("/cases/by-citation", params={"citation": "PLD 2099 Sindh 5"})
    assert sindh.status_code == 200, sindh.text
    assert sindh.json()["citation"] == "PLD 2099 Karachi 5"
    dotted = client.get("/cases/by-citation", params={"citation": "pld 2099 kar. 5"})
    assert dotted.status_code == 200
    assert dotted.json()["citation"] == "PLD 2099 Karachi 5"
    ambiguous = client.get("/cases/by-citation", params={"citation": "2099 PLC(CS) 77"})
    assert ambiguous.status_code == 409
    missing = client.get("/cases/by-citation", params={"citation": "2099 SCMR 9999"})
    assert missing.status_code == 404
    unpublished = client.get("/cases/by-citation", params={"citation": "2099 SCMR 8"})
    assert unpublished.status_code == 404
    assert pc.citation_match_key("2099 PLC(CS) 45") == pc.citation_match_key("2099 PLC (C.S.) 45")
    first = client.get("/search", params={"q": "2099", "reporter": "PLD", "limit": "1"})
    assert first.status_code == 200, first.text
    body = first.json()
    assert len(body["items"]) == 1
    assert body["items"][0]["citation"].startswith("PLD ")
    assert body["next_cursor"]
    second = client.get("/search", params={"q": "2099", "reporter": "PLD", "limit": "1", "cursor": body["next_cursor"]})
    assert second.status_code == 200, second.text
    assert len(second.json()["items"]) == 1
    assert second.json()["items"][0]["citation"].startswith("PLD ")
    assert second.json()["items"][0]["id"] != body["items"][0]["id"]
