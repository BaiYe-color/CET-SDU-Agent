import json
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import HTTPException

from backend.api import listening_evidence as api, skills
from backend.listening import evidence


@pytest.mark.asyncio
async def test_listening_method_is_post_reveal_scoped_and_does_not_change_the_grade(monkeypatch):
    transcript = "Anna wanted tea, but she chose coffee."
    attempt = SimpleNamespace(source="exam", passage_id=7)
    row = {"q_no": 8, "user_answer": "A", "answer": "B", "is_correct": False}
    result = {"revealed": False, "questions": [row], "score": 0}
    q = SimpleNamespace(q_no=8, stem="What did Anna choose?", answer="B",
                        options_json=json.dumps({"A": "Tea", "B": "Coffee"}))
    passage = SimpleNamespace(id=7, transcript=transcript)
    cache = {}
    methods = []
    requests = []

    class Session:
        async def get(self, model, key):
            return attempt if model is api.ListeningAttempt else cache.get(key)

        def add(self, value):
            cache[value.id] = value

        async def commit(self):
            pass

    class Client:
        async def stream(self, *, messages, system):
            requests.append(json.loads(messages[0]["content"]))
            yield json.dumps({"sentence_ids": [1], "reason": "but 后的 chose 表示最终选择。"})

    active = {"id": "listening-turn"}

    def lesson(user, category):
        methods.append((user, category))
        return active

    monkeypatch.setattr(api, "public_attempt", AsyncMock(return_value=result))
    monkeypatch.setattr(api, "material", AsyncMock(return_value=(passage, [q])))
    monkeypatch.setattr(evidence, "get_llm_client", Client)
    monkeypatch.setattr(skills, "lesson_for", lesson)
    monkeypatch.setattr(skills, "lesson_prompt", lambda method, phase: phase + "/" + method["id"])
    session = Session()
    with pytest.raises(HTTPException) as caught:
        await api.locate("attempt", 8, session, "alice")
    assert caught.value.status_code == 409 and not methods and not requests
    result["revealed"] = True
    initial = await api.locate("attempt", 8, session, "alice")
    assert initial["spans"][0]["text"] == transcript
    assert await api.locate("attempt", 8, session, "alice") == initial
    assert len(requests) == 1
    await api.locate("attempt", 8, session, "bob")
    active["id"] = "bili-roy-predict"
    await api.locate("attempt", 8, session, "alice")
    active = None
    await api.locate("attempt", 8, session, "alice")
    assert [item.get("review_guidance") for item in requests] == [
        "after/listening-turn", "after/listening-turn", "after/bili-roy-predict", None,
    ]
    assert all(category == "听力" for _, category in methods)
    assert all(item["question"]["correct_answer"] == "B" and item["question"]["user_answer"] == "A"
               for item in requests)
    assert "alice" not in json.dumps(requests) and "bob" not in json.dumps(requests)
    assert all("review_guidance" not in value.data_json for value in cache.values())
    assert result["score"] == 0 and row["answer"] == "B" and not row["is_correct"]
