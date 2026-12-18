"""Finite-list sampling, exact sampling bounds, and owner-private vocabulary memory."""

from __future__ import annotations

import hashlib
import json
import math
import random
import re
import secrets
import sqlite3
import time
from contextlib import closing, contextmanager
from functools import lru_cache
from pathlib import Path

from backend.config import PROJECT_ROOT, settings
from backend.db.seed import parse_wordlist

VERSION = "cet-word-sample-2.0"
SAMPLE_SIZE = 18
MAX_QUESTIONS = 24
STARTS_PER_HOUR = 6
MAX_OWNER_HISTORY = 20
MAX_TOTAL_SESSIONS = 2000
MAX_OWNERS = 1000
ACTIVE_TTL = 24 * 3600
RETENTION_TTL = 30 * 86400
BOOKS = {"cet4": "CET-4", "cet6": "CET-6"}
POS = re.compile(r"(?:^|\s)(?:n|v|vt|vi|adj|adv|prep|pron|conj|art|num|int)\.\s*", re.IGNORECASE)


class AssessmentError(ValueError):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status


def database_path() -> Path:
    return settings.data_dir / "vocab-assessment.sqlite3"


@contextmanager
def database():
    path = database_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(path, timeout=15)) as db, db:
        db.row_factory = sqlite3.Row
        db.executescript("""
            CREATE TABLE IF NOT EXISTS assessments (
              id TEXT PRIMARY KEY, owner TEXT NOT NULL, book TEXT NOT NULL,
              request_id TEXT NOT NULL, created REAL NOT NULL, updated REAL NOT NULL,
              status TEXT NOT NULL, state TEXT NOT NULL, UNIQUE(owner, request_id));
            CREATE INDEX IF NOT EXISTS assessment_owner ON assessments(owner, book, updated);
            CREATE TABLE IF NOT EXISTS assessment_preferences (
              owner TEXT NOT NULL, book TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
              skip_verified INTEGER NOT NULL DEFAULT 1, revision INTEGER NOT NULL DEFAULT 0,
              updated REAL NOT NULL DEFAULT 0,
              PRIMARY KEY(owner,book));
            CREATE TABLE IF NOT EXISTS assessed_words (
              owner TEXT NOT NULL, book TEXT NOT NULL, en TEXT NOT NULL,
              successes INTEGER NOT NULL, verified INTEGER NOT NULL,
              source_ids TEXT NOT NULL, checked_at REAL NOT NULL,
              PRIMARY KEY(owner,book,en));
        """)
        if "updated" not in {r[1] for r in db.execute("PRAGMA table_info(assessment_preferences)")}:
            db.execute(
                "ALTER TABLE assessment_preferences ADD COLUMN updated REAL NOT NULL DEFAULT 0"
            )
            db.execute("UPDATE assessment_preferences SET updated=?", (time.time(),))
            db.commit()
        db.execute("BEGIN IMMEDIATE")
        now = time.time()
        db.execute(
            "DELETE FROM assessments WHERE created<? OR (status='in_progress' AND created<?)",
            (now - RETENTION_TTL, now - ACTIVE_TTL),
        )
        db.execute("DELETE FROM assessed_words WHERE checked_at<?", (now - RETENTION_TTL,))
        db.execute(
            """DELETE FROM assessment_preferences WHERE updated<?
            AND owner NOT IN (SELECT owner FROM assessments UNION SELECT owner FROM assessed_words)""",
            (now - RETENTION_TTL,),
        )
        yield db


def initialize():
    with database():
        pass


def _preferences(db, owner, book):
    row = db.execute(
        "SELECT * FROM assessment_preferences WHERE owner=? AND book=?", (owner, book)
    ).fetchone()
    return dict(row) if row else {"enabled": 1, "skip_verified": 1, "revision": 0}


def _owner_capacity(db, owner):
    owners = "SELECT owner FROM assessments UNION SELECT owner FROM assessment_preferences UNION SELECT owner FROM assessed_words"
    if (
        db.execute(f"SELECT 1 FROM ({owners}) WHERE owner=?", (owner,)).fetchone() is None
        and db.execute(f"SELECT count(*) FROM ({owners})").fetchone()[0] >= MAX_OWNERS
    ):
        raise AssessmentError(503, "快测存储暂满，请稍后再试。")


def _check_book(book):
    if book not in BOOKS:
        raise AssessmentError(422, "请选择四级或六级词库。")


def _tokens(text):
    return {
        re.sub(r"[^\u3400-\u9fff]", "", part)
        for part in re.split(r"[，,；;、/（）()]+", POS.sub(";", text))
    } - {""}


@lru_cache(maxsize=2)
def load_catalog(book: str) -> dict:
    _check_book(book)
    source = PROJECT_ROOT / "frontend" / "static" / f"words-{book}.txt"
    raw = source.read_bytes()
    entries = parse_wordlist(raw.decode("utf-8-sig"))
    items = []
    for en, zh, full in entries:
        if not re.fullmatch(r"[A-Za-z]+(?:['-][A-Za-z]+)*", en) or not re.search(
            r"[\u3400-\u9fff]", zh
        ):
            continue
        match = re.match(r"([a-z]+)\.", full, re.IGNORECASE)
        items.append(
            {
                "en": en.lower(),
                "zh": zh,
                "zh_full": full,
                "pos": match[1].lower() if match else "",
                "tokens": sorted(_tokens(full)),
            }
        )
    return {
        "items": items,
        "domain": {
            "book": book,
            "label": f"{BOOKS[book]} 当前词库单词",
            "size": len(items),
            "catalog_total": len(entries),
            "excluded": len(entries) - len(items),
            "catalog_version": hashlib.sha256(raw).hexdigest(),
            "unit": "word_entries",
        },
    }


def skill_version():
    text = (PROJECT_ROOT / "skill" / "vocabulary-assessment" / "SKILL.md").read_text(
        encoding="utf-8"
    )
    return hashlib.sha256(text.encode()).hexdigest()


def sample_plan(items: list[dict], verified: set[str], rng, excluded=()) -> tuple[list[dict], list[dict]]:
    groups = {}
    ordered = sorted(items, key=lambda item: (len(item["en"]), item["en"]))
    for index, item in enumerate(ordered):
        known = item["en"] in verified
        key = f"band-{min(2, index * 3 // len(items)) + 1}:{'verified' if known else 'unverified'}"
        groups.setdefault(key, {"id": key, "known": known, "items": []})["items"].append(item)
    if len(items) < 4:
        raise AssessmentError(503, "当前词库题目不足。")
    available = {
        key: [item for item in group["items"] if item["en"] not in excluded]
        for key, group in groups.items()
    }
    budget = min(SAMPLE_SIZE, sum(len(pool) for pool in available.values()))
    if not budget:
        raise AssessmentError(409, "这次快测已覆盖全部可测词。")
    counts = {key: int(bool(pool)) for key, pool in available.items()}
    # Oversample unverified groups, while every known stratum retains an audit sample.
    while sum(counts.values()) < budget:
        eligible = [key for key in groups if counts[key] < len(available[key])]
        key = max(
            eligible,
            key=lambda key: (
                (1 if groups[key]["known"] else 2)
                * len(available[key])
                / (counts[key] + 1)
            ),
        )
        counts[key] += 1
    chosen, strata = [], []
    for key, group in groups.items():
        strata.append(
            {
                "id": key,
                "known": group["known"],
                "population": len(group["items"]),
                "sampled": counts[key],
            }
        )
        chosen.extend(
            {"item": item, "stratum": key, "known": group["known"]}
            for item in rng.sample(available[key], counts[key])
        )
    rng.shuffle(chosen)
    return chosen, strata


def _different_meaning(a, b):
    if a["en"] == b["en"]:
        return False
    return not any(x in y or y in x for x in a["tokens"] for y in b["tokens"])


def _question(item, items, rng, *, direction="en_to_zh", excluded=()):
    candidates = [
        other for other in items if other["en"] not in excluded and _different_meaning(item, other)
    ]
    rng.shuffle(candidates)
    candidates.sort(key=lambda other: other["pos"] != item["pos"])
    alternatives = []
    for candidate in candidates:
        if all(_different_meaning(candidate, used) for used in alternatives):
            alternatives.append(candidate)
            if len(alternatives) == 3:
                break
    if len(alternatives) != 3:
        raise AssessmentError(503, "当前词条暂缺清晰的备选释义，请稍后重试。")
    choices = [item, *alternatives]
    rng.shuffle(choices)
    options, correct = [], None
    for candidate in choices:
        key = secrets.token_hex(8)
        options.append(
            {"id": key, "text": candidate["zh"] if direction == "en_to_zh" else candidate["en"]}
        )
        if candidate["en"] == item["en"]:
            correct = key
    return {
        "id": secrets.token_hex(12),
        "prompt": f"{item['en']} 的意思是？"
        if direction == "en_to_zh"
        else f"哪个单词表示“{item['zh']}”？",
        "direction": direction,
        "options": options,
        "allow_unknown": True,
        "correct_id": correct,
        "en": item["en"],
        "distractors": [x["en"] for x in alternatives],
    }


def _logcomb(n, k):
    if not 0 <= k <= n:
        return -math.inf
    return math.lgamma(n + 1) - math.lgamma(k + 1) - math.lgamma(n - k + 1)


def hypergeometric_interval(successes: int, n: int, population: int, alpha=0.05):
    """Invert the two finite-population tails over the integer population success count."""
    if not 0 <= successes <= n <= population or n == 0:
        raise ValueError("Invalid finite-population sample")
    if n == population:
        return successes, successes
    denominator = _logcomb(population, n)

    def tail(m, lower):
        first, last = max(0, n - (population - m)), min(n, m)
        first, last = (max(first, successes), last) if lower else (first, min(last, successes))
        return sum(
            math.exp(_logcomb(m, x) + _logcomb(population - m, n - x) - denominator)
            for x in range(first, last + 1)
        )

    lo, hi = successes, population - (n - successes)
    if successes == 0:
        lower = 0
    else:
        left, right = lo, hi
        while left < right:
            mid = (left + right) // 2
            if tail(mid, True) >= alpha / 2:
                right = mid
            else:
                left = mid + 1
        lower = left
    if successes == n:
        upper = population
    else:
        left, right = lo, hi
        while left < right:
            mid = (left + right + 1) // 2
            if tail(mid, False) >= alpha / 2:
                left = mid
            else:
                right = mid - 1
        upper = left
    return lower, upper


def estimate(strata: list[dict], questions: list[dict], answers: dict) -> dict:
    point, low, high, total = 0.0, 0.0, 0.0, 0
    audited = []
    for stratum in strata:
        sampled = [
            q for q in questions if q.get("stratum") == stratum["id"] and q["kind"] == "sample"
        ]
        if len(sampled) != stratum["sampled"] or any(q["id"] not in answers for q in sampled):
            raise ValueError("Incomplete stratified sample")
        correct = sum(answers[q["id"]]["correct"] for q in sampled)
        wrong = sum(
            not answers[q["id"]]["correct"] and answers[q["id"]]["option_id"] is not None
            for q in sampled
        )
        n, N = len(sampled), stratum["population"]
        c_lo, c_hi = hypergeometric_interval(correct, n, N, 0.05 / (2 * len(strata)))
        w_lo, w_hi = hypergeometric_interval(wrong, n, N, 0.05 / (2 * len(strata)))
        point += N * (correct - wrong / 3) / n
        low += c_lo - w_hi / 3
        high += c_hi - w_lo / 3
        total += N
        audited.append(
            {
                "id": stratum["id"],
                "population": N,
                "sampled": n,
                "correct": correct,
                "wrong": wrong,
                "unknown": n - correct - wrong,
                "known": stratum["known"],
            }
        )
    return {
        "estimate": {
            "value": round(max(0, min(total, point))),
            "lower": max(0, math.floor(low)),
            "upper": min(total, max(0, math.ceil(high))),
            "confidence": 0.95,
        },
        "audit": {
            "known_population": sum(s["population"] for s in audited if s["known"]),
            "known_sampled": sum(s["sampled"] for s in audited if s["known"]),
            "known_correct": sum(s["correct"] for s in audited if s["known"]),
            "strata": audited,
        },
    }


def _observations(state):
    checks = {
        q["en"]: state["answers"][q["id"]]["correct"]
        for q in state["questions"] if q["kind"] == "confirmation"
    }
    rows = list(state.get("prior_samples", []))
    for question in state["questions"][: state["sample_size"]]:
        answer = state["answers"][question["id"]]
        rows.append({
            "en": question["en"],
            "stratum": question["stratum"],
            "correct": answer["correct"],
            "unknown": answer["option_id"] is None,
            "confirmed": checks.get(question["en"]),
        })
    return rows


def _likelihood_range(log_likelihood):
    lo, hi = 0.0, 1.0
    for _ in range(65):
        a = (2 * lo + hi) / 3
        b = (lo + 2 * hi) / 3
        if log_likelihood(a) < log_likelihood(b):
            lo = a
        else:
            hi = b
    peak = max([0.0, (lo + hi) / 2, 1.0], key=log_likelihood)
    cutoff = log_likelihood(peak) - 2.511943
    bounds = []
    for edge in (0.0, 1.0):
        if log_likelihood(edge) >= cutoff:
            bounds.append(edge)
            continue
        inner, outer = peak, edge
        for _ in range(45):
            mid = (outer + inner) / 2
            if log_likelihood(mid) >= cutoff:
                inner = mid
            else:
                outer = mid
        bounds.append(inner)
    return peak, *bounds


def _recognition(rows, strata):
    total = sum(s["population"] for s in strata)
    weights = {s["id"]: s["population"] / s["sampled"] for s in strata}
    masses = [weights[r["stratum"]] for r in rows]
    scale = total / sum(w * w for w in masses)
    skipped = single = paired = failed = 0.0
    for row, weight in zip(rows, masses):
        w = weight * scale
        if row["unknown"]:
            skipped += w
        elif not row["correct"] or row["confirmed"] is False:
            failed += w
        elif row["confirmed"] is True:
            paired += w
        else:
            single += w
    attempted = single + paired + failed
    checks = [row["confirmed"] for row in rows if row["confirmed"] is not None]

    def ln(probability):
        return math.log(max(1e-15, probability))

    def choices(p):
        return (
            single * ln(0.25 + 0.75 * p) + paired * ln(0.0625 + 0.9375 * p)
            + failed * ln(1 - p)
        )

    def participation(p):
        return attempted * ln(p) + skipped * ln(1 - p)

    null = {"status": "insufficient", "value": None, "lower": 0, "upper": total, "confidence": 0.95}
    if not attempted or len(rows) < min(SAMPLE_SIZE, total):
        return null
    share, a_lo, a_hi = _likelihood_range(participation)
    recognition, r_lo, r_hi = _likelihood_range(choices)
    lower = math.floor(total * a_lo * r_lo)
    upper = min(total, math.ceil(total * a_hi * r_hi))
    if lower <= 0 or (len(checks) >= 3 and sum(checks) * 4 <= len(checks)):
        return null
    unit = 50 if total >= 1000 else 1
    value = max(lower, min(upper, unit * round(total * share * recognition / unit)))
    if value == 0:
        return null
    return {
        "status": "estimated", "value": value, "lower": lower, "upper": upper, "confidence": 0.95
    }


def _report(state, synced, verified):
    rows = _observations(state)
    strata = [
        {**s, "sampled": sum(row["stratum"] == s["id"] for row in rows)}
        for s in state["strata"]
    ]
    audited = []
    for group in strata:
        selected = [r for r in rows if r["stratum"] == group["id"]]
        audited.append({
            **group,
            "correct": sum(r["correct"] for r in selected),
            "wrong": sum(not r["unknown"] and not r["correct"] for r in selected),
            "unknown": sum(r["unknown"] for r in selected),
        })
    audit = {
        "known_population": sum(s["population"] for s in audited if s["known"]),
        "known_sampled": sum(s["sampled"] for s in audited if s["known"]),
        "known_correct": sum(s["correct"] for s in audited if s["known"]),
        "strata": audited,
    }
    confirmed = [r["en"] for r in rows if r["confirmed"] is True]
    result = _recognition(rows, strata)
    return {
        "estimate": result,
        "audit": audit,
        "domain": state["domain"],
        "sample_size": len(rows),
        "correct": sum(r["correct"] for r in rows),
        "unknown": sum(r["unknown"] for r in rows),
        "confirmation_count": sum(r["confirmed"] is not None for r in rows),
        "confirmation_correct": len(confirmed),
        "confirmed_words": confirmed,
        "verified_words": verified,
        "memory_synced": synced,
        "can_extend": (
            state.get("version") == VERSION
            and len(rows) < min(3 * SAMPLE_SIZE, state["domain"]["size"])
            and time.time() < state.get("series_start", state["created"]) + ACTIVE_TTL
        ),
        "method": {
            "version": VERSION,
            "skill_version": state["skill_version"],
            "description": "按词长和已复核状态分层抽样，正反向作答按同一词合并，区分猜选与主动跳过。",
            "interval": "按抽样权重与有效样本量计算的近似模型参考范围，假设未知词的两次随机猜选相互独立。",
        },
    }


def _completed_report(state):
    result = state.get("result")
    if not result:
        return None
    if "confirmation_correct" not in result:
        result = _report(state, result["memory_synced"], result["verified_words"])
    if result.get("can_extend") and time.time() >= state.get("series_start", state["created"]) + ACTIVE_TTL:
        return {**result, "can_extend": False}
    return result


def _public(state):
    answered = len(state["answers"])
    done = state["status"] == "completed"
    current = None if done else state["questions"][answered]
    return {
        "id": state["id"],
        "book": state["book"],
        "status": state["status"],
        "progress": {
            "answered": answered,
            "total": len(state["questions"])
            if state["confirmations_ready"]
            else min(MAX_QUESTIONS, state["sample_size"] + 6),
            "max_questions": MAX_QUESTIONS,
            "sample_answered": min(answered, state["sample_size"]),
            "sample_size": state["sample_size"],
            "phase": "completed"
            if done
            else "confirmation"
            if answered >= state["sample_size"]
            else "sample",
        },
        "question": {
            key: current[key] for key in ("id", "prompt", "direction", "options", "allow_unknown")
        }
        if current
        else None,
        "result": _completed_report(state) if done else None,
    }


def _load(db, owner, assessment_id):
    row = db.execute(
        "SELECT state FROM assessments WHERE id=? AND owner=?", (assessment_id, owner)
    ).fetchone()
    if row is None:
        raise AssessmentError(404, "未找到这次快测。")
    return json.loads(row["state"])


def start(owner: str, book: str, request_id: str, extend_id: str | None = None):
    _check_book(book)
    with database() as db:
        prior = db.execute(
            "SELECT book,state FROM assessments WHERE owner=? AND request_id=?", (owner, request_id)
        ).fetchone()
        if prior:
            if prior["book"] != book:
                raise AssessmentError(409, "这次请求已经用于另一词库。")
            existing = json.loads(prior["state"])
            if existing.get("extend_id") != extend_id:
                raise AssessmentError(409, "这次请求已用于另一组快测。")
            return _public(existing)
        _owner_capacity(db, owner)
        if (
            db.execute(
                "SELECT count(*) FROM assessments WHERE owner=? AND created>?",
                (owner, time.time() - 3600),
            ).fetchone()[0]
            >= STARTS_PER_HOUR
        ):
            raise AssessmentError(429, "快测创建较频繁，请稍后再试；已有快测可继续完成。")
        if db.execute(
            "SELECT 1 FROM assessments WHERE owner=? AND book=? AND status='in_progress'",
            (owner, book),
        ).fetchone():
            raise AssessmentError(409, "当前词库已有未完成快测，请继续上次测验。")
        db.execute(
            """DELETE FROM assessments WHERE id IN (
            SELECT id FROM assessments WHERE owner=? AND status='completed'
            ORDER BY updated DESC LIMIT -1 OFFSET ?)""",
            (owner, MAX_OWNER_HISTORY - 2),
        )
        if db.execute("SELECT count(*) FROM assessments").fetchone()[0] >= MAX_TOTAL_SESSIONS:
            raise AssessmentError(503, "快测存储暂满，请稍后再试。")
        prefs = _preferences(db, owner, book)
        verified = (
            {
                r[0]
                for r in db.execute(
                    "SELECT en FROM assessed_words WHERE owner=? AND book=? AND verified=1",
                    (owner, book),
                )
            }
            if prefs["enabled"]
            else set()
        )
        catalog = load_catalog(book)
        rng = random.SystemRandom()
        prior_samples = []
        series_start = time.time()
        version = skill_version()
        if extend_id:
            parent = _load(db, owner, extend_id)
            latest_id = db.execute(
                "SELECT id FROM assessments WHERE owner=? AND book=? ORDER BY updated DESC, rowid DESC LIMIT 1",
                (owner, book),
            ).fetchone()
            if (
                not latest_id or latest_id["id"] != extend_id or parent["book"] != book
                or parent["status"] != "completed" or parent.get("version") != VERSION
                or parent["revision"] != prefs["revision"] or parent["skill_version"] != version
                or parent["domain"]["catalog_version"] != catalog["domain"]["catalog_version"]
                or not _completed_report(parent).get("can_extend")
            ):
                raise AssessmentError(409, "这组快测已结束，请重新开始。")
            prior_samples = _observations(parent)
            series_start = parent["series_start"]
            verified = set(parent["baseline"])
        excluded = {item["en"] for item in prior_samples}
        selected, strata = sample_plan(catalog["items"], verified, rng, excluded)
        questions = []
        for entry in selected:
            questions.append(
                {
                    **_question(entry["item"], catalog["items"], rng),
                    "kind": "sample",
                    "stratum": entry["stratum"],
                    "known": entry["known"],
                }
            )
        now = time.time()
        state = {
            "id": secrets.token_hex(16),
            "book": book,
            "status": "in_progress",
            "created": now,
            "revision": prefs["revision"],
            "domain": catalog["domain"],
            "strata": strata,
            "sample_size": len(questions),
            "questions": questions,
            "answers": {},
            "responses": {},
            "confirmations_ready": False,
            "skill_version": version,
            "version": VERSION,
            "extend_id": extend_id,
            "series_start": series_start,
            "prior_samples": prior_samples,
            "baseline": sorted(verified),
        }
        db.execute(
            "INSERT INTO assessments VALUES (?,?,?,?,?,?,?,?)",
            (
                state["id"],
                owner,
                book,
                request_id,
                now,
                now,
                state["status"],
                json.dumps(state, ensure_ascii=False),
            ),
        )
        return _public(state)


def get(owner: str, assessment_id: str):
    with database() as db:
        return _public(_load(db, owner, assessment_id))


def _sync(db, owner, state):
    prefs = _preferences(db, owner, state["book"])
    if not prefs["enabled"] or prefs["revision"] != state["revision"]:
        return False, []
    touched = set()
    for question in state["questions"]:
        answer = state["answers"][question["id"]]
        row = db.execute(
            "SELECT * FROM assessed_words WHERE owner=? AND book=? AND en=?",
            (owner, state["book"], question["en"]),
        ).fetchone()
        keep = bool(row and row["verified"] and answer["correct"])
        passed = answer["correct"] and question["kind"] == "confirmation" and any(
            q["en"] == question["en"] and state["answers"][q["id"]]["correct"]
            for q in state["questions"][:state["sample_size"]]
        )
        successes = 2 if keep or passed else int(answer["correct"])
        sources = json.loads(row["source_ids"]) if row and (keep or passed) else []
        source = f"{state['id']}:{question['id']}"
        sources = (sources + [source])[-2:]
        db.execute(
            "INSERT OR REPLACE INTO assessed_words VALUES (?,?,?,?,?,?,?)",
            (
                owner,
                state["book"],
                question["en"],
                min(2, successes),
                int(successes >= 2),
                json.dumps(sources),
                time.time(),
            ),
        )
        touched.add(question["en"])
    verified = [
        row[0]
        for row in db.execute(
            "SELECT en FROM assessed_words WHERE owner=? AND book=? AND verified=1",
            (owner, state["book"]),
        )
        if row[0] in touched
    ]
    return True, sorted(verified)


def answer(owner: str, assessment_id: str, question_id: str, option_id: str | None):
    with database() as db:
        state = _load(db, owner, assessment_id)
        if question_id in state["answers"]:
            if state["answers"][question_id]["option_id"] != option_id:
                raise AssessmentError(409, "该题已经作答。")
            return state["responses"][question_id]
        if state["status"] == "completed":
            raise AssessmentError(409, "这次快测已完成。")
        current = state["questions"][len(state["answers"])]
        if current["id"] != question_id:
            raise AssessmentError(409, "请回答当前题目。")
        if option_id is not None and option_id not in {
            choice["id"] for choice in current["options"]
        }:
            raise AssessmentError(422, "请选择当前题目的选项。")
        state["answers"][question_id] = {
            "option_id": option_id,
            "correct": option_id == current["correct_id"],
        }
        if len(state["answers"]) == state["sample_size"] and not state["confirmations_ready"]:
            catalog = load_catalog(state["book"])
            if catalog["domain"]["catalog_version"] != state["domain"]["catalog_version"]:
                raise AssessmentError(409, "词库已更新，请重新开始快测。")
            rng = random.SystemRandom()
            candidates = [
                q
                for q in state["questions"]
                if not q["known"] and state["answers"][q["id"]]["correct"]
            ]
            rng.shuffle(candidates)
            by_en = {item["en"]: item for item in catalog["items"]}
            for previous in candidates[:6]:
                try:
                    confirmation = _question(
                        by_en[previous["en"]],
                        catalog["items"],
                        rng,
                        direction="zh_to_en",
                        excluded=previous["distractors"],
                    )
                except AssessmentError:
                    continue
                state["questions"].append({**confirmation, "kind": "confirmation", "known": False})
            state["confirmations_ready"] = True
        if len(state["answers"]) == len(state["questions"]):
            state["status"] = "completed"
            state["completed_at"] = time.time()
            synced, verified = _sync(db, owner, state)
            state["result"] = _report(state, synced, verified)
            if _preferences(db, owner, state["book"])["revision"] != state["revision"]:
                state["result"]["can_extend"] = False
        response = _public(state)
        state["responses"][question_id] = response
        db.execute(
            "UPDATE assessments SET state=?,status=?,updated=? WHERE id=? AND owner=?",
            (
                json.dumps(state, ensure_ascii=False),
                state["status"],
                time.time(),
                assessment_id,
                owner,
            ),
        )
        return response


def _memory(db, owner, book):
    prefs = _preferences(db, owner, book)
    words = []
    latest_estimate = None
    if prefs["enabled"]:
        words = [
            {
                "en": r["en"],
                "source_ids": json.loads(r["source_ids"]),
                "checked_at": r["checked_at"],
            }
            for r in db.execute(
                "SELECT * FROM assessed_words WHERE owner=? AND book=? AND verified=1 ORDER BY en",
                (owner, book),
            )
        ]
        for row in db.execute(
            "SELECT state FROM assessments WHERE owner=? AND book=? AND status='completed' ORDER BY updated DESC",
            (owner, book),
        ):
            state = json.loads(row["state"])
            if state["revision"] == prefs["revision"] and state["result"]["memory_synced"]:
                result = _completed_report(state)
                latest_estimate = {
                    "assessment_id": state["id"],
                    "book": book,
                    "domain": result["domain"],
                    "estimate": result["estimate"],
                    "sample_size": result["sample_size"],
                    "correct": result["correct"],
                    "unknown": result["unknown"],
                    "confirmation_count": result["confirmation_count"],
                    "confirmation_correct": result["confirmation_correct"],
                    "confirmed_words": result["confirmed_words"],
                    "completed_at": state["completed_at"],
                }
                break
    return {
        "enabled": bool(prefs["enabled"]),
        "skip_verified": bool(prefs["skip_verified"]),
        "verified_count": len(words),
        "verified_words": words,
        "latest_estimate": latest_estimate,
    }


def memory(owner: str, book: str):
    _check_book(book)
    with database() as db:
        return _memory(db, owner, book)


def update_memory(owner: str, book: str, *, enabled=None, skip_verified=None, clear=False):
    _check_book(book)
    with database() as db:
        _owner_capacity(db, owner)
        prefs = _preferences(db, owner, book)
        revision = prefs["revision"] + int(clear or enabled is False and prefs["enabled"])
        db.execute(
            "INSERT OR REPLACE INTO assessment_preferences(enabled,skip_verified,revision,owner,book,updated) VALUES (?,?,?,?,?,?)",
            (
                prefs["enabled"] if enabled is None else int(enabled),
                prefs["skip_verified"] if skip_verified is None else int(skip_verified),
                revision,
                owner,
                book,
                time.time(),
            ),
        )
        if clear or enabled is False:
            db.execute("DELETE FROM assessed_words WHERE owner=? AND book=?", (owner, book))
        return _memory(db, owner, book)


def latest(owner: str, book: str):
    _check_book(book)
    with database() as db:
        row = db.execute(
            "SELECT state FROM assessments WHERE owner=? AND book=? ORDER BY updated DESC, rowid DESC LIMIT 1",
            (owner, book),
        ).fetchone()
        state = json.loads(row["state"]) if row else None
        if state and state["status"] == "completed" and state["revision"] != _preferences(db, owner, book)["revision"]:
            state = None
        return {
            "assessment": _public(state) if state else None,
            "memory": _memory(db, owner, book),
        }


def verified_easy(owner: str | None, book: str) -> set[str]:
    if not owner or book not in BOOKS:
        return set()
    # Do not scan historical results on the learning-selection hot path.
    with database() as db:
        prefs = _preferences(db, owner, book)
        if not prefs["enabled"] or not prefs["skip_verified"]:
            return set()
        return {
            row[0]
            for row in db.execute(
                "SELECT en FROM assessed_words WHERE owner=? AND book=? AND verified=1",
                (owner, book),
            )
        }


def memory_summary(owner: str | None, book: str) -> dict:
    if not owner:
        return {"enabled": False}
    data = memory(owner, book)
    if not data["enabled"]:
        return {"enabled": False}
    return {
        "enabled": True,
        "skip_verified": data["skip_verified"],
        "verified_count": data["verified_count"],
        "verified_words": [word["en"] for word in data["verified_words"]],
        "latest_estimate": data["latest_estimate"],
        "instruction": "估计只适用于当前词库的词义辨认。证据不足时只报告答对和反向复核数，不推算总量。选词仅跳过verified_words中的具体词；不要把估计量当作已掌握词清单或官方大纲覆盖数。",
    }
