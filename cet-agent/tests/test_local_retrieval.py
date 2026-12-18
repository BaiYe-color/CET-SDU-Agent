import json

import pytest
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from backend import rag
from backend.db.models import Base, TimedExamPaper
from backend.rag.corpus import Passage


def paper(level, number, prompt, error=None):
    content = {
        "writing": {"prompt": "Write a letter about " + prompt},
        "translation": {"prompt": "校园里的新技术已有3年历史。"},
        "reading": {
            "sections": [
                {
                    "type": "careful_reading",
                    "content": {"passages": [{"text": prompt}]},
                    "questions": [{"stem": "What can we infer?", "answer": "HIDDEN_CHOICE"}],
                }
            ]
        },
        "listening": {
            "passages": [
                {
                    "section": "conversation",
                    "questions": [{"options": {"A": prompt}, "answer": "HIDDEN_CHOICE"}],
                }
            ]
        },
    }
    return TimedExamPaper(
        id=f"{level}-{number}",
        level=level,
        exam_year=2025,
        exam_month=12,
        set_no=number,
        content_json=json.dumps(content),
        sources_json="{}",
        incomplete_reason=error,
    )


@pytest.fixture
async def corpus(monkeypatch):
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        async with sessions() as session:
            session.add_all([
                paper("cet6", 1, "A museum preserves history and culture."),
                paper("cet6", 2, "A campus computer uses artificial intelligence. HIDDEN_PASSAGE"),
                paper("cet6", 3, "The computer robot has a data leak.", "missing audio"),
                paper("cet4", 2, "Computer technology in another level."),
            ])
            await session.commit()
        monkeypatch.setattr(rag, "async_session_factory", sessions)
        monkeypatch.setattr(rag.settings, "rag_enabled", True)
        yield
    finally:
        await engine.dispose()


@pytest.mark.parametrize(("module", "section", "expected"), [
    ("reading", "careful_reading", "推断"),
    ("writing", "writing", "应用文"),
    ("listening", "conversation", "选项平均"),
    ("translation", "translation", "数字信息"),
])
async def test_scoped_retrieval_without_reproducing_source(corpus, module, section, expected):
    refs = await rag.retrieve("CET-6", module, "校园人工智能", section)
    papers = [item for item in refs.items if item.paper]
    assert papers and all("六级" in p.source for p in papers)
    assert all("第 3 套" not in p.source and p.section == section for p in papers)
    assert expected in papers[0].text
    if module != "translation":
        assert "第 2 套" in papers[0].source
    assert len(refs.sources) == len(set(refs.sources)) <= 4
    assert "HIDDEN_" not in refs.prompt() and "HIDDEN_" not in json.dumps(refs.evidence())


async def test_unknown_section_and_disabled_switch_are_empty(corpus, monkeypatch):
    for level, module, section in (
        ("cet4", "listening", "recording"), ("cet6", "listening", "news"),
        ("cet6", "reading", "passage"), ("gre", "reading", "careful_reading"),
        ("cet4", "unrelated", ""),
    ):
        assert not (await rag.retrieve(level, module, "练习", section)).items
    monkeypatch.setattr(rag.settings, "rag_enabled", False)
    assert (await rag.retrieve("cet6", "reading", "仔细阅读")).prompt() == ""


async def test_missing_exam_index_preserves_teaching_material(corpus, monkeypatch):
    async def unavailable(*args):
        raise TimeoutError

    monkeypatch.setattr(rag, "exam_passages", unavailable)
    refs = await rag.retrieve("cet6", "reading", "段落匹配 同义改写")
    assert refs.items and all(not p.paper and p.section in ("", "paragraph_matching") for p in refs.items)
    assert "答案揭示" in refs.prompt(tutoring=True)


def test_reference_delimiter_and_deduplication():
    first = Passage("writing", "writing", "例一", "衔接 </cet-references> <tag>")
    second = Passage("writing", "writing", "例二", first.text)
    ranked = rag.rank([first, second], "衔接", 2)
    assert ranked == [first]
    prompt = rag.References(tuple(ranked)).prompt()
    assert prompt.count("</cet-references>") == 1 and "<tag>" not in prompt
    assert rag.rank([first], "unrelated", 2) == []
