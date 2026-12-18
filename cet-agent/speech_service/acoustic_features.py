from __future__ import annotations

import numpy as np
import parselmouth


def sample_track(track, times: np.ndarray, *, harmonicity: bool = False) -> np.ndarray:
    out = np.full(times.size, np.nan)
    if track is None:
        return out
    values = track.values[0]
    indices = np.rint((times - track.x1) / track.dx).astype(int)
    keep = (indices >= 0) & (indices < len(values))
    out[keep] = values[indices[keep]]
    out[(out <= (-200 if harmonicity else -150)) | ~np.isfinite(out)] = np.nan
    return out


def extract(sound, pitch_floor: float, times: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    try:
        intensity = sound.to_intensity(
            minimum_pitch=pitch_floor, time_step=0.01, subtract_mean=True
        )
    except parselmouth.PraatError:
        intensity = None
    try:
        harmonicity = sound.to_harmonicity_cc(
            time_step=0.01, minimum_pitch=pitch_floor,
            silence_threshold=0.1, periods_per_window=1.0,
        )
    except parselmouth.PraatError:
        harmonicity = None
    return sample_track(intensity, times), sample_track(harmonicity, times, harmonicity=True)


def series(values: np.ndarray) -> list[float | None]:
    return [round(float(v), 2) if np.isfinite(v) else None for v in values]


def summarize(times, pitch, intensity, harmonicity, words):
    window = (
        (times >= words[0]["start_s"]) & (times <= words[-1]["end_s"])
        if words else np.ones(len(times), dtype=bool)
    )
    voiced = window & (pitch > 0) & np.isfinite(pitch)
    f0 = pitch[voiced]
    levels = intensity[voiced & np.isfinite(intensity)]
    harmonics = harmonicity[voiced & np.isfinite(harmonicity)]
    gaps = [max(0.0, b["start_s"] - a["end_s"]) for a, b in zip(words, words[1:])]
    span = words[-1]["end_s"] - words[0]["start_s"] if words else None
    return {
        "f0_p10_hz": round(float(np.percentile(f0, 10)), 2) if len(f0) >= 6 else None,
        "f0_p90_hz": round(float(np.percentile(f0, 90)), 2) if len(f0) >= 6 else None,
        "voiced_percent": round(100 * len(f0) / int(window.sum()), 1) if window.any() else None,
        "intensity_range_db": round(float(np.diff(np.percentile(levels, [10, 90]))[0]), 2)
        if len(levels) >= 8 else None,
        "hnr_median_db": round(float(np.median(harmonics)), 2) if len(harmonics) >= 6 else None,
        "utterance_ms": round(span * 1000) if span else None,
        "pause_ms": round(sum(gaps) * 1000) if gaps else None,
        "pause_percent": round(100 * sum(gaps) / span, 1) if gaps and span else None,
        "intensity_frames": len(levels),
        "hnr_frames": len(harmonics),
    }
