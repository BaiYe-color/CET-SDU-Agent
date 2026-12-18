"""Preparation, timing and phase-safe serialization for full CET mock exams."""

from __future__ import annotations

import json
import logging
import math
import re
from datetime import UTC, datetime, timedelta
from typing import Any

from openai import AsyncOpenAI
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from backend.agent.openai_compat import chat_completion_controls
from backend.agent.text_client import text_client
from backend.config import settings
from backend.rag import retrieve
from backend.db.models import (
    GeneratedListeningPassage,
    ReadingExercise,
    ReadingQuestion,
    TimedExamSession,
)
from backend.db.session import async_session_factory
from backend.generation_guard import provider_status, record_failure
from backend.listening.generate import generate_passage
from backend.listening.service import PassageAudioError, persist_generated_passage
from backend.reading.generator import extract_json
from backend.reading.schemas import GenerateReadingRequest
from backend.reading.service import create_generated_exercise

log = logging.getLogger("cet-agent.timed-exam")

WRITING_SECONDS = 30 * 60
READING_SECONDS = 70 * 60
LISTENING_PREP_SECONDS = 60
ANSWER_SECONDS_PER_QUESTION = 10
CATEGORY_BREAK_SECONDS = 40
READING_TRANSITION_SECONDS = 30
READING_MINUTES = {
    "banked_cloze": 10, "paragraph_matching": 15, "careful_reading": 20, "translation": 25,
}

LISTENING_LAYOUTS: dict[str, list[tuple[str, int]]] = {
    "cet4": [
        ("news", 2), ("news", 2), ("news", 3),
        ("conversation", 4), ("conversation", 4),
        ("passage", 3), ("passage", 3), ("passage", 4),
    ],
    "cet6": [
        ("conversation", 4), ("conversation", 4),
        ("passage", 3), ("passage", 4),
        ("recording", 3), ("recording", 3), ("recording", 4),
    ],
}

SECTION_LABELS = {
    "news": "短篇新闻",
    "conversation": "长对话",
    "passage": "听力篇章",
    "recording": "讲座/讲话",
}


async def _subjective_prompts(level: str) -> dict:
    """Author original prompts without model answers or teaching hints."""
    route = settings.text_model()
    minimum, maximum = (120, 180) if level == "cet4" else (150, 200)
    length = "140–160" if level == "cet4" else "180–200"
    prompt = (
        f"Create two unrelated original {level.upper()} exam tasks. Return one JSON object. "
        '"writing" is a concise English essay assignment addressed to the student. '
        'Do not give time, word count, solutions or sample sentences. '
        f'"translation" is a self-contained {length}-character simplified Chinese paragraph '
        "about Chinese society, history, technology or culture for translation into English. "
        "No heading, translation, extra instructions or answers."
    )
    writing = await retrieve(level, "writing")
    translation = await retrieve(level, "translation")
    for section, sources in (("writing", writing), ("translation", translation)):
        if sources.items:
            prompt += f"\nReference for {section} only." + sources.prompt()
    async with text_client(route, AsyncOpenAI, timeout=90) as client:
        response = await client.chat.completions.create(
            model=route.model,
            messages=[{"role": "user", "content": prompt}],
            **chat_completion_controls(model=route.model, base_url=route.base_url,
                                       max_tokens=1400, temperature=0.8, json_mode=True),
        )
    raw = extract_json(response.choices[0].message.content or "")
    task, paragraph = raw.get("writing"), raw.get("translation")
    if (not isinstance(task, str) or len(task.split()) < 8 or len(task) > 1000
            or re.search(r"[一-鿿]", task) or not isinstance(paragraph, str)
            or not 100 <= len(re.findall(r"[一-鿿]", paragraph)) <= 260):
        raise ValueError("作文或翻译题干未通过检查")
    return {
        "references": writing.evidence() + translation.evidence(),
        "writing": {"prompt": (
            "Directions: For this part, you are allowed 30 minutes to write an essay. "
            f"{task.strip()} You should write at least {minimum} words but no more than {maximum} words."
        )},
        "translation": {
            "instruction": "Directions: Translate the following passage from Chinese into English.",
            "prompt": paragraph.strip(),
        },
    }


def utcnow() -> datetime:
    return datetime.now(UTC)


def aware(value: datetime | None) -> datetime | None:
    if value is None or value.tzinfo is not None:
        return value
    return value.replace(tzinfo=UTC)


def build_listening_schedule(
    passages: list[dict[str, Any]],
    durations: dict[int, float],
) -> tuple[list[dict[str, Any]], int]:
    """Build the non-skippable listening timeline from measured MP3 lengths."""
    if not passages:
        raise ValueError("listening paper is empty")
    offset = LISTENING_PREP_SECONDS
    schedule: list[dict[str, Any]] = []
    for index, passage in enumerate(passages):
        passage_id = int(passage["id"])
        raw_duration = durations.get(passage_id)
        if raw_duration is None or not math.isfinite(raw_duration) or not 1 <= raw_duration <= 1800:
            raise ValueError(f"invalid audio duration for passage {passage_id}")
        audio_seconds = max(1, math.ceil(raw_duration))
        question_count = len(passage["questions"])
        audio_start = offset
        audio_end = audio_start + audio_seconds
        answer_end = audio_end + question_count * ANSWER_SECONDS_PER_QUESTION
        next_section = (
            passages[index + 1]["section"] if index + 1 < len(passages) else None
        )
        category_break = bool(next_section and next_section != passage["section"])
        break_end = answer_end + (CATEGORY_BREAK_SECONDS if category_break else 0)
        schedule.append(
            {
                "passage_id": passage_id,
                "section": passage["section"],
                "section_label": SECTION_LABELS[passage["section"]],
                "audio_start_offset": audio_start,
                "audio_end_offset": audio_end,
                "answer_end_offset": answer_end,
                "category_break_end_offset": break_end,
                "question_count": question_count,
            }
        )
        offset = break_end
    return schedule, offset


async def _exercise_snapshot(
    session: AsyncSession, exercise: ReadingExercise
) -> dict[str, Any]:
    questions = list(
        (
            await session.scalars(
                select(ReadingQuestion)
                .where(ReadingQuestion.exercise_id == exercise.id)
                .order_by(ReadingQuestion.q_no)
            )
        ).all()
    )
    content = json.loads(exercise.content_json)
    content.pop("learning_context", None)
    references = content.pop("references", [])
    return {
        "id": f"reading-{exercise.id}",
        "source_id": exercise.id,
        "type": exercise.exercise_type,
        "title": exercise.title,
        "instruction": exercise.instruction,
        "content": content,
        "references": references,
        "questions": [
            {
                "id": f"r-{exercise.id}-{question.q_no}",
                "q_no": question.q_no,
                "passage_index": question.passage_index,
                "stem": question.stem,
                "options": json.loads(question.options_json) if question.options_json else None,
                "answer": question.answer,
                "explanation_zh": question.explanation_zh,
                "ability_tags": json.loads(question.ability_tags_json or "[]"),
                "evidence": question.evidence,
            }
            for question in questions
        ],
    }


async def _build_reading_paper(
    session: AsyncSession, level: str, *, generated_only: bool = False,
) -> list[dict[str, Any]]:
    criteria = [ReadingExercise.level == level,
                or_(ReadingExercise.pool_hidden.is_(False), ReadingExercise.source == "mock")]
    if generated_only:
        criteria.append(ReadingExercise.source.in_(("ai", "mock")))
    ordering = (func.random(),) if generated_only else (
        ReadingExercise.source.asc(), ReadingExercise.created_at.desc()
    )

    async def generate(exercise_type: str, topic_hint: str | None = None):
        exercise = await create_generated_exercise(
            session,
            GenerateReadingRequest(
                level=level, exercise_type=exercise_type, topic_hint=topic_hint, use_memory=False,
            ),
            pool_hidden=True,
        )
        # Persist each validated success before authoring the next section so a
        # later failure does not discard usable work. Ordinary reading pools
        # never own these rows, and public reading endpoints keep them hidden.
        exercise.source = "mock"
        await session.commit()
        return await _exercise_snapshot(session, exercise)

    def complete_section(snapshot, exercise_type):
        start = 26 if exercise_type == "banked_cloze" else 36
        questions = snapshot["questions"]
        return (
            [q["q_no"] for q in questions] == list(range(start, start + 10))
            and bool(snapshot["content"].get("passages"))
            and all(q["stem"].strip() and q["answer"] in set("ABCDEFGHIJKLMNO") for q in questions)
        )

    selected: list[dict[str, Any]] = []
    for exercise_type in ("banked_cloze", "paragraph_matching"):
        candidates = (
            await session.scalars(
                select(ReadingExercise)
                .where(*criteria, ReadingExercise.exercise_type == exercise_type)
                .order_by(*ordering)
            )
        ).all()
        snapshot = None
        for exercise in candidates:
            candidate = await _exercise_snapshot(session, exercise)
            if complete_section(candidate, exercise_type):
                snapshot = candidate
                break
        if snapshot is None:
            snapshot = await generate(exercise_type)
            if not complete_section(snapshot, exercise_type):
                raise ValueError(f"新生成的{exercise_type}未包含完整10题")
        selected.append(snapshot)

    careful = list(
        (
            await session.scalars(
                select(ReadingExercise)
                .where(*criteria, ReadingExercise.exercise_type == "careful_reading")
                .order_by(*ordering)
            )
        ).all()
    )
    passage_choices: list[tuple[dict[str, Any], list[dict[str, Any]], int, str]] = []

    careful_references = {}

    def add_careful(snapshot):
        passages = snapshot["content"].get("passages") or []
        for passage_index, passage in enumerate(passages, start=1):
            questions = [
                question
                for question in snapshot["questions"]
                if int(question.get("passage_index") or 1) == passage_index
            ]
            if (len(questions) == 5 and len({q["q_no"] for q in questions}) == 5
                    and all(q["stem"].strip() and q["answer"] in set("ABCD")
                            and isinstance(q["options"], dict) and set(q["options"]) == set("ABCD")
                            and all(q["options"].values()) for q in questions)):
                text = " ".join(passage.get("text", "").casefold().split())
                title = " ".join(passage.get("title", "").casefold().split())
                signature = title or text[:160]
                if text and all(
                    signature != choice[3]
                    and text != " ".join(choice[0].get("text", "").casefold().split())
                    for choice in passage_choices
                ):
                    passage_choices.append((passage, questions, snapshot["source_id"], signature))
                    careful_references[snapshot["source_id"]] = snapshot.get("references", [])
            if len(passage_choices) >= 2:
                break

    for exercise in careful:
        add_careful(await _exercise_snapshot(session, exercise))
        if len(passage_choices) >= 2:
            break

    # The normal generator validates five-question standalone passages. A short
    # bounded retry handles rejected content or a duplicate topic.
    topics = ("urban wildlife conservation", "history of scientific discoveries",
              "community arts and volunteering", "ocean exploration")
    for topic in topics:
        if len(passage_choices) >= 2:
            break
        avoid = "; ".join(choice[3] for choice in passage_choices)[:80]
        hint = f"New topic: {topic}. Choose a different subject from: {avoid or 'none'}."
        try:
            snapshot = await generate("careful_reading", hint[:160])
        except ValueError as exc:
            message = str(exc)
            if not message.startswith(("题目生成三次仍未通过结构校验：", "阅读正文长度修复未通过校验：")):
                raise
            # Validation errors can embed the entire model output. Log only
            # measured word counts or a fixed structural-error summary.
            counts = re.search(
                r"cet[46] careful reading requires \d+-\d+ words per passage; passage \d+ has \d+",
                message,
            )
            log.warning(
                "timed exam %s careful reading rejected: topic=%s reason=%s",
                level, topic, counts.group(0) if counts else "reading structure validation failed",
            )
            continue
        add_careful(snapshot)
    if len(passage_choices) < 2:
        raise ValueError("仔细阅读补题后仍缺少两篇不同主题且各含5题的文章")

    careful_passages: list[dict[str, Any]] = []
    careful_questions: list[dict[str, Any]] = []
    next_q = 46
    for new_passage_index, (passage, questions, source_id, _signature) in enumerate(
        passage_choices[:2], start=1
    ):
        passage_copy = dict(passage)
        passage_copy["label"] = f"Passage {'One' if new_passage_index == 1 else 'Two'}"
        passage_copy["source_id"] = source_id
        careful_passages.append(passage_copy)
        for question in questions:
            item = dict(question)
            item["id"] = f"careful-{source_id}-{question['q_no']}"
            item["q_no"] = next_q
            item["passage_index"] = new_passage_index
            careful_questions.append(item)
            next_q += 1
    selected.append(
        {
            "id": "careful-reading-two-topics",
            "type": "careful_reading",
            "title": "Careful Reading",
            "instruction": "Read the two passages and choose the best answer to each question.",
            "content": {"passages": careful_passages},
            "references": [item for items in careful_references.values() for item in items],
            "questions": careful_questions,
        }
    )
    return selected


class ListeningAudioError(RuntimeError):
    def __init__(self, index: int):
        super().__init__(f"第 {index} 段听力音频生成失败，请检查听力语音合成配置与网络。")


async def _build_listening_paper(
    session: AsyncSession, level: str
) -> list[dict[str, Any]]:
    passages: list[dict[str, Any]] = []
    q_no = 1
    section_counts: dict[str, int] = {}
    for item_index, (section, question_count) in enumerate(LISTENING_LAYOUTS[level], start=1):
        section_counts[section] = section_counts.get(section, 0) + 1
        scene_hint = (
            f"Full timed mock item {item_index}. Use a realistic topic clearly different "
            "from the other items in this paper; do not mention the mock exam itself."
        )
        payload = await generate_passage(
            level=level,
            section=section,
            scene_hint=scene_hint,
            question_count=question_count,
        )
        for question in payload["questions"]:
            question["q_no"] = q_no
            q_no += 1
        try:
            passage, questions = await persist_generated_passage(
                session, level=level, scene_hint=scene_hint, payload=payload,
                pool_hidden=True, with_analysis=False,
            )
            if not passage.audio_path:
                raise PassageAudioError("empty audio")
        except PassageAudioError as exc:
            # Speech provider failures must not trigger the text-provider cooldown.
            raise ListeningAudioError(item_index) from exc
        passages.append(
            {
                "id": passage.id,
                "transcript": getattr(passage, "transcript", None),
                "references": payload.get("references", []),
                "section": section,
                "section_label": SECTION_LABELS[section],
                "index_in_section": section_counts[section],
                "audio_url": f"/api/listening/generated/{passage.id}/audio",
                "questions": [
                    {
                        "id": f"l-{passage.id}-{question.q_no}",
                        "q_no": question.q_no,
                        "stem": question.stem,
                        "options": json.loads(question.options_json),
                        "answer": question.answer,
                    }
                    for question in questions
                ],
            }
        )
    if q_no != 26:
        raise ValueError("整套听力必须正好包含25题")
    return passages


async def prepare_exam(exam_id: str, ready_status: str = "ready") -> None:
    """Background task: materialize all sections before the Start button unlocks."""
    async with async_session_factory() as session:
        exam = await session.get(TimedExamSession, exam_id)
        if exam is None:
            return
        try:
            reading = await _build_reading_paper(session, exam.level, generated_only=True)
            subjective = await _subjective_prompts(exam.level)
            listening = await _build_listening_paper(session, exam.level)
            references = {
                (row["source"], row["excerpt"]): row
                for part in (subjective, *reading, *listening)
                for row in part.pop("references", [])
                if isinstance(row, dict) and isinstance(row.get("source"), str)
                and isinstance(row.get("excerpt"), str)
            }
            content = {
                **subjective,
                "references": list(references.values()),
                "listening": {"passages": listening},
                "reading": {"sections": reading},
            }
            exam.content_json = json.dumps(content, ensure_ascii=False)
            exam.status = ready_status
            exam.phase = "ready"
            exam.error_message = None
        except Exception as exc:
            exam.status = "failed"
            message = str(exc).lower()
            if isinstance(exc, ListeningAudioError):
                exam.error_message = str(exc)
            elif provider_status(exc) is not None:
                exam.error_message = record_failure(exc).detail
            elif "api key" in message or "api_key" in message:
                exam.error_message = "未配置可用的主 API 密钥，暂时无法生成题目。"
            elif "tts" in message or "minimax" in message or "audio" in message:
                exam.error_message = "听力语音生成失败，请稍后重试。"
            else:
                exam.error_message = "整套试卷生成失败，请稍后重试。"
            log.warning("timed exam %s preparation failed: %s", exam_id, exam.error_message)
        await session.commit()


def _public_questions(questions: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [
        {key: value for key, value in question.items() if key not in {"answer", "explanation_zh", "evidence", "ability_tags"}}
        for question in questions
    ]


def _public_reading(sections: list[dict[str, Any]], *, preview: bool) -> list[dict[str, Any]]:
    return [
        {
            "id": section["id"],
            "type": section["type"],
            "title": section["title"],
            "instruction": section["instruction"],
            "content": section["content"],
            "questions": _public_questions(section["questions"]),
            "preview_only": preview,
        }
        for section in sections
    ]


def _score(exam: TimedExamSession) -> dict[str, Any]:
    content = json.loads(exam.content_json or "{}")
    responses = json.loads(exam.response_json)
    listening_questions = [
        question
        for passage in content.get("listening", {}).get("passages", [])
        for question in passage["questions"]
    ]
    reading_questions = [
        question
        for section in content.get("reading", {}).get("sections", [])
        for question in section["questions"]
    ]

    def module_score(questions: list[dict[str, Any]], answers: dict[str, str]) -> dict[str, int]:
        correct = sum(
            str(answers.get(str(question["q_no"]), "")).upper()
            == str(question["answer"]).upper()
            for question in questions
        )
        return {"correct": correct, "total": len(questions)}

    return {
        "listening": module_score(listening_questions, responses.get("listening", {})),
        "reading": module_score(reading_questions, responses.get("reading", {})),
        "writing_word_count": len(str(responses.get("writing", "")).split()),
        "translation_word_count": len(str(responses.get("translation", "")).split()),
        "note": "作文与翻译已保存，主观题暂不自动评分。",
    }


def reading_clock(exam: TimedExamSession) -> dict[str, Any]:
    """Time spent per question, plus the start of the current uninterrupted interval."""
    started = aware(exam.reading_started_at)
    assert started is not None
    state = json.loads(exam.result_json or "{}")
    return state.get("reading_clock") or {
        "focus": "26", "since": started.isoformat(), "spent_ms": {},
    }


def change_focus(exam: TimedExamSession, target: str, now: datetime) -> dict[str, Any]:
    clock = reading_clock(exam)
    previous = clock["focus"]
    if target == previous:
        return clock
    since = datetime.fromisoformat(clock["since"])
    elapsed = max(0, round((now - since).total_seconds() * 1000))
    spent = clock["spent_ms"]
    spent[previous] = spent.get(previous, 0) + elapsed
    clock.update(focus=target, since=now.isoformat())
    state = json.loads(exam.result_json or "{}")
    state["reading_clock"] = clock
    exam.result_json = json.dumps(state, ensure_ascii=False)
    return clock


def exam_deadline(exam: TimedExamSession) -> datetime | None:
    started = aware(exam.started_at)
    if not started:
        return None
    writing_end = aware(exam.writing_submitted_at) or started + timedelta(seconds=WRITING_SECONDS)
    reading_start = aware(exam.reading_started_at) or writing_end + timedelta(
        seconds=(exam.listening_core_seconds or 0) + READING_TRANSITION_SECONDS
    )
    return reading_start + timedelta(seconds=READING_SECONDS)


async def advance_exam(
    session: AsyncSession, exam: TimedExamSession, now: datetime | None = None
) -> None:
    """Advance hard deadlines on the server; clients cannot reopen a locked phase."""
    now = now or utcnow()
    started = aware(exam.started_at)
    if exam.status != "running" or started is None:
        return
    writing_end = aware(exam.writing_submitted_at) or started + timedelta(seconds=WRITING_SECONDS)
    if now < writing_end:
        exam.phase = "writing"
        return
    if exam.writing_submitted_at is None:
        exam.writing_submitted_at = writing_end

    deadline = exam_deadline(exam)
    assert deadline is not None
    exam.total_seconds = math.ceil((deadline - started).total_seconds())
    listening_end = writing_end + timedelta(seconds=int(exam.listening_core_seconds or 0))
    if now < listening_end:
        exam.phase = "listening"
        return
    if exam.listening_submitted_at is None:
        exam.listening_submitted_at = listening_end

    if exam.reading_started_at is None:
        auto_reading_start = listening_end + timedelta(seconds=READING_TRANSITION_SECONDS)
        if now < auto_reading_start:
            exam.phase = "transition"
            return
        exam.reading_started_at = auto_reading_start
    if now < deadline:
        exam.phase = "reading"
        return

    exam.phase = "completed"
    exam.status = "completed"
    exam.completed_at = deadline
    # While running, result_json holds the listening schedule, not a score.
    # Replace that temporary metadata when the exam first completes.
    clock = reading_clock(exam)
    spent, last = clock["spent_ms"], clock["focus"]
    elapsed = (deadline - datetime.fromisoformat(clock["since"])).total_seconds()
    spent[last] = spent.get(last, 0) + max(0, round(elapsed * 1000))
    responses = json.loads(exam.response_json)
    responses["_spent_ms"] = spent
    exam.response_json = json.dumps(responses, ensure_ascii=False)
    exam.result_json = json.dumps(_score(exam), ensure_ascii=False)


def serialize_exam(exam: TimedExamSession, now: datetime | None = None) -> dict[str, Any]:
    now = now or utcnow()
    deadline = exam_deadline(exam)
    submitted = aware(exam.writing_submitted_at)
    error_message = exam.error_message
    if error_message and any(
        marker in error_message.lower()
        for marker in ("api key", "authentication", "incorrect api", "401")
    ):
        error_message = "题目生成 API 验证失败，请检查当前模型和密钥配置。"
    base: dict[str, Any] = {
        "id": exam.id,
        "level": exam.level,
        "status": exam.status,
        "phase": exam.phase,
        "server_time": now.isoformat(),
        "error_message": error_message,
        "started_at": aware(exam.started_at).isoformat() if exam.started_at else None,
        "writing_submitted_at": submitted.isoformat() if submitted else None,
        "ends_at": deadline.isoformat() if deadline else None,
        "reading_started_at": aware(exam.reading_started_at).isoformat() if exam.reading_started_at else None,
        "listening_core_seconds": exam.listening_core_seconds,
        "total_seconds": exam.total_seconds,
        "rules": {
            "writing_seconds": WRITING_SECONDS,
            "reading_seconds": READING_SECONDS,
            "listening_prep_seconds": LISTENING_PREP_SECONDS,
            "answer_seconds_per_question": ANSWER_SECONDS_PER_QUESTION,
            "category_break_seconds": CATEGORY_BREAK_SECONDS,
            "transition_seconds": READING_TRANSITION_SECONDS,
            "reading_reminders": [
                {"type": kind, "minutes": minutes} for kind, minutes in READING_MINUTES.items()
            ],
        },
    }
    if not exam.content_json:
        return base
    content = json.loads(exam.content_json)
    base["source"] = "real" if "paper" in content else "ai"
    base["paper"] = content.get("paper")
    if "local_set" in content:
        number = content["local_set"]
        base.update(source="real", local_set=number,
                    paper={"id": f"local-{number}", "title": f"2025 年 12 月 · 旧版第 {number} 套"})
    responses = json.loads(exam.response_json)
    if exam.phase == "writing":
        base["writing"] = {
            "prompt": content["writing"]["prompt"],
            "answer": responses.get("writing", ""),
        }
    elif exam.phase == "listening":
        recording = content["listening"].get("recording")
        base["listening"] = {
            "passages": [
                {
                    **{key: passage[key] for key in (
                        "id", "section", "section_label", "index_in_section"
                    )},
                    "audio_url": f"/api/timed-exams/{exam.id}/audio/{1 if recording else passage['id']}",
                    "questions": _public_questions(passage["questions"]),
                }
                for passage in content["listening"]["passages"]
            ],
            "answers": responses.get("listening", {}),
            "schedule": json.loads((exam.result_json or "{}")).get("listening_schedule", []),
        }
        base["reading_preview"] = _public_reading(
            content["reading"]["sections"], preview=True
        )
        base["translation_preview"] = {
            **content["translation"],
            "preview_only": True,
        }
    elif exam.phase == "transition":
        listening_end = aware(exam.listening_submitted_at)
        if listening_end:
            base["transition_ends_at"] = (
                listening_end + timedelta(seconds=READING_TRANSITION_SECONDS)
            ).isoformat()
    elif exam.phase == "reading":
        base["reading"] = {
            "clock": reading_clock(exam),
            "sections": _public_reading(content["reading"]["sections"], preview=False),
            "answers": responses.get("reading", {}),
            "translation": {
                **content["translation"],
                "answer": responses.get("translation", ""),
            },
        }
    elif exam.phase == "completed":
        result = json.loads(exam.result_json or "{}")
        result.pop("listening_schedule", None)
        base["result"] = result
        if base["source"] == "ai" and content.get("references"):
            base["references"] = content["references"]
    return base
