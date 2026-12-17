"""Published-only, bounded reads of the corpus for the public routes and the export (audit F24).

This module is the only code that reads ``case_law_master`` / ``statutes_master`` for
``scraper.routers.search`` (public) and ``scraper.routers.export`` (admin). The AST scan in
``tests/test_trust_policy.py`` keeps it that way: neither router is on its read-only allowlist.

Spec: docs/superpowers/specs/2026-10-18-f24-bounded-public-corpus-queries-design.md.

* Ruling 1, published only, failing closed. Case law is published when ``is_promoted IS TRUE``
  and its ``source_site`` names a source whose ``trust_level`` is exactly ``trusted`` or
  ``review``. A statute section is published when its ``source_site`` names a source whose
  ``trust_level`` is exactly ``trusted`` (since F20 only a trusted ``direct`` route may write the
  table). Anything else (not promoted, blocked, a missing or unknown source, a value outside the
  vocabulary) is never returned.
* FA-F21-020: ``list_statutes`` also omits ``is_repealed`` rows unless the caller
  passes ``include_repealed``. The predicate is in the same WHERE as the trust
  and name filters, before ORDER BY and LIMIT. ``statute_detail`` does not apply
  it, and nothing deletes the row.
* Ruling 3, query text: trimmed, 2-200 characters, no control characters, not only LIKE
  metacharacters; ``\\``, ``%`` and ``_`` are escaped and matched with an explicit ESCAPE clause.
* Ruling 4, summary DTOs from explicit column lists: no list reads a text or vector column; no
  public response carries the embedding, provenance or internal quality fields.
* Ruling 5, keyset pages on the primary key with an opaque cursor; a malformed cursor is refused.
* Ruling 6, one READ ONLY transaction per request with a transaction-local statement timeout
  (``set_config('statement_timeout', ..., true)``, i.e. SET LOCAL); a cancelled statement
  (SQLSTATE 57014) becomes 503.

Re-audit round (FAIL 7/10), spec section "Re-audit round":

* R1c, a process-wide cap on concurrent public reads (``PUBLIC_DB_CONCURRENCY``, default 8, well
  below the pool's 20 + 30). The gate never waits: the next read is 503 with Retry-After at once.
  Exports have their own gate (``EXPORT_MAX_CONCURRENT``).
* R1d, a connection that cannot be had (pool checkout timeout, connect refused or timed out, a
  connection found dead) is 503 with Retry-After, never 500.
* Strict ``limit``: ASCII digits only (``10.0``, ``+10``, `` 10``, ``1_0`` are 422).
* L3 and Copilot thread 4305228825: the export reads keyset batches, each in its own short
  read-only transaction, so no transaction or pooled connection is open while a batch is being
  sent; one wall-clock deadline (``EXPORT_DEADLINE_SECONDS``) bounds the database reads and the
  response sends together (scraper.routers.export).
* L5: the routers use only the public API below (``search_cases``, ``case_detail``,
  ``case_by_citation``, ``case_assurance``, ``list_landmarks``, ``case_links``, ``list_statutes``,
  ``statute_detail``, ``export_is_truncated``, ``stream_export_cases``, the DTOs, the parameter
  checks and the export gate). Statement builders,
  column tuples and the raw reader are internal; ``tests/test_trust_policy.py`` enforces this.
"""

from __future__ import annotations

import asyncio
import base64
import binascii
import re
import threading
import time
import unicodedata
import uuid
from contextlib import asynccontextmanager
from datetime import date
from typing import AsyncIterator, Callable, Final, List, Literal, Optional, Sequence, Tuple

from fastapi import HTTPException, Query
from pydantic import BaseModel, ConfigDict
from sqlalchemy import Select, and_, exists, func, literal, or_, select, text
from sqlalchemy import exc as sa_exc
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from scraper import database
from scraper.config import settings
from scraper.models import CaseLawMaster, ScraperSource, StatutesMaster
from scraper.trust import PROMOTION_MIN_CONFIDENCE, REVIEW, TRUSTED

# One match key for the exact lookup. Applied in SQL to the query and to the stored
# citation, so a raw extracted string and the TypeScript canonical form compare equal.
# Longer court phrases come first. Karachi and Sindh are one court, as in the
# TypeScript normaliser (services/d4-2/citations.ts). The key is uppercase.
_MATCH_COURTS: Final = (
    ("SUPREME COURT OF PAKISTAN SC", "SC"),
    ("SUPREME COURT OF PAKISTAN", "SC"),
    ("SUPREME COURT", "SC"),
    ("FEDERAL SHARIAT COURT", "FSC"),
    ("AZAD JAMMU AND KASHMIR", "AJ&K"),
    ("AZAD JAMMU & KASHMIR", "AJ&K"),
    ("AZAD J&K", "AJ&K"),
    ("AZAD J & K", "AJ&K"),
    ("GILGIT-BALTISTAN", "GB"),
    ("GILGIT BALTISTAN", "GB"),
    ("BALOCHISTAN HIGH COURT", "QUETTA"),
    ("PESHAWAR HIGH COURT", "PESHAWAR"),
    ("ISLAMABAD HIGH COURT", "ISLAMABAD"),
    ("LAHORE HIGH COURT", "LAHORE"),
    ("SINDH HIGH COURT", "SINDH"),
    ("BALOCHISTAN", "QUETTA"),
    ("KARACHI", "SINDH"),
    ("ISLAMABAD", "ISLAMABAD"),
    ("ISL", "ISLAMABAD"),
    ("PESHAWAR", "PESHAWAR"),
    ("LAHORE", "LAHORE"),
    ("QUETTA", "QUETTA"),
    ("SINDH", "SINDH"),
    ("PESH", "PESHAWAR"),
    ("LAH", "LAHORE"),
    ("KAR", "SINDH"),
    ("BAL", "QUETTA"),
    ("SHC", "SINDH"),
    ("LHC", "LAHORE"),
    ("PHC", "PESHAWAR"),
    ("BHC", "QUETTA"),
    ("IHC", "ISLAMABAD"),
    ("FSC", "FSC"),
    ("AJK", "AJ&K"),
    ("GB", "GB"),
    ("SC", "SC"),
)

# -- contract constants (ruling 10: the API's contract, not operator settings) ---------------------
MAX_PAGE_SIZE: Final = 100
SEARCH_DEFAULT_LIMIT: Final = 10  # FINAL_2 :1156 and main
STATUTES_DEFAULT_LIMIT: Final = 20  # main
MIN_QUERY_CHARS: Final = 2
MAX_QUERY_CHARS: Final = 200
MAX_CURSOR_CHARS: Final = 128
CASE_CURSOR: Final = "cl"
LANDMARK_CURSOR: Final = "lm"
STATUTE_CURSOR: Final = "st"
CITING_CAP: Final = 20
LINK_LIST_CAP: Final = 100
LIKE_ESCAPE: Final = "\\"
STATEMENT_TIMEOUT_SQLSTATE: Final = "57014"  # query_canceled

# -- ruling 1: the published boundary ---------------------------------------------------------------
CASE_LAW_PUBLISHED_TRUST: Final[Tuple[str, ...]] = (TRUSTED, REVIEW)
STATUTE_PUBLISHED_TRUST: Final[Tuple[str, ...]] = (TRUSTED,)


def _source_trust_in(source_site_column, levels: Tuple[str, ...]):
    """EXISTS a scraper_sources row named exactly ``source_site`` with a trust level in ``levels``.
    A NULL or unknown source_site has no such row, so the row is not published."""
    return exists().where(
        ScraperSource.source_name == source_site_column,
        ScraperSource.trust_level.in_(levels),
    )


def published_case_law():
    return and_(
        CaseLawMaster.is_promoted.is_(True),
        _source_trust_in(CaseLawMaster.source_site, CASE_LAW_PUBLISHED_TRUST),
    )


def published_statutes():
    return _source_trust_in(StatutesMaster.source_site, STATUTE_PUBLISHED_TRUST)


# -- ruling 4: DTOs and the columns they are selected from --------------------------------------------
class _PublicDTO(BaseModel):
    model_config = ConfigDict(extra="forbid")


class CaseSummary(_PublicDTO):
    id: uuid.UUID
    citation: Optional[str]
    case_title: Optional[str]
    court: Optional[str]
    year: Optional[int]
    reporter: Optional[str]
    decision_date: Optional[date]
    bench_type: Optional[str]
    case_type: Optional[str]
    is_overruled: bool
    is_landmark: bool


class CaseDetail(CaseSummary):
    judge_names: Optional[List[str]]
    petitioner: Optional[str]
    respondent: Optional[str]
    overruled_by: Optional[str]
    summary: Optional[str]
    headnotes: Optional[str]
    full_text: Optional[str]


class StatuteSummary(_PublicDTO):
    id: uuid.UUID
    statute_name: Optional[str]
    short_name: Optional[str]
    section_number: Optional[str]
    section_title: Optional[str]
    chapter: Optional[str]
    year_enacted: Optional[int]
    is_repealed: bool


class StatuteDetail(StatuteSummary):
    section_text: Optional[str]
    effective_date: Optional[date]
    repealed_by: Optional[str]


class CasePage(_PublicDTO):
    items: List[CaseSummary]
    next_cursor: Optional[str]


class CaseAssurance(_PublicDTO):
    """How much trust the published text deserves. This is the only public DTO that
    carries ``confidence_score``. Case detail stays free of it."""

    confidence_score: float
    source_trust: Literal["trusted", "review", "unknown"]
    text_caution: Literal["none", "low_confidence", "review"]


class CaseLinks(_PublicDTO):
    """Cited authorities and statutes, and the published cases that cite this one.

    ``cases_cited`` and ``statutes_cited`` are the strings stored on the row.
    ``citing`` is a summary page, not the judgment text. ``citing_truncated`` is
    true when more than ``CITING_CAP`` published cases cite it.
    """

    cases_cited: List[str]
    statutes_cited: List[str]
    citing: List[CaseSummary]
    citing_truncated: bool


class StatutePage(_PublicDTO):
    items: List[StatuteSummary]
    next_cursor: Optional[str]


def _columns(model, dto) -> tuple:
    return tuple(getattr(model, name) for name in dto.model_fields)


CASE_SUMMARY_COLUMNS: Final = _columns(CaseLawMaster, CaseSummary)
CASE_DETAIL_COLUMNS: Final = _columns(CaseLawMaster, CaseDetail)
STATUTE_SUMMARY_COLUMNS: Final = _columns(StatutesMaster, StatuteSummary)
STATUTE_DETAIL_COLUMNS: Final = _columns(StatutesMaster, StatuteDetail)
EXPORT_CASE_COLUMNS: Final = (CaseLawMaster.citation, CaseLawMaster.case_title, CaseLawMaster.court, CaseLawMaster.year)


# -- ruling 3: query text -----------------------------------------------------------------------------
class QueryTextError(ValueError):
    """Search text outside the public bounds. The message never contains the input."""


_LIKE_METACHARACTERS: Final = frozenset("%_\\")


def normalise_query_text(raw: str) -> str:
    """The trimmed search text, or QueryTextError when it is outside the bounds: 2-200 characters
    after trimming, no control character (Unicode Cc, NUL included), and not only LIKE
    metacharacters and whitespace."""
    if not isinstance(raw, str):
        raise QueryTextError("not text")
    if any(unicodedata.category(ch) == "Cc" for ch in raw):
        raise QueryTextError("control character")
    value = raw.strip()
    if not MIN_QUERY_CHARS <= len(value) <= MAX_QUERY_CHARS:
        raise QueryTextError("length")
    if all(ch in _LIKE_METACHARACTERS or ch.isspace() for ch in value):
        raise QueryTextError("wildcards only")
    return value


def escape_like(value: str) -> str:
    """``value`` with the escape character first, then ``%`` and ``_``, each preceded by
    LIKE_ESCAPE, so every character matches itself under ``ESCAPE '\\'``."""
    return value.replace(LIKE_ESCAPE, LIKE_ESCAPE * 2).replace("%", LIKE_ESCAPE + "%").replace("_", LIKE_ESCAPE + "_")


def like_contains(value: str) -> str:
    return f"%{escape_like(value)}%"


def citation_match_key(raw: str) -> str:
    """The match key for one citation string. The SQL expression uses the same steps.

    Whitespace is collapsed, dots are removed, and court aliases are folded.
    ``2019 PLC(CS) 45`` and ``2019 PLC (C.S.) 45`` share a key. ``Karachi`` and
    ``Sindh`` share a key. This does not call the extractor's normaliser.
    """
    if not isinstance(raw, str):
        return ""
    folded = re.sub(r"\s+", " ", raw.strip()).upper().replace(".", "")
    for source, canonical in _MATCH_COURTS:
        folded = re.sub(rf"\b{re.escape(source)}\b", canonical, folded)
    folded = re.sub(r"\s*\(\s*", "(", folded)
    folded = re.sub(r"\s*\)", ")", folded)
    return re.sub(r"\s+", " ", folded).strip()


def citation_match_expr(value):
    """SQL for ``citation_match_key``. The subject may be the column or the bound query."""
    expr = func.replace(func.upper(func.regexp_replace(func.btrim(value), r"\s+", " ", "g")), ".", "")
    for source, canonical in _MATCH_COURTS:
        expr = func.regexp_replace(expr, rf"\y{re.escape(source)}\y", canonical, "g")
    expr = func.regexp_replace(expr, r"\s*\(\s*", "(", "g")
    expr = func.regexp_replace(expr, r"\s*\)", ")", "g")
    return func.btrim(func.regexp_replace(expr, r"\s+", " ", "g"))


def exact_citation_or_422(raw: str) -> str:
    """The citation text for an exact lookup, or 422. Not a LIKE search.

    Whitespace is collapsed. Court and reporter folding happens in the SQL match
    key, on this string and on the stored citation together. A value this
    function refuses never becomes a query.
    """
    if not isinstance(raw, str):
        raise HTTPException(status_code=422, detail="citation must be text")
    if any(unicodedata.category(ch) == "Cc" for ch in raw):
        raise HTTPException(status_code=422, detail="citation must contain no control characters")
    citation = re.sub(r"\s+", " ", raw.strip())
    if not MIN_QUERY_CHARS <= len(citation) <= MAX_QUERY_CHARS:
        raise HTTPException(
            status_code=422,
            detail=f"citation must be {MIN_QUERY_CHARS}-{MAX_QUERY_CHARS} characters after normalisation",
        )
    return citation


def assurance_from_values(confidence: object, trust: object) -> CaseAssurance:
    """The reading flag for one published row. Low confidence wins over a review source.
    An unusable confidence or an unknown trust fails closed to low_confidence."""
    usable = None
    if isinstance(confidence, (int, float)) and not isinstance(confidence, bool):
        value = float(confidence)
        if value == value and 0.0 <= value <= 1.0:  # NaN fails value == value
            usable = value
    source: Literal["trusted", "review", "unknown"]
    if trust == TRUSTED:
        source = "trusted"
    elif trust == REVIEW:
        source = "review"
    else:
        source = "unknown"
    caution: Literal["none", "low_confidence", "review"]
    if usable is None or usable < PROMOTION_MIN_CONFIDENCE:
        caution = "low_confidence"
    elif source == "review":
        caution = "review"
    elif source == "trusted":
        caution = "none"
    else:
        caution = "low_confidence"
    return CaseAssurance(
        confidence_score=usable if usable is not None else 0.0,
        source_trust=source,
        text_caution=caution,
    )


def query_text_or_422(name: str, raw: str) -> str:
    try:
        return normalise_query_text(raw)
    except QueryTextError:
        raise HTTPException(
            status_code=422,
            detail=(
                f"{name} must be {MIN_QUERY_CHARS}-{MAX_QUERY_CHARS} characters after trimming, "
                "contain no control characters, and not consist only of wildcards"
            ),
        ) from None


# -- ruling 5: cursor ---------------------------------------------------------------------------------
class CursorError(ValueError):
    """A cursor this API did not issue (or not for this list)."""


_CURSOR_TOKEN: Final = re.compile(r"[A-Za-z0-9_-]+")


def encode_cursor(kind: str, after: uuid.UUID) -> str:
    raw = f"{kind}:{after}".encode("ascii")
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def decode_cursor(kind: str, token: str) -> uuid.UUID:
    """The id a cursor of ``kind`` points after; CursorError for anything else."""
    if not isinstance(token, str) or not token or len(token) > MAX_CURSOR_CHARS or not _CURSOR_TOKEN.fullmatch(token):
        raise CursorError("format")
    try:
        decoded = base64.urlsafe_b64decode(token + "=" * (-len(token) % 4)).decode("ascii")
    except (binascii.Error, ValueError):  # UnicodeDecodeError is a ValueError
        raise CursorError("encoding") from None
    prefix, separator, rest = decoded.partition(":")
    if separator != ":" or prefix != kind:
        raise CursorError("kind")
    try:
        after = uuid.UUID(rest)
    except ValueError:
        raise CursorError("id") from None
    if str(after) != rest:  # only the canonical form this module issues
        raise CursorError("id")
    return after


def cursor_or_400(kind: str, token: Optional[str]) -> Optional[uuid.UUID]:
    if token is None:
        return None
    try:
        return decode_cursor(kind, token)
    except CursorError:
        raise HTTPException(status_code=400, detail="invalid cursor") from None


# -- strict limit (re-audit): ASCII digits only ---------------------------------------------------------
_LIMIT_DIGITS: Final = re.compile(r"[0-9]{1,3}")


def limit_param(default: int):
    """A FastAPI dependency for ``limit``: plain ASCII digits, 1-MAX_PAGE_SIZE, else 422. Pydantic's
    lax integer parsing accepted ``10.0``, ``+10``, `` 10`` and ``1_0`` as 10."""

    def page_limit(
        limit: str = Query(str(default), description=f"1-{MAX_PAGE_SIZE}, written in ASCII digits only"),
    ) -> int:
        if not _LIMIT_DIGITS.fullmatch(limit) or not 1 <= int(limit) <= MAX_PAGE_SIZE:
            raise HTTPException(status_code=422, detail=f"limit must be an integer from 1 to {MAX_PAGE_SIZE}, in ASCII digits")
        return int(limit)

    return page_limit


def include_repealed_param(
    include_repealed: Optional[str] = Query(
        None,
        description="Omit or false for current law. The exact word true includes repealed sections.",
    ),
) -> bool:
    """Current law unless the caller opts in with the exact word ``true``.

    An omitted parameter and ``false`` list sections that are not repealed.
    Any other value, including ``1``, ``yes`` and ``TRUE``, is 422 and does not
    opt in.
    """
    if include_repealed is None:
        return False
    if include_repealed == "true":
        return True
    if include_repealed == "false":
        return False
    raise HTTPException(status_code=422, detail="include_repealed must be true or false")


# -- statements -----------------------------------------------------------------------------------------
_PAGE_REPORTERS: Final = frozenset({"PLD", "SCMR", "CLC", "YLR"})


def checked_reporter(raw: Optional[str]) -> Optional[str]:
    """A page reporter, or None. Anything else is 422 and never reaches SQL."""
    if raw is None:
        return None
    token = raw.strip().upper()
    if token not in _PAGE_REPORTERS:
        raise HTTPException(status_code=422, detail="reporter must be PLD, SCMR, CLC or YLR")
    return token


def _reporter_clause(reporter: str):
    """PLD is a prefix. The other reporters are a spaced token. Applied before LIMIT.

    Same shape as the research citation page, so a reporter page is not a walk
    through rows the caller will discard.
    """
    if reporter == "PLD":
        return CaseLawMaster.citation.like("PLD %")
    return CaseLawMaster.citation.like(f"% {reporter} %")


def search_cases_stmt(query_text: str, after: Optional[uuid.UUID], limit: int, reporter: Optional[str] = None) -> Select:
    """Published case-law summaries whose citation or title contains ``query_text`` literally, in id
    order after ``after``; ``limit + 1`` rows so the caller can tell whether a next page exists.

    ``reporter``, when set, is part of the WHERE, before ORDER BY and LIMIT.
    """
    pattern = like_contains(query_text)
    clauses = [
        published_case_law(),
        or_(
            CaseLawMaster.citation.ilike(pattern, escape=LIKE_ESCAPE),
            CaseLawMaster.case_title.ilike(pattern, escape=LIKE_ESCAPE),
        ),
    ]
    if reporter is not None:
        clauses.append(_reporter_clause(reporter))
    stmt = select(*CASE_SUMMARY_COLUMNS).where(*clauses).order_by(CaseLawMaster.id).limit(limit + 1)
    if after is not None:
        stmt = stmt.where(CaseLawMaster.id > after)
    return stmt


def list_statutes_stmt(
    statute_name: Optional[str],
    after: Optional[uuid.UUID],
    limit: int,
    *,
    include_repealed: bool = False,
) -> Select:
    """Published statute summaries in id order, ``limit + 1`` rows.

    Repealed sections are left out unless ``include_repealed`` is true. That
    predicate is applied with the trust and name filters, before ORDER BY and
    LIMIT, so a page, its cursor and a full walk count the same rows.
    ``statute_detail_stmt`` does not use it.
    """
    stmt = select(*STATUTE_SUMMARY_COLUMNS).where(published_statutes())
    if not include_repealed:
        stmt = stmt.where(StatutesMaster.is_repealed.is_(False))
    if statute_name is not None:
        stmt = stmt.where(StatutesMaster.statute_name.ilike(like_contains(statute_name), escape=LIKE_ESCAPE))
    if after is not None:
        stmt = stmt.where(StatutesMaster.id > after)
    return stmt.order_by(StatutesMaster.id).limit(limit + 1)


def case_detail_stmt(case_id: uuid.UUID) -> Select:
    return select(*CASE_DETAIL_COLUMNS).where(CaseLawMaster.id == case_id, published_case_law())


def case_by_citation_stmt(citation: str) -> Select:
    """Published cases whose match key equals the query's match key. Not LIKE.

    The same expression folds the stored citation and the bound query, so a raw
    extracted string matches the canonical form. ``limit`` 2 so two rows are
    visible and the caller can refuse to guess.
    """
    return (
        select(*CASE_DETAIL_COLUMNS)
        .where(published_case_law(), citation_match_expr(CaseLawMaster.citation) == citation_match_expr(literal(citation)))
        .limit(2)
    )


def case_assurance_stmt(case_id: uuid.UUID) -> Select:
    """Confidence and source trust for one published case. No judgment text and no embedding.

    The trust predicate is the join, not ``published_case_law()``. That helper is an
    EXISTS on the same source table, and SQLAlchemy then auto-correlates the outer
    FROM away.
    """
    return (
        select(CaseLawMaster.confidence_score, ScraperSource.trust_level)
        .select_from(CaseLawMaster)
        .join(ScraperSource, ScraperSource.source_name == CaseLawMaster.source_site)
        .where(
            CaseLawMaster.id == case_id,
            CaseLawMaster.is_promoted.is_(True),
            ScraperSource.trust_level.in_(CASE_LAW_PUBLISHED_TRUST),
        )
        .limit(1)
    )


def landmarks_stmt(query_text: Optional[str], after: Optional[uuid.UUID], limit: int, reporter: Optional[str] = None) -> Select:
    """Published landmark summaries, optionally filtered by a literal in the citation or title.

    ``reporter``, when set, is part of the WHERE, before ORDER BY and LIMIT.
    """
    stmt = select(*CASE_SUMMARY_COLUMNS).where(published_case_law(), CaseLawMaster.is_landmark.is_(True))
    if reporter is not None:
        stmt = stmt.where(_reporter_clause(reporter))
    if query_text is not None:
        pattern = like_contains(query_text)
        stmt = stmt.where(
            or_(
                CaseLawMaster.citation.ilike(pattern, escape=LIKE_ESCAPE),
                CaseLawMaster.case_title.ilike(pattern, escape=LIKE_ESCAPE),
            )
        )
    if after is not None:
        stmt = stmt.where(CaseLawMaster.id > after)
    return stmt.order_by(CaseLawMaster.id).limit(limit + 1)


CASE_LINK_COLUMNS: Final = (
    CaseLawMaster.citation,
    CaseLawMaster.cases_cited,
    CaseLawMaster.citations_cited,
    CaseLawMaster.statutes_cited,
)


def case_link_identity_stmt(case_id: uuid.UUID) -> Select:
    """The citation and the stored cited-authority strings of one published case. No judgment text."""
    return select(*CASE_LINK_COLUMNS).where(CaseLawMaster.id == case_id, published_case_law())


def citing_stmt(citation: str) -> Select:
    """Published summaries, other than this citation, that store it in cases_cited or citations_cited."""
    return (
        select(*CASE_SUMMARY_COLUMNS)
        .where(
            published_case_law(),
            CaseLawMaster.citation.is_distinct_from(citation),
            or_(
                CaseLawMaster.cases_cited.contains([citation]),
                CaseLawMaster.citations_cited.contains([citation]),
            ),
        )
        .order_by(CaseLawMaster.id)
        .limit(CITING_CAP + 1)
    )


def _link_strings(value: object, cap: int) -> tuple[list[str], bool]:
    if not isinstance(value, list):
        return [], False
    out: list[str] = []
    for item in value:
        if not isinstance(item, str):
            continue
        label = item.strip()
        if not label or len(label) > 500:
            continue
        out.append(label)
        if len(out) >= cap:
            return out, len(value) > cap
    return out, False


def statute_detail_stmt(statute_id: uuid.UUID) -> Select:
    return select(*STATUTE_DETAIL_COLUMNS).where(StatutesMaster.id == statute_id, published_statutes())


def export_batch_stmt(after: Optional[uuid.UUID], size: int) -> Select:
    """One keyset batch of the export: published rows after ``after`` in id order, at most
    ``size``. The id is selected for the next batch's keyset; the export emits only the
    EXPORT_CASE_COLUMNS."""
    stmt = select(CaseLawMaster.id, *EXPORT_CASE_COLUMNS).where(published_case_law()).order_by(CaseLawMaster.id).limit(size)
    if after is not None:
        stmt = stmt.where(CaseLawMaster.id > after)
    return stmt


def export_cases_stmt(cap: int) -> Select:
    """The first export batch of at most ``cap`` rows."""
    return export_batch_stmt(None, cap)


def export_truncation_probe(cap: int) -> Select:
    """One row when more than ``cap`` published judgments exist, none otherwise."""
    return select(CaseLawMaster.id).where(published_case_law()).order_by(CaseLawMaster.id).offset(cap).limit(1)


def page_of(rows: Sequence, limit: int, kind: str, dto, page):
    """A keyset page from ``limit + 1`` rows."""
    more = len(rows) > limit
    kept = list(rows[:limit])
    items = [dto.model_validate(dict(row._mapping)) for row in kept]
    next_cursor = encode_cursor(kind, kept[-1].id) if more and kept else None
    return page(items=items, next_cursor=next_cursor)


# -- ruling 6: the read-only, timed transaction -----------------------------------------------------
def _sqlstate(exc: BaseException) -> Optional[str]:
    seen, stack = set(), [exc]
    while stack:
        candidate = stack.pop()
        if candidate is None or id(candidate) in seen:
            continue
        seen.add(id(candidate))
        for attr in ("sqlstate", "pgcode"):
            code = getattr(candidate, attr, None)
            if isinstance(code, str) and len(code) == 5:
                return code
        stack.extend([getattr(candidate, "orig", None), candidate.__cause__, candidate.__context__])
    return None


def is_statement_timeout(exc: BaseException) -> bool:
    return _sqlstate(exc) == STATEMENT_TIMEOUT_SQLSTATE


class DatabaseUnavailable(Exception):
    """No database connection could be had for a public read (R1d)."""


# Everything that can stop a connection being handed out: the pool's checkout timeout, a DBAPI
# connect failure (refused, authentication, a connection found dead), an OS-level connect error and
# a connect timeout (asyncio.TimeoutError is an OSError on 3.11+, listed for clarity).
_ACQUIRE_FAILURES: Final = (sa_exc.TimeoutError, sa_exc.DBAPIError, OSError, asyncio.TimeoutError)


@asynccontextmanager
async def public_read_session(timeout_ms: int) -> AsyncIterator[AsyncSession]:
    """A session in one READ ONLY transaction whose statement_timeout is ``timeout_ms``. The
    timeout is transaction-local (set_config(..., true) is SET LOCAL; SET cannot take a bind
    parameter), so it ends with the transaction and never stays on a pooled connection. The
    connection is acquired first and on its own, so a failure to get one is DatabaseUnavailable."""
    async with database.SessionLocal() as session:
        async with session.begin():
            try:
                await session.connection()
            except _ACQUIRE_FAILURES as exc:
                raise DatabaseUnavailable() from exc
            await session.execute(text("SET TRANSACTION READ ONLY"))
            await session.execute(
                text("SELECT set_config('statement_timeout', :timeout, true)"),
                {"timeout": f"{int(timeout_ms)}ms"},
            )
            yield session


def _busy(detail: str) -> HTTPException:
    return HTTPException(status_code=503, detail=detail, headers={"Retry-After": "1"})


@asynccontextmanager
async def database_errors_as_503() -> AsyncIterator[None]:
    """A statement cancelled by the timeout, a connection that could not be had (R1d) and a
    connection lost mid-query become 503 with Retry-After; nothing about the query, its rows or the
    driver's message is returned. Every other database error propagates unchanged."""
    try:
        yield
    except DatabaseUnavailable:  # includes the pool's checkout timeout (public_read_session)
        raise _busy("database unavailable") from None
    except DBAPIError as exc:
        if is_statement_timeout(exc):
            raise _busy("query timed out") from None
        if exc.connection_invalidated:
            raise _busy("database unavailable") from None
        raise


async def read_rows(stmt: Select, *, timeout_ms: int) -> list:
    """All rows of ``stmt`` from one short read-only, timed transaction. Internal: no load cap of its
    own (fetch_rows adds the public one; the export holds its own gate)."""
    async with database_errors_as_503():
        async with public_read_session(timeout_ms) as db:
            return list((await db.execute(stmt)).all())


# -- R1c: process-wide caps on concurrent reads ------------------------------------------------------
class ConcurrencyGate:
    """A counting gate shared by every event loop and thread in the process. It never waits: a
    caller that finds it full is refused at once."""

    def __init__(self):
        self._lock = threading.Lock()
        self._in_use = 0

    def try_acquire(self, limit: int) -> bool:
        with self._lock:
            if self._in_use >= max(1, int(limit)):
                return False
            self._in_use += 1
            return True

    def release(self) -> None:
        with self._lock:
            self._in_use = max(0, self._in_use - 1)

    @property
    def in_use(self) -> int:
        with self._lock:
            return self._in_use


public_read_gate = ConcurrencyGate()
export_gate = ConcurrencyGate()


async def fetch_rows(stmt: Select, *, timeout_ms: int) -> list:
    """read_rows under the public cap: PUBLIC_DB_CONCURRENCY reads at once, the next is 503."""
    if not public_read_gate.try_acquire(settings.PUBLIC_DB_CONCURRENCY):
        raise _busy("too many concurrent queries")
    try:
        return await read_rows(stmt, timeout_ms=timeout_ms)
    finally:
        public_read_gate.release()


# -- the routers' API (L5: routers use nothing else from this module) --------------------------------
async def search_cases(
    query_text: str,
    after: Optional[uuid.UUID],
    limit: int,
    *,
    timeout_ms: int,
    reporter: Optional[str] = None,
) -> CasePage:
    rows = await fetch_rows(search_cases_stmt(query_text, after, limit, checked_reporter(reporter)), timeout_ms=timeout_ms)
    return page_of(rows, limit, CASE_CURSOR, CaseSummary, CasePage)


async def case_detail(case_id: uuid.UUID, *, timeout_ms: int) -> Optional[CaseDetail]:
    rows = await fetch_rows(case_detail_stmt(case_id), timeout_ms=timeout_ms)
    return CaseDetail.model_validate(dict(rows[0]._mapping)) if rows else None


async def case_by_citation(citation: str, *, timeout_ms: int) -> Optional[CaseDetail]:
    """The published case whose citation equals ``citation``, or None when there is no such row.
    Two rows is 409: the caller must not be told the citation is missing."""
    rows = await fetch_rows(case_by_citation_stmt(citation), timeout_ms=timeout_ms)
    if not rows:
        return None
    if len(rows) > 1:
        raise HTTPException(status_code=409, detail="ambiguous citation")
    return CaseDetail.model_validate(dict(rows[0]._mapping))


async def case_assurance(case_id: uuid.UUID, *, timeout_ms: int) -> Optional[CaseAssurance]:
    rows = await fetch_rows(case_assurance_stmt(case_id), timeout_ms=timeout_ms)
    if not rows:
        return None
    mapping = dict(rows[0]._mapping)
    return assurance_from_values(mapping.get("confidence_score"), mapping.get("trust_level"))


async def list_landmarks(
    query_text: Optional[str],
    after: Optional[uuid.UUID],
    limit: int,
    *,
    timeout_ms: int,
    reporter: Optional[str] = None,
) -> CasePage:
    rows = await fetch_rows(landmarks_stmt(query_text, after, limit, checked_reporter(reporter)), timeout_ms=timeout_ms)
    return page_of(rows, limit, LANDMARK_CURSOR, CaseSummary, CasePage)


async def case_links(case_id: uuid.UUID, *, timeout_ms: int) -> Optional[CaseLinks]:
    """Cited strings and citing summaries for one published case. Missing and unpublished are None."""
    rows = await fetch_rows(case_link_identity_stmt(case_id), timeout_ms=timeout_ms)
    if not rows:
        return None
    identity = dict(rows[0]._mapping)
    cases, cases_more = _link_strings(identity.get("cases_cited"), LINK_LIST_CAP)
    also, also_more = _link_strings(identity.get("citations_cited"), LINK_LIST_CAP)
    statutes, statutes_more = _link_strings(identity.get("statutes_cited"), LINK_LIST_CAP)
    merged: list[str] = list(cases)
    for item in also:
        if item not in merged:
            merged.append(item)
    citation = identity.get("citation")
    citing: list[CaseSummary] = []
    citing_truncated = False
    if isinstance(citation, str) and citation.strip():
        citing_rows = await fetch_rows(citing_stmt(citation), timeout_ms=timeout_ms)
        citing_truncated = len(citing_rows) > CITING_CAP
        kept = citing_rows[:CITING_CAP]
        citing = [CaseSummary.model_validate(dict(row._mapping)) for row in kept]
    return CaseLinks(
        cases_cited=merged[:LINK_LIST_CAP],
        statutes_cited=statutes,
        citing=citing,
        citing_truncated=citing_truncated or cases_more or also_more or statutes_more or len(merged) > LINK_LIST_CAP,
    )


async def list_statutes(
    name: Optional[str],
    after: Optional[uuid.UUID],
    limit: int,
    *,
    timeout_ms: int,
    include_repealed: bool = False,
) -> StatutePage:
    rows = await fetch_rows(
        list_statutes_stmt(name, after, limit, include_repealed=include_repealed),
        timeout_ms=timeout_ms,
    )
    return page_of(rows, limit, STATUTE_CURSOR, StatuteSummary, StatutePage)


async def statute_detail(statute_id: uuid.UUID, *, timeout_ms: int) -> Optional[StatuteDetail]:
    rows = await fetch_rows(statute_detail_stmt(statute_id), timeout_ms=timeout_ms)
    return StatuteDetail.model_validate(dict(rows[0]._mapping)) if rows else None


def acquire_export_slot() -> Callable[[], None]:
    """Take one of EXPORT_MAX_CONCURRENT export slots (503 when none is free). Returns the release
    function; calling it more than once releases once."""
    if not export_gate.try_acquire(settings.EXPORT_MAX_CONCURRENT):
        raise _busy("too many concurrent exports")
    released = threading.Event()

    def release() -> None:
        if not released.is_set():
            released.set()
            export_gate.release()

    return release


async def export_is_truncated(cap: int, *, timeout_ms: int) -> bool:
    """Whether more than ``cap`` published judgments exist (advisory: its own transaction)."""
    return bool(await read_rows(export_truncation_probe(cap), timeout_ms=timeout_ms))


class ExportDeadlineExceeded(Exception):
    """The export ran past EXPORT_DEADLINE_SECONDS. Raised after the response has started, so the
    server ends the transfer without its final chunk: no client can take a cut export for a whole one."""


async def stream_export_cases(
    cap: int, chunk_rows: int, timeout_ms: int, *, deadline: Optional[float] = None
) -> AsyncIterator[list]:
    """Published export rows (id, citation, case_title, court, year), at most ``cap``, in id order,
    in keyset batches of at most ``chunk_rows``.

    Each batch is one short read-only transaction (read_rows): the session is closed and its
    connection back in the pool before the batch is yielded, so nothing is held while the consumer
    sends it, however slowly (Copilot thread 4305228825). ``deadline`` is a time.monotonic() value,
    by default EXPORT_DEADLINE_SECONDS from the first call; past it the next batch raises
    ExportDeadlineExceeded, and each batch's statement_timeout is the smaller of ``timeout_ms`` and
    the time left. The batches are separate snapshots: a row published or withdrawn between two
    batches may or may not appear, but no row appears twice (keyset on the primary key)."""
    if deadline is None:
        deadline = time.monotonic() + settings.EXPORT_DEADLINE_SECONDS
    sent, after = 0, None
    while sent < cap:
        left_ms = int((deadline - time.monotonic()) * 1000)
        if left_ms <= 0:
            raise ExportDeadlineExceeded()
        size = min(chunk_rows, cap - sent)
        rows = await read_rows(export_batch_stmt(after, size), timeout_ms=max(1, min(timeout_ms, left_ms)))
        if not rows:
            return
        sent += len(rows)
        after = rows[-1].id
        yield rows
        if len(rows) < size:
            return
