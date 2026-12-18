from __future__ import annotations

import asyncio
import html
import json
import re
import sqlite3
import time
import unicodedata
from contextlib import closing, contextmanager
from pathlib import Path
from typing import Annotated, Literal
from urllib.parse import parse_qs, unquote, urlencode, urlsplit
from uuid import uuid4

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Response
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator, model_validator

from backend.api.pronunciation import owner
from backend.config import settings

router = APIRouter(prefix="/skills", tags=["skills"])
Category = Literal["阅读", "写作", "听力", "口语", "词汇", "翻译", "综合"]
SkillId = Annotated[str, Field(strict=True, pattern=r"^[a-zA-Z0-9_-]{1,64}$")]
TIMEOUT = 120
BUILTINS = (
    (
        "style-socratic", "苏格拉底追问", "综合",
        "能选出答案却说不清理由时，用一个反例检验自己的判断。",
        [
            "从我犹豫的地方开始。没有现成题就给一对只差一个条件的短句。先问我倾向哪种理解，等我回答。",
            "沿用我说过的词追问一次，例如“你说所有人都可以，哪几个词能支持‘所有’？”每轮只问一个问题。",
            "如果我找不到依据，先缩小到一句或一个意群。再试仍卡住，才给两个可能的解释，让我圈出能区分它们的词。",
            "把我的理由用在一个只改了对象或范围的反例上。例如 some 改为 most，问原来的判断还成立吗？",
            "若我改口，找出使我改变判断的条件。若坚持原判，请我解释反例。对照材料指出推理从哪一步开始超出证据。",
            "让我补完“看到……只能推出……，还不能推出……”。若我直接要答案，先给结论和对应依据。",
            "试读 Some rooms are free of charge after four. 能否推出“所有房间四点后都免费”？请我独立说出判断、证据和结论的边界。",
        ],
    ),
    (
        "style-exam", "考场速讲", "综合",
        "限时核题时，只看一个决定性差别，带走下一题能用的检查动作。",
        [
            "先分清正在做题还是核对错题。已答或明确求解时首句给结论。尚未作答时只问本题最关键的一点，留一次作答机会。",
            "把能定案的依据压成一行。例如“改期推迟了两天，by two days 说的是间隔”。材料不全就指出缺哪一句，暂不猜答案。",
            "需要提示时，先点出该查的类别，如时间。再试仍错才圈出介词，让我判断它后面接的是时长还是日期。",
            "只拆最像正确答案的一个错项。用原词替换错处，让我读出修正后的意思，其余选项按需展开。",
            "请我用一句话复盘决定性差别。结论正确却举不出依据时，回到那一个词再判一次。",
            "The lecture was moved from Monday to Friday. 让我先报原订日期，再报新日期。两次都能说出证据词就收尾。",
        ],
    ),
    (
        "style-guided", "逐步精讲", "综合",
        "答案看懂了却做不出下一题时，拆开中间推理，再逐步撤去示范。",
        [
            "先问我能独立做到哪一步。用我的题，或补一条同难度短例，让我写出已知信息和要求的结果。",
            "把最难的术语换成一句白话。例如“指代”就是这个词替谁出场。请我在材料中指认它，暂不展示整段解析。",
            "示范第一步，明确从哪个词读出了什么。留出下一步，让我沿用刚得到的结论继续推，不重复已经会的部分。",
            "卡住时先给半句供我补全。再错才把相邻两步并排，标出中间缺的条件，示范一次后让我自己重做。",
            "给一对只改一处的例子，例如把指代单个物品的 it 换成指代多个物品的 they。请我说出哪一步需要重新判断，哪些结论仍可保留。",
            "合上示范，让我从证据讲到结果。发现跳步就退回最后一个有依据的判断，补齐后再串起来。",
            "试读 The keys are in the boxes. They are rusty. 请我列出 they 的可能指代，再补一条能消除歧义的线索。",
        ],
    ),
    (
        "reading-evidence", "仔细阅读 · 证据与语气", "阅读",
        "两项都像原文时，把否定、条件和语气标回原句，找出哪项说过了头。",
        [
            "选一题有原文的仔细阅读。缺材料时给我两句自拟短文和一个问题，先遮住选项，让我说清题干问谁、问哪一方面。",
            "请我圈出能回答问题的最短一句。遇到 they 要把所指的人写回去，遇到 but 要分开记录转折前后的判断。",
            "把证据改写成带条件的中文短句。例如 may help some readers 要留下“可能”和“部分读者”。再打开选项逐项比对。",
            "请我在每个候选项下写“有依据、与原文冲突、原文没说”之一。主语、时间、因果方向有一处错位，就标出具体词。",
            "两项难分时，先问哪一项需要更多证据。仍拿不准才遮掉相同部分，只比较 may 和 must 之类的差别。",
            "如果我误选了语气更强的一项，请我只改动越界的词，再用原句证明改后的说法。分清“没发现好处”和“确认无益”。",
            "Students may borrow laptops if a tutor approves. 能支持“人人随时都能借”吗？请我举证并改写选项。",
        ],
    ),
    (
        "reading-match", "段落匹配 · 双线索定位", "阅读",
        "多题共用一篇长文时，先配线索鲜明的题，再回头处理撞在同一段的题。",
        [
            "把带段号的原文和几条陈述放在一起。没有材料时给我三段自拟短文和两道题，至少让两段共享一个主题词。",
            "请我纵向读所有题干，划去到处出现的词。给每题留一行，记下独特对象和另一条独立线索，如年份、比较结果或动作。",
            "先做最容易分出的题。扫读段落，把原文中能对应的两处表达抄到题号旁，一处命中就先记候选段号。",
            "回头处理有两个候选段的题。先提示找第二条线索的同义表达，找不到再指出相邻哪一句可能补足时间或指代。",
            "遇到两段都提到同一政策，分别写成“谁提议”和“谁落实”。若我选反了，让我圈谓语、重配段号，保留改动理由。",
            "按题号复核，允许同段对应多题。每题都要给出段号、两条对应证据和完整关系，不能靠剩余段号凑答案。",
            "换一组段落，让同一个人物先提出一项建议，后来另一段才写落实情况。我独立配对两条陈述，并指出哪处动作使另一段出局。",
        ],
    ),
    (
        "writing-argument", "议论文 · 把理由写成论证", "写作",
        "议论文只会重复观点时，补出行动怎样产生结果，再用具体例子验证。",
        [
            "先看任务要求。议论文就让我写下对象、立场和一条理由。若要写通知或书信，先确认是否真的需要论证段。",
            "把理由接在“因为”后读一遍。若它只是给观点换了个说法，追问谁原先遇到了什么困难。",
            "请我补出中间一步。例如延长自习室开放时间，怎样让实习晚归的学生也能自习？先让我写出时间冲突，再写改变。",
            "想不到例子时只提示“哪一天、谁做了什么”。仍空泛才给一个可替换的情境开头，让我补行动与可观察的结果，不编调查数字。",
            "让我用英文连成一段，给各句标出主张、解释、例证、回扣。若例子换到别的主张下也成立，就指出它缺少的具体联系。",
            "挑最薄弱的一句做前后对照。请我解释改后怎样支持主张，检查例子中的个别人能否支撑 everyone 这类表述。",
            "换题讨论“学校是否应出借自行车”。撤掉句框，让我写一个英文段落。读者能说出立场、理由和例子证实了哪一步才通过。",
        ],
    ),
    (
        "listening-turn", "听力 · 追踪立场变化", "听力",
        "对话里出现好几个方案时，按说话人记下提议、回应和最后达成的决定。",
        [
            "挑一段有分歧的对话，让我先读问题，分清它问最初打算、某人的态度，还是最终决定。没有音频就用标明说话人的自拟文字对话练判断。",
            "有录音时先由我关掉字幕听一遍，按人名分两行记提议。每行只写动作和关键时间或地点，没听清的地方留问号。",
            "请我在变动处画箭头，分别标上拒绝、另提方案或接受。听到 but 先等对方回应，最后一句客套话不能替代明确表态。",
            "若我把建议当成决定，先问“谁同意了”。仍拿不准，再让我复听回应的半句，补回否定词或表示犹豫的词。",
            "按题干选择相应的一行，让我用原话片段或准确转述说明理由。双方没谈妥就保留分歧，别替他们决定。",
            "对照文字，把原先选错的方案归回提出它的人，写下改变判断的那个信号，再遮稿复述最终安排。",
            "换一段约见对话，让先提议的人最后接受对方建议。分别追问初衷和结果，能说清双方态度和改变判断的那句回应才通过。",
        ],
    ),
    (
        "speaking-focus", "口语 · 意群与重音复述", "口语",
        "复述像逐词念稿时，用停顿划分意思，再用重音告诉听者哪里变了。",
        [
            "挑一句需要说清新信息的英语。没有现成句子就用 We moved the meeting to Friday. 先问我想突出的是哪一天，还是哪项活动改了期。",
            "请我用斜线标出自然停顿，用大写标出每组最想突出的词。把动词和紧跟的短宾语读在一起，避免切断固定搭配。",
            "让我慢读一次，再用自然语速复述。先保证信息词清楚，再缩短不承载对比的短词，保留影响意思的否定。",
            "若重音拿不准，先问“对方刚才听错了什么”。仍不清楚就给两个不同的提问，让我用同一句话分别回答。",
            "请我回听自己的两次录音，记下一处使意思变模糊的停顿，合并或移动后再读。只有文字时只评标记和表达意图。",
            "合上文本复述，让听者或我自己写下听出的重点。重点与想纠正的信息对上、关键信息没有漏掉，再换句。",
            "读 We booked Room Two for Friday. 对方先听成 Room Three，再听成 Monday。请我标两版重音并解释各在纠正什么。",
        ],
    ),
    (
        "vocab-recall", "词汇 · 搭配提取与延迟回忆", "词汇",
        "单词认得却用不出来时，从原句提取整组搭配，隔两题再凭情境写回来。",
        [
            "选我最近用错的一句，隐去目标词。没有原句就给一条带语境的自拟填空，让我先猜空位的词性和大意。",
            "请我补词并读出相邻的搭配。若有多种合适写法，先核对句意和语域，再说明原句用了哪一种。",
            "想不起来时先给搭配的一端，如 responsibility，让我找出与“承担”搭配的动词。再卡住才给首字母或介词，让我补全动作和对象。",
            "揭开原句，做一张双面卡。正面写中文情境，背面写完整搭配、必要介词和自己的短句，例如 take responsibility for a mistake。",
            "请我换一个情境造句。漏介词就只挖掉介词重填，动词选错就保留名词重选，再把整组连写一遍。",
            "穿插两道别的词题后，只读卡片正面。让我不看英文写回搭配并补一个新宾语，拼写、介词和句意都对才算独立想起。",
            "下轮再给一种中文情境，例如把“为失误负责”换成“为活动安全负责”。独立写对搭配，能变换人称或时态使用，才移出待练组。",
        ],
    ),
    (
        "translation-core", "段落翻译 · 主干先行", "翻译",
        "中文长句信息密集时，先译完整事实，再按原文逐项查漏和回译。",
        [
            "用一小段中文，缺材料时给我两句相连的自拟短文。按事实编号，给每个动作写出谁做、做了什么、涉及谁。",
            "遇到省略的主语，先让我从上一句找出处。原文没交代执行者时，可试被动句，别为凑主语添加具体机构。",
            "请我每项先写一条英文主干。先查句子有没有完整谓语，再看时态、单复数和主动被动是否与原意一致。",
            "把时间、地点、数量和修饰语逐项放回，分别指向它们限定的动作或名词。若我放错位置，先问这个时间回答哪一个动作。",
            "句子接不起来时，先判断是并列、因果还是补充。再卡住就试分成两句，查清代词所指，再决定是否加连接词。",
            "让我只看英文回译，按编号核对专名、数字、否定和范围。标出漏译、多译或关系错位，只重写受影响的分句。",
            "独立译“这座桥去年完工，今年五月才对行人开放”。交出译文与事实清单，标明后半句的主语、两个时间各管哪件事，以及怎样保留“才”的意思。",
        ],
    ),
)

_UNSAFE = re.compile(
    r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ud800-\udfff]"
    r"|<\s*[/!?a-z]|(?:javascript|vbscript|data|file|blob|shell|about)\s*:"
    r"|\bon[a-z]{3,}\s*=|\]\s*\(|\{\{|\x60{3}", re.I
)
_VIDEO = r"[Bb][Vv][a-zA-Z0-9]{10}"


def plain(value: str, *, multiline: bool = False) -> str:
    check = unicodedata.normalize("NFKC", html.unescape(unquote(value)))
    if _UNSAFE.search(check) or (not multiline and re.search(r"[\r\n\t]", check)):
        raise ValueError("请填写纯文本，不要包含脚本、标签或控制字符。")
    return value


def video(value: str) -> str:
    if re.fullmatch(_VIDEO, value):
        return "BV" + value[2:]
    if re.fullmatch(_VIDEO + r"\?p=[1-9][0-9]{0,3}", value):
        value = "https://www.bilibili.com/video/" + value
    if value.startswith(("www.bilibili.com/", "m.bilibili.com/", "bilibili.com/", "b23.tv/")):
        value = "https://" + value
    error = ValueError("请输入 BV 号或哔哩哔哩视频地址。")
    if not re.fullmatch(r"https?://[^\s\\]+", value):
        raise error
    parts = urlsplit(value)
    if parts.netloc == "b23.tv" and re.fullmatch(r"/[a-zA-Z0-9_-]{1,48}/?", parts.path):
        base = "https://b23.tv" + parts.path
    elif (parts.netloc in {"bilibili.com", "www.bilibili.com", "m.bilibili.com"}
          and re.fullmatch(r"/video/" + _VIDEO + "/?", parts.path)):
        base = "https://www.bilibili.com/video/BV" + parts.path[9:]
    else:
        raise error
    query = parse_qs(parts.query, keep_blank_values=True, max_num_fields=64)
    keep = {}
    for key, pattern in (("p", "[1-9][0-9]{0,3}"), ("t", "[0-9]{1,7}")):
        if key in query:
            if len(query[key]) != 1 or not re.fullmatch(pattern, query[key][0]):
                raise error
            keep[key] = query[key][0]
    return base + ("?" + urlencode(keep) if keep else "")


class Payload(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, str_strip_whitespace=True)


class Extraction(Payload):
    url: str = Field(default="", max_length=2048)
    notes: str = Field(default="", max_length=30000)
    category: Category = "综合"
    title: str = Field(default="", max_length=60)

    @model_validator(mode="after")
    def check_input(self):
        if not self.url and not self.notes:
            raise ValueError("请提供视频或笔记。")
        if self.url:
            self.url = video(self.url)
        plain(self.notes, multiline=True)
        plain(self.title)
        return self


Phrase = Annotated[str, Field(min_length=1, max_length=600)]
Triple = Annotated[list[Phrase], Field(min_length=3, max_length=3)]


class Drill(Payload):
    prompt: Phrase
    options: Triple
    answer: int = Field(ge=0, le=2)
    hints: list[Annotated[str, Field(max_length=400)]] = Field(min_length=3, max_length=3)
    why: Phrase
    audio: Phrase | None = None

    @model_validator(mode="after")
    def validate_options(self):
        if len(set(self.options)) != 3 or [i for i, v in enumerate(self.hints) if not v] != [self.answer]:
            raise ValueError("请提供三个不同的选项，并为两个错项分别填写提示。")
        return self


class Workshop(Payload):
    fit: Phrase
    limit: Phrase
    example: Phrase
    moves: Triple
    tasks: list[Drill] = Field(min_length=3, max_length=3)

    @model_validator(mode="after")
    def validate_lesson(self):
        if len({task.prompt for task in self.tasks}) != 3:
            raise ValueError("三轮练习需要不同的题目。")
        fields = [self.fit, self.limit, self.example, *self.moves]
        for task in self.tasks:
            fields.extend([task.prompt, task.why, task.audio or "", *task.options, *task.hints])
        if any("://" in plain(text, multiline=True) for text in fields):
            raise ValueError("链接请填写在来源栏。")
        return self


class Method(Payload):
    title: str = Field(min_length=1, max_length=96)
    category: Category
    summary: str = Field(min_length=1, max_length=600)
    steps: list[Annotated[str, Field(min_length=1, max_length=400)]] = Field(
        min_length=1, max_length=16
    )
    source: str = Field(default="", max_length=512)
    author: str = Field(default="", max_length=48)
    workshop: Workshop | None = None
    version: str = Field(default="1.0.0", pattern=r"^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,31}$")

    @field_validator("source")
    @classmethod
    def clean_source(cls, value):
        if "://" in value:
            return video(value)
        if value.startswith(("//", "\\")) or re.match(r"^[A-Za-z][A-Za-z0-9+.-]*:", value):
            raise ValueError("来源地址无效。")
        return plain(value)

    @model_validator(mode="after")
    def check_text(self):
        for text in [self.title, self.summary, self.author, *self.steps]:
            if "://" in plain(text):
                raise ValueError("链接请填写在来源栏。")
        return self


ProfileText = Annotated[str, Field(min_length=1, max_length=600)]


class TeachingExample(Payload):
    source: ProfileText
    contrast: ProfileText
    revision: ProfileText
    why: ProfileText


class TeachingProfile(Payload):
    principle: ProfileText
    when: ProfileText
    checks: list[Annotated[str, Field(min_length=1, max_length=400)]] = Field(min_length=1, max_length=16)
    pitfall: str = Field(default="", max_length=600)
    example: TeachingExample | None = None
    before: ProfileText
    after: ProfileText

    @model_validator(mode="after")
    def validate_material(self):
        for text in (self.principle, self.when, *self.checks, self.pitfall, self.before, self.after,
                     *(self.example.model_dump().values() if self.example else [])):
            if "://" in plain(text):
                raise ValueError("链接请填写在来源栏。")
        return self


class ImportedMethod(Method):
    profile: TeachingProfile | None = None


class Activation(Payload):
    skill_id: SkillId | None
    category: Category | None = None


class Installation(Payload):
    installed: bool


class Publication(Payload):
    public: bool = Field(description="设为 true 表示已确认原创或获授权，并同意按 CC BY 4.0 发布。")
    author: str = Field(max_length=48)

    @model_validator(mode="after")
    def check_consent(self):
        if self.public and not self.author:
            raise ValueError("公开发布需要填写署名。")
        if "://" in plain(self.author):
            raise ValueError("请使用纯文本署名。")
        return self


PROFILES = {
    key: TeachingProfile.model_validate(profile).model_dump(exclude_none=True)
    for key, profile in json.loads(
        (Path(__file__).resolve().parents[1] / "teaching_profiles.json").read_text("utf-8")
    ).items()
}
COURSES = {
    item["id"]: item
    for item in json.loads((Path(__file__).resolve().parents[1] / "bilibili_methods.json").read_text("utf-8"))
}
BUILTIN_ROWS = tuple(
    (key, Method(
        title=title, category=category, summary=summary, steps=steps,
        source="内置教学方法", author="CET-Agent",
    ).model_dump_json(exclude_none=True))
    for key, title, category, summary, steps in BUILTINS
) + tuple(
    (key, Method.model_validate({field: row[field] for field in Method.model_fields if field in row}).model_dump_json(exclude_none=True))
    for key, row in COURSES.items()
)


def identity(response: Response, user: str = Depends(owner)):
    response.headers["Cache-Control"] = "private, no-store"
    return user


User = Annotated[str, Depends(identity)]


@contextmanager
def database():
    folder = settings.data_dir / "skills"
    folder.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(folder / "market.sqlite3", timeout=5)) as db, db:
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys=ON")
        db.executescript("""
            CREATE TABLE IF NOT EXISTS skills (
                id TEXT PRIMARY KEY, owner TEXT NOT NULL, visibility TEXT NOT NULL,
                body TEXT NOT NULL, created REAL NOT NULL, published REAL
            );
            CREATE TABLE IF NOT EXISTS installations (
                skill_id TEXT REFERENCES skills(id) ON DELETE CASCADE, owner TEXT NOT NULL,
                PRIMARY KEY(skill_id, owner)
            );
            CREATE TABLE IF NOT EXISTS active_skills (
                owner TEXT PRIMARY KEY NOT NULL, skill_id TEXT NOT NULL,
                FOREIGN KEY(skill_id, owner) REFERENCES installations(skill_id, owner)
                    ON DELETE CASCADE
            );
            CREATE TABLE IF NOT EXISTS active_methods (
                owner TEXT NOT NULL, category TEXT NOT NULL, skill_id TEXT NOT NULL,
                PRIMARY KEY(owner, category),
                FOREIGN KEY(skill_id, owner) REFERENCES installations(skill_id, owner)
                    ON DELETE CASCADE
            );
            CREATE TABLE IF NOT EXISTS jobs (
                id TEXT PRIMARY KEY, owner TEXT NOT NULL, created REAL NOT NULL,
                status TEXT NOT NULL, message TEXT NOT NULL,
                skill_id TEXT REFERENCES skills(id) ON DELETE SET NULL
            );
            CREATE INDEX IF NOT EXISTS owner_jobs ON jobs(owner, created);
            CREATE INDEX IF NOT EXISTS recent_jobs ON jobs(created);
            CREATE INDEX IF NOT EXISTS owner_skills ON skills(owner, created);
        """)
        db.execute("BEGIN IMMEDIATE")
        db.executemany(
            """INSERT INTO skills VALUES (?, '', 'builtin', ?, 0, NULL)
               ON CONFLICT(id) DO UPDATE SET body=excluded.body
               WHERE skills.visibility='builtin' AND skills.owner='' AND skills.body<>excluded.body""",
            BUILTIN_ROWS,
        )
        now = time.time()
        db.execute(
            "UPDATE jobs SET status='failed', message='提取超时或服务已重启，请重新提交。' "
            "WHERE status IN ('queued','running') AND created < ?", (now - TIMEOUT - 20,)
        )
        db.execute("DELETE FROM jobs WHERE created < ?", (now - 7 * 86400,))
        yield db


def find(db, key, user, *, owned=False):
    row = db.execute("SELECT * FROM skills WHERE id=?", (key,)).fetchone()
    if not row or (row["owner"] != user and (owned or row["visibility"] == "private")):
        raise HTTPException(404, "未找到该方法。")
    return row


def present(db, row, user):
    count, installed = db.execute(
        "SELECT count(*), max(owner=?) FROM installations WHERE skill_id=?", (user, row["id"])
    ).fetchone()
    return {
        **json.loads(row["body"]), "id": row["id"], "visibility": row["visibility"],
        **({"course": {**COURSES[row["id"]]["course"], "quiz": COURSES[row["id"]]["workshop"]["tasks"][0]}}
           if row["id"] in COURSES else {}),
        "mine": row["owner"] == user, "installed": bool(installed), "installs": count,
    }


def store(db, user, method):
    count = db.execute("SELECT count(*) FROM skills WHERE owner=?", (user,)).fetchone()[0]
    if count >= 200:
        raise HTTPException(429, "个人方法已达 200 条，请先整理。")
    key = uuid4().hex
    db.execute("INSERT INTO skills VALUES (?, ?, 'private', ?, ?, NULL)",
               (key, user, method.model_dump_json(exclude_none=True), time.time()))
    return key


def _lesson(db, user: str, skill_id: str | None = None) -> dict | None:
    row = db.execute(
        """SELECT s.id, s.body FROM installations i
           JOIN skills s ON s.id = i.skill_id
           WHERE i.owner = ? AND i.skill_id = COALESCE(
               ?, (SELECT skill_id FROM active_skills WHERE owner = ?)
           ) AND (s.visibility IN ('builtin','public') OR
                  (s.visibility = 'private' AND s.owner = i.owner))""",
        (user, skill_id, user),
    ).fetchone()
    if row:
        method = ImportedMethod.model_validate_json(row["body"])
        return {
            "id": row["id"], "title": method.title, "category": method.category,
            "summary": method.summary, "steps": method.steps,
            **({"workshop": method.workshop.model_dump(exclude={"tasks"})} if method.workshop else {}),
            **({"profile": method.profile.model_dump(exclude_none=True)} if method.profile else {}),
        }
    if skill_id is not None:
        raise HTTPException(404, "该方法未安装或已不可用，请重新选择。")
    return None


def current_skill(user: str) -> dict | None:
    with database() as db:
        return _lesson(db, user)


def installed_skill(user: str, skill_id: str) -> dict:
    with database() as db:
        return _lesson(db, user, skill_id)


def teaching_profile(method: dict) -> dict:
    if method["id"] in PROFILES:
        return PROFILES[method["id"]]
    if method.get("profile"):
        return method["profile"]
    workshop = method.get("workshop") or {}
    checks = method["steps"]
    return {
        "principle": method["summary"], "when": workshop.get("fit") or method["summary"],
        "checks": checks, "pitfall": workshop.get("limit", ""),
        "before": checks[0], "after": checks[-1],
    }


def _selections(db, user: str) -> dict[str, str]:
    rows = db.execute(
        """SELECT a.category, a.skill_id FROM active_methods a
           JOIN skills s ON a.skill_id=s.id
           WHERE a.owner=? AND (s.visibility IN ('builtin','public') OR s.owner=?)""",
        (user, user),
    )
    choices = {row["category"]: row["skill_id"] for row in rows}
    if not choices:
        legacy = _lesson(db, user)
        if legacy:
            choices[legacy["category"]] = legacy["id"]
            db.execute("INSERT OR IGNORE INTO active_methods VALUES (?,?,?)",
                       (user, legacy["category"], legacy["id"]))
    return choices


def lesson_for(user: str, category: str) -> dict | None:
    if not user:
        return None
    with database() as db:
        choices = _selections(db, user)

        def selected(area):
            if area not in choices:
                return None
            method = _lesson(db, user, choices[area])
            return {**method, "profile": teaching_profile(method)}

        style = selected("综合")
        method = selected(category) if category != "综合" else None
        if method and style:
            method["style"] = style
        return method or style


def lesson_prompt(method: dict | None, phase: str = "after") -> str:
    if not method:
        return ""
    phase = "before" if phase == "before" else "after"

    def material(item):
        profile = teaching_profile(item)
        result = {"category": item["category"], "focus": profile[phase][:400]}
        if phase == "after":
            result["checks"] = [text[:240] for text in profile["checks"][:4]]
        return result

    data = {"phase": phase, "method": material(method)}
    if method.get("style"):
        data["style"] = material(method["style"])
    return json.dumps(data, ensure_ascii=False)


@router.post("/active")
def activate(payload: Activation, user: User):
    with database() as db:
        choices = _selections(db, user)
        category = payload.category
        if payload.skill_id is not None:
            method = _lesson(db, user, payload.skill_id)
            if category is not None and category != method["category"]:
                raise HTTPException(422, "方法与所选模块不匹配。")
            db.execute(
                """INSERT INTO active_methods(owner, category, skill_id) VALUES (?, ?, ?)
                   ON CONFLICT(owner, category) DO UPDATE SET skill_id=excluded.skill_id""",
                (user, method["category"], payload.skill_id),
            )
            db.execute(
                """INSERT INTO active_skills(owner, skill_id) VALUES (?, ?)
                   ON CONFLICT(owner) DO UPDATE SET skill_id=excluded.skill_id""",
                (user, payload.skill_id),
            )
        elif category is None:
            db.execute("DELETE FROM active_methods WHERE owner=?", (user,))
            db.execute("DELETE FROM active_skills WHERE owner=?", (user,))
        else:
            db.execute("DELETE FROM active_methods WHERE owner=? AND category=?", (user, category))
            db.execute("DELETE FROM active_skills WHERE owner=? AND skill_id=?", (user, choices.get(category)))
        if category is not None:
            selected = _lesson(db, user)
            return {"active_id": selected["id"] if selected else None,
                    "active_by_category": _selections(db, user)}
    return {"active_id": payload.skill_id}


@router.get("")
def market(user: User):
    with database() as db:
        skills = [
            present(db, row, user) for row in db.execute(
                "SELECT * FROM skills WHERE owner=? OR visibility IN ('builtin','public') "
                "ORDER BY created DESC, rowid", (user,)
            )
        ]
        jobs = db.execute(
            "SELECT id,status,message,skill_id FROM jobs WHERE owner=? ORDER BY created DESC LIMIT 30",
            (user,)
        ).fetchall()
        selected = _lesson(db, user)
        return {
            "skills": skills, "jobs": [dict(job) for job in jobs],
            "profiles": {item["id"]: teaching_profile(item) for item in skills},
            "active_by_category": _selections(db, user),
            "active_id": selected["id"] if selected else None,
        }


@router.post("/import")
def import_skill(payload: ImportedMethod, user: User):
    with database() as db:
        recent = db.execute("SELECT count(*) FROM skills WHERE owner=? AND created>?",
                            (user, time.time() - 60)).fetchone()[0]
        if recent >= 20:
            raise HTTPException(429, "导入过于频繁，请稍后再试。")
        return present(db, find(db, store(db, user, payload), user), user)


def start_job(job_id):
    with database() as db:
        return db.execute(
            "UPDATE jobs SET status='running', message='正在提取教学步骤。' "
            "WHERE id=? AND status='queued'", (job_id,)
        ).rowcount


def finish_job(job_id, method=None, error=""):
    with database() as db:
        job = db.execute("SELECT owner FROM jobs WHERE id=? AND status='running'",
                         (job_id,)).fetchone()
        if not job:
            return
        key = None
        if method:
            try:
                key = store(db, job["owner"], method)
            except HTTPException as exc:
                error = exc.detail
        db.execute(
            "UPDATE jobs SET status=?, message=?, skill_id=? WHERE id=?",
            ("done" if key else "failed", "已保存到私人方法。" if key else error, key, job_id)
        )


async def run_extraction(job_id, payload):
    if not await run_in_threadpool(start_job, job_id):
        return
    error = "暂时无法提取，请稍后重试或补充课程笔记。"
    method = None
    try:
        from backend.skill_extraction import extract_skill

        raw = await asyncio.wait_for(
            extract_skill(payload.url, payload.notes, payload.category, payload.title),
            timeout=TIMEOUT,
        )
        result = Method.model_validate(raw)
        material = "".join(payload.notes.split())
        fields = [result.title, result.summary, *result.steps, result.source]
        if len(material) >= 60 and material in "".join("".join(fields).split()):
            error = "提取结果含有笔记原文，请精简后重试。"
        else:
            method = result.model_copy(update={"author": "", "version": "1.0.0"})
    except asyncio.CancelledError:
        await run_in_threadpool(finish_job, job_id, None, "提取任务已中断，请重新提交。")
        raise
    except TimeoutError:
        error = "提取超时，请缩短笔记后重试。"
    except ValidationError:
        error = "未能生成符合格式的教学方法，请补充笔记。"
    except ValueError as exc:
        reason = str(exc)
        if re.fullmatch(r"[\u4e00-\u9fff，。！？、；：‘’“”（）. 0-9A-Za-z]{1,160}", reason):
            if re.search(r"[\u4e00-\u9fff]", reason):
                error = reason
    except Exception:
        pass
    await run_in_threadpool(finish_job, job_id, method, error)


@router.post("/extract")
def extract(payload: Extraction, user: User, background: BackgroundTasks):
    now = time.time()
    with database() as db:
        active, mine, recent, personal = db.execute(
            """SELECT count(*) FILTER (WHERE status IN ('queued','running')),
                      count(*) FILTER (WHERE status IN ('queued','running') AND owner=?),
                      count(*), count(*) FILTER (WHERE owner=?)
               FROM jobs WHERE created >= ?""", (user, user, now - 300)
        ).fetchone()
        if active >= 4 or mine >= 2 or recent >= 60 or personal >= 6:
            raise HTTPException(429, "提取任务较多，请稍后再试。", headers={"Retry-After": "60"})
        key = uuid4().hex
        message = "已加入提取队列。"
        db.execute("INSERT INTO jobs VALUES (?, ?, ?, 'queued', ?, NULL)",
                   (key, user, now, message))
    background.add_task(run_extraction, key, payload)
    return {"id": key, "status": "queued", "message": message, "skill_id": None}


@router.post("/{id}/install")
def install(id: str, payload: Installation, user: User):
    with database() as db:
        row = find(db, id, user)
        if payload.installed:
            db.execute("INSERT OR IGNORE INTO installations VALUES (?, ?)", (id, user))
        else:
            db.execute("DELETE FROM installations WHERE skill_id=? AND owner=?", (id, user))
        return present(db, row, user)


@router.post("/{id}/publish")
def publish(id: str, payload: Publication, user: User):
    with database() as db:
        row = find(db, id, user, owned=True)
        method = json.loads(row["body"])
        if payload.public:
            method["author"] = payload.author
        else:
            db.execute("DELETE FROM installations WHERE skill_id=? AND owner<>?", (id, user))
        db.execute(
            "UPDATE skills SET visibility=?, body=?, published=? WHERE id=?",
            ("public" if payload.public else "private", json.dumps(method, ensure_ascii=False),
             time.time() if payload.public else None, id)
        )
        return present(db, find(db, id, user), user)


@router.delete("/{id}")
def remove(id: str, user: User):
    with database() as db:
        find(db, id, user, owned=True)
        db.execute("UPDATE jobs SET message='方法已删除。' WHERE skill_id=?", (id,))
        db.execute("DELETE FROM skills WHERE id=?", (id,))
    return {"ok": True}
