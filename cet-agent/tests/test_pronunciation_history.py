import json
import time

from backend.api import pronunciation
from backend.pronunciation_harness import evidence_facts, fallback_advice


def test_history_filters_owner_and_exercise_before_cutoff(tmp_path, monkeypatch):
    monkeypatch.setattr(pronunciation.settings, "data_dir", tmp_path)
    now = time.time()
    rows = [(f"later-{i}", "student", "other", now + i, "completed", 0) for i in range(101)]
    rows.extend([
        ("first", "student", "focus-blue", now - 5, "completed", 0),
        ("next", "student", "focus-blue", now - 4, "completed", 0),
        ("hidden", "visitor", "focus-blue", now - 3, "completed", 0),
        ("anchor", "student", "focus-blue", now - 2, "completed", 1),
        ("broken", "student", "focus-blue", now - 1, "failed", 0),
    ])
    with pronunciation.database() as db:
        db.executemany(
            "INSERT INTO practices(id, owner, exercise, created, status, is_reference, media_type) "
            "VALUES (?, ?, ?, ?, ?, ?, 'audio/wav')", rows
        )
    assert len(pronunciation.history("student")) == 100
    recent = pronunciation.history("student", "focus-blue")
    assert [p["id"] for p in recent] == ["next", "first"]
    assert not any("result" in row for row in recent)
    assert pronunciation.history("student", "other' OR 1=1 --") == []


def test_local_coach_selects_only_scored_axes():
    evidence = {
        "exercise": {"kind": "sentence_stress", "tip": "把重点词读清楚。"},
        "findings": [{"issue_code": "sentence_stress", "state": "close", "evidence": "焦点词偏轻。"}],
        "question": "语速应该怎么调？",
        "score": {
            "status": "scored",
            "components": [
                {"code": "pace", "label": "整体语速", "value": 82, "observed": 1400, "expected": 1200, "unit": "ms"},
                {"code": "timing", "label": "时长分配", "value": 62, "detail": "节奏不均。"},
                {"code": "pause", "label": "词间停顿", "value": None},
            ],
        },
    }
    evidence["facts"] = evidence_facts(evidence)
    assert "axis:pause" not in json.dumps(evidence["facts"])
    assert fallback_advice(evidence).evidence_ids == ["axis:pace"]
    evidence["question"] = ""
    assert fallback_advice(evidence).evidence_ids == ["axis:timing"]
    evidence["alignment"] = {"status": "unavailable"}
    assert fallback_advice(evidence).focus == "alignment"
