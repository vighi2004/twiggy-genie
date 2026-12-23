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


def _model_pacer(min_interval_seconds: float):
    """Return a per-provider-attempt pacing hook; wait time is outside LLM deadlines."""
    if min_interval_seconds < 0:
        raise ValueError("LIVE_MODEL_MIN_INTERVAL_SECONDS must be zero or greater.")
    last_attempt_at: float | None = None
    stats = {"pacing_wait_ms": 0, "pacing_wait_count": 0}

    async def before_attempt() -> None:
        nonlocal last_attempt_at
        now = time.monotonic()
        if last_attempt_at is not None:
            wait_seconds = min_interval_seconds - (now - last_attempt_at)
            if wait_seconds > 0:
                print(f"PACING: waiting {wait_seconds:.1f}s before next model request.", flush=True)
                wait_started = time.monotonic()
                await asyncio.sleep(wait_seconds)
                stats["pacing_wait_ms"] += round((time.monotonic() - wait_started) * 1000)
                stats["pacing_wait_count"] += 1
        last_attempt_at = time.monotonic()

    return before_attempt, stats


def _execution_telemetry(turn_results):
    """Count actual per-turn executions; turn messages contain cumulative history."""
    tool_call_count = sum(int(turn.metrics.get("tool_calls", 0)) for turn in turn_results)
    unique_tool_messages = {}
    for turn in turn_results:
        for message in turn.messages:
            if isinstance(message, ToolMessage):
                unique_tool_messages.setdefault(message.tool_call_id, message)
    return tool_call_count, [message.name for message in unique_tool_messages.values()]


async def _run(base_url: str, api_process: subprocess.Popen) -> None:
    created_ids: list[str] = []
    conversations = None
    owner_id = None
    conversation_id = None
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
        pace_seconds = float(os.getenv("LIVE_MODEL_MIN_INTERVAL_SECONDS", "60"))
        model_attempt_hook, pacing_stats = _model_pacer(pace_seconds)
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
                input_token_budget=settings.llm_input_token_budget,
                max_model_attempts=settings.llm_max_attempts,
                model_deadline_seconds=settings.llm_request_deadline_seconds,
                model_attempt_hook=model_attempt_hook,
            )
            conversations = ConversationManager(
                graph, checkpointer, history_max_messages=settings.agent_history_max_messages,
                history_token_budget=settings.agent_history_token_budget,
                provider_url=str(settings.llm_base_url), model_name=settings.llm_model,
            )

            started = time.perf_counter()
            turn_results = []
            async with client.authenticated_as(bearer):
                first = await conversations.turn(
                    authenticated_owner_id=owner_id,
                    text=("Find one restaurant in Pune, retrieve its menu using the exact returned restaurant ID, "
                          "and tell me about the first two dishes with exact names and prices. My saved profile is Jain "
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
            first_dish, second_dish = menu_result["dishes"][:2]
            assert first_dish["dish_id"] != second_dish["dish_id"]
            assert first_dish["price"] + second_dish["price"] <= 1000
            conversation_id = first.conversation_id
            turn_results.append(first)

            async def ask(text: str):
                async with client.authenticated_as(bearer):
                    result = await conversations.turn(
                        authenticated_owner_id=owner_id, conversation_id=conversation_id, text=text,
                    )
                turn_results.append(result)
                return result

            async def verify_cart(result, expected, previous_version=None):
                snapshot = result.cart_snapshot
                assert [(item["dish_id"], item["quantity"]) for item in snapshot.get("items", [])] == expected
                assert isinstance(snapshot.get("version"), int)
                if previous_version is not None:
                    assert snapshot["version"] > previous_version
                assert snapshot["total"] == sum(
                    next(d["price"] for d in (first_dish, second_dish) if d["dish_id"] == dish_id) * quantity
                    for dish_id, quantity in expected
                )
                async with httpx.AsyncClient(base_url=base_url, timeout=20) as verify_api:
                    response = await verify_api.get("/api/cart", headers={"Authorization": f"Bearer {bearer}"})
                assert response.status_code == 200, f"Backend cart read failed: {response.status_code}"
                backend_cart = response.json().get("cart", response.json())
                backend_items = backend_cart.get("items", [])
                assert [(item.get("dishId", item.get("dish_id")), item["quantity"]) for item in backend_items] == expected
                assert backend_cart.get("version") == snapshot["version"]
                assert backend_cart.get("total") == snapshot["total"]
                return snapshot["version"]

            assert first.context["last_restaurant_id"] == menu_result["restaurant"]["restaurant_id"]
            assert first.context["selected_dish_ids"][:2] == [first_dish["dish_id"], second_dish["dish_id"]]
            added = await ask(f"Add two servings of dish {first_dish['dish_id']} to my cart.")
            version = await verify_cart(added, [(first_dish["dish_id"], 2)])
            decreased = await ask("Make it one.")
            version = await verify_cart(decreased, [(first_dish["dish_id"], 1)], version)
            replaced = await ask(f"Replace it with dish {second_dish['dish_id']}.")
            version = await verify_cart(replaced, [(second_dish["dish_id"], 1)], version)
            removed = await ask("Remove the remaining dish from my cart.")
            await verify_cart(removed, [], version)
            total_latency = round((time.perf_counter() - started) * 1000)
            assert "access_token" not in str(turn_results)
            tool_call_count, executed_tool_trace = _execution_telemetry(turn_results)
            token_total = sum(int(turn.metrics["input_tokens"]) + int(turn.metrics["output_tokens"]) for turn in turn_results)
            print(json.dumps({
                "provider": "Groq", "model": settings.llm_model,
                "conversation_id": conversation_id,
                "tool_calls": executed_tool_trace,
                "tool_call_count": tool_call_count, "model_calls": sum(turn.metrics["model_calls"] for turn in turn_results),
                "restaurant_id": menu_result["restaurant"]["restaurant_id"],
                "dish_ids": [first_dish["dish_id"], second_dish["dish_id"]],
                "profile_restrictions_verified": True,
                "turn_metrics": [turn.metrics for turn in turn_results],
                "cart_versions": [added.cart_snapshot["version"], decreased.cart_snapshot["version"], replaced.cart_snapshot["version"], removed.cart_snapshot["version"]],
                "total_tokens": token_total, "total_elapsed_ms": total_latency,
                "intentional_pacing_wait_ms": pacing_stats["pacing_wait_ms"],
                "intentional_pacing_wait_count": pacing_stats["pacing_wait_count"],
                "active_elapsed_ms": max(0, total_latency - pacing_stats["pacing_wait_ms"]),
                "checkpoint_backend": "InMemorySaver (no dedicated MongoDB URI configured)",
            }, ensure_ascii=False))
    finally:
        if conversations is not None and owner_id and conversation_id:
            try:
                await conversations.reset(authenticated_owner_id=owner_id, conversation_id=conversation_id)
                print("CLEANUP: reset exact in-memory conversation checkpoint.")
            except Exception as error:
                print(f"CLEANUP: conversation checkpoint reset failed ({type(error).__name__}).")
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
