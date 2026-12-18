import json

from backend.api import skills


CORE = {
    "style-socratic", "style-exam", "style-guided", "reading-evidence", "reading-match",
    "writing-argument", "listening-turn", "speaking-focus", "vocab-recall", "translation-core",
}
COURSE_PROGRESS = {
    "bili-liu-paraphrase": ("刘晓艳", "BV13XEE6sE9v/", "BAC"),
    "bili-liang-rephrase": ("梁伟", "BV19rVf6xEYS/", "CBA"),
    "bili-laowai-match": ("教过老外的英文老师", "BV1cLEh6uELa/", "ACB"),
    "bili-kaoya-context": ("烤鸭TV", "BV1vmLp6YEvM/", "BCA"),
    "bili-liu-bank": ("刘晓艳", "BV1gBUVByExd/?p=4", "BAC"),
    "bili-liang-locate": ("梁伟", "BV1qX9LB6EvL/", "CAB"),
    "bili-laowai-translation": ("教过老外的英文老师", "BV1ppnb6kEyD/?p=1", "ACB"),
    "bili-kaoya-synonyms": ("烤鸭TV", "BV1q64y1T7ux/", "CBA"),
    "bili-laowai-evidence": ("教过老外的英文老师", "BV1peGL6JESE/?p=22", "BAC"),
    "bili-shi-functions": ("石雷鹏", "BV1GhDyBBEPG/", "ABC"),
    "bili-tian-grammar": ("田静", "BV1mC4y1p7Fh/?p=2", "BAC"),
    "bili-ruisi-shadow": ("我是瑞斯拜", "BV19y4y1g7th/?p=2", "CBA"),
    "bili-bage-affixes": ("八哥smilebar", "BV1Hi4y1Q7XN/", "BCA"),
    "bili-roy-predict": ("Roy大表哥", "BV14T4y1q7NN/", "ACB"),
    "bili-gavin-link": ("叶豪Gavin", "BV1QU9DBcETv/", "BAB"),
    "bili-fangyi-reorder": ("英语方译", "BV1UoJ4zoEtx/", "ABC"),
    "bili-sander-evidence": ("英文写作sander", "BV1T4nUzQEEF/", "CAB"),
    "bili-helen-pair": ("大学英语老师Helen01", "BV1TRdbBeEPX/", "BCA"),
    "bili-yixiao-repeat": ("四六级一笑而过", "BV1nZ4y1z72U/?p=2", "CBA"),
    "bili-liu-words": ("刘晓艳", "BV1oYiDBbEsb/?p=2", "BAC"),
}
CATALOG = CORE | COURSE_PROGRESS.keys()


def test_builtin_plans_are_distinct_and_portable():
    rows = dict(skills.BUILTIN_ROWS)
    assert len(rows) == len(skills.BUILTIN_ROWS)
    assert CATALOG <= rows.keys()
    seen = set()
    for key in sorted(CATALOG):
        method = skills.Method.model_validate_json(rows[key])
        assert method.author == "CET-Agent"
        assert len(method.steps) >= 5, key
        assert len(set(method.steps)) == len(method.steps), key
        assert tuple(method.steps) not in seen, key
        seen.add(tuple(method.steps))
        if key in CORE:
            assert method.source == "内置教学方法"
            assert "workshop" not in json.loads(rows[key])
        else:
            original = skills.COURSES[key]
            assert method.model_dump(exclude_none=True) == {
                field: original[field] for field in skills.Method.model_fields if field in original
            }, key


def test_course_links_and_saved_answer_positions():
    for key, (teacher, video, answers) in COURSE_PROGRESS.items():
        item = skills.COURSES[key]
        assert item["course"]["teacher"] == teacher
        assert item["source"] == f"https://www.bilibili.com/video/{video}"
        assert bool(item["course"]["part"]) == ("?p=" in video)
        drills = item["workshop"]["tasks"]
        assert "".join("ABC"[task["answer"]] for task in drills) == answers, key


def test_workshop_feedback_and_listening_material():
    rows = dict(skills.BUILTIN_ROWS)
    prompts = set()
    examples = set()
    for key in COURSE_PROGRESS:
        method = skills.Method.model_validate_json(rows[key])
        workshop = method.workshop
        assert workshop is not None
        assert workshop.fit != workshop.limit
        assert workshop.example not in examples, key
        examples.add(workshop.example)
        assert len(set(workshop.moves)) == 3
        for task in workshop.tasks:
            assert task.prompt not in prompts, key
            prompts.add(task.prompt)
            assert len(set(task.hints)) == 3
            assert task.hints[task.answer] == ""
            assert task.why not in task.hints
            if method.category == "听力":
                assert task.audio and task.audio not in task.prompt, key


def test_installed_plans_keep_drills_in_the_market(tmp_path, monkeypatch):
    monkeypatch.setattr(skills.settings, "data_dir", tmp_path)
    with skills.database() as db:
        db.executemany(
            "INSERT INTO installations(skill_id, owner) VALUES (?, ?)",
            [(key, "learner") for key in CATALOG],
        )
        for key in CATALOG:
            item = skills.present(db, skills.find(db, key, "learner"), "learner")
            assert item["installed"] and item["visibility"] == "builtin"
            fields = ("id", "title", "category", "summary", "steps")
            expected = {field: item[field] for field in fields}
            if key in COURSE_PROGRESS:
                workshop = item["workshop"]
                assert item["course"]["quiz"] == workshop["tasks"][0]
                expected["workshop"] = {
                    field: workshop[field] for field in ("fit", "limit", "example", "moves")
                }
            assert skills._lesson(db, "learner", key) == expected, key
