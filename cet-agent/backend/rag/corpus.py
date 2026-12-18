from __future__ import annotations

import json
import re
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from statistics import mean

from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError

from backend.config import settings
from backend.db.models import ListeningPassage, ReadingExercise, TimedExamPaper

SECTIONS = {
    "reading": {"banked_cloze": "选词填空", "paragraph_matching": "段落匹配", "careful_reading": "仔细阅读"},
    "listening": {"news": "短篇新闻", "conversation": "长对话", "passage": "听力篇章", "recording": "讲座"},
    "writing": {"writing": "写作"},
    "translation": {"translation": "翻译"},
}

TOPICS = {
    "教育": "教育 学习 校园 学校 大学 学生 education learning school campus students university college",
    "科技": "科技 技术 人工智能 数字 互联网 technology digital computer internet artificial intelligence robot",
    "环境": "环保 环境 气候 生态 可持续 污染 environment climate pollution sustainable carbon recycling",
    "文化": "传统 文化 旅游 艺术 历史 遗产 culture cultural history heritage tourism traditional museum",
    "健康": "健康 运动 心理 睡眠 饮食 health exercise stress sleep diet nutrition medicine mental",
    "职场": "工作 就业 职场 职业 面试 work career recruitment job interview employee employment",
    "社会": "社会 社区 公共 服务 志愿 community society social public service volunteering volunteers",
    "研究": "科研 研究 实验 科学 researchers science research study experiment findings",
    "经济": "经济 消费 商业 市场 公司 商店 economy business market consumer company shopping",
    "交通": "交通 出行 旅行 城市 城乡 城镇 transport travel traffic city urban rural cities train flight",
    "媒体": "媒体 传播 新闻 广告 网络 信息 media news information advertising online",
    "自然": "动物 植物 自然 海洋 保护 生物 wildlife animals plant ocean conservation species nature",
}

CONCEPTS = {
    **TOPICS,
    "改写": "同义替换 同义转换 近义 同义 改写 paraphrase paraphrases synonym restatement",
    "干扰": "干扰项 选项 排除 偷换 陷阱 distractors distractor options scope inference",
    "证据": "证据 定位 关键词 聚焦 原文 题干 evidence location keyword locating detail",
    "衔接": "衔接 连贯 论证 连接 逻辑 结构 cohesion coherence transition organization argument",
    "词性": "词性 搭配 语法 语态 时态 collocation participle nouns verbs tense grammar",
    "推断": "态度 推断 推理 观点 主旨 attitude inference purpose tone conclusion",
    "转折": "转折 因果 条件 否定 contrast concession cause condition negation",
    "听辨": "辨音 连读 弱读 听不懂 听漏 听辨 盲听 重听 speech sounds listening replay",
    "表达": "降级 句式 替换 表达 句法 漏译 误译 翻译 sentence vocabulary meaning translation",
    "复习": "遗忘 复习 记忆 复测 错词 单词 遗忘曲线 recall interval review vocabulary",
}


@dataclass(frozen=True)
class Passage:
    module: str
    section: str
    source: str
    text: str
    index: str = ""
    paper: bool = False


def concepts(value: str, groups: dict = CONCEPTS) -> list[str]:
    zh = re.findall(r"[\u4e00-\u9fff]+", value)
    en = set(re.findall(r"[a-z]+", value.lower()))
    han = " ".join(zh)
    return [
        name for name, words in groups.items()
        if any(w in en if w.isascii() else w in han for w in words.split())
    ]


def _patterns(module: str, section: str, source: str, text: str, facts: str) -> Passage:
    topics = concepts(text, TOPICS)[:3]
    summary = (f"主题涉及{'、'.join(topics)}。" if topics else "") + facts
    return Passage(module, section, source + " · " + SECTIONS[module][section], summary, text[:16000], True)


def _reading(source: str, section: str, content: dict, questions: list):
    if section not in SECTIONS["reading"]:
        return
    passages = content.get("passages", [])
    if not isinstance(passages, list) or not passages:
        return
    texts = [p["text"] for p in passages if isinstance(p, dict) and isinstance(p.get("text"), str)]
    if len(texts) != len(passages):
        return
    groups = [[t] for t in texts] if section == "careful_reading" else [texts]
    for number, group in enumerate(groups, 1):
        text = " ".join(group)
        words = re.findall(r"[a-zA-Z]+", text)
        if not words:
            continue
        lengths = [len(s.split()) for s in re.split(r"[.!?]+", text) if s.strip()]
        if not lengths:
            continue
        facts = f"正文约 {len(words)} 词，平均句长约 {mean(lengths):.0f} 词。"
        if section == "paragraph_matching":
            facts += f"共 {len(group)} 段，按信息而非段落顺序匹配。"
        elif section == "banked_cloze":
            count = len(content.get("word_bank") or [])
            if count:
                facts += f"备选词 {count} 个。"
        else:
            source_name = f"{source} 第 {number} 篇" if len(groups) > 1 else source
            stems = " ".join(str(q.get("stem", "")) for q in questions
                             if isinstance(q, dict) and q.get("passage_index", 1) == number)
            tags = [label for label, pattern in (
                ("观点态度", "attitude|view|think"), ("推断", "infer|imply|suggest|conclude"),
                ("举例目的", "purpose|example|illustrate"), ("因果", "why|cause|reason"),
                ("主旨", "main|primarily|title"),
            ) if re.search(pattern, stems, re.I)]
            if tags:
                facts += "题干涉及" + "、".join(tags) + "。"
            yield _patterns("reading", section, source_name, text, facts)
            continue
        yield _patterns("reading", section, source, text, facts)


def _from_paper(source: str, data: dict, module: str, section: str):
    if module in ("translation", "writing"):
        prompt = data.get(module, {}).get("prompt")
        if not isinstance(prompt, str) or not prompt.strip():
            return
        if module == "translation":
            count = len(re.findall(r"[\u4e00-\u9fff]", prompt))
            if not count:
                return
            facts = f"汉字 {count} 个，完整句 {len(re.findall('[。！？]', prompt))} 句。"
            if re.search(r"\d", prompt):
                facts += "包含数字信息，留意数量与时间范围。"
        else:
            kind = "指定开头" if re.search("begin|start with|opening", prompt, re.I) else (
                "应用文" if re.search("notice|proposal|letter|email", prompt, re.I) else "议题论述"
            )
            facts = f"任务形式为{kind}，题面约 {len(prompt.split())} 词（含要求）。"
        yield _patterns(module, module, source, prompt, facts)
    elif module == "reading":
        for group in data.get("reading", {}).get("sections", []):
            if isinstance(group, dict) and (not section or section == group.get("type")):
                yield from _reading(source, group.get("type"), group.get("content", {}),
                                    group.get("questions", []))
    elif module == "listening":
        for part in data.get("listening", {}).get("passages", []):
            kind = part.get("section")
            if kind not in SECTIONS[module] or section and kind != section:
                continue
            questions = part.get("questions", [])
            options = [v for q in questions for v in (q.get("options") or {}).values() if isinstance(v, str)]
            if not options:
                continue
            facts = f"本段 {len(questions)} 题，选项平均 {mean(len(s.split()) for s in options):.1f} 词。"
            yield _patterns(module, kind, source, " ".join(options), facts)


async def exam_passages(session, level: str, module: str, section: str) -> list[Passage]:
    if module not in SECTIONS:
        return []
    label = "六级" if level == "cet6" else "四级"

    def source(year, month, number):
        return f"{year} 年 {month} 月{label}第 {number} 套" if year and month and number else label + "题库"

    papers = await session.execute(
        select(TimedExamPaper.exam_year, TimedExamPaper.exam_month, TimedExamPaper.set_no,
               TimedExamPaper.content_json)
        .where(TimedExamPaper.level == level, TimedExamPaper.incomplete_reason.is_(None))
        .order_by(TimedExamPaper.exam_year.desc(), TimedExamPaper.exam_month.desc(), TimedExamPaper.set_no)
    )
    records = []
    for year, month, number, raw in papers:
        try:
            records.extend(_from_paper(source(year, month, number), json.loads(raw), module, section))
        except (ValueError, KeyError, TypeError, AttributeError):
            continue
    try:
        supplements = await _supplements(session, level, module, section, source)
    except SQLAlchemyError:
        supplements = []
    records.extend(supplements)
    return list({r.index: r for r in reversed(records)}.values())[::-1]


async def _supplements(session, level, module, section, source):
    records = []
    if module == "reading":
        table = ReadingExercise
        stmt = select(table.exam_year, table.exam_month, table.set_no, table.exercise_type,
                      table.content_json).where(
            table.source == "exam", table.level == level, table.pool_hidden.is_(False)
        )
        if section:
            stmt = stmt.where(table.exercise_type == section)
        for year, month, number, kind, raw in await session.execute(stmt):
            try:
                records.extend(_reading(source(year, month, number), kind, json.loads(raw), []))
            except (ValueError, KeyError, TypeError, AttributeError):
                continue
    if module == "listening":
        table = ListeningPassage
        stmt = select(table.exam_year, table.exam_month, table.set_no, table.section,
                      table.transcript).where(table.level == level)
        if section:
            stmt = stmt.where(table.section == section)
        for year, month, number, kind, text in await session.execute(stmt):
            if kind in SECTIONS["listening"] and text and text.strip():
                facts = f"原声文本约 {len(text.split())} 词。"
                records.append(_patterns(module, kind, source(year, month, number), text, facts))
    return records


_RULES = (
    ("reading", "banked_cloze", "Word Bank Design", "词性与干扰词"),
    ("reading", "paragraph_matching", "Statement Design", "段落信息改写"),
    ("reading", "careful_reading", "Question Design", "设问角度"),
    ("reading", "careful_reading", "Option and Distractor Design", "选项与干扰项"),
    ("reading", "careful_reading", "Reading Distractor Taxonomy", "干扰项辨析"),
    ("writing", "writing", "Task Types", "写作任务类型"),
    ("writing", "writing", "Template Policy", "模板使用"),
    ("translation", "translation", "Translation Feedback", "译文校验"),
    ("listening", "", "Scene and Difficulty Rules", "听力场景与难度"),
    ("study_plan", "", "Time-Window Strategy", "复习时间安排"),
)


@lru_cache(maxsize=8)
def _rules(root: Path, level: str, stamp: tuple) -> tuple[Passage, ...]:
    result = []
    if stamp[0]:
        markdown = (root / "SKILL.md").read_text(encoding="utf-8")
        chunks = re.split(r"(?m)^#{2,4} (.+?)\s*$", markdown)
        for module, section, heading, name in _RULES:
            if heading not in chunks:
                continue
            body = chunks[chunks.index(heading) + 1].strip()
            if heading == "Scene and Difficulty Rules":
                four, sep, six = body.partition("CET-6 listening")
                body = four if level == "cet4" else sep + six if sep else body
            lines = [line for line in body.splitlines()
                     if ("CET-6" if level == "cet4" else "CET-4") not in line and line.strip()]
            if lines:
                result.append(Passage(module, section, "CET Skill · " + name, "\n".join(lines)[:650]))
    if stamp[1]:
        text = (root / "cet-reading-evidence" / "SKILL.md").read_text(encoding="utf-8")
        for name, body in re.findall(r"(?m)^\d+\. (.{1,12}?)。(.+)$", text):
            result.append(Passage("reading", "", "阅读带练 · " + name, body[:370]))
    if stamp[2]:
        cards = json.loads((root / "retrieval.json").read_text(encoding="utf-8"))
        for card in cards:
            if not isinstance(card, dict) or not all(
                isinstance(card.get(k), str) and card[k].strip() for k in ("module", "title", "text")
            ):
                continue
            if card.get("level", level) == level:
                result.append(Passage(card["module"], card.get("section", ""), card["title"],
                                      card["text"][:650], str(card.get("keywords", ""))[:512]))
    return tuple(result)


def skill_passages(level: str) -> tuple[Passage, ...]:
    root = settings.skill_dir
    files = [root / "SKILL.md", root / "cet-reading-evidence" / "SKILL.md", root / "retrieval.json"]
    return _rules(root, level, tuple(f.stat().st_mtime_ns if f.is_file() else 0 for f in files))
