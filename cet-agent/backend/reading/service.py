from __future__ import annotations

import json
import logging

from sqlalchemy.ext.asyncio import AsyncSession

from backend.db.models import ReadingExercise, ReadingQuestion
from backend.reading.generator import generate_reading_exercise
from backend.reading.schemas import (
    CAREFUL_PRACTICE_INSTRUCTION,
    GenerateReadingRequest,
    INSTRUCTIONS,
)


async def create_generated_exercise(
    session: AsyncSession,
    request: GenerateReadingRequest,
    *,
    pool_hidden: bool = False,
) -> ReadingExercise:
    learning_context = None
    if request.use_memory and not pool_hidden:
        from backend.learning_memory import prepare_context
        try:
            learning_context = await prepare_context(session, request.level, request.exercise_type)
        except Exception:
            await session.rollback()
            logging.getLogger(__name__).warning("Learning memory unavailable; continuing ordinary generation")
            learning_context = {"status": "unavailable", "note": "学习记忆暂不可用，本次使用普通生成。", "memories": [], "preferences": {}}
        if request.topic_hint and request.topic_hint.strip():
            # Do not display an interest as applied when an explicit topic wins.
            learning_context = {**learning_context, "preferences": {
                k: v for k, v in learning_context.get("preferences", {}).items() if k != "interests"}}
        if learning_context["status"] == "used" and not (
                learning_context["memories"] or learning_context["preferences"]):
            learning_context.update(status="empty", note="本次以所选主题为准，没有其他可用学习记忆。")
    extra = {"learning_context": learning_context} if learning_context else {}
    generated, model_name = await generate_reading_exercise(
        level=request.level,
        exercise_type=request.exercise_type,
        topic_hint=request.topic_hint,
        **extra,
    )
    content = {
        "passages": [passage.model_dump() for passage in generated.passages],
        "word_bank": generated.word_bank,
    }
    if learning_context is not None:
        content["learning_context"] = learning_context
    if getattr(generated, "_references", None):
        content["references"] = generated._references
    exercise = ReadingExercise(
        source="ai",
        level=request.level,
        exercise_type=request.exercise_type,
        title=generated.title,
        instruction=(
            CAREFUL_PRACTICE_INSTRUCTION
            if request.exercise_type == "careful_reading"
            else INSTRUCTIONS[request.exercise_type]
        ),
        content_json=json.dumps(content, ensure_ascii=False),
        is_original=True,
        model_name=model_name,
        pool_hidden=pool_hidden,
    )
    session.add(exercise)
    await session.flush()
    for question in generated.questions:
        session.add(
            ReadingQuestion(
                exercise_id=exercise.id,
                q_no=question.q_no,
                passage_index=question.passage_index,
                stem=question.stem,
                options_json=(
                    json.dumps(question.options, ensure_ascii=False)
                    if question.options is not None
                    else None
                ),
                answer=question.answer,
                explanation_zh=question.explanation_zh,
                evidence=question.evidence,
                ability_tags_json=json.dumps(question.ability_tags, ensure_ascii=False),
            )
        )
    await session.commit()
    await session.refresh(exercise)
    return exercise
