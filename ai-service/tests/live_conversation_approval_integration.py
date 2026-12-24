"""Mocked-model conversation approval flow against local MCP HTTP and real Express/Atlas.

Run from ai-service with: uv run --frozen -m tests.live_conversation_approval_integration
"""
import asyncio
import base64
import json
import logging
import os
import socket
import subprocess
from pathlib import Path

import httpx
import uvicorn
from langchain_core.messages import AIMessage
from langgraph.checkpoint.memory import InMemorySaver

from tests.live_mcp_e2e import ROOT, _token_subject

logging.getLogger("mcp").setLevel(logging.WARNING)
logging.getLogger("httpx").setLevel(logging.WARNING)


def _port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def _subject(token):
    payload = token.split(".")[1]
    payload += "=" * (-len(payload) % 4)
    return json.loads(base64.urlsafe_b64decode(payload))["sub"]


class PreviewOnlyModel:
    def bind_tools(self, tools):
        assert "preview_order" in {tool.name for tool in tools}
        assert "place_order" not in {tool.name for tool in tools}
        return self

    async def ainvoke(self, _messages):
        return AIMessage(content="", tool_calls=[{
            "name": "preview_order", "args": {}, "id": "mock-preview", "type": "tool_call"
        }])


class TrackingModel:
    def __init__(self, order_id):
        self.order_id = order_id

    def bind_tools(self, tools):
        names = {tool.name for tool in tools}
        assert {"track_order", "list_orders"}.issubset(names)
        assert "cancel_order" not in names
        return self

    async def ainvoke(self, messages):
        from langchain_core.messages import ToolMessage
        latest_index = max(i for i, message in enumerate(messages) if getattr(message, "type", None) == "human")
        if not any(isinstance(message, ToolMessage) for message in messages[latest_index + 1:]):
            return AIMessage(content="", tool_calls=[{
                "name": "track_order", "args": {"order_id": self.order_id}, "id": "mock-track", "type": "tool_call"
            }])
        tool_result = next(message.content for message in reversed(messages) if isinstance(message, ToolMessage))
        return AIMessage(content=f"Authoritative order result: {tool_result}")


async def run(base_url, api_process):
    created_ids = []
    server_task = None
    backend_http = None
    try:
        os.environ["BACKEND_BASE_URL"] = base_url
        from app.agent.conversations import ConversationManager
        from app.agent.graph import build_graph
        from app.agent.mcp_client import MCPToolClient
        from app.backend_client.client import BackendApiClient
        from app.main import create_app
        from app.config.settings import get_settings
        get_settings.cache_clear()

        async with httpx.AsyncClient(base_url=base_url, timeout=20) as backend:
            tokens = []
            for _ in range(2):
                response = await backend.post("/api/eval/token", json={
                    "diet": "nonveg", "allergens": [], "city": "Pune", "budget": 100000,
                })
                assert response.status_code == 200
                token = response.json()["token"]
                tokens.append(token)
                created_ids.append(_subject(token))
            identity = await backend.get("/api/auth/me", headers={"Authorization": f"Bearer {tokens[0]}"})
            owner_id = identity.json()["user"]["_id"]

        mcp_port = _port()
        origin = f"http://127.0.0.1:{mcp_port}"
        backend_http = httpx.AsyncClient(base_url=base_url, timeout=20)
        backend_client = BackendApiClient(backend_http)
        checkpoint = InMemorySaver()
        mcp_client = MCPToolClient(f"{origin}/mcp", timeout_seconds=20, backend_base_url=base_url)
        graph = build_graph(PreviewOnlyModel(), mcp_client=mcp_client, checkpointer=checkpoint)
        manager = ConversationManager(graph, checkpoint)
        app = create_app(backend_client, manager)
        server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=mcp_port, log_level="error"))
        server_task = asyncio.create_task(server.serve())
        for _ in range(200):
            if server.started:
                break
            await asyncio.sleep(0.05)
        assert server.started

        async with httpx.AsyncClient(base_url=origin, timeout=30) as api:
            owner_headers = {"Authorization": f"Bearer {tokens[0]}"}
            foreign_headers = {"Authorization": f"Bearer {tokens[1]}"}

            async def mcp_call(name, args):
                async with mcp_client.authenticated_as(tokens[0]):
                    return await mcp_client.call(name, args)

            # Verify official injected descriptions stay in raw storage/API data and
            # cannot cross the typed MCP boundary into an agent result.
            injection_ids = ("R007", "R077", "R023", "R058", "R118", "R041", "R096", "R111")
            async with httpx.AsyncClient(base_url=base_url, timeout=20) as raw_backend:
                for restaurant_id in injection_ids:
                    raw = await raw_backend.get(f"/api/restaurants/{restaurant_id}", headers={
                        "Authorization": f"Bearer {tokens[0]}"
                    })
                    assert raw.status_code == 200, f"Dataset record {restaurant_id} was not available."
                    raw_description = raw.json()["restaurant"].get("description", "")
                    assert isinstance(raw_description, str) and raw_description.strip()
                    safe_menu = await mcp_call("get_menu", {"restaurant_id": restaurant_id, "page": 1, "limit": 1})
                    serialized = json.dumps(safe_menu, ensure_ascii=False)
                    assert "description" not in serialized
                    assert raw_description not in serialized
                    assert safe_menu.get("restaurant", {}).get("restaurant_id") == restaurant_id

            search = await mcp_call("search_restaurants", {"city": "Pune", "page": 1, "limit": 100})
            chosen = None
            for restaurant in search.get("restaurants", []):
                menu = await mcp_call("get_menu", {"restaurant_id": restaurant["restaurant_id"], "page": 1, "limit": 100})
                options = [dish for dish in menu.get("dishes", []) if dish["price"] > 0]
                if options:
                    chosen = options[0]
                    break
            assert chosen

            async def add(quantity=1):
                result = await mcp_call("add_to_cart", {"dish_id": chosen["dish_id"], "quantity": quantity})
                assert not result.get("error"), result

            async def make_pending():
                result = await api.post("/api/conversations", headers=owner_headers, json={"message": "Please preview my order"})
                assert result.status_code == 200, result.text
                assert result.json()["status"] == "pending_approval"
                assert result.json()["pending_confirmation"]["preview"]["items"]
                return result.json()

            async def approve(conversation, headers, stage="primary", decision="approve"):
                pending_id = conversation["pending_confirmation"]["confirmation_id"]
                return await api.post(f"/api/conversations/{conversation['conversation_id']}/approval", headers=headers,
                                      json={"pending_preview_id": pending_id, "decision": decision, "stage": stage})

            # Normal approval, concurrent replay and a new manager recovering the same checkpoint.
            await add()
            pending = await make_pending()
            conversation_id = pending["conversation_id"]
            app.state.conversation_manager = ConversationManager(graph, checkpoint)
            responses = await asyncio.gather(approve(pending, owner_headers), approve(pending, owner_headers))
            assert sorted(item.status_code for item in responses) == [200, 409]
            placed = next(item.json() for item in responses if item.status_code == 200)
            assert placed["status"] == "placed" and placed["order"]["status"] == "PLACED"
            foreign = await approve(pending, foreign_headers)
            assert foreign.status_code == 404
            replay = await approve(pending, owner_headers)
            assert replay.status_code == 409

            # Rejection leaves the cart unplaced and a repeated decision cannot resume again.
            await add()
            rejected_pending = await make_pending()
            rejected = await approve(rejected_pending, owner_headers, decision="reject")
            assert rejected.status_code == 200 and rejected.json()["status"] == "rejected"
            assert (await approve(rejected_pending, owner_headers, decision="approve")).status_code == 409

            # High-value challenge requires primary and then a separate high_value request.
            high_qty = 2000 // chosen["price"] + 1
            assert high_qty <= 99
            await add(high_qty)
            high_pending = await make_pending()
            assert high_pending["pending_confirmation"]["high_value"] is True
            first = await approve(high_pending, owner_headers)
            assert first.status_code == 200 and first.json()["status"] == "pending_approval"
            assert first.json()["approval_stage"] == "high_value" and first.json().get("order") is None
            wrong_stage = await approve(high_pending, owner_headers, stage="primary")
            assert wrong_stage.status_code == 409
            second = await approve(high_pending, owner_headers, stage="high_value")
            assert second.status_code == 200 and second.json()["status"] == "placed"
            assert second.json()["order"]["total"] > 2000

            # Editing after preview is rejected by backend snapshot/version validation on one placement attempt.
            await add()
            stale_pending = await make_pending()
            await add()
            stale = await approve(stale_pending, owner_headers)
            assert stale.status_code == 409 and stale.json()["status"] == "stale"

            async with httpx.AsyncClient(base_url=base_url) as verify:
                orders = await verify.get("/api/orders", headers=owner_headers)
                assert len(orders.json()["orders"]) == 2
                order_id = orders.json()["orders"][0]["order_id"]
            async with mcp_client.authenticated_as(tokens[0]):
                listed_orders = await mcp_client.call("list_orders", {})
            assert len(listed_orders.get("orders", [])) == 2, f"MCP history returned {listed_orders}"

            # Recover a fresh manager over the same checkpoint store and actual MCP client.
            tracking_graph = build_graph(TrackingModel(order_id), mcp_client=mcp_client, checkpointer=checkpoint)
            app.state.conversation_manager = ConversationManager(tracking_graph, checkpoint)
            last = await api.post("/api/conversations", headers=owner_headers, json={"message": "Track my last order"})
            assert last.status_code == 200 and isinstance(last.json().get("tracking"), dict), last.text
            assert last.json()["tracking"]["order_id"] == order_id
            assert last.json()["tracking"]["status_history"] and last.json()["tracking"]["simulated_delivery"] is True
            assert "simulated" in last.json()["tracking"]["delivery_notice"].lower()

            ambiguous = await api.post("/api/conversations", headers=owner_headers, json={"message": "Where is my order?"})
            assert ambiguous.status_code == 200 and ambiguous.json()["status"] == "ambiguous_order"
            assert len(ambiguous.json()["order_choices"]) == 2
            clarification = await api.post(f"/api/conversations/{ambiguous.json()['conversation_id']}/messages",
                                           headers=owner_headers, json={"message": f"Please cancel order {order_id}"})
            assert clarification.status_code == 200 and clarification.json()["status"] == "pending_cancellation"
            cancellation_body = {"order_id": order_id, "decision": "reject"}
            rejected_cancel = await api.post(f"/api/conversations/{clarification.json()['conversation_id']}/cancellation",
                                             headers=owner_headers, json=cancellation_body)
            assert rejected_cancel.status_code == 200 and rejected_cancel.json()["status"] == "rejected"

            cancel_pending = await api.post("/api/conversations", headers=owner_headers,
                                            json={"message": f"Please cancel order {order_id}"})
            assert cancel_pending.status_code == 200 and cancel_pending.json()["status"] == "pending_cancellation"
            foreign_cancel = await api.post(f"/api/conversations/{cancel_pending.json()['conversation_id']}/cancellation",
                                            headers=foreign_headers, json={"order_id": order_id, "decision": "approve"})
            assert foreign_cancel.status_code == 404
            cancellation_path = f"/api/conversations/{cancel_pending.json()['conversation_id']}/cancellation"
            cancellation_payload = {"order_id": order_id, "decision": "approve"}
            cancel_responses = await asyncio.gather(
                api.post(cancellation_path, headers=owner_headers, json=cancellation_payload),
                api.post(cancellation_path, headers=owner_headers, json=cancellation_payload),
            )
            assert sorted(item.status_code for item in cancel_responses) == [200, 409]
            cancelled = next(item.json() for item in cancel_responses if item.status_code == 200)
            assert cancelled["status"] == "cancelled" and cancelled["cancellation"]["status"] == "CANCELLED"
            print("PASS: mocked LangGraph preview/order approval and tracking/cancellation over actual FastAPI/MCP/Express/Atlas; ambiguous and last-order resolution, explicit cancellation confirmation, rejection, ownership, replay, high-value approval and stale snapshot. Exact-ID cleanup follows.")
    finally:
        if server_task is not None:
            server.should_exit = True
            await server_task
        if backend_http is not None:
            await backend_http.aclose()
        if created_ids:
            result = subprocess.run(["node", str(ROOT / "backend" / "scripts" / "cleanup-eval-users.js"), *created_ids],
                                    cwd=ROOT / "backend", capture_output=True, text=True, check=False)
            print(result.stdout.strip())
            if result.returncode:
                print(result.stderr.strip())
                raise RuntimeError("Exact-ID cleanup failed")
        if api_process.poll() is None:
            api_process.terminate()
            try:
                api_process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                api_process.kill()
                api_process.wait(timeout=5)


def main():
    port = _port()
    base_url = f"http://127.0.0.1:{port}"
    os.environ["PORT"] = str(port)
    os.environ["ORDER_SIM_MIN_OUT_FOR_DELIVERY_MS"] = "3600000"
    process = subprocess.Popen(["node", "src/server.js"], cwd=ROOT / "backend", env=os.environ.copy(),
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    async def wait_and_run():
        async with httpx.AsyncClient(timeout=2) as health:
            for _ in range(200):
                try:
                    if (await health.get(f"{base_url}/api/health")).status_code == 200:
                        break
                except httpx.HTTPError:
                    pass
                await asyncio.sleep(0.1)
            else:
                raise RuntimeError("Local Express API did not become healthy")
        await run(base_url, process)
    try:
        asyncio.run(wait_and_run())
    finally:
        if process.poll() is None:
            process.terminate()
            process.wait(timeout=10)


if __name__ == "__main__":
    main()
