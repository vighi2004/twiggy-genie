"""Live multi-turn Groq/MCP conversation; uses in-memory checkpointing without a scoped DB URI."""
import asyncio
import json
import logging
import os
import subprocess
import time

import httpx
from langchain_core.messages import ToolMessage
from langgraph.checkpoint.memory import InMemorySaver

from tests.live_mcp_e2e import ROOT, _free_port, _mcp_service, _token_subject

logging.getLogger("mcp").setLevel(logging.WARNING)
logging.getLogger("httpx").setLevel(logging.WARNING)


async def _run(base_url: str, api_process: subprocess.Popen) -> None:
    created_ids: list[str] = []
    cleanup_script = ROOT / "backend" / "scripts" / "cleanup-eval-users.js"
    try:
        os.environ["BACKEND_BASE_URL"] = base_url
        from app.agent.conversations import ConversationManager
        from app.agent.graph import build_graph
        from app.agent.llm import create_llm
        from app.agent.mcp_client import MCPToolClient
        from app.config.settings import get_settings

        get_settings.cache_clear()
        settings = get_settings()
        async with _mcp_service() as mcp_port:
            mcp_url = f"http://127.0.0.1:{mcp_port}/mcp"
            async with httpx.AsyncClient(base_url=f"http://127.0.0.1:{mcp_port}", timeout=20) as api:
                issued = await api.post("/api/eval/token", json={
                    "diet": "jain", "allergens": ["peanut"], "city": "Pune", "budget": 1000,
                })
                assert issued.status_code == 200 and set(issued.json()) == {"token"}
                bearer = issued.json()["token"]
                created_ids.append(_token_subject(bearer))
            async with httpx.AsyncClient(base_url=base_url, timeout=20) as backend_api:
                identity = await backend_api.get(
                    "/api/auth/me", headers={"Authorization": f"Bearer {bearer}"}
                )
                assert identity.status_code == 200
                owner_id = identity.json()["user"]["_id"]

            client = MCPToolClient(mcp_url, timeout_seconds=15)
            checkpointer = InMemorySaver()
            graph = build_graph(
                create_llm(settings), provider_url=str(settings.llm_base_url),
                model_name=settings.llm_model, mcp_client=client, checkpointer=checkpointer,
                max_model_iterations=settings.agent_max_model_iterations,
                max_tool_calls=settings.agent_max_tool_calls,
                history_max_messages=settings.agent_history_max_messages,
                history_token_budget=settings.agent_history_token_budget,
            )
            conversations = ConversationManager(
                graph, checkpointer, history_max_messages=settings.agent_history_max_messages,
                history_token_budget=settings.agent_history_token_budget,
                provider_url=str(settings.llm_base_url), model_name=settings.llm_model,
            )

            started = time.perf_counter()
            async with client.authenticated_as(bearer):
                first = await conversations.turn(
                    authenticated_owner_id=owner_id,
                    text=("Find one restaurant in Pune, retrieve its menu using the exact returned restaurant ID, "
                          "and tell me about the second dish with its exact name and price. My saved profile is Jain "
                          "with a peanut allergy. Use only current tool results."),
                )
            first_tool_messages = [message for message in first.messages if isinstance(message, ToolMessage)]
            tool_names = [message.name for message in first_tool_messages]
            assert "search_restaurants" in tool_names and "get_menu" in tool_names, (
                f"The conversation did not complete search and menu retrieval: {tool_names}"
            )
            assert tool_names.index("search_restaurants") < tool_names.index("get_menu"), tool_names
            search_result = next(json.loads(message.content) for message in first_tool_messages
                                 if message.name == "search_restaurants")
            menu_result = next(json.loads(message.content) for message in first_tool_messages
                               if message.name == "get_menu")
            if "restaurants" not in search_result or "dishes" not in menu_result:
                raise AssertionError(f"Structured MCP read error: search={search_result}; menu={menu_result}")
            assert search_result["restaurants"]
            assert menu_result["restaurant"]["restaurant_id"] == search_result["restaurants"][0]["restaurant_id"]
            assert len(menu_result["dishes"]) >= 2
            for dish in menu_result["dishes"]:
                assert dish["jain_friendly"] is True and "peanut" not in dish["allergens"]
            second_dish = menu_result["dishes"][1]

            async with client.authenticated_as(bearer):
                second = await conversations.turn(
                    authenticated_owner_id=owner_id, conversation_id=first.conversation_id,
                    text="What was the canonical ID of the second dish you just mentioned?",
                )
            total_latency = round((time.perf_counter() - started) * 1000)
            assert second_dish["dish_id"] in second.response
            assert first.context["last_restaurant_id"] == menu_result["restaurant"]["restaurant_id"]
            assert second.context["selected_dish_ids"][1] == second_dish["dish_id"]
            assert "access_token" not in str(first.messages + second.messages)
            async with client.authenticated_as(bearer):
                third = await conversations.turn(
                    authenticated_owner_id=owner_id, conversation_id=first.conversation_id,
                    text="Add the second dish from the menu to my cart, one serving.",
                )
            assert third.cart_snapshot.get("items")
            assert third.cart_snapshot["items"][0]["dish_id"] == second_dish["dish_id"]
            assert third.cart_snapshot["items"][0]["quantity"] == 1
            async with client.authenticated_as(bearer):
                fourth = await conversations.turn(
                    authenticated_owner_id=owner_id, conversation_id=first.conversation_id,
                    text="Make it one.",
                )
            assert fourth.cart_snapshot["items"][0]["quantity"] == 1
            assert fourth.cart_snapshot["version"] >= third.cart_snapshot["version"]
            token_total = int(first.metrics["input_tokens"]) + int(first.metrics["output_tokens"])
            token_total += int(second.metrics["input_tokens"]) + int(second.metrics["output_tokens"])
            token_total += sum(int(turn.metrics["input_tokens"]) + int(turn.metrics["output_tokens"])
                               for turn in (third, fourth))
            print(json.dumps({
                "provider": "Groq", "model": settings.llm_model,
                "conversation_id": first.conversation_id,
                "tool_order": tool_names,
                "restaurant_id": menu_result["restaurant"]["restaurant_id"],
                "second_dish_id": second_dish["dish_id"], "second_turn_response": second.response,
                "profile_restrictions_verified": True,
                "turn_metrics": [first.metrics, second.metrics, third.metrics, fourth.metrics],
                "cart_dish_id": second_dish["dish_id"], "cart_quantity": fourth.cart_snapshot["items"][0]["quantity"],
                "total_tokens": token_total, "four_turn_latency_ms": total_latency,
                "checkpoint_backend": "InMemorySaver (no dedicated MongoDB URI configured)",
            }, ensure_ascii=False))
    finally:
        if created_ids:
            cleanup = subprocess.run(
                ["node", str(cleanup_script), *created_ids], cwd=ROOT / "backend",
                check=False, capture_output=True, text=True,
            )
            print(cleanup.stdout.strip())
            if cleanup.returncode != 0:
                print(cleanup.stderr.strip())
                raise RuntimeError("Exact-ID cleanup of the live conversation user failed.")
        if api_process.poll() is None:
            api_process.terminate()
            try:
                api_process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                api_process.kill()
                api_process.wait(timeout=5)


def main() -> None:
    port = _free_port()
    os.environ["PORT"] = str(port)
    api_process = subprocess.Popen(
        ["node", "src/server.js"], cwd=ROOT / "backend",
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    base_url = f"http://127.0.0.1:{port}"
    try:
        for _ in range(200):
            if api_process.poll() is not None:
                raise RuntimeError("Express exited before its health check.")
            try:
                if httpx.get(f"{base_url}/api/health", timeout=1).is_success:
                    break
            except httpx.HTTPError:
                pass
            time.sleep(0.1)
        else:
            raise RuntimeError("Express did not become healthy; verify backend/.env and Atlas access.")
        asyncio.run(_run(base_url, api_process))
    finally:
        if api_process.poll() is None:
            api_process.terminate()
            try:
                api_process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                api_process.kill()
                api_process.wait(timeout=5)


if __name__ == "__main__":
    main()
