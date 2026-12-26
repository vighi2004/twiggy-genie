import asyncio
import httpx
from openai import RateLimitError
from langchain_core.messages import AIMessage, HumanMessage
from langgraph.checkpoint.memory import InMemorySaver

from app.agent.conversations import ConversationManager
from app.agent.graph import build_graph
from app.backend_client.errors import BackendAuthenticationError
from app.main import create_app


class FakeBackend:
    def __init__(self):
        self.preference_calls = []

    async def validate_bearer(self, token):
        if token == "invalid":
            raise BackendAuthenticationError("INVALID_TOKEN", "rejected", status_code=401)
        if token not in {"alice-token", "bob-token"}:
            raise BackendAuthenticationError("INVALID_TOKEN", "rejected", status_code=401)
        return {"_id": "alice" if token == "alice-token" else "bob", "city": "Mumbai",
                "dietaryPreference": "veg", "allergens": ["peanut"], "defaultBudget": 400}

    async def request(self, method, path, *, bearer_token, params=None):
        self.preference_calls.append((method, path, bearer_token))
        return {"meal_label": "Lunch", "picks": [],
                "preference_summary": ({"available": True, "completed_order_count": 2,
                                         "cuisines": [{"name": "South Indian", "orders": 2}]}
                                        if not params or params.get("personalization_enabled") == "true"
                                        else {"available": False})}


class DelayedModel:
    def __init__(self):
        self.active = 0
        self.max_active = 0
        self.calls = 0
        self.prompts = []

    async def ainvoke(self, messages):
        self.calls += 1
        self.prompts.append(messages)
        self.active += 1
        self.max_active = max(self.max_active, self.active)
        await asyncio.sleep(0.02)
        latest = next(item.content for item in reversed(messages) if isinstance(item, HumanMessage))
        self.active -= 1
        return AIMessage(content=f"Echo: {latest}")


def build_test_app():
    checkpointer = InMemorySaver()
    model = DelayedModel()
    manager = ConversationManager(build_graph(model, checkpointer=checkpointer), checkpointer)
    app = create_app(FakeBackend(), manager)
    app.state.backend_api_client = FakeBackend()
    app.state.conversation_manager = manager
    return app, model


def test_conversation_http_lifecycle_and_owner_isolation():
    app, _ = build_test_app()
    async def exercise():
      async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        unauthenticated = await client.post("/api/conversations", json={"message": "hello"})
        assert unauthenticated.status_code == 401
        invalid = await client.post("/api/conversations", headers={"Authorization": "Bearer invalid"},
                              json={"message": "hello"})
        assert invalid.status_code == 401
        created = await client.post("/api/conversations", headers={"Authorization": "Bearer alice-token"},
                              json={"message": "hello"})
        assert created.status_code == 200
        body = created.json()
        conversation_id = body["conversation_id"]
        assert body["assistant_message"] == "Echo: hello"
        assert body["status"] == "ready"
        assert "owner_id" not in body

        sent = await client.post(f"/api/conversations/{conversation_id}/messages",
                           headers={"Authorization": "Bearer alice-token"}, json={"message": "again"})
        assert sent.json()["assistant_message"] == "Echo: again"
        history = await client.get(f"/api/conversations/{conversation_id}",
                             headers={"Authorization": "Bearer alice-token"})
        assert [item["content"] for item in history.json()["messages"]] == ["hello", "Echo: hello", "again", "Echo: again"]

        foreign = await client.get(f"/api/conversations/{conversation_id}",
                             headers={"Authorization": "Bearer bob-token"})
        assert foreign.status_code == 404
        reset_foreign = await client.delete(f"/api/conversations/{conversation_id}",
                                      headers={"Authorization": "Bearer bob-token"})
        assert reset_foreign.status_code == 404
        reset = await client.delete(f"/api/conversations/{conversation_id}",
                              headers={"Authorization": "Bearer alice-token"})
        assert reset.status_code == 200 and reset.json()["status"] == "reset"
        missing = await client.get(f"/api/conversations/{conversation_id}",
                             headers={"Authorization": "Bearer alice-token"})
        assert missing.status_code == 404
    asyncio.run(exercise())


def test_authenticated_stream_replays_same_request_without_reinvoking_graph():
    app, model = build_test_app()
    request_id = "d0ea4f5e-a7c2-4b1b-bc63-75667b252b0c"

    async def exercise():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            denied = await client.post("/api/conversations/stream", json={"message": "hello", "request_id": request_id})
            assert denied.status_code == 401
            headers = {"Authorization": "Bearer alice-token", "Accept": "text/event-stream"}
            payload = {"message": "hello", "request_id": request_id}
            first = await client.post("/api/conversations/stream", headers=headers, json=payload)
            second = await client.post("/api/conversations/stream", headers=headers, json=payload)
            assert first.status_code == second.status_code == 200
            assert first.headers["content-type"].startswith("text/event-stream")
            assert "event: request_started" in first.text
            assert "event: final_response" in first.text
            assert "Echo: hello" in first.text
            assert second.text == first.text
            assert model.calls == 1
            conflict = await client.post("/api/conversations/stream", headers=headers,
                                         json={"message": "different", "request_id": request_id})
            assert conflict.status_code == 409
            assert conflict.json()["error"]["code"] == "REQUEST_ID_REUSED"

    asyncio.run(exercise())


def test_stream_accepts_english_hinglish_and_hindi_from_typed_and_voice_drafts():
    app, model = build_test_app()
    examples = [
        "Suggest something I usually like.",
        "Mujhe ek veg dosa chahiye.",
        "मुझे शाकाहारी डोसा चाहिए।",
    ]

    async def exercise():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            headers = {"Authorization": "Bearer alice-token", "Accept": "text/event-stream"}
            for text in examples:
                # Voice recognition only fills the same editable draft; both origins submit the same schema.
                for origin in ("typed", "voice"):
                    request_id = str(uuid.uuid4())
                    response = await client.post("/api/conversations/stream", headers=headers,
                                                 json={"message": text, "request_id": request_id})
                    assert response.status_code == 200, (origin, text, response.text)
                    assert "event: final_response" in response.text
                    assert f'"assistant_message":"Echo: {text}"' in response.text
            assert model.calls == 6

    import uuid
    asyncio.run(exercise())


def test_stream_validation_error_is_sanitized_and_reports_http_400():
    app, _ = build_test_app()

    async def exercise():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            response = await client.post(
                "/api/conversations/stream",
                headers={"Authorization": "Bearer alice-token"},
                json={"message": "नमस्ते", "request_id": "d0ea4f5e-a7c2-4b1b-bc63-75667b252b0c",
                      "personalization_enabled": "true"},
            )
            assert response.status_code == 400
            assert response.json() == {"error": {"code": "INVALID_INPUT", "message": "Request input is invalid."}}
            assert "personalization_enabled" not in response.text

    asyncio.run(exercise())


def test_response_language_header_is_a_bounded_turn_hint_and_part_of_replay_identity():
    import uuid
    app, model = build_test_app()

    async def exercise():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            headers = {"Authorization": "Bearer alice-token", "Accept": "text/event-stream",
                       "X-Genie-Response-Language": "hi-IN"}
            first = await client.post("/api/conversations/stream", headers=headers,
                                      json={"message": "Mujhe dosa suggest karo", "request_id": str(uuid.uuid4())})
            assert first.status_code == 200
            assert "Hindi in Devanagari script" in model.prompts[0][0].content
            assert '"city":"Mumbai"' in model.prompts[0][0].content
            assert '"diet":"veg"' in model.prompts[0][0].content
            assert '"allergens":["peanut"]' in model.prompts[0][0].content
            assert '"budget":400' in model.prompts[0][0].content
            assert "deliveryAddresses" not in model.prompts[0][0].content
            english_headers = {**headers, "X-Genie-Response-Language": "en-IN"}
            second = await client.post("/api/conversations/stream", headers=english_headers,
                                       json={"message": "Suggest a dosa", "request_id": str(uuid.uuid4())})
            assert second.status_code == 200
            assert "Response-language preference for this turn: answer in English." in model.prompts[1][0].content

    asyncio.run(exercise())


def test_stream_followup_requires_valid_conversation_id_and_accepts_unicode_text():
    app, _ = build_test_app()

    async def exercise():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            headers = {"Authorization": "Bearer alice-token", "Accept": "text/event-stream"}
            first = await client.post("/api/conversations/stream", headers=headers,
                                      json={"message": "Hello", "request_id": str(uuid.uuid4())})
            assert first.status_code == 200
            body = json.loads(first.text.split("event: final_response\ndata: ", 1)[1].split("\n", 1)[0])
            conversation_id = body["result"]["conversation_id"]
            assert uuid.UUID(conversation_id)
            followup = await client.post(f"/api/conversations/{conversation_id}/messages/stream", headers=headers,
                                         json={"message": "मुझे कुछ सुझाओ", "request_id": str(uuid.uuid4())})
            assert followup.status_code == 200
            assert "Echo: मुझे कुछ सुझाओ" in followup.text

    import json
    import uuid
    asyncio.run(exercise())


def test_personalization_backend_read_is_relevant_only_and_can_be_disabled():
    app, model = build_test_app()
    backend = app.state.backend_api_client

    async def exercise():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            headers = {"Authorization": "Bearer alice-token"}
            ordinary = await client.post("/api/conversations", headers=headers, json={"message": "Find dinner"})
            opted_out = await client.post("/api/conversations", headers=headers,
                                          json={"message": "Recommend my favorite cuisine", "personalization_enabled": False})
            personalized = await client.post("/api/conversations", headers=headers,
                                             json={"message": "Mera favourite khana suggest karo"})
            assert ordinary.status_code == opted_out.status_code == personalized.status_code == 200
            assert backend.preference_calls == [("GET", "/api/recommendations/time-aware", "alice-token"),
                                                ("GET", "/api/recommendations/time-aware", "alice-token")]
            assert "South Indian" in model.prompts[-1][0].content
            assert "South Indian" not in model.prompts[0][0].content
            assert "South Indian" not in model.prompts[1][0].content

    asyncio.run(exercise())
def test_conversation_http_rejects_invalid_input_and_serializes_concurrent_turns():
    app, model = build_test_app()
    async def exercise():
      async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        headers = {"Authorization": "Bearer alice-token"}
        invalid = await client.post("/api/conversations", headers=headers,
                              json={"message": "hello", "user_id": "bob"})
        assert invalid.status_code == 400
        created = await client.post("/api/conversations", headers=headers, json={"message": "first"})
        created = created.json()
        conversation_id = created["conversation_id"]

        async def concurrent_requests():
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client_async:
                async def send(message):
                    return await client_async.post(
                        f"/api/conversations/{conversation_id}/messages", headers=headers,
                        json={"message": message},
                    )
                return await asyncio.gather(send("second"), send("third"))

        responses = await concurrent_requests()
        assert all(response.status_code == 200 for response in responses)
        assert model.max_active == 1
        history = (await client.get(f"/api/conversations/{conversation_id}", headers=headers)).json()
        assert len(history["messages"]) == 6
    asyncio.run(exercise())


def test_provider_rate_limit_is_a_structured_http_error():
    class LimitedModel:
        async def ainvoke(self, _messages):
            raise RateLimitError("private provider response", response=httpx.Response(
                429, request=httpx.Request("POST", "https://provider.invalid")
            ), body=None)

    checkpointer = InMemorySaver()
    manager = ConversationManager(build_graph(LimitedModel(), checkpointer=checkpointer), checkpointer)
    app = create_app(FakeBackend(), manager)
    app.state.backend_api_client = FakeBackend()
    app.state.conversation_manager = manager

    async def exercise():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            response = await client.post("/api/conversations", headers={"Authorization": "Bearer alice-token"},
                                         json={"message": "hello"})
            assert response.status_code == 429
            assert response.json()["error"]["code"] == "LLM_RATE_LIMITED"
            assert "private provider response" not in response.text

    asyncio.run(exercise())


def test_input_budget_failure_has_specific_http_status_and_code():
    checkpointer = InMemorySaver()
    manager = ConversationManager(build_graph(DelayedModel(), checkpointer=checkpointer,
                                              input_token_budget=1024), checkpointer)
    app = create_app(FakeBackend(), manager)
    app.state.backend_api_client = FakeBackend()
    app.state.conversation_manager = manager

    async def exercise():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            response = await client.post("/api/conversations", headers={"Authorization": "Bearer alice-token"},
                                         json={"message": "menu context " * 250})
            assert response.status_code == 413
            assert response.json()["error"]["code"] == "LLM_INPUT_BUDGET_EXCEEDED"
            assert response.json()["metrics"]["estimated_input_tokens"] > 1024

    asyncio.run(exercise())
