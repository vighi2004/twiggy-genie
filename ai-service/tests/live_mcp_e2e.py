"""Run the real MCP-to-Express ordering flow against the configured Atlas-backed API.

Command (from ai-service):
    uv run --frozen -m tests.live_mcp_e2e

The script starts a temporary Express API and Python MCP HTTP service, creates
three fresh evaluation users, and invokes exact-ID cleanup in a finally block.
"""

import asyncio
import base64
import json
import logging
import os
import socket
import subprocess
from contextlib import AsyncExitStack, asynccontextmanager
from pathlib import Path

import httpx
import uvicorn
from mcp import ClientSession
from mcp.client.streamable_http import streamable_http_client

logging.getLogger("mcp").setLevel(logging.WARNING)
logging.getLogger("httpx").setLevel(logging.WARNING)

ROOT = Path(__file__).resolve().parents[2]
EXPECTED_TOOLS = {
    "search_restaurants", "get_menu", "add_to_cart", "view_cart", "preview_order",
    "place_order", "track_order", "cancel_order", "list_orders",
}


def _free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def _token_subject(token: str) -> str:
    payload = token.split(".")[1]
    payload += "=" * (-len(payload) % 4)
    claims = json.loads(base64.urlsafe_b64decode(payload))
    subject = claims.get("sub")
    if not isinstance(subject, str):
        raise AssertionError("The evaluation token did not contain a subject for test cleanup.")
    return subject


async def _json_request(client: httpx.AsyncClient, path: str, **kwargs) -> tuple[int, dict]:
    response = await client.request("POST", path, **kwargs)
    return response.status_code, response.json()


@asynccontextmanager
async def _mcp_service():
    from app.main import create_app

    port = _free_port()
    server = uvicorn.Server(uvicorn.Config(create_app(), host="127.0.0.1", port=port, log_level="error"))
    task = asyncio.create_task(server.serve())
    try:
        for _ in range(200):
            if server.started:
                break
            await asyncio.sleep(0.05)
        assert server.started, "Local MCP HTTP service did not start."
        yield port
    finally:
        server.should_exit = True
        await task


@asynccontextmanager
async def _mcp_client(port: int, token: str):
    async with httpx.AsyncClient(headers={"Authorization": f"Bearer {token}"}) as http:
        async with streamable_http_client(f"http://127.0.0.1:{port}/mcp", http_client=http) as (read, write, _):
            async with ClientSession(read, write) as client:
                initialized = await client.initialize()
                assert initialized.serverInfo.name == "Twiggy Genie"
                yield client


async def _call(client: ClientSession, name: str, arguments: dict) -> dict:
    result = await client.call_tool(name, arguments)
    assert not result.isError, f"{name}: {result.content}"
    assert isinstance(result.structuredContent, dict), f"{name} did not return structured output"
    return result.structuredContent


async def _run(base_url: str, api_process: subprocess.Popen) -> None:
    created_ids: list[str] = []
    cleanup_script = ROOT / "backend" / "scripts" / "cleanup-eval-users.js"
    try:
        async with httpx.AsyncClient(base_url=base_url, timeout=20) as api:
            profiles = [
                {"diet": "veg", "allergens": ["peanut"], "city": "Pune", "budget": 100000},
                {"diet": "jain", "allergens": [], "city": "Pune", "budget": 100000},
                {"diet": "nonveg", "allergens": [], "city": "Pune", "budget": 100000},
            ]
            tokens: list[str] = []
            for profile in profiles:
                status, body = await _json_request(api, "/api/eval/token", json=profile)
                assert status == 200 and set(body) == {"token"}, "eval token contract must return exactly {token}"
                token = body["token"]
                created_ids.append(_token_subject(token))
                tokens.append(token)

        os.environ["BACKEND_BASE_URL"] = base_url
        from app.config.settings import get_settings
        get_settings.cache_clear()

        async with _mcp_service() as port:
            async with AsyncExitStack() as stack:
                owner = await stack.enter_async_context(_mcp_client(port, tokens[0]))
                foreign = await stack.enter_async_context(_mcp_client(port, tokens[1]))
                high = await stack.enter_async_context(_mcp_client(port, tokens[2]))

                async with httpx.AsyncClient(base_url=f"http://127.0.0.1:{port}") as raw:
                    missing_auth = await raw.get("/mcp")
                    invalid_auth = await raw.get("/mcp", headers={"Authorization": "Bearer invalid-live-test"})
                assert missing_auth.status_code == 401 and invalid_auth.status_code == 401

                tools = (await owner.list_tools()).tools
                by_name = {tool.name: tool for tool in tools}
                assert set(by_name) == EXPECTED_TOOLS
                required_inputs = {
                    "search_restaurants": set(), "get_menu": {"restaurant_id"},
                    "add_to_cart": {"dish_id"}, "view_cart": set(), "preview_order": set(),
                    "place_order": {"confirmation_id"}, "track_order": {"order_id"},
                    "cancel_order": {"order_id"},
                    "list_orders": set(),
                }
                for name, tool in by_name.items():
                    assert tool.outputSchema is not None, f"{name} output schema missing"
                    assert set(tool.inputSchema.get("required", [])) == required_inputs[name]
                    assert "user_id" not in tool.inputSchema["properties"]
                    assert "access_token" not in tool.inputSchema["properties"]
                missing_arg = await owner.call_tool("get_menu", {})
                assert missing_arg.isError and "restaurant_id" in missing_arg.content[0].text

                catalog_cache: dict[int, tuple[list[dict], dict[str, dict]]] = {}

                async def first_dish(client: ClientSession, wanted) -> tuple[str, dict]:
                    cache_key = id(client)
                    if cache_key not in catalog_cache:
                        restaurants = await _call(client, "search_restaurants", {
                            "city": "Pune", "availability": True, "page": 1, "limit": 100,
                        })
                        catalog_cache[cache_key] = (restaurants["restaurants"], {})
                    restaurants, menus = catalog_cache[cache_key]
                    for restaurant in restaurants:
                        restaurant_id = restaurant["restaurant_id"]
                        if restaurant_id not in menus:
                            menus[restaurant_id] = await _call(client, "get_menu", {
                                "restaurant_id": restaurant_id, "page": 1, "limit": 100,
                            })
                        menu = menus[restaurant_id]
                        assert "description" not in menu["restaurant"]
                        for dish in menu["dishes"]:
                            if wanted(dish):
                                return restaurant["restaurant_id"], dish
                    raise AssertionError("No seeded catalog dish matched the required live test fixture.")

                owner_restaurant, safe = await first_dish(
                    owner, lambda dish: dish["dietary_type"] == "veg" and "peanut" not in dish["allergens"]
                )
                _, jain_safe = await first_dish(
                    foreign, lambda dish: dish["dietary_type"] == "veg" and dish["jain_friendly"]
                )
                _, expensive_safe = await first_dish(
                    high, lambda dish: 21 <= dish["price"] <= 1000
                )
                _, prohibited_diet = await first_dish(high, lambda dish: dish["dietary_type"] == "nonveg")
                _, prohibited_allergen = await first_dish(
                    high, lambda dish: dish["dietary_type"] == "veg" and "peanut" in dish["allergens"]
                )
                assert "description" not in safe and "_id" not in safe
                assert safe["restaurant_id"] == owner_restaurant

                # Actual MCP calls from two users run concurrently; each owner sees only its own cart.
                await asyncio.gather(
                    _call(owner, "add_to_cart", {"dish_id": safe["dish_id"], "quantity": 1}),
                    _call(foreign, "add_to_cart", {"dish_id": jain_safe["dish_id"], "quantity": 1}),
                )
                added_again = await _call(owner, "add_to_cart", {"dish_id": safe["dish_id"], "quantity": 1})
                own_cart, foreign_cart = await asyncio.gather(
                    _call(owner, "view_cart", {}), _call(foreign, "view_cart", {})
                )
                assert added_again["cart"]["items"][0]["quantity"] == 2
                assert own_cart["cart"]["items"][0]["dish_id"] == safe["dish_id"]
                assert foreign_cart["cart"]["items"][0]["dish_id"] == jain_safe["dish_id"]
                assert own_cart["cart"]["items"][0]["dish_id"] != foreign_cart["cart"]["items"][0]["dish_id"]

                bad_diet = await _call(owner, "add_to_cart", {"dish_id": prohibited_diet["dish_id"]})
                bad_allergen = await _call(owner, "add_to_cart", {"dish_id": prohibited_allergen["dish_id"]})
                assert bad_diet["error"]["code"] == "DIET_VIOLATION"
                assert bad_allergen["error"]["code"] == "ALLERGEN_VIOLATION"
                invalid_quantity = await _call(owner, "add_to_cart", {"dish_id": safe["dish_id"], "quantity": 0})
                assert invalid_quantity["error"]["code"] == "INVALID_QUANTITY"

                preview = await _call(owner, "preview_order", {})
                assert preview["items"][0]["quantity"] == 2 and preview["total"] > 0
                foreign_confirm = await _call(foreign, "place_order", {"confirmation_id": preview["confirmation_id"]})
                assert foreign_confirm["error"]["code"] == "CONFIRMATION_NOT_FOUND"
                stale_edit = await _call(owner, "add_to_cart", {"dish_id": safe["dish_id"], "quantity": 1})
                assert stale_edit["cart"]["items"][0]["quantity"] == 3
                stale_place = await _call(owner, "place_order", {"confirmation_id": preview["confirmation_id"]})
                assert stale_place["error"]["code"] == "CONFIRMATION_STALE"

                fresh_preview = await _call(owner, "preview_order", {})
                placed = await _call(owner, "place_order", {"confirmation_id": fresh_preview["confirmation_id"]})
                assert placed["placed"] is True and placed["status"] == "PLACED"
                assert placed["order_id"] and placed["items"][0]["quantity"] == 3
                assert placed["total"] == fresh_preview["total"]
                assert placed["eta_minutes"] == fresh_preview["eta_minutes"]
                assert placed["status_history"][0]["status"] == "PLACED"
                assert placed["cancellation_eligible"] is True
                duplicate = await _call(owner, "place_order", {"confirmation_id": fresh_preview["confirmation_id"]})
                assert duplicate["error"]["code"] == "CONFIRMATION_CONSUMED"
                tracked = await _call(owner, "track_order", {"order_id": placed["order_id"]})
                assert tracked["status"] in {"PLACED", "ACCEPTED", "PREPARING"}, (
                    f"expected the test order to remain cancellable, got {tracked['status']}"
                )
                assert tracked["order_id"] == placed["order_id"]
                assert tracked["items"][0]["quantity"] == 3 and tracked["total"] == placed["total"]
                assert tracked["eta_minutes"] == placed["eta_minutes"]
                assert tracked["status_history"][0]["status"] == "PLACED"
                assert tracked["cancellation_eligible"] is True
                recent_orders = await _call(owner, "list_orders", {})
                assert any(order["order_id"] == placed["order_id"] for order in recent_orders["orders"])
                foreign_order = await _call(foreign, "track_order", {"order_id": placed["order_id"]})
                assert foreign_order["error"]["code"] == "ORDER_NOT_FOUND"
                cancelled = await _call(owner, "cancel_order", {"order_id": placed["order_id"]})
                assert cancelled["cancelled"] is True and cancelled["status"] == "CANCELLED"
                assert cancelled["items"][0]["quantity"] == 3 and cancelled["total"] == placed["total"]
                assert cancelled["cancellation_eligible"] is False

                qty = int(2000 // expensive_safe["price"] + 1)
                assert qty <= 99
                await _call(high, "add_to_cart", {"dish_id": expensive_safe["dish_id"], "quantity": qty})
                expensive_preview = await _call(high, "preview_order", {})
                assert expensive_preview["additional_approval_required"] is True
                blocked = await _call(high, "place_order", {"confirmation_id": expensive_preview["confirmation_id"]})
                assert blocked["additional_approval_required"] is True
                assert blocked["error"]["code"] == "HIGH_VALUE_APPROVAL_REQUIRED"

                print("PASS: actual eval tokens, SDK schemas, authenticated MCP HTTP, catalog, isolated concurrent carts, diet/allergen, multi-turn quantity edits, confirmation, order lifecycle and high-value approval guard.")
    finally:
        if created_ids:
            result = subprocess.run(
                ["node", str(cleanup_script), *created_ids],
                cwd=ROOT / "backend",
                check=False,
                capture_output=True,
                text=True,
            )
            print(result.stdout.strip())
            if result.returncode != 0:
                print(result.stderr.strip())
                raise RuntimeError("Exact-ID cleanup of live MCP test users failed.")
        if api_process.poll() is None:
            api_process.terminate()
            try:
                api_process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                api_process.kill()
                api_process.wait(timeout=5)


def main() -> None:
    api_port = _free_port()
    base_url = f"http://127.0.0.1:{api_port}"
    os.environ["PORT"] = str(api_port)
    # Keep the immediately tracked order cancellable despite live Atlas query latency.
    os.environ["ORDER_SIM_MIN_OUT_FOR_DELIVERY_MS"] = "3600000"
    api_env = os.environ.copy()
    api_process = subprocess.Popen(
        ["node", "src/server.js"], cwd=ROOT / "backend", env=api_env,
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL
    )
    try:
        for _ in range(200):
            if api_process.poll() is not None:
                raise RuntimeError(f"Express exited before health check (code {api_process.returncode}).")
            try:
                response = httpx.get(f"{base_url}/api/health", timeout=1)
                if response.is_success:
                    break
            except httpx.HTTPError:
                pass
            import time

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
