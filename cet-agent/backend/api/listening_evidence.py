"""Post-reveal evidence lookup shared by real and generated listening questions."""
import asyncio
import hashlib
import json
import re
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException
from fastapi.concurrency import run_in_threadpool
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.exc import IntegrityError
from backend.db.models import ListeningAttempt, ListeningEvidence
from backend.db.session import get_session
from backend.api.listening_practice import material
from backend.api.pronunciation import owner
from backend.listening.coach import public_attempt
from backend.listening.evidence import sentences, existing_evidence, locate_with_model, utf16_offset

router = APIRouter(prefix="/listening/attempts", tags=["listening-evidence"])

def clip_for(passage, sentence, source):
    if source != "ai" or not passage.audio_path:
        return None
    try:
        clips = json.loads(passage.audio_segments_json or "[]")
    except (ValueError, TypeError):
        return None
    def normalize(value):
        return re.sub(r"\s+", " ", re.sub(r"^[MW][:：]\s*", "", value)).strip()
    if not isinstance(clips, list):
        return None
    matches = [item for item in clips if isinstance(item, dict) and item.get("kind") == "transcript"
               and isinstance(item.get("text"), str) and normalize(item["text"]) == normalize(sentence)]
    # Repeated lines may have different voices/context. Don't pick an arbitrary clip.
    if len(matches) != 1:
        return None
    item = matches[0]
    if type(item.get("index")) is not int or not isinstance(item.get("filename"), str):
        return None
    directory = Path(passage.audio_path).parent / f"{passage.id}_segments"
    audio = (directory / item["filename"]).resolve()
    if audio.parent != directory.resolve() or not audio.is_file():
        return None
    return {"index": item["index"], "url": f"/api/listening/audio/{passage.id}/segment/{item['index']}"}

def review_guidance(user: str) -> str:
    from backend.api.skills import lesson_for, lesson_prompt

    method = lesson_for(user, "听力")
    return lesson_prompt(method, phase="after") if method else ""


@router.post("/{attempt_id}/questions/{q_no}/evidence")
async def locate(attempt_id: str, q_no: int, session: AsyncSession = Depends(get_session),
                 user: str = Depends(owner)):
    attempt = await session.get(ListeningAttempt, attempt_id)
    if attempt is None:
        raise HTTPException(404, "作答记录不存在")
    result = await public_attempt(session, attempt)
    if not result["revealed"]:
        raise HTTPException(409, "请先完成或跳过诊断，再查看关键句")
    graded = next((q for q in result["questions"] if q["q_no"] == q_no), None)
    if not graded or graded["answer"] is None:
        raise HTTPException(422, "该题没有可定位的标准答案")
    passage, questions = await material(session, attempt.source, attempt.passage_id)
    question = next((q for q in questions if q.q_no == q_no), None)
    if question is None or question.answer != graded["answer"]:
        raise HTTPException(409, "题目内容已变化，请重新作答")
    segments = sentences(passage.transcript)
    if not segments:
        raise HTTPException(422, "原文为空，暂时无法定位")
    context = {"q_no": q_no, "stem": question.stem, "options": json.loads(question.options_json),
               "correct_answer": graded["answer"], "user_answer": graded["user_answer"]}
    items = [attempt.source, passage.id, passage.transcript, context]
    guidance = await run_in_threadpool(review_guidance, user)
    if guidance:
        context["review_guidance"] = guidance
        items.append(user)
    fingerprint = json.dumps(items, sort_keys=True, ensure_ascii=False)
    key = hashlib.sha256(fingerprint.encode()).hexdigest()
    cached = await session.get(ListeningEvidence, key)
    if cached:
        evidence = json.loads(cached.data_json)
    else:
        evidence = existing_evidence(passage.transcript, result.get("analysis"), q_no, segments)
        if evidence is None:
            try:
                async with asyncio.timeout(60):
                    evidence = await locate_with_model(passage.transcript, context, segments)
            except Exception as exc:
                raise HTTPException(502, "暂时无法可靠定位关键句，请稍后重试；不会猜测原文位置") from exc
        session.add(ListeningEvidence(id=key, data_json=json.dumps(evidence, ensure_ascii=False)))
        try:
            await session.commit()
        except IntegrityError:
            await session.rollback()
            cached = await session.get(ListeningEvidence, key)
            if cached is None:
                raise
            evidence = json.loads(cached.data_json)
    spans = []
    for segment in segments:
        if segment["id"] not in evidence["sentence_ids"]:
            continue
        clip = clip_for(passage, segment["text"], attempt.source)
        spans.append({
            "sentence_id": segment["id"], "text": segment["text"],
            "start": utf16_offset(passage.transcript, segment["start"]),
            "end": utf16_offset(passage.transcript, segment["end"]),
            "audio": {"kind": "clip", **clip} if clip else {"kind": "speech"},
        })
    return {"q_no": q_no, "reason": evidence["reason"], "origin": evidence["origin"],
            "spans": spans}
