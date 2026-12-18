# SPDX-License-Identifier: GPL-3.0-or-later
import asyncio
import json
import os

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import RedirectResponse, Response, StreamingResponse
from starlette.concurrency import run_in_threadpool

from .catalog import VERSION, resolve_exercise
from .engine import AudioError, analyze

app = FastAPI(title="English Prosody Analysis", docs_url=None, redoc_url=None)


@app.get("/health")
def health():
    return {"status": "ok", "version": VERSION, "word_version": "word-lab-1.0"}


@app.api_route("/", methods=["GET", "HEAD"], include_in_schema=False)
async def index():
    # Only the desktop launcher knows which local web app accompanies this worker.
    try:
        port = int(os.getenv("CET_WEB_PORT", "0"))
    except ValueError:
        return health()
    if not 1 <= port <= 65535:
        return health()
    return RedirectResponse(
        f"http://127.0.0.1:{port}/vocab/#/",
        status_code=302,
        headers={"Cache-Control": "no-store"},
    )


@app.api_route("/favicon.ico", methods=["GET", "HEAD"], include_in_schema=False)
async def favicon() -> Response:
    return Response(status_code=204)


@app.post("/analyze")
async def analysis(
    exercise_id: str = Form(...),
    file: UploadFile = File(...),
    start_s: float | None = Form(None),
    end_s: float | None = Form(None),
    pitch_floor: float = Form(60),
    pitch_ceiling: float = Form(600),
):
    exercise = resolve_exercise(exercise_id)
    if not exercise:
        raise HTTPException(404, "练习不存在。")
    data = await file.read(12 * 1024 * 1024 + 1)
    if not data or len(data) > 12 * 1024 * 1024:
        raise HTTPException(413, "音频不能为空，且最多 12 MB。")
    try:
        return await run_in_threadpool(
            analyze, data, exercise, start_s, end_s, pitch_floor, pitch_ceiling
        )
    except AudioError as exc:
        raise HTTPException(422, str(exc)) from exc
    except (RuntimeError, ValueError) as exc:
        raise HTTPException(422, "声学分析或文本对齐失败，请完整跟读后重试。") from exc


@app.post("/analyze-stream")
async def analysis_stream(
    exercise_id: str = Form(...),
    file: UploadFile = File(...),
    start_s: float | None = Form(None),
    end_s: float | None = Form(None),
    pitch_floor: float = Form(60),
    pitch_ceiling: float = Form(600),
):
    exercise = resolve_exercise(exercise_id)
    if not exercise:
        raise HTTPException(404, "练习不存在。")
    data = await file.read(12 * 1024 * 1024 + 1)
    if not data or len(data) > 12 * 1024 * 1024:
        raise HTTPException(413, "音频不能为空，且最多 12 MB。")
    queue = asyncio.Queue()
    loop = asyncio.get_running_loop()

    def emit(event, payload):
        loop.call_soon_threadsafe(queue.put_nowait, (event, payload))

    def calculate():
        try:
            result = analyze(
                data,
                exercise,
                start_s,
                end_s,
                pitch_floor,
                pitch_ceiling,
                on_trace=lambda trace: emit("trace", {"trace": trace}),
            )
            emit("result", result)
        except AudioError as exc:
            emit("error", {"message": str(exc)})
        except Exception:
            emit("error", {"message": "声学分析或对齐失败，请完整跟读后重试。"})
        finally:
            emit("done", {})

    async def events():
        task = asyncio.create_task(run_in_threadpool(calculate))
        try:
            while True:
                try:
                    event, payload = await asyncio.wait_for(queue.get(), timeout=15)
                except asyncio.TimeoutError:
                    yield ": keepalive\n\n"
                    continue
                yield f"event: {event}\ndata: {json.dumps(payload, ensure_ascii=False, allow_nan=False)}\n\n"
                if event == "done":
                    break
        finally:
            await task

    return StreamingResponse(
        events(), media_type="text/event-stream", headers={"X-Accel-Buffering": "no"}
    )


@app.post("/resynthesize")
async def pitch_demo(
    file: UploadFile = File(...),
    result_json: str = Form(..., max_length=2000000),
    mode: str = Form("pitch"),
):
    from .resynthesis import synthesize, synthesis_skill_version

    data = await file.read(12 * 1024 * 1024 + 1)
    if not data or len(data) > 12 * 1024 * 1024:
        raise HTTPException(413, "录音不能为空，且最多 12 MB。")
    try:
        result = json.loads(result_json)
        audio = await run_in_threadpool(synthesize, data, result, mode)
        return Response(
            audio,
            media_type="audio/wav",
            headers={"X-Synthesis-Mode": mode, "X-Synthesis-Skill": synthesis_skill_version()},
        )
    except AudioError as exc:
        raise HTTPException(422, str(exc)) from exc
    except (KeyError, ValueError, RuntimeError) as exc:
        raise HTTPException(422, "当前录音或参照不适合进行语调调整试听。") from exc


@app.post('/word-analyze-stream')
async def word_analysis_stream(word: str = Form(...), file: UploadFile = File(...)):
    from .word_catalog import detail, reference_path
    from .word_engine import analyze_word

    item = detail(word)
    if not item or not item['reference_available']:
        raise HTTPException(404, '单词或示范音频不存在。')
    data = await file.read(12 * 1024 * 1024 + 1)
    if not data or len(data) > 12 * 1024 * 1024:
        raise HTTPException(413, '录音不能为空，且最多 12 MB。')
    reference_data = reference_path(item).read_bytes()
    queue = asyncio.Queue()
    loop = asyncio.get_running_loop()

    def emit(event, payload):
        loop.call_soon_threadsafe(queue.put_nowait, (event, payload))

    def calculate():
        try:
            result = analyze_word(data, reference_data, item, on_trace=lambda trace: emit('trace', {'trace': trace}))
            emit('result', result)
        except AudioError as exc:
            emit('error', {'message': str(exc)})
        except Exception:
            emit('error', {'message': '单词跟读分析未完成，请完整读完当前单词后重试。'})
        finally:
            emit('done', {})

    async def events():
        task = asyncio.create_task(run_in_threadpool(calculate))
        try:
            while True:
                try:
                    event, payload = await asyncio.wait_for(queue.get(), timeout=15)
                except asyncio.TimeoutError:
                    yield ': keepalive\n\n'
                    continue
                yield f'event: {event}\ndata: {json.dumps(payload, ensure_ascii=False, allow_nan=False)}\n\n'
                if event == 'done':
                    break
        finally:
            await task
    return StreamingResponse(events(), media_type='text/event-stream', headers={'X-Accel-Buffering':'no'})


@app.post('/word-resynthesize')
async def word_resynthesis(word: str = Form(...), file: UploadFile = File(...),
                          result_json: str = Form(..., max_length=2000000), mode: str = Form('prosody')):
    from .word_engine import resynthesize_word
    from .word_catalog import detail

    item = detail(word)
    if not item or not item['reference_available']:
        raise HTTPException(404, '单词示范音频不存在。')
    data = await file.read(12 * 1024 * 1024 + 1)
    if not data or len(data) > 12 * 1024 * 1024:
        raise HTTPException(413, '录音不能为空，且最多 12 MB。')
    try:
        result = json.loads(result_json)
        if result.get('word', {}).get('en') != item['en']:
            raise AudioError('录音报告与当前单词不同。')
        audio = await run_in_threadpool(resynthesize_word, data, result, mode)
        return Response(audio, media_type='audio/wav', headers={'Cache-Control':'no-store'})
    except AudioError as exc:
        raise HTTPException(422, str(exc)) from exc
    except (KeyError, ValueError, RuntimeError) as exc:
        raise HTTPException(422, '当前录音暂不能生成原声韵律示范。') from exc
