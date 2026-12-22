"""Minimal Groq + official MCP client run with one exact-cleanup eval user."""
import asyncio
import json
import logging
import os
import subprocess
import time

import httpx
from langchain_core.messages import HumanMessage, ToolMessage

from tests.live_mcp_e2e import ROOT, _free_port, _mcp_service, _token_subject

logging.getLogger("mcp").setLevel(logging.WARNING)
logging.getLogger("httpx").setLevel(logging.WARNING)


async def _run(base_url: str, api_process: subprocess.Popen) -> None:
    created_ids: list[str] = []
    cleanup_script = ROOT / "backend" / "scripts" / "cleanup-eval-users.js"
    try:
        os.environ["BACKEND_BASE_URL"] = base_url
        from app.agent.graph import build_graph
        from app.agent.llm import create_llm
        from app.agent.mcp_client import MCPToolClient
        from app.config.settings import get_settings

        get_settings.cache_clear()
        settings = get_settings()
        async with _mcp_service() as mcp_port:
            mcp_url = f"http://127.0.0.1:{mcp_port}/mcp"
            async with httpx.AsyncClient(base_url=mcp_url.rsplit("/mcp", 1)[0], timeout=20) as api:
                token_response = await api.post("/api/eval/token", json={
                    "diet": "jain", "allergens": ["peanut"], "city": "Pune", "budget": 1000,
                })
                assert token_response.status_code == 200
                assert set(token_response.json()) == {"token"}
                bearer = token_response.json()["token"]
                created_ids.append(_token_subject(bearer))

            client = MCPToolClient(mcp_url, timeout_seconds=15)
            async with client.authenticated_as(bearer):
                discovered = await client.discover()
                names = {tool.name for tool in discovered}
                expected = {"search_restaurants", "get_menu", "add_to_cart", "view_cart",
                            "preview_order", "place_order", "track_order", "cancel_order"}
                assert names == expected, f"Unexpected MCP tool list: {sorted(names)}"
                bound = await client.langchain_tools({"search_restaurants", "get_menu"})
                assert {tool.name for tool in bound} == {"search_restaurants", "get_menu"}

                graph = build_graph(
                    create_llm(settings), provider_url=str(settings.llm_base_url),
                    model_name=settings.llm_model, mcp_client=client, max_model_iterations=8,
                    max_tool_calls=8,
                )
                started = time.perf_counter()
                result = await graph.ainvoke({
                    "messages": [HumanMessage(content=(
                        "First use search_restaurants with city Pune and limit 1. Then use get_menu with the exact "
                        "restaurant_id returned by search, with limit 5. Recommend one returned dish and report its "
                        "exact name, price, Jain suitability and allergens. My authenticated profile is Jain with a "
                        "peanut allergy. Reply in one sentence using exact strings: 'At [restaurant name], order "
                        "[dish name] for INR [integer price]. Jain-friendly: [true/false]. Allergens: [returned list].' "
                        "Only state facts present in the tool results; do not guess."
                    ))],
                    "conversation_context": {}, "pending_confirmation": None,
                })
            elapsed_ms = round((time.perf_counter() - started) * 1000)
            tool_messages = [message for message in result["messages"] if isinstance(message, ToolMessage)]
            assert [message.name for message in tool_messages] == ["search_restaurants", "get_menu"], (
                "The live graph did not make the required sequential search and menu calls."
            )
            structured_results = [json.loads(message.content) for message in tool_messages]
            search_result, menu_result = structured_results
            assert search_result["restaurants"]
            assert menu_result["restaurant"]["restaurant_id"] == search_result["restaurants"][0]["restaurant_id"]
            assert menu_result["dishes"]
            for dish in menu_result["dishes"]:
                assert dish["jain_friendly"] is True and "peanut" not in dish["allergens"]
            final_response = result["messages"][-1].content
            recommended_dish = next((
                dish for dish in menu_result["dishes"]
                if dish["name"] in final_response and str(dish["price"]) in final_response
            ), None)
            assert recommended_dish is not None, (
                f"Final recommendation did not match any returned dish name/price: {final_response!r}"
            )
            print(json.dumps({
                "provider": "Groq", "model": settings.llm_model,
                "discovered_tools": sorted(names), "bound_tools": sorted(tool.name for tool in bound),
                "mcp_tool_results": len(tool_messages),
                "mcp_tool_names": [message.name for message in tool_messages],
                "restaurant_id": menu_result["restaurant"]["restaurant_id"],
                "search_count": search_result["total"], "menu_count": menu_result["total"],
                "profile_restrictions_verified": True, "grounded_response": final_response,
                "metrics": result["metrics"], "wall_latency_ms": elapsed_ms,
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
                raise RuntimeError("Exact-ID cleanup of the live MCP evaluation user failed.")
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
