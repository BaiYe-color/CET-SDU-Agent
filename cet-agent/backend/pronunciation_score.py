"""Versioned reference-prosody grades. No text-model or phoneme-accuracy scores."""

from __future__ import annotations

import hashlib
import math
from statistics import mean, median

from backend.speaking_visuals import bins, finite
from speech_service.catalog import resolve_exercise

VERSION = "reference-prosody-2.0"
LABELS = {
    "target": "重音位置",
    "contour": "音高轮廓",
    "direction": "升降走势",
    "range": "音域跨度",
    "ending": "收尾变化",
    "energy": "相对轻重",
    "dynamics": "强度起伏",
    "timing": "时长分配",
    "pace": "整体语速",
    "pause": "词间停顿",
}
WEIGHTS = {
    key: dict(zip(LABELS, (w / 100 for w in weights), strict=True))
    for key, weights in {
        "word_stress":     (24, 11,  5,  6,  3, 17,  9, 16,  9,  0),
        "sentence_stress": (19, 15,  5,  6,  5, 17,  8, 12,  8,  5),
        "intonation":      (12, 24, 12, 10, 12,  5,  6,  7,  7,  5),
        "rhythm":          (15,  8,  4,  4,  3, 10,  6, 19, 14, 17),
        "whole_word":      ( 0, 30, 10, 12,  8,  0, 20,  0, 20,  0),
        "monosyllable":    ( 0, 25, 10, 10,  5,  0, 15, 20, 15,  0),
    }.items()
}
TARGETS = {"sentence_stress": "焦点突出", "intonation": "语调目标", "rhythm": "意群边界"}


def _duration(unit):
    return max(unit["end_s"] - unit["start_s"], 0.01)


def _window(data):
    words = data["words"]
    if "start_s" in words[0] and "end_s" in words[-1]:
        return bins({**data, "selection": {"start_s": words[0]["start_s"], "end_s": words[-1]["end_s"]}})
    return bins(data)


def _directions(pairs):
    sections = []
    for start in range(0, 60, 12):
        section = [(a, b) for a, b in pairs[start:start + 12] if finite(a) and finite(b)]
        sections.append(
            (median(a for a, _ in section), median(b for _, b in section))
            if len(section) >= 2 else None
        )
    differences = []
    for left, right in zip(sections, sections[1:]):
        if left is not None and right is not None:
            differences.append(abs((right[0] - left[0]) - (right[1] - left[1])))
    return differences


def _gaps(words):
    return [max(0, b["start_s"] - a["end_s"]) for a, b in zip(words, words[1:])]


def evaluate(result: dict) -> dict:
    exercise = resolve_exercise(result.get("exercise_id")) or {}
    kind = exercise.get("kind", "intonation")
    single = kind == "word_stress" and len(exercise.get("syllables", ())) == 1
    reference = result.get("reference", {}).get("result")
    whole_word = kind == "word_stress" and any(
        metric.get("code") == "word_span"
        for data in (result, reference or {}) for metric in data.get("metrics", [])
    )
    profile = "whole_word" if whole_word else "monosyllable" if single else kind
    weights = WEIGHTS[profile]
    identity = str(result.get("comparison_key", "")) + VERSION + "|" + profile
    score = {
        "version": VERSION,
        "label": "韵律训练参考分",
        "total": None,
        "scale_max": 100,
        "status": "unavailable",
        "reason": "听取同题示范后再试一次，或使用同题同参数的个人参照。",
        "reference_label": result.get("reference", {}).get("label", "无参照"),
        "components": [],
        "weights": weights,
        "comparison_key": hashlib.sha256(identity.encode()).hexdigest()[:20],
        "scope": "分数反映本次跟读的韵律和示范的接近程度。",
        "unassessed": ["音素准确率", "漏读与完整度"],
        "method": "按可用分项的权重计算加权平均。模型依据测量结果生成建议。",
    }
    if whole_word:
        score["scope"] = "仅比较整词的音高、强度变化和时长。"
        score["unassessed"].extend(["音节重音", "元音时长"])
    if not reference:
        return score
    if not result.get("words") or not reference.get("words"):
        score["reason"] = "词语定位不足，请完整读一遍并保留首尾。"
        return score
    if result.get("algorithm") != reference.get("algorithm") or result.get(
        "exercise_id"
    ) != reference.get("exercise_id"):
        score["reason"] = "参照题目或提取参数不同，请统一条件。"
        return score
    if len(result["words"]) != len(reference["words"]):
        score["reason"] = "定位的词数与示范有差异，请完整跟读。"
        return score
    for data in (result, reference):
        quality = data.get("quality", {})
        if quality.get("octave_jumps") or quality.get("clipped_fraction", 0) > 0.01:
            score["reason"] = "音高跳变或录音削波影响可靠性，调整录音或音高范围后复测。"
            return score
        if data.get("alignment", {}).get("status") in ("unavailable", "words_only") or any(
            metric.get("state") == "uncertain" for metric in data.get("metrics", [])
        ):
            score["reason"] = "关键发音片段定位不足，请对照示范重新跟读。"
            return score
    values = {}
    labels = {**LABELS, "target": TARGETS.get(kind, LABELS["target"])}
    if kind == "word_stress":
        labels["pace"] = "整词时长"
        if single:
            labels["timing"] = "元音占比"

    def add(key, value, detail, observed=None, expected=None, unit="", error=None):
        if not finite(value) or not weights[key]:
            return
        values[key] = {
            "code": key, "label": labels[key], "value": round(value, 1),
            "weight": weights[key], "detail": detail, "observed": observed,
            "expected": expected, "unit": unit,
            "error": round(error, 2) if finite(error) else None,
        }

    def compare(key, left, right, tolerance, unit, detail):
        if finite(left) and finite(right):
            error = abs(left - right)
            add(key, 100 * math.exp(-error / tolerance),
                detail + f" 相差 {error:.2f} {unit}。得分为 100 × exp(−差值 / {tolerance})。",
                left, right, unit, error)

    targets = {"matched": 100.0, "close": 75.0, "adjust": 35.0}
    metrics = result.get("metrics", [])
    if not single and not whole_word and metrics and all(m.get("state") in targets for m in metrics):
        first = metrics[0]
        add("target", mean(targets[m["state"]] for m in metrics),
            first.get("detail", "") + " 符合目标计 100，接近计 75，需调整计 35。")
    pairs = list(zip(_window(result), _window(reference)))
    errors = [abs(a - b) for a, b in pairs if finite(a) and finite(b)]
    if len(errors) >= 6:
        error = mean(errors)
        add("contour", 100 * math.exp(-error / 3),
            f"按发音起止对齐，在 {len(errors)} 个共同有效时间格内比较相对音高。平均偏差 {error:.2f} 半音。得分为 100 × exp(−偏差 / 3)。",
            unit="半音", error=error)
    steps = _directions(pairs)
    if steps:
        error = mean(steps)
        add("direction", 100 * math.exp(-error / 3),
            f"将发音分成五段，比较相邻段的升降量。{len(steps)} 处有效转折的平均偏差为 {error:.2f} 半音。得分为 100 × exp(−偏差 / 3)。",
            unit="半音", error=error)
    a, b = result.get("features", {}), reference.get("features", {})
    for key, feature, tolerance, unit, note in (
        ("range", "pitch_range_st", 4, "半音", "比较有效音高的第 90 与第 10 百分位之差。"),
        ("ending", "ending_delta_st", 4, "半音", "比较末词有效音高的收尾变化，正值上扬，负值下降。"),
        ("dynamics", "intensity_range_db", 8, "dB", "比较有声帧的强度跨度，抵消录音增益的整体偏移。"),
    ):
        compare(key, a.get(feature), b.get(feature), tolerance, unit, note)
    components = "syllables" if kind == "word_stress" else "words"
    left, right = result.get(components, []), reference.get(components, [])
    span_a, span_b = a.get("utterance_ms"), b.get("utterance_ms")
    if all(finite(t) and t > 0 for t in (span_a, span_b)):
        ratio = abs(math.log(span_a / span_b))
        add("pace", 100 * math.exp(-ratio),
            "取首词起点至末词终点的时长，扣除录音前后的空白。得分为较短时长除以较长时长乘 100。",
            span_a, span_b, "ms", abs(span_a - span_b))
        if single and not whole_word and len(left) == len(right) == 1:
            compare("timing", round(100000 * _duration(left[0]) / span_a, 1),
                    round(100000 * _duration(right[0]) / span_b, 1), 30, "百分点",
                    "比较元音持续时间占整词时长的百分比。")
    if not whole_word and len(left) == len(right) and len(left) >= 2:
        energy_a = [u.get("energy_dbfs") for u in left]
        energy_b = [u.get("energy_dbfs") for u in right]
        if all(finite(v) for v in energy_a + energy_b):
            center_a, center_b = median(energy_a), median(energy_b)
            error = mean(abs((x - center_a) - (y - center_b)) for x, y in zip(energy_a, energy_b))
            add("energy", 100 * math.exp(-error / 6),
                f"扣除各自的整体音量后，逐词或逐元音比较相对能量。平均偏差 {error:.2f} dB。得分为 100 × exp(−偏差 / 6)。",
                unit="dB", error=error)
        durations_a = [_duration(unit) for unit in left]
        durations_b = [_duration(unit) for unit in right]
        ratio = sum(durations_a) / sum(durations_b)
        error = mean(abs(math.log(x / (y * ratio))) for x, y in zip(durations_a, durations_b))
        add("timing", 100 * math.exp(-error),
            f"按词或元音在整段发音中的时长占比比较节奏。平均绝对对数比 {error:.2f}，得分为 100 × exp(−平均绝对对数比)。")
        if components == "words":
            gaps_a, gaps_b = _gaps(left), _gaps(right)
            if max(gaps_a + gaps_b) >= 0.05:
                error = 1000 * mean(abs(x - y) for x, y in zip(gaps_a, gaps_b))
                add("pause", 100 * math.exp(-error / 160),
                    f"逐处比较词间间隔，平均相差 {error:.0f} ms。得分为 100 × exp(−平均差 / 160)。",
                    round(sum(gaps_a) * 1000), round(sum(gaps_b) * 1000), "ms", error)

    coverage = sum(weights[key] for key in values)
    required = ("contour", "pace", "timing") if single else (
        ("target", "contour") if kind == "intonation" else ("target", "energy", "timing")
    )
    if whole_word:
        required = ("contour", "pace", "dynamics")
    score["components"] = [values[key] for key in LABELS if key in values]
    score["missing"] = [labels[key] for key, weight in weights.items() if weight and key not in values]
    signature = identity + "|" + "|".join(sorted(values))
    score["comparison_key"] = hashlib.sha256(signature.encode()).hexdigest()[:20]
    if coverage < 0.5 or len(values) < 3 or any(key not in values for key in required):
        score["reason"] = "有效的参照数据不足，请完整跟读并保留元音。"
        return score
    for item in values.values():
        item["weight"] = round(item["weight"] / coverage, 6)
    score.update(
        total=round(sum(weights[key] * item["value"] for key, item in values.items()) / coverage, 1),
        status="scored",
        reason="",
    )
    return score
