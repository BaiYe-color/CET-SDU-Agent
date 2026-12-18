"""Same-origin API for private English pronunciation practices and a local acoustic worker."""

from __future__ import annotations

import asyncio
import hashlib
import json
import re
import secrets
import sqlite3
import time
from contextlib import closing, contextmanager
from copy import deepcopy
from pathlib import Path
from uuid import uuid4

import httpx
from fastapi import (
    APIRouter,
    BackgroundTasks,
    Depends,
    File,
    Form,
    HTTPException,
    Request,
    Response,
    UploadFile,
)
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.responses import Response as AudioResponse
from openai import AsyncOpenAI

from backend.agent.text_client import text_client
from pydantic import BaseModel, Field, field_validator

from backend.agent.openai_compat import chat_completion_controls
from backend.config import PROJECT_ROOT, settings
from backend.speaking_visuals import chart_evidence
from backend.speaking_knowledge import COACH_GUIDES
from backend.pronunciation_score import evaluate as evaluate_score, VERSION as SCORE_VERSION
from backend.pronunciation_harness import (
    load_skills,
    evidence_facts,
    repeat_facts,
    advice_topic,
    practice_options,
    validate_advice,
    fallback_advice,
    sentence_report,
    render_advice,
    VERSION as HARNESS_VERSION,
)
from speech_service.catalog import BY_ID, EXERCISES, VERSION, resolve_exercise
from speech_service.word_catalog import catalog as word_catalog, reference_path

router = APIRouter(prefix="/pronunciation", tags=["pronunciation"])
MAX_BYTES = 12 * 1024 * 1024
QUEUE = asyncio.Semaphore(2)
SAMPLES = PROJECT_ROOT / "speech_service" / "samples"


def trace_clock():
    epoch = time.time()
    start = time.perf_counter()

    def timestamp():
        return epoch + (time.perf_counter() - start)

    return timestamp


def root() -> Path:
    folder = settings.data_dir / "pronunciation"
    folder.mkdir(parents=True, exist_ok=True)
    return folder


@contextmanager
def database():
    with closing(sqlite3.connect(root() / "practices.sqlite3", timeout=10)) as conn, conn:
        conn.row_factory = sqlite3.Row
        conn.execute("""CREATE TABLE IF NOT EXISTS practices (
            id TEXT PRIMARY KEY, owner TEXT NOT NULL, exercise TEXT NOT NULL, created REAL NOT NULL,
            status TEXT NOT NULL, result TEXT, error TEXT, media_type TEXT NOT NULL, is_reference INTEGER NOT NULL DEFAULT 0)""")
        conn.execute("CREATE INDEX IF NOT EXISTS owner_practices ON practices(owner, created)")
        conn.execute(
            "CREATE TABLE IF NOT EXISTS preferences (owner TEXT PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 0, since REAL NOT NULL DEFAULT 0)"
        )
        conn.execute(
            "CREATE TABLE IF NOT EXISTS coaching (id TEXT PRIMARY KEY, practice TEXT NOT NULL, owner TEXT NOT NULL, created REAL NOT NULL, question TEXT NOT NULL, answer TEXT NOT NULL, source TEXT NOT NULL, trace TEXT NOT NULL)"
        )
        columns = {row[1] for row in conn.execute("PRAGMA table_info(practices)")}
        if "memory_eligible" not in columns:
            conn.execute(
                "ALTER TABLE practices ADD COLUMN memory_eligible INTEGER NOT NULL DEFAULT 0"
            )
        if "goal" not in {row[1] for row in conn.execute("PRAGMA table_info(preferences)")}:
            conn.execute("ALTER TABLE preferences ADD COLUMN goal TEXT NOT NULL DEFAULT ''")
        conn.execute("""CREATE TABLE IF NOT EXISTS conversations (
            id TEXT PRIMARY KEY, owner TEXT NOT NULL, practice TEXT NOT NULL, exercise TEXT NOT NULL,
            title TEXT NOT NULL, created REAL NOT NULL, updated REAL NOT NULL)""")
        if "conversation" not in {row[1] for row in conn.execute("PRAGMA table_info(coaching)")}:
            conn.execute("ALTER TABLE coaching ADD COLUMN conversation TEXT NOT NULL DEFAULT ''")
            conn.execute("UPDATE coaching SET conversation=practice")
            conn.execute("""INSERT OR IGNORE INTO conversations
                SELECT c.practice,c.owner,c.practice,p.exercise,'历史教学对话',MIN(c.created),MAX(c.created)
                FROM coaching c JOIN practices p ON c.practice=p.id AND c.owner=p.owner
                GROUP BY c.practice,c.owner""")
        conn.execute(
            "CREATE INDEX IF NOT EXISTS conversation_messages ON coaching(conversation,owner,created)"
        )
        if "report" not in {row[1] for row in conn.execute("PRAGMA table_info(coaching)")}:
            conn.execute("ALTER TABLE coaching ADD COLUMN report TEXT NOT NULL DEFAULT '{}'")
        yield conn


def initialize():
    with database() as db:
        db.execute(
            "UPDATE practices SET status='failed', error='服务已重启，请重新提交录音。' WHERE status IN ('queued','processing')"
        )
        old = db.execute(
            "SELECT id FROM practices WHERE created < ?", (time.time() - 30 * 86400,)
        ).fetchall()
        for row in old:
            (root() / (row["id"] + ".audio")).unlink(missing_ok=True)
            db.execute("DELETE FROM coaching WHERE practice=?", (row["id"],))
            db.execute("DELETE FROM conversations WHERE practice=?", (row["id"],))
        db.execute("DELETE FROM practices WHERE created < ?", (time.time() - 30 * 86400,))


def owner(request: Request, response: Response) -> str:
    if request.method not in ("GET", "HEAD"):
        origin = request.headers.get("origin")
        if origin and origin.rstrip("/") != str(request.base_url).rstrip("/"):
            raise HTTPException(403, "请从本站页面提交练习。")
    token = request.cookies.get("cet-pronunciation-session", "")
    if not re.fullmatch(r"[0-9a-f]{64}", token):
        token = secrets.token_hex(32)
        response.set_cookie(
            "cet-pronunciation-session",
            token,
            max_age=30 * 86400,
            httponly=True,
            secure=request.url.scheme == "https",
            samesite="strict",
        )
    return hashlib.sha256(token.encode()).hexdigest()


def practice(practice_id: str, user: str) -> dict:
    with database() as db:
        row = db.execute(
            "SELECT * FROM practices WHERE id=? AND owner=?", (practice_id, user)
        ).fetchone()
    if not row:
        raise HTTPException(404, "练习不存在或不属于当前会话。")
    return dict(row)


def unpack(row: dict) -> dict:
    result = json.loads(row["result"]) if row.get("result") else None
    observations = None
    if result and "chart" in result:
        result["visuals"] = chart_evidence(result)
        result["score"] = evaluate_score(result)
        observations = {
            "comparison_key": result.get("comparison_key"),
            "contour_mae_st": result["visuals"]["contour_mae_st"],
            "coverage_percent": result["visuals"]["coverage_percent"],
            "score_total": result["score"]["total"],
            "score_key": result["score"]["comparison_key"],
            "pitch_range_st": result.get("features", {}).get("pitch_range_st"),
            "duration_s": result.get("selection", {}).get("end_s", 0)
            - result.get("selection", {}).get("start_s", 0),
        }
    return {
        "id": row["id"],
        "exercise_id": row["exercise"],
        "created_at": row["created"],
        "status": row["status"],
        "result": result if result and "chart" in result else None,
        "trace": result.get("trace", []) if result else [],
        "error": row.get("error"),
        "audio_url": f"/api/pronunciation/practices/{row['id']}/audio",
        "is_reference": bool(row["is_reference"]),
        "observations": observations,
    }


async def uploaded(file: UploadFile) -> bytes:
    data = await file.read(MAX_BYTES + 1)
    if not data or len(data) > MAX_BYTES:
        raise HTTPException(413, "录音不能为空，且最多 12 MB。")
    return data


async def measure(data: bytes, exercise_id: str, options: dict, on_trace=None) -> dict:
    try:
        async with httpx.AsyncClient(timeout=120, trust_env=False) as client:
            async with client.stream(
                "POST",
                settings.pronunciation_service_url.rstrip("/") + "/analyze-stream",
                data={
                    "exercise_id": exercise_id,
                    **{k: str(v) for k, v in options.items() if v is not None},
                },
                files={"file": ("recording.audio", data, "application/octet-stream")},
            ) as upstream:
                upstream.raise_for_status()
                event, result = "", None
                async for line in upstream.aiter_lines():
                    if line.startswith("event: "):
                        event = line[7:]
                    elif line.startswith("data: "):
                        payload = json.loads(line[6:])
                        if event == "trace" and on_trace:
                            on_trace(payload["trace"])
                        elif event == "result":
                            result = payload
                        elif event == "error":
                            raise HTTPException(422, payload["message"])
                if result is None:
                    raise HTTPException(503, "声学服务未返回完整结果，请重试。")
                return result
    except httpx.HTTPError as exc:
        raise HTTPException(503, "声学服务暂不可用，请启动英语发音分析服务后重试。") from exc


@router.get("/catalog")
def catalog(user: str = Depends(owner)):
    return {
        "version": VERSION,
        "exercises": [
            dict(item, reference_available=(SAMPLES / f"{item['id']}.wav").exists())
            for item in EXERCISES
        ],
        "max_seconds": 30,
        "max_bytes": MAX_BYTES,
        "retention_days": 30,
        "exercise_count": len(EXERCISES),
    }


@router.get("/agent/config")
def agent_config(user: str = Depends(owner)):
    protocol = (PROJECT_ROOT / "speech_service" / "protocol.md").read_text(encoding="utf-8")
    _, advice_version, skills = load_skills(PROJECT_ROOT)
    return {
        "version": VERSION,
        "protocol_version": hashlib.sha256(protocol.encode()).hexdigest()[:12],
        "harness_version": HARNESS_VERSION,
        "advice_version": advice_version,
        "skills": skills,
        "score_version": SCORE_VERSION,
        "source_reference": "tone-correction-project 22c5b54 (2026-10-27)",
        "account_mode": "browser-session; CET account integration deferred",
        "stages": [
            "audio.decode",
            "audio.quality",
            "praat.extract",
            "text.align",
            "prosody.features",
            "prosody.assess",
            "chart.validate",
            "reference.compare",
            "memory.update",
        ],
    }


@router.get("/status")
async def status(user: str = Depends(owner)):
    try:
        async with httpx.AsyncClient(timeout=3, trust_env=False) as client:
            response = await client.get(settings.pronunciation_service_url.rstrip("/") + "/health")
            response.raise_for_status()
        return {"available": True, "version": response.json().get("version")}
    except (httpx.HTTPError, ValueError):
        return {"available": False, "message": "声学分析服务尚未启动；仍可听示范、录音和回听。"}


def sample_path(exercise_id: str) -> Path | None:
    if exercise_id in BY_ID:
        path = SAMPLES / f"{exercise_id}.wav"
    else:
        prompt = resolve_exercise(exercise_id)
        if not prompt or not prompt["reference_available"]:
            return None
        path = reference_path(word_catalog()[prompt["text"]])
    return path if path.is_file() else None


@router.get("/prompts/{exercise_id}")
def pronunciation_prompt(exercise_id: str, user: str = Depends(owner)):
    exercise = resolve_exercise(exercise_id)
    if not exercise:
        raise HTTPException(404, "朗读内容不存在。")
    return {**exercise, "reference_available": sample_path(exercise_id) is not None}


@router.get("/samples/{exercise_id}")
def sample_audio(exercise_id: str):
    path = sample_path(exercise_id)
    if not path:
        raise HTTPException(404, "此题暂无内置示范，可使用浏览器朗读或上传参照音。")
    return FileResponse(path, media_type="audio/flac" if path.suffix == ".flac" else "audio/wav")


async def run_analysis(practice_id: str, user: str, options: dict, reference_id: str):
    async with QUEUE:
        try:
            row = practice(practice_id, user)
            with database() as db:
                db.execute("UPDATE practices SET status='processing' WHERE id=?", (practice_id,))

            def progress(trace):
                with database() as db:
                    db.execute(
                        "UPDATE practices SET result=? WHERE id=?",
                        (json.dumps({"trace": trace}), practice_id),
                    )

            result = await measure(
                (root() / f"{practice_id}.audio").read_bytes(), row["exercise"], options, progress
            )
            timestamp = trace_clock()
            result["trace"].append(
                {
                    "id": "reference.compare",
                    "status": "running",
                    "started_at": timestamp(),
                    "skill_version": result["trace"][0].get("skill_version", VERSION),
                }
            )
            progress(result["trace"])
            reference = None
            reference_key = "none"
            sample = sample_path(row["exercise"]) if reference_id == "builtin" else None
            if sample:
                audio_bytes = sample.read_bytes()
                reference = await measure(
                    audio_bytes,
                    row["exercise"],
                    {
                        "pitch_floor": options["pitch_floor"],
                        "pitch_ceiling": options["pitch_ceiling"],
                    },
                )
                reference_key = hashlib.sha256(audio_bytes).hexdigest()[:16]
                result["reference"] = {
                    "label": "合成练习示范（非教师金标）",
                    "result": reference,
                    "audio_url": f"/api/pronunciation/samples/{row['exercise']}",
                }
            elif reference_id not in ("builtin", "none"):
                reference_row = practice(reference_id, user)
                if (
                    reference_row["exercise"] != row["exercise"]
                    or reference_row["status"] != "completed"
                    or not reference_row["is_reference"]
                ):
                    raise HTTPException(422, "参照音与当前题目不匹配。")
                reference = json.loads(reference_row["result"])
                reference.pop("reference", None)
                if reference["algorithm"] != result["algorithm"]:
                    raise HTTPException(422, "参照音的音高参数不同，请使用相同参数重新上传。")
                if reference.get("alignment", {}).get("status") == "unavailable":
                    raise HTTPException(422, "参照音的词语定位不足，请选择完整跟读的参照录音。")
                reference_key = reference_id
                result["reference"] = {
                    "label": "本人上传的参照音",
                    "result": reference,
                    "audio_url": f"/api/pronunciation/practices/{reference_id}/audio",
                }
            key = [row["exercise"], result["version"], result["algorithm"], reference_key]
            result["comparison_key"] = hashlib.sha256(
                json.dumps(key, sort_keys=True).encode()
            ).hexdigest()[:20]
            result["summary"] = (
                "词语定位未完成，已保留真实声学观测；请完整跟读当前题目后复测。"
                if result.get("alignment", {}).get("status") == "unavailable"
                else resolve_exercise(row["exercise"])["tip"]
            )
            result["trace"][-1].update(
                status="completed",
                finished_at=timestamp(),
                message=(
                    f"本次对照{result['reference']['label']}。"
                    if reference is not None
                    else "本次没有可用的对照录音，仅保留本人录音的实测结果。"
                ),
            )
            result["trace"].append(
                {
                    "id": "memory.update",
                    "status": "running",
                    "started_at": timestamp(),
                    "skill_version": result["trace"][0].get("skill_version", VERSION),
                }
            )
            progress(result["trace"])
            with database() as db:
                prefs = db.execute(
                    "SELECT enabled FROM preferences WHERE owner=?", (user,)
                ).fetchone()
                eligible = bool(settings.memory_enabled and prefs and prefs["enabled"])
                db.execute(
                    "UPDATE practices SET status='completed', memory_eligible=? WHERE id=?",
                    (int(eligible), practice_id),
                )
                result["trace"][-1].update(
                    status="completed",
                    finished_at=timestamp(),
                    message=(
                        "已保存本次测量结果，允许用于后续学习记忆。"
                        if eligible
                        else "已保存本次测量结果，未加入学习记忆。"
                    ),
                )
                db.execute(
                    "UPDATE practices SET result=? WHERE id=?",
                    (json.dumps(result, ensure_ascii=False, allow_nan=False), practice_id),
                )
        except HTTPException as exc:
            fail_practice(practice_id, str(exc.detail))
        except Exception:
            fail_practice(practice_id, "分析未完成，请重试；原录音已保留。")


def fail_practice(practice_id: str, message: str):
    with database() as db:
        row = db.execute("SELECT result FROM practices WHERE id=?", (practice_id,)).fetchone()
        payload = json.loads(row["result"]) if row and row["result"] else {"trace": []}
        for step in payload["trace"]:
            if step["status"] == "running":
                step.update(status="failed", finished_at=time.time())
            if step["status"] == "failed":
                step["message"] = message
        db.execute(
            "UPDATE practices SET status='failed', error=?, result=? WHERE id=?",
            (message, json.dumps(payload), practice_id),
        )


@router.post("/analyses", status_code=202)
async def submit(
    background: BackgroundTasks,
    exercise_id: str = Form(...),
    file: UploadFile = File(...),
    read_confirmed: bool = Form(False),
    start_s: float | None = Form(None),
    end_s: float | None = Form(None),
    pitch_floor: float = Form(60),
    pitch_ceiling: float = Form(600),
    reference_id: str = Form("builtin"),
    user: str = Depends(owner),
):
    if not resolve_exercise(exercise_id):
        raise HTTPException(404, "练习不存在。")
    if not read_confirmed:
        raise HTTPException(422, "请先回听并确认录音读的是当前题目。")
    if (start_s is None) != (end_s is None) or not 50 <= pitch_floor < pitch_ceiling <= 1000:
        raise HTTPException(422, "请检查选区和音高范围。")
    data = await uploaded(file)
    practice_id = str(uuid4())
    with database() as db:
        queued = db.execute(
            "SELECT COUNT(*) FROM practices WHERE owner=? AND status IN ('queued','processing')",
            (user,),
        ).fetchone()[0]
        if queued >= 2:
            raise HTTPException(429, "已有两次练习等待分析，请完成后再提交。")
        total = db.execute(
            "SELECT COUNT(*) FROM practices WHERE owner=? AND created>?",
            (user, time.time() - 86400),
        ).fetchone()[0]
        if total >= 100:
            raise HTTPException(429, "今天的录音数量已达到 100 次，请明天继续。")
        media = file.content_type or "application/octet-stream"
        db.execute(
            "INSERT INTO practices(id,owner,exercise,created,status,media_type) VALUES(?,?,?,?,?,?)",
            (
                practice_id,
                user,
                exercise_id,
                time.time(),
                "queued",
                media if media.startswith("audio/") else "application/octet-stream",
            ),
        )
        (root() / f"{practice_id}.audio").write_bytes(data)
    background.add_task(
        run_analysis,
        practice_id,
        user,
        {
            "start_s": start_s,
            "end_s": end_s,
            "pitch_floor": pitch_floor,
            "pitch_ceiling": pitch_ceiling,
        },
        reference_id,
    )
    return {"id": practice_id, "status": "queued"}


@router.get("/practices")
def history(user: str = Depends(owner), exercise_id: str | None = None):
    with database() as db:
        if exercise_id:
            rows = db.execute(
                "SELECT * FROM practices WHERE owner=? AND exercise=? AND status='completed' "
                "AND is_reference=0 ORDER BY created DESC",
                (user, exercise_id),
            ).fetchall()
        else:
            rows = db.execute(
                "SELECT * FROM practices WHERE owner=? ORDER BY created DESC LIMIT 100", (user,)
            ).fetchall()
    return [{k: v for k, v in unpack(dict(row)).items() if k != "result"} for row in rows]


@router.get("/practices/{practice_id}")
def detail(practice_id: str, user: str = Depends(owner)):
    detail = unpack(practice(practice_id, user))
    if detail["status"] in ("completed", "failed"):
        exercise = resolve_exercise(detail["exercise_id"])
        if exercise and exercise["kind"] != "word_stress":
            detail["lesson"] = sentence_report(exercise, detail["result"], detail["error"])
    return detail


@router.get("/practices/{practice_id}/audio")
def audio(practice_id: str, user: str = Depends(owner)):
    row = practice(practice_id, user)
    path = root() / f"{row['id']}.audio"
    if not path.exists():
        raise HTTPException(410, "录音已清理。")
    return FileResponse(
        path,
        media_type=row["media_type"],
        headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"},
    )


@router.delete("/practices/{practice_id}", status_code=204)
def delete(practice_id: str, user: str = Depends(owner)):
    row = practice(practice_id, user)
    if row["status"] in ("queued", "processing"):
        raise HTTPException(409, "请等待分析结束后再删除。")
    with database() as db:
        db.execute("DELETE FROM practices WHERE id=? AND owner=?", (practice_id, user))
        db.execute("DELETE FROM coaching WHERE practice=? AND owner=?", (practice_id, user))
        db.execute("DELETE FROM conversations WHERE practice=? AND owner=?", (practice_id, user))
        (root() / f"{practice_id}.audio").unlink(missing_ok=True)


@router.post("/practices/{practice_id}/reference")
def use_as_reference(practice_id: str, user: str = Depends(owner)):
    row = practice(practice_id, user)
    if row["status"] != "completed":
        raise HTTPException(422, "分析成功的录音才可用作参照。")
    if json.loads(row["result"]).get("alignment", {}).get("status") == "unavailable":
        raise HTTPException(422, "词语未能完整定位，请重新跟读分析后再设为参照。")
    with database() as db:
        db.execute(
            "UPDATE practices SET is_reference=1 WHERE id=? AND owner=?", (practice_id, user)
        )
    return {"id": practice_id, "label": "本人选择的参照音（非教师认证）"}


@router.get("/memory")
def memory(user: str = Depends(owner)):
    with database() as db:
        # Explicit default also applies to databases created by older versions.
        db.execute("INSERT OR IGNORE INTO preferences(owner,enabled) VALUES(?,0)", (user,))
        prefs = db.execute("SELECT * FROM preferences WHERE owner=?", (user,)).fetchone()
        rows = (
            db.execute(
                "SELECT * FROM practices WHERE owner=? AND status='completed' AND is_reference=0 AND memory_eligible=1 AND created>? ORDER BY created DESC LIMIT 20",
                (user, prefs["since"]),
            ).fetchall()
            if settings.memory_enabled and prefs["enabled"]
            else []
        )
    counts = {}
    facts = []
    for row in rows:
        result = unpack(dict(row))["result"]
        for finding in result["findings"]:
            if finding["state"] == "adjust":
                code = finding["issue_code"]
                counts[code] = counts.get(code, 0) + 1
        facts.append(
            {
                "practice_id": row["id"],
                "exercise_id": row["exercise"],
                "version": result["version"],
                "summary": result["summary"],
                "created_at": row["created"],
                "metrics": result["metrics"],
                "features": result.get("features", {}),
                "comparison_key": result["comparison_key"],
            }
        )
    return {
        "enabled": bool(settings.memory_enabled and prefs["enabled"]),
        "available": settings.memory_enabled,
        "goal": prefs["goal"] if settings.memory_enabled else "",
        "patterns": counts,
        "facts": facts,
    }


class MemoryUpdate(BaseModel):
    enabled: bool | None = None
    goal: str | None = Field(default=None, max_length=500)
    clear: bool = False


@router.put("/memory")
def update_memory(update: MemoryUpdate, user: str = Depends(owner)):
    if not settings.memory_enabled and (update.enabled or (update.goal and update.goal.strip())):
        raise HTTPException(409, "学习记忆已由服务端关闭；仍可清空已有摘要和学习目标。")
    with database() as db:
        db.execute("INSERT OR IGNORE INTO preferences(owner,enabled) VALUES(?,0)", (user,))
        if update.enabled is not None:
            db.execute(
                "UPDATE preferences SET enabled=? WHERE owner=?", (int(update.enabled), user)
            )
        if update.clear:
            db.execute("UPDATE preferences SET since=?,goal='' WHERE owner=?", (time.time(), user))
            db.execute("UPDATE practices SET memory_eligible=0 WHERE owner=?", (user,))
        if update.goal is not None:
            db.execute("UPDATE preferences SET goal=? WHERE owner=?", (update.goal.strip(), user))
    return memory(user)


@router.get("/models")
def coach_models():
    active = settings.text_model("pronunciation").model
    options = {"deepseek-flash": "DeepSeek Flash", "deepseek-v4-pro": "DeepSeek V4 Pro"} if active.startswith("deepseek-") else {}
    options.setdefault(active, active)
    return {"default": active, "models": [{"id": key, "name": title} for key, title in options.items()]}


class TutorInput(BaseModel):
    question: str = Field(default="这次应该如何改进？", min_length=1, max_length=1000)
    model: str = Field(default="deepseek-flash", max_length=200)
    exercise_id: str = "present-noun"
    practice_id: str | None = None
    conversation_id: str | None = None

    @field_validator("model")
    @classmethod
    def supported_model(cls, value: str) -> str:
        if value not in ("deepseek-flash", "deepseek-v4-pro", settings.text_model("pronunciation").model):
            raise ValueError("请使用当前发音讲解模型。")
        return value


def owned_conversation(conversation_id: str, user: str) -> dict:
    with database() as db:
        row = db.execute(
            "SELECT * FROM conversations WHERE id=? AND owner=?", (conversation_id, user)
        ).fetchone()
    if not row:
        raise HTTPException(404, "对话不存在或不属于当前会话。")
    return dict(row)


@router.get("/conversations")
def conversations(
    exercise_id: str | None = None, practice_id: str | None = None, user: str = Depends(owner)
):
    conditions, parameters = ["owner=?"], [user]
    for column, value in (("exercise", exercise_id), ("practice", practice_id)):
        if value is not None:
            conditions.append(column + "=?")
            parameters.append(value)
    with database() as db:
        rows = db.execute(
            "SELECT id,practice,exercise,title,created,updated FROM conversations WHERE "
            + " AND ".join(conditions)
            + " ORDER BY updated DESC LIMIT 100",
            parameters,
        ).fetchall()
    return [dict(row) for row in rows]


@router.get("/conversations/{conversation_id}")
def conversation_detail(conversation_id: str, user: str = Depends(owner)):
    data = owned_conversation(conversation_id, user)
    data.pop("owner", None)
    with database() as db:
        rows = db.execute(
            "SELECT id,question,answer,source,trace,created,report FROM coaching WHERE conversation=? AND owner=? ORDER BY created DESC LIMIT 50",
            (conversation_id, user),
        ).fetchall()
    data["messages"] = [{**dict(row), "trace": json.loads(row["trace"])} for row in reversed(rows)]
    return data


@router.delete("/conversations/{conversation_id}", status_code=204)
def delete_conversation(conversation_id: str, user: str = Depends(owner)):
    owned_conversation(conversation_id, user)
    with database() as db:
        db.execute("DELETE FROM coaching WHERE conversation=? AND owner=?", (conversation_id, user))
        db.execute("DELETE FROM conversations WHERE id=? AND owner=?", (conversation_id, user))


def coach_context(practice_id: str | None, body: TutorInput, user: str):
    row = None
    exercise_id = body.exercise_id
    if practice_id:
        row = practice(practice_id, user)
        if row["status"] not in ("completed", "failed"):
            raise HTTPException(422, "请先完成录音分析。")
        exercise_id = row["exercise"]
    if not resolve_exercise(exercise_id):
        raise HTTPException(404, "练习不存在。")
    if body.conversation_id:
        chat = owned_conversation(body.conversation_id, user)
        if chat["practice"] != (practice_id or "") or chat["exercise"] != exercise_id:
            raise HTTPException(422, "这段对话属于另一道题目或录音，请新建对话。")
    return exercise_id, row


def _coach_memory(user, row, result):
    memory_view = {
        "enabled": False, "available": settings.memory_enabled,
        "goal": "", "patterns": {}, "facts": [],
    }
    if not settings.memory_enabled:
        return memory_view, []
    with database() as db:
        prefs = db.execute("SELECT * FROM preferences WHERE owner=?", (user,)).fetchone()
        if not prefs or not prefs["enabled"]:
            return memory_view, []
        memory_view.update(enabled=True, goal=prefs["goal"])
        if (not row or row["is_reference"] or not row.get("memory_eligible")
                or row["created"] <= prefs["since"] or not result or not result.get("comparison_key")):
            return memory_view, []
        earlier = db.execute(
            "SELECT * FROM practices WHERE owner=? AND exercise=? AND id<>? "
            "AND status='completed' AND is_reference=0 AND memory_eligible=1 "
            "AND created>? AND created<? AND json_valid(result) "
            "AND json_extract(result, '$.comparison_key')=? ORDER BY created DESC LIMIT 20",
            (user, row["exercise"], row["id"], prefs["since"], row["created"], result["comparison_key"]),
        )
        changes = []
        for prior in earlier:
            previous = unpack(dict(prior))["result"]
            if not previous:
                continue
            comparable = repeat_facts(result, previous)
            if not comparable:
                continue
            if not changes:
                changes = comparable
            for finding in previous.get("findings", []):
                if finding.get("state") == "adjust":
                    code = finding["issue_code"]
                    counts = memory_view["patterns"]
                    counts[code] = counts.get(code, 0) + 1
            memory_view["facts"].append({
                "exercise_id": prior["exercise"], "version": previous["version"],
                "metrics": previous.get("metrics", []),
            })
    return memory_view, changes


def _teaching_preference(user):
    try:
        from backend.api.skills import lesson_for, lesson_prompt

        method = lesson_for(user, "口语")
        if method:
            return lesson_prompt(method, phase="after")[:3200]
    except Exception:
        pass
    return ""


def _previous_focus(past_rows):
    for row in past_rows:
        try:
            saved = json.loads(row["report"])
            if saved.get("topic"):
                return saved["topic"]
            for key in saved.get("advice", {}).get("evidence_ids", []):
                if key.startswith("axis:"):
                    return key[5:]
                if key.startswith("finding:"):
                    return "target"
        except (ValueError, TypeError, AttributeError):
            continue
    return None


@router.post("/practices/{practice_id}/coach")
async def coach(practice_id: str, body: TutorInput, user: str = Depends(owner)):
    result = None
    async for event, payload in coaching_events(practice_id, body, user):
        if event == "result":
            result = payload
    return result


async def coaching_events(practice_id: str | None, body: TutorInput, user: str, *, timestamp=None):
    trace = []
    timestamp = timestamp or trace_clock()

    def begin(name, **extra):
        trace.append({"id": name, "status": "running", "started_at": timestamp(), **extra})

    def finish():
        trace[-1].update(status="completed", finished_at=timestamp())

    def snapshot():
        return "trace", {"trace": deepcopy(trace)}

    begin("coach.context", substeps=[])
    context = trace[-1]
    permission = {
        "id": "coach.permission",
        "status": "running",
        "started_at": context["started_at"],
    }
    context["substeps"].append(permission)
    yield snapshot()
    exercise_id, practice_row = coach_context(practice_id, body, user)
    conversation_id = body.conversation_id or str(uuid4())
    with database() as db:
        if (
            db.execute(
                "SELECT COUNT(*) FROM coaching WHERE owner=? AND created>?",
                (user, time.time() - 3600),
            ).fetchone()[0]
            >= 120
        ):
            raise HTTPException(429, "这一小时的教学问答次数已达到上限，请稍后继续。")
    permission.update(status="completed", finished_at=timestamp())
    calculation = {"id": "coach.evidence", "status": "running", "started_at": timestamp()}
    context["substeps"].append(calculation)
    yield snapshot()
    result = unpack(practice_row)["result"] if practice_row else None
    past_rows = []
    if settings.memory_enabled:
        with database() as db:
            past_rows = db.execute(
                "SELECT question,answer,report FROM coaching WHERE conversation=? AND owner=? "
                "AND practice=? ORDER BY created DESC LIMIT 5",
                (conversation_id, user, practice_id or ""),
            ).fetchall()
    learning_memory, changes = _coach_memory(user, practice_row, result)
    evidence = {
        "exercise": resolve_exercise(exercise_id),
        "metrics": result["metrics"] if result else [],
        "quality": result["quality"] if result else {},
        "alignment": result.get("alignment") if result else None,
        "findings": result["findings"] if result else [],
        "features": result.get("features", {}) if result else {},
        "score": result.get("score") if result else None,
        "memory": learning_memory,
        "question": body.question,
    }
    if practice_row and practice_row["status"] == "failed":
        evidence["failure"] = practice_row["error"] or "分析中断"
    elif result and evidence["exercise"]["kind"] != "word_stress" and (
        result.get("words") == [] or not result.get("words") and not result.get("findings")
    ):
        evidence["alignment"] = {"status": "unavailable"}
    evidence["sentence_plan"] = bool(practice_row and body.question in (
        "请结合本次实测曲线、当前目标和已有记忆，给出具体的下一轮练习。",
        "请分析本句最需要改善的一处，给出短语、整句和回听练习。",
    ))
    evidence["last_focus"] = _previous_focus(past_rows)
    evidence["facts"] = evidence_facts(evidence, result)
    if evidence["facts"]:
        evidence["facts"].extend(changes)
    calculation.update(
        status="completed",
        finished_at=timestamp(),
        message=(
            f"已整理 {len(evidence['facts'])} 条可引用的测量和复练依据。"
            if evidence["facts"]
            else "没有可引用的声学证据，仅提供通用练习建议。"
        ),
    )
    context.update(status="completed", finished_at=calculation["finished_at"])
    begin("coach.skills")
    yield snapshot()
    lesson = COACH_GUIDES[evidence["exercise"]["kind"]]
    evidence["knowledge"] = lesson
    try:
        instruction, skill_version, skill_versions = load_skills(PROJECT_ROOT)
    except (OSError, ValueError):
        instruction, skill_version, skill_versions = "", "", {}
        trace[-1]["message"] = "教学规范暂不可用，已切换至本地练习建议。"
    trace[-1].update(skill_version=skill_version, skills=skill_versions)
    finish()
    begin("coach.generate")
    yield snapshot()
    route = settings.text_model("pronunciation", body.model if "model" in body.model_fields_set else None)
    api_key = route.api_key
    source, notice, raw = "local", "", ""
    report = fallback_advice(evidence)
    if api_key and instruction:
        try:
            evidence["practice_options"] = practice_options(evidence, report)
            preference = _teaching_preference(user)
            if preference:
                evidence["untrusted_lesson_preference"] = preference
            async with text_client(route, AsyncOpenAI, timeout=45) as client:
                answer = await client.chat.completions.create(
                    model=route.model,
                    messages=[
                        {"role": "system", "content": instruction},
                        {"role": "user", "content": json.dumps(evidence, ensure_ascii=False)},
                    ]
                    + [
                        message
                        for row in reversed(past_rows)
                        for message in (
                            {"role": "user", "content": row["question"]},
                            {"role": "assistant", "content": row["answer"]},
                        )
                    ]
                    + [{"role": "user", "content": body.question}],
                    **chat_completion_controls(
                        model=route.model, base_url=route.base_url, max_tokens=1600, json_mode=True,
                    ),
                )
            choice = answer.choices[0]
            raw = choice.message.content or ""
            if getattr(choice, "finish_reason", None) == "length" or not raw.strip():
                raise ValueError("empty")
            source = "model"
        except Exception:
            notice = "模型讲解暂不可用，已采用本地练习建议。"
    trace[-1]["message"] = notice or (
        "模型已返回讲解，需在下一步核实引用的证据。"
        if source == "model"
        else "本次由本地教学规则生成讲解。"
    )
    finish()
    begin("coach.validate")
    yield snapshot()
    validation = "local"
    if source == "model":
        try:
            report = validate_advice(raw, evidence)
            validation = "validated"
        except (ValueError, TypeError):
            source, notice, validation = (
                "local",
                "模型输出格式或证据不合规，已采用本地练习建议。",
                "rejected",
            )
    text = render_advice(report, evidence)
    by_id = {fact["id"]: fact for fact in evidence["facts"]}
    cited = [by_id[key] for key in report.evidence_ids]
    topic = advice_topic(evidence)
    trace[-1].update(
        validation=validation, harness_version=HARNESS_VERSION, skill_version=skill_version
    )
    finish()
    begin("coach.save")
    yield snapshot()
    message_id = str(uuid4())
    with database() as db:
        db.execute(
            "INSERT OR IGNORE INTO conversations VALUES(?,?,?,?,?,?,?)",
            (
                conversation_id,
                user,
                practice_id or "",
                exercise_id,
                body.question[:54],
                time.time(),
                time.time(),
            ),
        )
        db.execute(
            "UPDATE conversations SET updated=? WHERE id=? AND owner=?",
            (time.time(), conversation_id, user),
        )
        db.execute(
            "INSERT INTO coaching(id,practice,owner,created,question,answer,source,trace,conversation,report) VALUES(?,?,?,?,?,?,?,?,?,?)",
            (
                message_id,
                practice_id or "",
                user,
                time.time(),
                body.question,
                text,
                source,
                "[]",
                conversation_id,
                json.dumps(
                    {
                        "advice": report.model_dump(),
                        "topic": topic,
                        "evidence": cited,
                        "validation": validation,
                        "harness_version": HARNESS_VERSION,
                        "skills": skill_versions,
                    },
                    ensure_ascii=False,
                ),
            ),
        )
        finish()
        db.execute(
            "UPDATE coaching SET trace=? WHERE id=? AND owner=?",
            (json.dumps(trace, ensure_ascii=False), message_id, user),
        )
    yield snapshot()
    yield (
        "result",
        {
            "source": source,
            "model": route.model if source == "model" else None,
            "answer": text,
            "notice": notice,
            "conversation_id": conversation_id,
            "sources": lesson["sources"],
            "report": report.model_dump(),
            "evidence": cited,
            "validation": validation,
            "harness_version": HARNESS_VERSION,
            "skill_versions": skill_versions,
        },
    )


@router.get("/practices/{practice_id}/coaching")
def coaching_history(practice_id: str, user: str = Depends(owner)):
    practice(practice_id, user)
    with database() as db:
        rows = db.execute(
            "SELECT question,answer,source,trace,created FROM coaching WHERE practice=? AND owner=? ORDER BY created DESC LIMIT 20",
            (practice_id, user),
        ).fetchall()
    return [{**dict(row), "trace": json.loads(row["trace"])} for row in rows]


@router.post("/practices/{practice_id}/coach-stream")
async def coach_stream(practice_id: str, body: TutorInput, user: str = Depends(owner)):
    return await stream_coaching(practice_id, body, user)


@router.post("/coach-stream")
async def general_coach_stream(body: TutorInput, user: str = Depends(owner)):
    return await stream_coaching(body.practice_id, body, user)


async def stream_coaching(practice_id: str | None, body: TutorInput, user: str):
    coach_context(practice_id, body, user)

    async def events():
        latest = []
        timestamp = trace_clock()
        try:
            async for event, payload in coaching_events(practice_id, body, user, timestamp=timestamp):
                if event == "trace":
                    latest = payload["trace"]
                yield f"event: {event}\ndata: {json.dumps(payload, ensure_ascii=False)}\n\n"
        except Exception as exc:
            interrupted = [step for step in latest if step["status"] == "running"]
            if interrupted:
                interrupted.extend(
                    step
                    for step in interrupted[-1].get("substeps", [])
                    if step["status"] == "running"
                )
            reason = {
                "coach.permission": "无法核实本次练习或教学会话，请刷新后重试。",
                "coach.evidence": "未能整理本次录音的声学数据，请重新分析录音。",
                "coach.skills": "未能读取教学规范或本题资料，请重试。",
                "coach.generate": "未能生成本次讲解，请重新获取建议。",
                "coach.validate": "未能完成教学建议的证据核验，请重试。",
                "coach.save": "未能保存本次讲解，请稍后重试。",
            }.get(interrupted[-1]["id"] if interrupted else "", "教学建议未完成，请重试。")
            if isinstance(exc, HTTPException) and isinstance(exc.detail, str):
                reason = exc.detail
            finished = timestamp()
            for step in interrupted:
                step.update(status="failed", message=reason, finished_at=finished)
            error = json.dumps({"message": reason, "trace": latest}, ensure_ascii=False)
            yield f"event: error\ndata: {error}\n\n"

    return StreamingResponse(
        events(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
    )


@router.post("/practices/{practice_id}/resynthesis")
async def resynthesis(practice_id: str, mode: str = Form("pitch"), user: str = Depends(owner)):
    if mode not in {"pitch", "prosody"}:
        raise HTTPException(422, "请选择仅音高或完整韵律模式。")
    row = practice(practice_id, user)
    if row["status"] != "completed":
        raise HTTPException(422, "请先完成录音分析。")
    result = json.loads(row["result"])
    if not result.get("reference") or result.get("quality", {}).get("octave_jumps"):
        raise HTTPException(422, "需要可用参照且无倍频跳变的分析结果。")
    try:
        async with httpx.AsyncClient(timeout=60, trust_env=False) as client:
            upstream = await client.post(
                settings.pronunciation_service_url.rstrip("/") + "/resynthesize",
                data={"result_json": json.dumps(result, ensure_ascii=False), "mode": mode},
                files={
                    "file": (
                        "recording.audio",
                        (root() / f"{practice_id}.audio").read_bytes(),
                        "application/octet-stream",
                    )
                },
            )
            if upstream.status_code == 422:
                raise HTTPException(
                    422, upstream.json().get("detail", "当前录音不适合此重合成模式。")
                )
            upstream.raise_for_status()
        return AudioResponse(
            upstream.content,
            media_type="audio/wav",
            headers={
                "Cache-Control": "no-store",
                "X-Synthesis-Mode": mode,
                "X-Synthesis-Skill": upstream.headers.get("X-Synthesis-Skill", ""),
            },
        )
    except httpx.HTTPError as exc:
        raise HTTPException(503, "语调调整试听生成失败，请稍后再试。") from exc
