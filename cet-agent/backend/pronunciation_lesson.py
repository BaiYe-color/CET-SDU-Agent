from __future__ import annotations

import math
import re


_STRESS = {
    "focus-blue": ("想要的是哪种颜色？", "I WANTED the blue one.", "轻读 the，双唇收圆，把 BLUE 的 /uː/ 稍稍留长。接着读 one，声音自然收下去，两个词之间不断气。", "是颜色，还是“想要”这个动作"),
    "focus-you": ("谁可以走？", "I said you could GO.", "让 said 很快接到 YOU，圆唇把 /uː/ 读足。把 could 读短，紧接着说 go，重拍留给 YOU。", "是谁获准离开，还是做什么"),
    "focus-today": ("什么时候要？", "We NEED it today.", "把 need it 连起来，today 的第一个音节轻短，把重拍落在 DAY 的 /eɪ/ 上，再自然收音。", "是今天要，还是强调需要"),
    "focus-tomorrow": ("哪天打电话？", "I will CALL you tomorrow.", "把 call you 连起来，tomorrow 的重拍落在中间音节 MOR。起头轻快，最后一个音节放松收住。", "是明天，还是打电话这个动作"),
    "focus-me": ("书交给了谁？", "She gave me the BOOK.", "把 gave 接到 ME，把 /iː/ 留足，the book 顺着读下去。别在 ME 后停下来等下一拍。", "是收书的人，还是书本身"),
    "focus-three": ("要几张票？", "We need three TICKETS.", "先轻轻送出 three 开头的气流，接上 /r/，把重拍落在 /iː/ 上。tickets 读清楚，音量收一点。", "是数量，还是要买的东西"),
    "focus-this": ("该走哪扇门？", "Please use this DOOR.", "把 use 和 THIS 连起来，在 THIS 的元音上轻点一下，再把 door 顺势带出，不在两词间换气。", "是哪一扇门，还是“门”这个词"),
    "focus-red": ("哪个颜色的包？", "The red BAG is mine.", "轻读 the，把 RED 的元音读清楚。舌尖收住词尾后接 bag，不在两个词中间多加一个元音。", "是颜色，还是“包”这个词"),
    "focus-only": ("想强调哪个限制？", "I only need ONE.", "把 I 轻快地接到 ONLY，在第一个音节上拉开轻重，第二个音节直接连向 need，句末的 one 放轻。", "是“只需要”，还是数量“一”"),
}

_TAIL = {
    "statement-fall": ("在 nine 的 /aɪ/ 上平稳往下走，用 /n/ 收住。把下降留在元音上，保留尾音。", "听起来像在告知开会时间，还是在等对方确认？"),
    "confirmation-rise": ("在 tomorrow 的 MOR 上站稳重拍，最后的 ROW 比它稍高。尾音向上走时保持音量平稳。", "对方能听出你在等他确认明天的安排吗？"),
    "wh-question-fall": ("把 do you 连轻，重拍放在 live。让 /ɪ/ 往下走，轻轻保留词末的 /v/。", "听着像自然地问住址吗？最后还有没有突然抬高？"),
    "intonation-ready": ("在 ready 的第一个音节落下重拍，第二个音节低一点、轻一点，完整收音。", "听着像已经准备好了，还是在确认准备好了没有？"),
    "intonation-seat": ("轻快连读 this your，把升幅留给 seat 的 /iː/，先升完再收住 /t/。", "听起来像在等对方回答座位归属吗？"),
    "intonation-class": ("把 the class 连起来，让 start 的元音从稍高处往下收，最后再收住辅音。", "听起来像在问上课时间吗？尾音有没有为了提问又抬起来？"),
    "intonation-already": ("把重拍放在 already 的 REA 上，让最后的 DY 稍稍抬高，前面的 finished 照常读。", "有没有读出意外、想再确认的语气？"),
    "intonation-answer": ("把 final answer 连起来，在 answer 的重读音节上向下走，末音节轻收。", "听起来像已经给出最终答复了吗？"),
    "intonation-help": ("把 can you 读轻，help 落稳，me 的 /iː/ 略向上走，避免临到最后才突然加大音量。", "是否留出了请对方回应的语气？"),
}

_GROUPS = {
    "pause-finish": ("条件", "请求"), "pause-morning": ("时间", "活动"),
    "pause-rain": ("条件", "结果"), "pause-lunch": ("时间", "安排"),
    "pause-day": ("时间", "感受"), "pause-first": ("开场", "致谢"),
    "pause-train": ("时间限制", "提醒"), "pause-late": ("让步", "转折"),
    "pause-report": ("消息来源", "结论"),
}

_AXIS = {
    "target": "对照题目的语境跟读，听重点落在哪个词上。",
    "contour": "先闭口哼出示范的整条旋律，再用同样的高低起伏读出原句。",
    "direction": "边听边用手指画出转折，再带词读一遍，听转弯的位置有没有跟上。",
    "range": "先轻哼句里最高和最低的两个音，再把中间的词连起来，保持自己的自然音区。",
    "ending": "把最后三个词连起来，先听末词的元音如何收住，再从句首接一遍。",
    "energy": "先轻读周围的词，保持重点词清晰，回听时找出最先听到的重拍。",
    "dynamics": "保持与麦克风的距离，只改变轻读词的力度，再回听重拍是否更鲜明。",
    "timing": "跟示范轻拍重音，拍与拍之间的词连起来说，别给每个词平均分配时间。",
    "pace": "和示范同时起读，听哪一处开始抢拍或落后，再把那部分连回整句。",
    "pause": "按意思分组，组内连贯，组间轻收一下。回听时辨认哪里换了意思。",
}


def focus_script(exercise):
    text = exercise.get("text", "")
    words = text.rstrip(".?!").split()
    kind = exercise["kind"]
    n = len(words)
    if kind == "sentence_stress":
        i = exercise.get("target_index", -1)
        if not 0 <= i < n:
            return
        word = words[i].upper()
        words[i] = word
        chunk = " ".join(words[max(0, min(i - 1, n - 3)):i + 2])
        contrast = _STRESS.get(exercise.get("id"))
        if contrast:
            question, alternative, motion, meaning = contrast
            return {
                "title": question, "phrase": chunk, "anchor": word,
                "model": exercise["display"],
                "contrast": f"先读「{alternative}」，再读「{exercise['display']}」。两遍保持同样的音量，只移动重拍。",
                "move": f"连读「{chunk}」。{motion}",
                "repeat": f"把「{chunk}」放回整句。读到 {word} 时轻敲一下桌面，其余词顺着这一拍带过。再放下手，按原速读一遍。",
                "check": f"遮住文字回听。最突出的{meaning}？如果 {word} 没有跳出来，先把邻近的词读轻一点，再听一遍。",
            }
    if kind == "intonation" and n:
        word = words[-1]
        chunk = " ".join(words[-3:])
        rise = exercise.get("direction") == "rise"
        turn, other = ("上扬", "下落") if rise else ("下落", "上扬")
        move, check = _TAIL.get(exercise.get("id"), (exercise.get("tip", ""), "能听出句尾的变化吗？"))
        return {
            "title": f"在 {word} 上{turn}", "phrase": chunk, "anchor": word,
            "model": exercise["display"],
            "contrast": f"把「{chunk}」哼两遍。第一遍在 {word} 上{other}，第二遍改为{turn}。比较两种语气，保留第二种。",
            "move": move,
            "repeat": f"按原速读「{text}」。前面照常说，读到 {word} 再用手带着尾音{turn}，接着去掉手势复读。",
            "check": f"回听「{chunk}」。{check} 如果只听到声音变响，先减小音量，单独哼出音高变化。",
        }
    i = exercise.get("boundary_after", -1)
    if kind == "rhythm" and 0 <= i < n - 1:
        left = " ".join(words[:i + 1]).rstrip(",")
        right = " ".join(words[i+1:])
        before, after = _GROUPS.get(exercise.get("id"), ("前半句", "后半句"))
        pair = f"{words[i].rstrip(',')} | {words[i+1]}"
        return {
            "title": f"分开{before}和{after}", "phrase": pair, "anchor": pair,
            "model": exercise["display"],
            "contrast": f"先把「{left}」一口气说完，再单独说「{right}」。前一组说{before}，后一组说{after}。",
            "move": f"连读「{pair}」。略收住左边的词，右边的词重新起拍，中间留一道轻微的分界。",
            "repeat": f"手掌向前划一下，读「{left}」，再划一下，接「{right}」。放下手，把两个意群连成一句。",
            "check": f"闭眼回听，能听出{before}在哪儿结束、{after}从哪儿开始吗？如果听起来像两句，缩短中间的等待。若粘在一起，把前一组的尾音留长一点。",
        }


def retry_move(reason, exercise):
    words = exercise.get("text", "").strip(".?!").split()
    bounds = f"从「{words[0]}」到「{words[-1]}」" if words else "从句首到句尾"
    if re.search("削波|过载", reason):
        return "把麦克风稍微移远，先试读最响的一处，回放没有破音后再录整句。"
    if re.search("静音|音量偏低|声音太小|没有可用的声音|silent", reason, re.I):
        return f"先试读开头的「{' '.join(words[:2])}」，回听确认麦克风收到了自己的声音，再{bounds}完整录一遍。"
    if re.search("跳变|倍频|音高范围|音高不足|音高帧|基频", reason):
        return "先用平时说话的音调读，保持元音连续。回听清楚但曲线仍断开时，检查音高上下限，再分析原录音。"
    if re.search("解码|格式|文件", reason):
        return "先播放原文件确认能听见人声，改用 WAV 文件，或直接在练习页录下整句。"
    if re.search("参照|示范|参数不同", reason):
        return "换回同题示范，保持两次分析的音高范围一致，再比较相同位置。"
    if re.search("服务|超时|未完成分析|重启|中断|稍后", reason):
        return "保留原录音。服务恢复后直接重新分析，这次可以先跟着示范练习。"
    return f"回听录音，确认{bounds}都能听清。首尾被截断时，把选区向外拖。若首尾都在，试着去掉旁人的声音和重复起读。"


def _acoustic_line(result, reason):
    if not result:
        return ""
    features = result.get("features") or {}
    selection = result.get("selection") or {}
    span = selection.get("end_s", 0) - selection.get("start_s", 0)
    parts = [f"选区 {span:.2f} 秒"] if span > 0 else []
    low, high = features.get("f0_p10_hz"), features.get("f0_p90_hz")
    if low and high and not (result.get("quality") or {}).get("octave_jumps"):
        parts.append(f"音高约 {low:g} Hz" if abs(high - low) < .1 else f"主要音高区间 {low:g}–{high:g} Hz")
    level = features.get("intensity_range_db")
    if level is not None:
        parts.append(f"强度跨度 {level:g} dB")
    return "，".join(parts) + "。" if parts else reason


def _clip(facts):
    clips = []
    for fact in facts:
        a, b = fact.get("start_s"), fact.get("end_s")
        if not all(isinstance(t, (int, float)) and math.isfinite(t) for t in (a, b)) or not 0 <= a < b:
            continue
        if not any(c["start_s"] == a and c["end_s"] == b for c in clips):
            clips.append({key: fact[key] for key in ("start_s", "end_s", "location") if key in fact})
    return clips[:2]

def sentence_steps(exercise, reason="", motion="", check="", topic="target"):
    script = focus_script(exercise)
    if not script:
        return []
    if reason:
        return [retry_move(reason, exercise), script["move"], script["repeat"], script["check"]]
    if topic == "target":
        return [script["contrast"], script["move"], script["repeat"], script["check"]]
    return [motion, script["move"], script["repeat"], check]


def contrast_pair(exercise, result):
    if exercise["kind"] != "sentence_stress" or not result or not exercise.get("text") or "target_index" not in exercise:
        return
    units = result.get("words") or []
    text = exercise["text"].rstrip(".?!").split()
    index = exercise["target_index"]
    if len(text) < 2 or len(units) != len(text) or not 0 <= index < len(text):
        return
    if not all(isinstance(w.get("energy_dbfs"), (int, float)) and math.isfinite(w["energy_dbfs"])
               and w.get("text", "").lower() == t.lower() for t, w in zip(text, units)):
        return
    other = max((n for n in range(len(text)) if n != index), key=lambda n: units[n]["energy_dbfs"])
    gap = units[other]["energy_dbfs"] - units[index]["energy_dbfs"]
    if gap <= -.5:
        return
    name = text[other]
    target = text[index].upper()
    fragment = " ".join(target if n == index else t for n, t in enumerate(text)
                        if min(index, other) <= n <= max(index, other))
    return {
        "text": (f"「{name}」比 {target} 高 {gap:.1f} dB。" if gap >= .5 else f"「{name}」和 {target} 几乎一样响。"),
        "move": f"先读「{fragment}」，把 {name} 放轻，{target} 保持原来的音量。然后读完整句，听这两个词的轻重有没有拉开。",
        "start_s": units[min(index, other)].get("start_s"),
        "end_s": units[max(index, other)].get("end_s"),
        "location": fragment,
    }


def _target_fact(exercise, result):
    metrics = (result or {}).get("metrics") or []
    m = next((x for x in metrics if x.get("code") in ("sentence_stress", "intonation", "phrase_boundary")), None)
    if not m or m.get("state") == "uncertain" or m.get("value") is None:
        return ""
    value = m["value"]
    words = exercise.get("text", "").rstrip(".?!").split()
    if m["code"] == "sentence_stress":
        i = exercise["target_index"]
        target = words[i].upper()
        relation = ("与全句各词的中位数相同" if value == 0 else
                    f"比全句各词的中位数{'高' if value > 0 else '低'} {abs(value):.1f} dB")
        summary = f"{target} 的能量{relation}。"
        pair = contrast_pair(exercise, result)
        return summary + (pair["text"] if pair and m["state"] != "matched" else "")
    if m["code"] == "intonation":
        change = "基本持平" if value == 0 else f"{'上升' if value > 0 else '下降'}了 {abs(value):g} 个半音"
        return f"末词 {words[-1]} 的音高{change}。这句要用{'上扬' if exercise['direction'] == 'rise' else '下降'}的尾音。"
    i = exercise["boundary_after"]
    return f"「{words[i].rstrip(',')}」到「{words[i+1]}」之间相隔 {round(value * 1000)} 毫秒。"
