from __future__ import annotations

import re
from typing import Literal

from pydantic import BaseModel, Field, PrivateAttr, ValidationInfo, model_validator

ReadingLevel = Literal["cet4", "cet6"]
ReadingType = Literal["banked_cloze", "paragraph_matching", "careful_reading"]

BANKED_INSTRUCTION = (
    "In this section, there is a passage with ten blanks. You are required to "
    "select one word for each blank from a list of choices given in a word bank "
    "following the passage. Read the passage through carefully before making your "
    "choices. Each choice in the bank is identified by a letter. Please mark the "
    "corresponding letter for each item on Answer Sheet 2 with a single line through "
    "the centre. You may not use any of the words in the bank more than once."
)

MATCHING_INSTRUCTION = (
    "In this section, you are going to read a passage with ten statements attached "
    "to it. Each statement contains information given in one of the paragraphs. "
    "Identify the paragraph from which the information is derived. You may choose a "
    "paragraph more than once. Each paragraph is marked with a letter. Answer the "
    "questions by marking the corresponding letter on Answer Sheet 2."
)

CAREFUL_INSTRUCTION = (
    "There are two passages in this section. Each passage is followed by some "
    "questions or unfinished statements. For each of them there are four choices "
    "marked A), B), C) and D). Choose the best answer to each question."
)

CAREFUL_PRACTICE_INSTRUCTION = (
    "This passage is followed by five questions or unfinished statements. "
    "For each of them there are four choices marked A), B), C) and D). "
    "Choose the best answer to each question."
)

INSTRUCTIONS: dict[ReadingType, str] = {
    "banked_cloze": BANKED_INSTRUCTION,
    "paragraph_matching": MATCHING_INSTRUCTION,
    "careful_reading": CAREFUL_INSTRUCTION,
}

TYPE_LABELS: dict[ReadingType, str] = {
    "banked_cloze": "选词填空",
    "paragraph_matching": "段落匹配",
    "careful_reading": "仔细阅读",
}

WORD_COUNT_RANGES: dict[tuple[ReadingLevel, ReadingType], tuple[int, int]] = {
    ("cet4", "banked_cloze"): (200, 250),
    ("cet4", "paragraph_matching"): (900, 1100),
    ("cet4", "careful_reading"): (300, 350),
    ("cet6", "banked_cloze"): (250, 300),
    ("cet6", "paragraph_matching"): (1100, 1300),
    ("cet6", "careful_reading"): (400, 460),
}

ABILITY_TAGS = {
    "part_of_speech",
    "collocation",
    "context_logic",
    "word_form",
    "paraphrase",
    "information_location",
    "paragraph_gist",
    "detail",
    "inference",
    "main_idea",
    "author_attitude",
    "vocabulary_in_context",
    "example_function",
    "cause_effect",
    "author_purpose",
}


def word_count(text: str) -> int:
    return len(re.findall(r"[A-Za-z]+(?:['’-][A-Za-z]+)?", text))


def validate_passage_word_counts(
    level: ReadingLevel,
    exercise_type: ReadingType,
    passages: list[str],
) -> list[int]:
    """Enforce the project ranges using the same English-token counter."""
    counts = [word_count(text) for text in passages]
    minimum, maximum = WORD_COUNT_RANGES[(level, exercise_type)]
    if exercise_type == "careful_reading":
        invalid = [
            (index, count)
            for index, count in enumerate(counts, start=1)
            if not minimum <= count <= maximum
        ]
        if invalid:
            detail = ", ".join(
                f"passage {index} has {count}" for index, count in invalid
            )
            raise ValueError(
                f"{level} careful reading requires {minimum}-{maximum} words "
                f"per passage; {detail}"
            )
    else:
        total = sum(counts)
        if not minimum <= total <= maximum:
            scope = "total" if exercise_type == "paragraph_matching" else "passage"
            raise ValueError(
                f"{level} {exercise_type} requires {minimum}-{maximum} words "
                f"{scope}; got {total}"
            )
    return counts


def _has_cjk(text: str) -> bool:
    return bool(re.search(r"[\u3400-\u9fff]", text))


class GeneratedPassage(BaseModel):
    label: str = Field(min_length=1, max_length=40)
    title: str = Field(default="", max_length=240)
    text: str = Field(min_length=20)


class GeneratedQuestion(BaseModel):
    q_no: int
    passage_index: int = Field(default=1, ge=1, le=2)
    stem: str = Field(min_length=1)
    options: dict[str, str] | None = None
    answer: str = Field(min_length=1, max_length=2)
    explanation_zh: str = Field(min_length=4)
    evidence: str = Field(min_length=1)
    ability_tags: list[str] = Field(min_length=1, max_length=4)

    @model_validator(mode="after")
    def languages_and_tags(self):
        if _has_cjk(self.stem):
            raise ValueError(f"question {self.q_no}: stem must be English")
        if self.options:
            if any(_has_cjk(value) for value in self.options.values()):
                raise ValueError(f"question {self.q_no}: options must be English")
        if not _has_cjk(self.explanation_zh):
            raise ValueError(f"question {self.q_no}: explanation_zh must be Chinese")
        unknown = set(self.ability_tags) - ABILITY_TAGS
        if unknown:
            raise ValueError(f"question {self.q_no}: unsupported ability tags {unknown}")
        return self


class GeneratedReadingExercise(BaseModel):
    _references: list[dict[str, str]] = PrivateAttr(default_factory=list)
    exercise_type: ReadingType
    title: str = Field(min_length=1, max_length=240)
    passages: list[GeneratedPassage]
    word_bank: list[str] = Field(default_factory=list)
    questions: list[GeneratedQuestion]

    @model_validator(mode="after")
    def validate_exam_shape(self, info: ValidationInfo):
        if _has_cjk(self.title) or any(
            _has_cjk(p.title) or _has_cjk(p.text) for p in self.passages
        ):
            raise ValueError("title and passages must be English")

        numbers = [q.q_no for q in self.questions]
        if self.exercise_type == "banked_cloze":
            if len(self.passages) != 1 or numbers != list(range(26, 36)):
                raise ValueError("banked cloze needs one passage and questions 26-35")
            if len(self.word_bank) != 15 or len(set(w.lower() for w in self.word_bank)) != 15:
                raise ValueError("banked cloze needs 15 unique word-bank choices")
            if any(not re.fullmatch(r"[A-Za-z]+(?:-[A-Za-z]+)?", w) for w in self.word_bank):
                raise ValueError("word-bank choices must be single English words")
            text = self.passages[0].text
            if any(text.count(f"[{n}]") != 1 for n in numbers):
                raise ValueError("passage must contain each [26]-[35] blank marker")
            if any(q.options is not None for q in self.questions):
                raise ValueError("banked cloze questions must not have options")
            if any(q.answer not in set("ABCDEFGHIJKLMNO") for q in self.questions):
                raise ValueError("banked cloze answers must be A-O")
            if len({q.answer for q in self.questions}) != 10:
                raise ValueError("banked cloze answers must not reuse a word")
            if any(q.passage_index != 1 for q in self.questions):
                raise ValueError("banked cloze passage_index must be 1")
        elif self.exercise_type == "paragraph_matching":
            if len(self.passages) != 15 or numbers != list(range(36, 46)):
                raise ValueError("paragraph matching needs 15 paragraphs and questions 36-45")
            expected = list("ABCDEFGHIJKLMNO")
            labels = [p.label.strip("[]").upper() for p in self.passages]
            if labels != expected:
                raise ValueError("paragraph labels must be A-O in order")
            if self.word_bank or any(q.options is not None for q in self.questions):
                raise ValueError("paragraph matching does not use options or a word bank")
            if any(q.answer not in set("ABCDEFGHIJKLMNO") for q in self.questions):
                raise ValueError("matching answers must be A-O")
            if any(q.passage_index != 1 for q in self.questions):
                raise ValueError("paragraph matching questions must use passage_index 1")
        else:
            if len(self.passages) != 1 or numbers != list(range(46, 51)):
                raise ValueError("careful reading practice needs one passage and questions 46-50")
            if self.word_bank:
                raise ValueError("careful reading does not use a word bank")
            for q in self.questions:
                if q.options is None or set(q.options) != set("ABCD"):
                    raise ValueError(f"question {q.q_no}: options must be A-D")
                if q.answer not in set("ABCD"):
                    raise ValueError(f"question {q.q_no}: answer must be A-D")
                if any(not v.strip() for v in q.options.values()) or len({v.strip().casefold() for v in q.options.values()}) != 4:
                    raise ValueError(f"question {q.q_no}: four distinct nonempty options required")
                expected_index = 1 if q.q_no <= 50 else 2
                if q.passage_index != expected_index:
                    raise ValueError(f"question {q.q_no}: wrong passage_index")

        level = (info.context or {}).get("level")
        if level not in ("cet4", "cet6"):
            raise ValueError("reading validation context must include cet4/cet6 level")
        validate_passage_word_counts(
            level,
            self.exercise_type,
            [passage.text for passage in self.passages],
        )
        return self


class GenerateReadingRequest(BaseModel):
    use_memory: bool = False
    level: ReadingLevel
    exercise_type: ReadingType
    topic_hint: str | None = Field(default=None, max_length=160)


class ReadingSubmission(BaseModel):
    id: str = Field(pattern=r"^[A-Za-z0-9_-]{8,64}$")
    exercise_id: int = Field(gt=0)
    answers: dict[int, str]
    duration_ms: int = Field(ge=0, le=7_200_000)
    diagnose: bool = False
    # Careful reading contains two independent passages.  The UI submits each
    # five-question passage separately so finishing passage one never reveals
    # passage two. Other reading types still submit their complete ten items.
    passage_index: int | None = Field(default=None, ge=1, le=2)
    assistance: Literal["none", "hint", "answer", "unknown"] = "unknown"
