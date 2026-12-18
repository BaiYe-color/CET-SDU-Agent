"""Owner-isolated quick vocabulary checks. Answer keys never enter public question DTOs."""

from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field

from backend.api.pronunciation import owner
from backend.vocab import assessment


def private_response(response: Response):
    response.headers["Cache-Control"] = "private, no-store"


router = APIRouter(
    prefix="/vocab-assessment", tags=["vocab-assessment"], dependencies=[Depends(private_response)]
)
Book = Literal["cet4", "cet6"]


class StartRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    book: Book
    extend_id: str | None = Field(default=None, min_length=32, max_length=32, pattern=r"^[0-9a-f]{32}$")
    request_id: str = Field(min_length=8, max_length=80, pattern=r"^[A-Za-z0-9_-]+$")


class AnswerRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    question_id: str = Field(min_length=1, max_length=80)
    option_id: str | None = Field(max_length=80)


class MemoryRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    enabled: bool | None = None
    skip_verified: bool | None = None
    clear: bool = False


def _call(operation, *args, **kwargs):
    try:
        return operation(*args, **kwargs)
    except assessment.AssessmentError as exc:
        raise HTTPException(exc.status, str(exc)) from exc


@router.post("/start")
def start(req: StartRequest, user: str = Depends(owner)):
    return _call(assessment.start, user, req.book, req.request_id, req.extend_id)


@router.get("/latest")
def latest(book: Book = "cet4", user: str = Depends(owner)):
    return _call(assessment.latest, user, book)


@router.get("/memory")
def memory(book: Book = "cet4", user: str = Depends(owner)):
    return _call(assessment.memory, user, book)


@router.patch("/memory")
def memory_update(req: MemoryRequest, book: Book = "cet4", user: str = Depends(owner)):
    return _call(assessment.update_memory, user, book, **req.model_dump())


@router.get("/{assessment_id}")
def get(assessment_id: str, user: str = Depends(owner)):
    return _call(assessment.get, user, assessment_id)


@router.post("/{assessment_id}/answer")
def answer(assessment_id: str, req: AnswerRequest, user: str = Depends(owner)):
    return _call(assessment.answer, user, assessment_id, req.question_id, req.option_id)
