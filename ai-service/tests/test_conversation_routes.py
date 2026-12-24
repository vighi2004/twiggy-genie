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
    async def validate_bearer(self, token):
        if token == "invalid":
            raise BackendAuthenticationError("INVALID_TOKEN", "rejected", status_code=401)
        if token not in {"alice-token", "bob-token"}:
            raise BackendAuthenticationError("INVALID_TOKEN", "rejected", status_code=401)
        return {"_id": "alice" if token == "alice-token" else "bob"}


class DelayedModel:
    def __init__(self):
        self.active = 0
        self.max_active = 0

    async def ainvoke(self, messages):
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
