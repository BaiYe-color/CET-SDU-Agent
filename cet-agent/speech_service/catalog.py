# SPDX-License-Identifier: MIT
"""Original practice material; targets describe a stated context, not all English usage."""

import re

from .word_catalog import detail

EXERCISES = [
    {
        "id": "present-noun",
        "kind": "word_stress",
        "title": "PREsent · 礼物",
        "text": "present",
        "display": "PRE · sent",
        "context": "把 present 作为名词“礼物”读出，重音在第一个音节。",
        "target_index": 0,
        "syllables": ["pre", "sent"],
        "stress_index": 0,
        "pronunciation": "P R EH Z AH N T",
        "tip": "第一个音节更清楚、更充分，第二个音节放轻。",
    },
    {
        "id": "present-verb",
        "kind": "word_stress",
        "title": "preSENT · 展示",
        "text": "present",
        "display": "pre · SENT",
        "context": "把 present 作为动词“展示”读出，重音在第二个音节。",
        "target_index": 0,
        "syllables": ["pre", "sent"],
        "stress_index": 1,
        "pronunciation": "P R IH Z EH N T",
        "tip": "先轻读 pre，再把 SENT 读充分。",
    },
    {
        "id": "record-noun",
        "kind": "word_stress",
        "title": "REcord · 记录",
        "text": "record",
        "display": "RE · cord",
        "context": "作为名词“记录”，关注第一个音节。",
        "target_index": 0,
        "syllables": ["re", "cord"],
        "stress_index": 0,
        "pronunciation": "R EH K ER D",
        "tip": "先突出 RE，再自然收住 cord。",
    },
    {
        "id": "record-verb",
        "kind": "word_stress",
        "title": "reCORD · 录制",
        "text": "record",
        "display": "re · CORD",
        "context": "作为动词“录制”，关注第二个音节。",
        "target_index": 0,
        "syllables": ["re", "cord"],
        "stress_index": 1,
        "pronunciation": "R IH K AO R D",
        "tip": "前轻后重，让 CORD 的元音更充分。",
    },
    {
        "id": "focus-blue",
        "kind": "sentence_stress",
        "title": "强调颜色",
        "text": "I wanted the blue one.",
        "display": "I wanted the BLUE one.",
        "context": "对方拿来了红色的，你纠正说想要蓝色的。",
        "target_index": 3,
        "tip": "让 BLUE 成为这句话的重点，其余词自然带过。",
    },
    {
        "id": "focus-you",
        "kind": "sentence_stress",
        "title": "强调对象",
        "text": "I said you could go.",
        "display": "I said YOU could go.",
        "context": "你允许的是“你”，不是旁边的另一个人。",
        "target_index": 2,
        "tip": "用 YOU 传达对比，避免每个词都用相同力度。",
    },
    {
        "id": "focus-today",
        "kind": "sentence_stress",
        "title": "强调时间",
        "text": "We need it today.",
        "display": "We need it TODAY.",
        "context": "强调今天就要，不能等到明天。",
        "target_index": 3,
        "tip": "把重点落在 TODAY，先用正常速度读，再回听。",
    },
    {
        "id": "statement-fall",
        "kind": "intonation",
        "title": "完整陈述的收尾",
        "text": "The meeting starts at nine.",
        "display": "The meeting starts at nine. ↘",
        "context": "平静告知会议时间，并在此结束这条信息。",
        "direction": "fall",
        "tip": "保留自然重音，在最后一个意群内观察收尾下降。",
    },
    {
        "id": "confirmation-rise",
        "kind": "intonation",
        "title": "带疑问的确认",
        "text": "You are coming tomorrow?",
        "display": "You are coming tomorrow? ↗",
        "context": "你没有听清安排，带疑问地再次确认。这个练习指定上升收尾。",
        "direction": "rise",
        "tip": "让最后的确认语气有所上升，避免突然拔高。",
    },
    {
        "id": "wh-question-fall",
        "kind": "intonation",
        "title": "询问信息",
        "text": "Where do you live?",
        "display": "Where do you live? ↘",
        "context": "普通地询问住址。本题练习下降收尾；其他语境可有不同读法。",
        "direction": "fall",
        "tip": "在 LIVE 自然收尾，先听整体表达是否清楚。",
    },
    {
        "id": "pause-finish",
        "kind": "rhythm",
        "title": "条件与结果分组",
        "text": "When you finish your work, please call me.",
        "display": "When you finish your work | please call me.",
        "context": "先说条件，再说请求，在 work 后形成意群边界。",
        "boundary_after": 4,
        "tip": "按两个意群连贯读出，在 work 后短暂停顿。",
    },
    {
        "id": "pause-morning",
        "kind": "rhythm",
        "title": "时间与活动分组",
        "text": "In the morning, I usually take a walk.",
        "display": "In the morning | I usually take a walk.",
        "context": "先交代时间，再说明活动，在 morning 后形成意群边界。",
        "boundary_after": 2,
        "tip": "意群内部保持连贯，在 morning 后做一次自然分隔。",
    },
]
for key, word, syllables, stress, phones, ipa in [
    ("table", "table", ["ta", "ble"], 0, "T EY B AH L", "ˈteɪbəl"),
    ("window", "window", ["win", "dow"], 0, "W IH N D OW", "ˈwɪndoʊ"),
    ("about", "about", ["a", "bout"], 1, "AH B AW T", "əˈbaʊt"),
    ("begin", "begin", ["be", "gin"], 1, "B IH G IH N", "bɪˈgɪn"),
    ("today", "today", ["to", "day"], 1, "T AH D EY", "təˈdeɪ"),
]:
    display = " · ".join(part.upper() if i == stress else part for i, part in enumerate(syllables))
    EXERCISES.append(
        {
            "id": "stress-" + key,
            "kind": "word_stress",
            "title": display,
            "text": word,
            "display": display,
            "context": f"练习 {word}，目标重音在第 {stress + 1} 个音节。",
            "target_index": 0,
            "syllables": syllables,
            "stress_index": stress,
            "pronunciation": phones,
            "ipa": ipa,
            "tip": "让目标音节的元音读得充分，其余音节自然带过，避免只靠提高音量。",
        }
    )

for key, text, target, context in [
    ("tomorrow", "I will call you tomorrow.", 4, "纠正日期：不是今天，而是明天。"),
    ("me", "She gave me the book.", 2, "纠正接收者：她把书给了我，不是你。"),
    ("three", "We need three tickets.", 2, "纠正数量：需要三张票，不是两张。"),
    ("this", "Please use this door.", 2, "指向这扇门，而不是旁边那扇。"),
    ("red", "The red bag is mine.", 1, "区别颜色：红色的包是我的。"),
    ("only", "I only need one.", 1, "强调限制：我只需要一个。"),
]:
    parts = text.split()
    parts[target] = parts[target].upper()
    EXERCISES.append(
        {
            "id": "focus-" + key,
            "kind": "sentence_stress",
            "title": "强调 " + text.split()[target].strip("."),
            "text": text,
            "display": " ".join(parts),
            "context": context,
            "target_index": target,
            "tip": "先想清楚对比信息，让目标词突出；其余词自然连贯，不要逐词用力。",
        }
    )

for key, text, direction, context in [
    ("ready", "We are ready.", "fall", "平静报告准备完成，在这里结束信息。"),
    ("seat", "Is this your seat?", "rise", "不确定座位归属，带疑问地确认；本题练习上升。"),
    ("class", "When does the class start?", "fall", "普通地询问上课时间，本题练习下降收尾。"),
    ("already", "You finished already?", "rise", "对已经完成感到意外，带疑问确认。"),
    ("answer", "That is the final answer.", "fall", "明确告知最终答案，完整结束这条信息。"),
    ("help", "Can you help me?", "rise", "向对方请求帮助，本题指定温和上升的收尾。"),
]:
    EXERCISES.append(
        {
            "id": "intonation-" + key,
            "kind": "intonation",
            "title": text,
            "text": text,
            "display": text + (" ↗" if direction == "rise" else " ↘"),
            "context": context,
            "direction": direction,
            "tip": "在指定语境下练习收尾升降，保持舒适音域；其他语境可以有不同读法。",
        }
    )

for key, text, boundary in [
    ("rain", "If it rains, we will stay inside.", 2),
    ("lunch", "After lunch, we can discuss the plan.", 1),
    ("day", "At the end of the day, I felt tired.", 5),
    ("first", "First of all, thank you for coming.", 2),
    ("train", "Before the train leaves, check your ticket.", 3),
    ("late", "Although it was late, we kept working.", 3),
    ("report", "According to the report, sales have increased.", 3),
]:
    parts = text.split()
    parts[boundary] = parts[boundary].rstrip(",") + " |"
    EXERCISES.append(
        {
            "id": "pause-" + key,
            "kind": "rhythm",
            "title": text.split(",")[0],
            "text": text,
            "display": " ".join(parts),
            "context": "按竖线把意思组织成两个意群，意群内部保持连贯。",
            "boundary_after": boundary,
            "tip": "先连贯读好两个意群，再只调整中间的分隔；不要把每个清辅音的音高空缺都当作停顿。",
        }
    )

BY_ID = {exercise["id"]: exercise for exercise in EXERCISES}
VERSION = "english-prosody-1.0"

def resolve_exercise(exercise_id: str) -> dict | None:
    if exercise_id in BY_ID:
        return BY_ID[exercise_id]
    match = re.fullmatch(r"lex-(cet[46])-([a-z][a-z'-]{0,59})", exercise_id or "")
    if not match:
        return None
    book, word = match.groups()
    item = detail(word, book)
    if not item or book not in item["books"]:
        return None
    nuclei = [p for p in item["phoneme_tips"] if p["stress"] is not None]
    if not nuclei:
        return None
    stress = next((i for i, p in enumerate(nuclei) if p["stress"] == 1), 0)
    return {
        "id": exercise_id,
        "kind": "word_stress",
        "title": word,
        "text": word,
        "display": word,
        "context": item["zh"],
        "ipa": item.get("ipa", ""),
        "syllables": [p["ipa"] for p in nuclei],
        "stress_index": stress,
        "pronunciation": " ".join(p.rstrip("012") for p in item["phones"]),
        "tip": (f"重音在第 {stress + 1} 个音节。" if len(nuclei) > 1 else "")
        + nuclei[stress]["tip"],
        "reference_available": item["reference_available"],
    }
