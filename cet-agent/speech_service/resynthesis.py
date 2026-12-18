# SPDX-License-Identifier: GPL-3.0-or-later
"""Same-speaker pitch/prosody listening experiments; articulation is not replaced."""

import hashlib
import io
import wave
from pathlib import Path

import numpy as np
import parselmouth
from parselmouth.praat import call

from .engine import LOCK, AudioError, decode

RATE = 16000
STEP = 0.01
STRETCH_ERROR = "局部时长差超过安全伸缩范围，请选完整发音或先用仅音高模式。"


def synthesis_skill_version():
    path = (
        Path(__file__).resolve().parents[1]
        / "skill"
        / "english-pronunciation-resynthesis"
        / "SKILL.md"
    )
    try:
        text = path.read_text(encoding="utf-8")
    except OSError as exc:
        raise AudioError("未能读取重合成规范。") from exc
    if "safe duration ratios" not in text:
        raise AudioError("重合成规范不完整。")
    return hashlib.sha256(text.encode()).hexdigest()[:12]


def _selection(side):
    selection = side["selection"]
    start, end = float(selection["start_s"]), float(selection["end_s"])
    duration = float(side.get("duration_s", end))
    if not (0 <= start < end <= duration + 0.001 and duration <= 30.001):
        raise AudioError("重合成选区无效，请重新选取完整发音。")
    return start, end


def _bounds(units, start, end):
    bounds = np.asarray([[u["start_s"], u["end_s"]] for u in units], dtype=float)
    if (
        not units
        or bounds.shape != (len(units), 2)
        or not np.isfinite(bounds).all()
        or bounds[0, 0] < start - 0.02
        or bounds[-1, 1] > end + 0.02
        or np.any(bounds[1:, 0] < bounds[:-1, 1])
    ):
        raise AudioError("词语或音节定位无效，请重新分析完整发音。")
    bounds = np.clip(bounds, start, end)
    if np.any(bounds[:, 1] <= bounds[:, 0]):
        raise AudioError("词语或音节时长无效。")
    return bounds


def _check_ratios(lengths):
    ratios = lengths[:, 1] / lengths[:, 0]
    if not np.all((ratios >= 1 / 3 - 1e-8) & (ratios <= 3 + 1e-8)):
        raise AudioError(STRETCH_ERROR)
    return ratios


def time_map(result, reference):
    start, end = _selection(result)
    target_start, target_end = _selection(reference)
    units = result.get("syllables") or result["words"]
    target_units = reference.get("syllables") or reference["words"]
    if len(units) != len(target_units) or bool(result.get("syllables")) != bool(
        reference.get("syllables")
    ):
        raise AudioError("本人与参照的片段数量不同，不能进行时长重合成。")
    src = _bounds(units, start, end) - start
    dst = _bounds(target_units, target_start, target_end) - target_start
    _check_ratios(np.column_stack((src[:, 1] - src[:, 0], dst[:, 1] - dst[:, 0])))
    last = np.array([end - start, target_end - target_start])
    points = [np.zeros(2)]
    for point in np.column_stack((src.ravel(), dst.ravel())):
        if np.all(point > points[-1] + 0.002) and np.all(point < last - 0.002):
            points.append(point)
    knots = np.vstack([*points, last])
    ratios = _check_ratios(np.diff(knots, axis=0))
    return knots, ratios, units, target_units


def _track(side, key):
    chart = side["chart"]
    times = np.asarray(chart["time_s"], dtype=float)
    values = np.asarray(chart[key], dtype=float)
    if (
        times.ndim != 1
        or len(times) < 6
        or times.shape != values.shape
        or not np.isfinite(times).all()
        or not np.all(np.diff(times) > 0)
        or np.isinf(values).any()
        or (key == "f0_hz" and np.any(values <= 0))
    ):
        raise AudioError("音高曲线数据无效，请重新分析。")
    if key == "semitones" and "f0_hz" in chart:
        hz = np.asarray(chart["f0_hz"], dtype=float)
        if hz.shape != values.shape or np.isinf(hz).any() or np.any(hz <= 0):
            raise AudioError("参照基频数据无效。")
        values = np.where(np.isfinite(hz), values, np.nan)
    st = 12 * np.log2(values) if key == "f0_hz" else values
    if np.count_nonzero(np.isfinite(values)) < 6:
        raise AudioError("有效音高不足，请重录或更换参照。")
    if side["quality"]["octave_jumps"] or np.any(
        (np.diff(times) <= STEP * 1.5) & (np.abs(np.diff(st)) >= 11)
    ):
        raise AudioError("录音或参照存在倍频跳变，请调整音高范围后复测。")
    return times, values


def _quiet_edge(samples, limit):
    size = int(RATE * STEP)
    whole = limit // size * size
    frames = samples[:whole].reshape(-1, size)
    active = np.flatnonzero(np.mean(frames**2, axis=1) > 0.003**2)
    if active.size:
        return int(active[0]) * size
    if limit > whole and np.mean(samples[whole:limit] ** 2) > 0.003**2:
        return whole
    return limit


def _balance_edges(samples, result, reference, words, targets):
    start, end = _selection(result)
    t0, t1 = _selection(reference)
    margins = np.array([words[0, 0] - start, end - words[-1, 1]])
    target = np.array([targets[0, 0] - t0, t1 - targets[-1, 1]])
    delta = np.rint((target - margins) * RATE).astype(int)
    left, right = np.maximum(delta, 0)
    first = _quiet_edge(samples, max(0, -delta[0]))
    last = _quiet_edge(samples[::-1], max(0, -delta[1]))
    current = {"start_s": start + first / RATE, "end_s": end - last / RATE}
    desired = {"start_s": t0 + left / RATE, "end_s": t1 - right / RATE}
    return (
        samples[first : len(samples) - last],
        {**result, "selection": current},
        {**reference, "selection": desired},
        (left, right),
    )


def _runs(times, valid):
    indices = np.flatnonzero(valid)
    gaps = (np.diff(indices) > 1) | (np.diff(times[indices]) > 1.5 * STEP)
    return np.split(indices, np.flatnonzero(gaps) + 1)


def _contour(result, reference, words, targets, mapping):
    start, end = _selection(result)
    t0, _ = _selection(reference)
    times, hz = _track(result, "f0_hz")
    grid, st = _track(reference, "semitones")
    voiced = (times >= start) & (times <= end) & np.isfinite(hz)
    paired = np.full_like(times, np.nan)
    desired = np.full_like(times, np.nan)
    # Only interpolate adjacent voiced reference frames inside matched words.
    for (a, b), (c, d) in zip(words, targets):
        indices = np.flatnonzero(voiced & (times >= a) & (times <= b))
        if not indices.size:
            continue
        if mapping is None:
            query = c + (times[indices] - a) * (d - c) / (b - a)
        else:
            knots = mapping[0]
            query = t0 + np.interp(times[indices] - start, knots[:, 0], knots[:, 1])
        valid = (grid >= c) & (grid <= d) & np.isfinite(st)
        for run in _runs(grid, valid):
            if run.size < 2:
                continue
            keep = (query >= grid[run[0]] - 1e-8) & (query <= grid[run[-1]] + 1e-8)
            chosen = indices[keep]
            paired[chosen] = query[keep]
            desired[chosen] = np.interp(query[keep], grid[run], st[run])
    matched = np.isfinite(desired)
    if np.count_nonzero(matched) < 6:
        raise AudioError("同词内有效有声音高对照点不足，请重录或更换参照。")
    center = float(result["features"]["median_f0_hz"])
    floor, ceiling = result["algorithm"]["pitch_floor"], result["algorithm"]["pitch_ceiling"]
    if not 50 <= floor < ceiling <= 1000 or not floor <= center <= ceiling:
        raise AudioError("音高范围或录音基频无效。")
    current = 12 * np.log2(hz / center)
    offset = np.median(desired[matched]) - np.median(current[matched])
    delta = np.clip(desired - offset - current, -6, 6)
    shift = np.zeros_like(hz)
    for run in _runs(times, matched):
        shift[run] = np.convolve(np.pad(delta[run], 1), [0.25, 0.5, 0.25], mode="valid")
    shift[np.abs(shift) < 0.005] = 0
    pitch = np.clip(hz[voiced] * 2 ** (shift[voiced] / 12), floor, ceiling)
    return times, voiced, paired, pitch, bool(np.any(shift))


def _gain_envelope(result, reference, mapping, times, paired, count):
    knots, _, units, targets = mapping
    t0, t1 = _selection(reference)
    output_times = np.arange(count) / RATE
    if len(units) >= 2 and all("energy_dbfs" in u for u in units + targets):
        a = np.asarray([u["energy_dbfs"] for u in units], dtype=float)
        b = np.asarray([u["energy_dbfs"] for u in targets], dtype=float)
        bounds = _bounds(targets, t0, t1) - t0
        taper = np.minimum(0.025, (bounds[:, 1] - bounds[:, 0]) / 4)
        left, right = bounds.T
        anchors = np.column_stack((left, left + taper, right - taper, right)).ravel()
        shape = np.array([0, 1, 1, 0])
    else:
        valid = np.isfinite(paired)
        source = np.asarray(result["chart"]["energy_dbfs"], dtype=float)
        target = np.asarray(reference["chart"]["energy_dbfs"], dtype=float)
        grid = np.asarray(reference["chart"]["time_s"], dtype=float)
        if source.shape != times.shape or target.shape != grid.shape:
            raise AudioError("强度曲线不完整，请先用仅音高模式。")
        a = source[valid]
        b = np.interp(paired[valid], grid, target)
        anchors = np.interp(times - _selection(result)[0], knots[:, 0], knots[:, 1])
        shape = None
    if not np.isfinite(a).all() or not np.isfinite(b).all():
        raise AudioError("强度数据无效，请先用仅音高模式。")
    gains = np.clip((b - np.median(b)) - (a - np.median(a)), -6, 6)
    if shape is not None:
        levels = (gains[:, None] * shape).ravel()
    else:
        levels = np.zeros_like(times)
        levels[valid] = gains
        levels = np.convolve(levels, [1, 2, 3, 2, 1], mode="same") / 9
        levels[~valid] = 0
    return 10 ** (np.interp(output_times, anchors, levels, left=0, right=0) / 20)


def _psola(samples, algorithm, times, pitch, mapping):
    with LOCK:
        sound = parselmouth.Sound(samples, RATE)
        manipulation = call(
            sound, "To Manipulation", STEP, algorithm["pitch_floor"], algorithm["pitch_ceiling"]
        )
        tier = call(manipulation, "Extract pitch tier")
        call(tier, "Remove points between", sound.xmin, sound.xmax)
        for time_s, hz in zip(times, pitch):
            call(tier, "Add point", float(time_s), float(hz))
        call([tier, manipulation], "Replace pitch tier")
        if mapping is not None:
            duration_tier = call(manipulation, "Extract duration tier")
            call(duration_tier, "Remove points between", sound.xmin, sound.xmax)
            knots, ratios, _, _ = mapping
            for i, ratio in enumerate(ratios):
                left, right = knots[i, 0], knots[i + 1, 0]
                epsilon = min(0.0001, (right - left) / 10)
                call(duration_tier, "Add point", float(left + epsilon), float(ratio))
                call(duration_tier, "Add point", float(right - epsilon), float(ratio))
            call([duration_tier, manipulation], "Replace duration tier")
        altered = call(manipulation, "Get resynthesis (overlap-add)")
        return altered.values[0].copy()


def _wav(samples, expected):
    if (
        not 0.2 * RATE - 1 <= expected <= 30 * RATE + 16
        or abs(len(samples) - expected) > 16
        or not np.all(np.isfinite(samples))
        or np.mean(samples**2) < 1e-10
    ):
        raise AudioError("重合成输出未通过音量、有限值或时长校验。")
    peak = float(np.max(np.abs(samples)))
    limit = int(0.98 * 32768) / 32768
    if peak > limit:
        samples = samples * (limit / peak)
    pcm = np.rint(samples * 32768).astype("<i2")
    output = io.BytesIO()
    with wave.open(output, "wb") as audio:
        audio.setnchannels(1)
        audio.setsampwidth(2)
        audio.setframerate(RATE)
        audio.writeframes(pcm.tobytes())
    return output.getvalue()


def _synthesize(data, result, mode):
    if mode not in ("pitch", "prosody"):
        raise AudioError("不支持的重合成模式。")
    reference = (result.get("reference") or {}).get("result")
    if not reference:
        raise AudioError("请先完成有可用参照的分析。")
    if (
        result.get("exercise_id") != reference.get("exercise_id")
        or result["algorithm"] != reference["algorithm"]
    ):
        raise AudioError("本人与参照的题目或分析参数不同，请重新分析。")
    for side in (result, reference):
        if (
            not side["words"]
            or not side["quality"].get("usable", True)
            or side.get("alignment", {}).get("status") in ("unavailable", "blocked")
        ):
            raise AudioError("词语定位不足，请先完成有效的录音和参照分析。")
    texts = [w["text"] for w in result["words"]]
    if not all(texts) or texts != [w["text"] for w in reference["words"]]:
        raise AudioError("本人与参照的定位文本不同。")
    start, end = _selection(result)
    t0, t1 = _selection(reference)
    if min(end - start, t1 - t0) < 0.2 - 1e-8:
        raise AudioError("重合成选区至少需要 0.2 秒。")
    words = _bounds(result["words"], start, end)
    targets = _bounds(reference["words"], t0, t1)
    samples = decode(data)
    if end > len(samples) / RATE + 0.001 or abs(
        float(result.get("duration_s", len(samples) / RATE)) - len(samples) / RATE
    ) > 0.001:
        raise AudioError("录音时长与分析结果不一致，请重新分析。")
    samples = samples[int(start * RATE) : int(end * RATE)]
    if (
        not np.isfinite(samples).all()
        or np.mean(samples**2) < 0.003**2
        or np.mean(np.abs(samples) >= 0.995) > 0.01
    ):
        raise AudioError("录音接近静音或削波较多，请重新录制。")
    expected = len(samples)
    mapping = None
    padding = (0, 0)
    if mode == "prosody":
        expected = round((t1 - t0) * RATE)
        samples, result, reference, padding = _balance_edges(
            samples, result, reference, words, targets
        )
        start = _selection(result)[0]
        mapping = time_map(result, reference)
    times, voiced, paired, pitch, changed = _contour(result, reference, words, targets, mapping)
    stretch = mapping is not None and not np.allclose(mapping[1], 1, atol=1e-6)
    if changed or stretch:
        altered = _psola(
            samples, result["algorithm"], times[voiced] - start, pitch, mapping if stretch else None
        )
        if not stretch and len(altered) == len(samples):
            mix = np.interp(
                np.arange(len(samples)) / RATE, times - start, np.isfinite(paired), left=0, right=0
            )
            altered = samples + mix * (altered - samples)
    else:
        altered = samples
    if mapping is not None:
        altered = altered * _gain_envelope(result, reference, mapping, times, paired, len(altered))
        altered = np.pad(altered, padding)
    return _wav(altered, expected)


def synthesize(data: bytes, result: dict, mode: str = "pitch") -> bytes:
    synthesis_skill_version()
    try:
        return _synthesize(data, result, mode)
    except AudioError:
        raise
    except parselmouth.PraatError as exc:
        raise AudioError("录音暂不能进行重合成，请调整选区或音高范围后重试。") from exc
    except (KeyError, IndexError, TypeError, ValueError, AttributeError, OverflowError) as exc:
        raise AudioError("重合成所需的分析数据不完整或无效，请重新分析。") from exc
