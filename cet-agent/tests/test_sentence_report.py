import copy
import json

import pytest

from backend.pronunciation_harness import (
    advice_topic, evidence_facts, fallback_advice, practice_options, sentence_report, validate_advice,
)
from backend.pronunciation_score import evaluate
from speech_service.catalog import BY_ID, EXERCISES


SENTENCES = [e for e in EXERCISES if e["kind"] != "word_stress"]


@pytest.mark.parametrize("exercise", SENTENCES, ids=lambda e: e["id"])
def test_unaligned_sentence_retains_its_targets_and_no_claims(exercise):
    recording = {
        "exercise_id": exercise["id"], "words": [], "quality": {},
        "alignment": {"status": "unavailable"}, "features": {"intensity_range_db": 4.19},
        "selection": {"start_s": 0, "end_s": .84}, "score": {"status": "unavailable"},
    }
    lesson = sentence_report(exercise, recording)
    assert len({a["code"] for a in lesson["axes"]}) == 10
    assert all(a["cue"] and not a["clips"] for a in lesson["axes"])
    assert lesson["advice"]["focus"] == "alignment"
    assert "4.19 dB" in lesson["observation"]
    assert lesson["advice"]["evidence_ids"] == ["guard:alignment"]
    assert lesson["model"] == exercise["display"]
    assert len(set(lesson["advice"]["steps"])) == 4
    assert lesson["anchor"] in lesson["model"]
    assert not any("读错" in step or "漏读" in step for step in lesson["advice"]["steps"])
    assert "total" not in recording["score"]


@pytest.mark.parametrize("error,expected", [
    ("录音接近静音，请靠近麦克风并确认音量后重录。", "麦克风"),
    ("录音削波较多，请降低输入音量后重录。", "移远"),
    ("有效音高不足，请检查录音、选区和音高范围后重试。", "音高"),
    ("无法解码音频", "WAV"),
    ("声学服务暂不可用", "重新分析"),
])
def test_failed_audio_gets_a_recording_repair_and_a_full_lesson(error, expected):
    report = sentence_report(BY_ID["focus-blue"], None, error)
    assert len(report["axes"]) == 10
    assert not report["observation"]
    assert expected in report["advice"]["steps"][0]
    assert "the BLUE one" in report["advice"]["steps"][1]
    assert all(not a["clips"] for a in report["axes"])


def near_tie():
    data = {
        "exercise_id": "focus-blue",
        "quality": {"total_frames": 60, "valid_frames": 60},
        "algorithm": {"pitch_floor": 60}, "selection": {"start_s": 0, "end_s": 2},
        "metrics": [{"code": "sentence_stress", "state": "close", "value": 1.8}],
        "words": [{"text": w, "start_s": i * .4, "end_s": i * .4 + .36, "energy_dbfs": db}
                  for i, (w, db) in enumerate(zip("i wanted the blue one".split(), [-19.34, -17.19, -19.64, -17.24, -19.02]))],
        "findings": [{"issue_code": "sentence_stress", "state": "close", "evidence": "目标词 blue 相对句内词语能量中位数为 +1.8 dB。",
                      "start_s": 1.2, "end_s": 1.56}],
        "chart": {"time_s": [i/30 for i in range(60)], "semitones": [i/20 for i in range(60)]},
        "features": {"pitch_range_st": 3, "intensity_range_db": 11.86, "utterance_ms": 1960},
    }
    data["reference"] = {"result": copy.deepcopy(data)}
    data["score"] = evaluate(data)
    return data


def test_report_selects_target_and_binds_replay_to_competing_word():
    data = near_tie()
    frozen = copy.deepcopy(data)
    panel = sentence_report(BY_ID["focus-blue"], data)
    assert panel["primary"] == "target"
    assert "wanted" in panel["observation"] and "1.8 dB" in panel["observation"]
    assert "wanted" in panel["advice"]["steps"][2]
    clip = panel["axes"][0]["clips"][0]
    assert clip["start_s"] == .4 and clip["end_s"] == pytest.approx(1.56)
    assert "wanted the BLUE" in clip["location"] and frozen == data
    assert len(panel["axes"]) == 10 and panel["axes"][-1]["code"] == "pause"


def test_auto_plan_does_not_parse_its_prompt_as_a_student_request():
    data = near_tie()
    evidence = {**data, "exercise": BY_ID["focus-blue"], "sentence_plan": True,
                "last_focus": "pace", "question": "请结合本次实测曲线，讲讲如何改善。"}
    evidence["facts"] = evidence_facts(evidence, data)
    plan = fallback_advice(evidence)
    assert advice_topic(evidence) == "target" and "上一次" not in plan.summary
    assert "contrast:stress" in plan.evidence_ids
    evidence["practice_options"] = practice_options(evidence, plan)
    assert validate_advice(plan.model_dump_json(), evidence) == plan
    raw = plan.model_dump()
    raw["steps"] = list(reversed(plan.steps))
    with pytest.raises(ValueError):
        validate_advice(json.dumps(raw), evidence)


def test_measured_axis_is_prioritized_after_target_is_matched():
    data = near_tie()
    data["metrics"][0]["state"] = data["findings"][0]["state"] = "matched"
    data["words"][3]["energy_dbfs"] = -12
    data["features"]["utterance_ms"] = 5100
    data["score"] = evaluate(data)
    panel = sentence_report(BY_ID["focus-blue"], data)
    assert panel["primary"] == "pace" and "5100" in panel["observation"]
    assert not any("contrast:" in k for k in panel["advice"]["evidence_ids"])
