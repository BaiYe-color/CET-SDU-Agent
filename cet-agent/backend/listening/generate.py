"""Generate an original listening passage (transcript + MCQs) via the main
chat LLM in structured-JSON mode.

Design:
- Routes through the main chat provider (settings.openai_*), not the judge
  provider — the payload is ~1.5-2k tokens, well beyond judge's Flash budget.
- Non-streaming: caller wants a complete JSON blob to parse, not a delta stream.
- system prompt = SKILL.md Listening Mode (via build_system_prompt); user
  prompt supplies request params (level/section/topic/hint) and echoes the
  hard constraints.
- Robust parser: strip markdown fences → json.loads → regex `{...}` fallback →
  schema check + tag whitelist. On failure, one retry telling the model the
  previous output was malformed.
"""

from __future__ import annotations

import json
import logging
import re
import asyncio
from typing import Any

from openai import APIConnectionError, AsyncOpenAI

from backend.agent.text_client import text_client

from backend.agent.openai_compat import chat_completion_controls
from backend.agent.prompts import build_system_prompt
from backend.config import settings
from backend.rag import retrieve
from backend.listening.tag_pipeline import TAG_VOCAB

log = logging.getLogger("cet-agent.listening.generate")

SECTIONS = {"news", "conversation", "passage", "recording"}
LLM_ATTEMPTS = 4
TRANSIENT_STATUS_CODES = {408, 409, 425, 429, 500, 502, 503, 504}

_LENGTH_HINT = {
    ("cet4", "news"): "90–140 words",
    ("cet4", "conversation"): "250–350 words",
    ("cet4", "passage"): "220–300 words",
    ("cet6", "conversation"): "350–450 words",
    ("cet6", "passage"): "300–400 words",
    ("cet6", "recording"): "300–400 words",
}


def _build_user_prompt(
    level: str,
    section: str,
    topic_tag: str | None,
    scene_hint: str | None,
    question_count: int | None = None,
) -> str:
    length = _LENGTH_HINT.get((level, section), "match the Length Rules")
    parts = [
        f"Generate one CET-{'4' if level == 'cet4' else '6'} listening item.",
        f"section = {section}",
        f"target length: {length}",
    ]
    if topic_tag:
        parts.append(f"required topic tag (must appear first in suggested_tags): {topic_tag}")
    if scene_hint:
        parts.append(f"scene hint: {scene_hint}")
    if question_count is not None:
        parts.append(
            f"Generate exactly {question_count} questions. The questions array must "
            f"contain exactly {question_count} items."
        )
    parts.append("Return ONLY the JSON object. No prose, no code fence.")
    return "\n".join(parts)


_FENCE_RE = re.compile(r"^\s*```(?:json)?\s*|\s*```\s*$", re.MULTILINE)
_OBJ_RE = re.compile(r"\{.*\}", re.DOTALL)


def _extract_json(raw: str) -> dict[str, Any] | None:
    text = _FENCE_RE.sub("", raw).strip()
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        m = _OBJ_RE.search(text)
        if not m:
            return None
        try:
            return json.loads(m.group(0))
        except json.JSONDecodeError:
            return None


def _validate(
    obj: dict[str, Any],
    expected_section: str,
    expected_question_count: int | None = None,
) -> dict[str, Any]:
    """Return a normalized dict ready for DB insert, or raise ValueError."""
    if not isinstance(obj, dict):
        raise ValueError("top-level not an object")
    section = obj.get("section")
    if section not in SECTIONS:
        raise ValueError(f"bad section: {section!r}")
    if section != expected_section:
        raise ValueError(f"expected section {expected_section}, got {section}")
    speakers = obj.get("speakers", "dual" if section == "conversation" else "single")
    if speakers not in ("single", "dual"):
        raise ValueError("speakers must be single or dual")
    if section == "conversation" and speakers != "dual":
        raise ValueError("conversation requires two speakers")
    if section in ("news", "passage") and speakers != "single":
        raise ValueError(f"{section} requires a single speaker")
    transcript = obj.get("transcript")
    if not isinstance(transcript, str) or not transcript.strip():
        raise ValueError("missing transcript")
    questions_raw = obj.get("questions")
    if not isinstance(questions_raw, list) or not questions_raw:
        raise ValueError("questions must be a non-empty list")
    if expected_question_count is not None and len(questions_raw) != expected_question_count:
        raise ValueError(
            f"questions must contain exactly {expected_question_count} items, "
            f"got {len(questions_raw)}"
        )

    questions: list[dict[str, Any]] = []
    for i, q in enumerate(questions_raw, start=1):
        if not isinstance(q, dict):
            raise ValueError(f"question {i}: not an object")
        stem = q.get("stem")
        opts = q.get("options")
        answer = q.get("answer")
        if not isinstance(stem, str) or not stem.strip():
            raise ValueError(f"question {i}: missing stem")
        if not isinstance(opts, dict) or set(opts.keys()) != {"A", "B", "C", "D"}:
            raise ValueError(f"question {i}: options must have keys A/B/C/D")
        for letter in ("A", "B", "C", "D"):
            if not isinstance(opts[letter], str) or not opts[letter].strip():
                raise ValueError(f"question {i}: option {letter} empty")
        if answer not in ("A", "B", "C", "D"):
            raise ValueError(f"question {i}: answer must be A/B/C/D, got {answer!r}")
        questions.append({
            "q_no": i,
            "stem": stem.strip(),
            "options": {k: opts[k].strip() for k in ("A", "B", "C", "D")},
            "answer": answer,
        })

    raw_tags = obj.get("suggested_tags") or []
    tags: list[str] = []
    if isinstance(raw_tags, list):
        seen: set[str] = set()
        for t in raw_tags:
            if isinstance(t, str) and t in TAG_VOCAB and t not in seen:
                seen.add(t)
                tags.append(t)
            if len(tags) >= 3:
                break

    return {
        "section": section,
        "speakers": speakers,
        "transcript": transcript.strip(),
        "questions": questions,
        "tags": tags,
    }


async def _call_llm(
    client: AsyncOpenAI,
    model: str,
    base_url: str,
    system: str,
    user: str,
) -> str:
    resp = await client.chat.completions.create(
        model=model,
        messages=[
            {"role": "system", "content": system},
            {"role": "user", "content": user},
        ],
        **chat_completion_controls(
            model=model,
            base_url=base_url,
            max_tokens=2500,
            temperature=0.7,
            json_mode=True,
        ),
    )
    msg = resp.choices[0].message
    content = getattr(msg, "content", None) or ""
    return content


def supported_sections(level: str) -> tuple[str, ...]:
    return tuple(section for book, section in _LENGTH_HINT if book == level)


async def generate_passage(
    *,
    level: str,
    section: str,
    topic_tag: str | None = None,
    scene_hint: str | None = None,
    question_count: int | None = None,
) -> dict[str, Any]:
    """Produce one validated passage payload with transient-error retries."""
    if level not in ("cet4", "cet6"):
        raise ValueError(f"level must be cet4/cet6, got {level!r}")
    if section not in supported_sections(level):
        raise ValueError(f"unsupported section {section!r} for {level}")
    if topic_tag is not None and topic_tag not in TAG_VOCAB:
        raise ValueError(f"topic_tag {topic_tag!r} not in TAG_VOCAB")
    if question_count is not None and not 1 <= question_count <= 10:
        raise ValueError("question_count must be between 1 and 10")

    system = build_system_prompt(mode="listening")
    references = await retrieve(level, "listening", " ".join(filter(None, (topic_tag, scene_hint))), section)
    base_prompt = _build_user_prompt(level, section, topic_tag, scene_hint, question_count) + references.prompt()
    user = base_prompt

    route = settings.text_model()
    if route.protocol == "disabled":
        raise ValueError("听力出题模型不可用，请检查模型设置。")
    client = text_client(route, AsyncOpenAI)
    model = route.model

    last_raw = ""
    last_err: Exception | None = None
    for attempt in range(1, LLM_ATTEMPTS + 1):
        try:
            raw = await _call_llm(
                client,
                model,
                route.base_url,
                system,
                user,
            )
        except Exception as e:
            status_code = getattr(e, "status_code", None)
            transient = status_code in TRANSIENT_STATUS_CODES or isinstance(e, APIConnectionError)
            log.warning(
                "LLM call failed on attempt %d/%d (status=%s, transient=%s)",
                attempt, LLM_ATTEMPTS, status_code, transient,
            )
            last_err = e
            # Preserve HTTP status for the API error mapper, including billing
            # failures. Retrying 401/402/403 cannot repair the configuration.
            if not transient or attempt == LLM_ATTEMPTS:
                raise
            await asyncio.sleep(min(2 ** (attempt - 1), 8))
            continue
        last_raw = raw
        obj = _extract_json(raw)
        if obj is None:
            log.warning("attempt %d: JSON not extractable; raw head: %r", attempt, raw[:200])
            user = (
                base_prompt
                + "\n\nPrevious attempt failed: response was not valid JSON. "
                  "Output ONLY the JSON object this time."
            )
            continue
        try:
            payload = _validate(
                obj,
                expected_section=section,
                expected_question_count=question_count,
            )
        except ValueError as e:
            log.warning("attempt %d: validation failed: %s", attempt, e)
            last_err = e
            user = (
                base_prompt
                + f"\n\nPrevious attempt failed validation: {e}. "
                  "Fix and output ONLY the JSON object this time."
            )
            continue
        # Prepend the requested tag so the frontend can filter reliably even
        # if the model dropped it from suggested_tags.
        if topic_tag and topic_tag not in payload["tags"]:
            payload["tags"] = [topic_tag] + payload["tags"][:2]
        payload["model_name"] = model
        payload.pop("references", None)
        if references.items:
            payload["references"] = references.evidence()
        return payload

    raise ValueError(
        f"generation failed after {LLM_ATTEMPTS} attempts: {last_err!r}; "
        f"last raw={last_raw[:400]!r}. "
        "If this is a 5xx/503 error, check the configured LLM gateway and model availability."
    )
