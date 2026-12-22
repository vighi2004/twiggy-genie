"""Manual live commerce smoke test; the caller creates and cleans its eval users."""

import asyncio
import logging
import os
import socket
from contextlib import AsyncExitStack, asynccontextmanager

import httpx
import uvicorn
from mcp import ClientSession
from mcp.client.streamable_http import streamable_http_client

from app.backend_client.client import BackendApiClient
from app.main import create_app

logging.getLogger("mcp").setLevel(logging.WARNING)
logging.getLogger("httpx").setLevel(logging.WARNING)
EXPECTED_TOOLS = {
    "search_restaurants", "get_menu", "add_to_cart", "view_cart", "preview_order",
    "place_order", "track_order", "cancel_order",
}


class BarrierBackend(BackendApiClient):
    """Pause two cart mutations after each has read the same version."""

    def __init__(self, client: httpx.AsyncClient) -> None:
        super().__init__(client)
        self.armed = False
        self.arrived = 0
        self.reached = asyncio.Event()
        self.mutation_posts = 0

    async def request(self, method: str, path: str, **kwargs):
        if self.armed and method.upper() == "POST" and path == "/api/cart/items":
            self.arrived += 1
            self.mutation_posts += 1
            if self.arrived == 2:
                self.reached.set()
            await asyncio.wait_for(self.reached.wait(), timeout=10)
        return await super().request(method, path, **kwargs)


@asynccontextmanager
async def _mcp_client(port: int, token: str):
    async with httpx.AsyncClient(headers={"Authorization": f"Bearer {token}"}) as http:
        async with streamable_http_client(
            f"http://127.0.0.1:{port}/mcp", http_client=http
        ) as (read, write, _):
            async with ClientSession(read, write) as client:
                initialized = await client.initialize()
                tools = await client.list_tools()
                assert initialized.serverInfo.name == "Twiggy Genie"
                assert {item.name for item in tools.tools} == EXPECTED_TOOLS
                yield client


async def _call(client: ClientSession, name: str, arguments: dict) -> dict:
    result = await client.call_tool(name, arguments)
    assert not result.isError, result.content
    assert isinstance(result.structuredContent, dict)
    return result.structuredContent


async def _run() -> None:
    tokens = os.environ["TWIGGY_TEST_TOKENS"].split(";")
    assert len(tokens) == 5
    primary, vegetarian, peanut_allergy, low_budget, isolated = tokens

    async with httpx.AsyncClient(base_url=os.environ["BACKEND_BASE_URL"], timeout=15) as http:
        backend = BarrierBackend(http)
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            port = listener.getsockname()[1]
        server = uvicorn.Server(
            uvicorn.Config(create_app(backend), host="127.0.0.1", port=port, log_level="error")
        )
        server_task = asyncio.create_task(server.serve())
        try:
            for _ in range(100):
                if server.started:
                    break
                await asyncio.sleep(0.05)
            assert server.started

            async with AsyncExitStack() as stack:
                primary_client = await stack.enter_async_context(_mcp_client(port, primary))
                veg_client = await stack.enter_async_context(_mcp_client(port, vegetarian))
                peanut_client = await stack.enter_async_context(_mcp_client(port, peanut_allergy))
                budget_client = await stack.enter_async_context(_mcp_client(port, low_budget))
                isolated_client = await stack.enter_async_context(_mcp_client(port, isolated))

                open_search = await _call(primary_client, "search_restaurants", {
                    "city": "Pune", "availability": True, "sort": "eta", "page": 1, "limit": 100,
                })
                closed_search = await _call(primary_client, "search_restaurants", {
                    "city": "Pune", "availability": False, "page": 1, "limit": 100,
                })
                assert open_search["restaurants"]

                safe_dish = nonveg_dish = peanut_dish = closed_dish = None
                for restaurant in open_search["restaurants"]:
                    menu = await _call(primary_client, "get_menu", {
                        "restaurant_id": restaurant["restaurant_id"], "page": 1, "limit": 100,
                    })
                    for dish in menu["dishes"]:
                        if safe_dish is None and dish["dietary_type"] == "veg" and 1 < dish["price"] <= 1000:
                            safe_dish = dish
                        if nonveg_dish is None and dish["dietary_type"] == "nonveg":
                            nonveg_dish = dish
                        if peanut_dish is None and "peanut" in dish["allergens"]:
                            peanut_dish = dish
                    if safe_dish and nonveg_dish and peanut_dish:
                        break

                for restaurant in closed_search["restaurants"]:
                    menu = await _call(primary_client, "get_menu", {
                        "restaurant_id": restaurant["restaurant_id"], "page": 1, "limit": 100,
                    })
                    if menu["dishes"]:
                        closed_dish = menu["dishes"][0]
                        break
                assert safe_dish and nonveg_dish and peanut_dish and closed_dish

                invalid_quantity = await _call(primary_client, "add_to_cart", {
                    "dish_id": safe_dish["dish_id"], "quantity": 0,
                })
                assert invalid_quantity["error"]["code"] == "INVALID_QUANTITY"
                added = await _call(primary_client, "add_to_cart", {
                    "dish_id": safe_dish["dish_id"], "quantity": 2,
                })
                assert added["cart"]["items"][0]["quantity"] == 2
                assert added["cart"]["version"] == 1
                assert added["cart"]["total"] == added["cart"]["items"][0]["line_total"]

                empty_other = await _call(isolated_client, "view_cart", {})
                assert empty_other["cart"]["items"] == [] and empty_other["cart"]["version"] == 0
                diet_error = await _call(veg_client, "add_to_cart", {
                    "dish_id": nonveg_dish["dish_id"], "quantity": 1,
                })
                assert diet_error["error"]["code"] == "DIET_VIOLATION"
                allergen_error = await _call(peanut_client, "add_to_cart", {
                    "dish_id": peanut_dish["dish_id"], "quantity": 1,
                })
                assert allergen_error["error"]["code"] == "ALLERGEN_VIOLATION"
                closed_error = await _call(primary_client, "add_to_cart", {
                    "dish_id": closed_dish["dish_id"], "quantity": 1,
                })
                assert closed_error["error"]["code"] == "RESTAURANT_CLOSED"
                budget_error = await _call(budget_client, "add_to_cart", {
                    "dish_id": safe_dish["dish_id"], "quantity": 1,
                })
                assert budget_error["error"]["code"] == "BUDGET_EXCEEDED"

                backend.armed = True
                concurrent = await asyncio.gather(
                    _call(isolated_client, "add_to_cart", {"dish_id": safe_dish["dish_id"], "quantity": 1}),
                    _call(isolated_client, "add_to_cart", {"dish_id": safe_dish["dish_id"], "quantity": 1}),
                )
                errors = [(item.get("error") or {}).get("code") for item in concurrent]
                assert backend.mutation_posts == 2
                assert errors.count("CART_VERSION_CONFLICT") == 1
                assert sum(item.get("cart") is not None for item in concurrent) == 1

                preview = await _call(primary_client, "preview_order", {})
                assert preview["confirmation_id"] and preview["expires_at"]
                assert preview["items"][0]["dish_id"] == safe_dish["dish_id"]
                assert preview["total"] == added["cart"]["total"]
                assert preview["eta_minutes"] is not None
                assert preview["confirmed"] is False and preview["placed"] is False
                assert preview["additional_approval_required"] is False

            print("PASS: live eval-user MCP cart/preview tests: add, invalid quantity, diet/allergen/closed/budget rejects, cart isolation, forced stale-version conflict, authoritative totals, and preview-only behavior.")
        finally:
            server.should_exit = True
            await server_task


if __name__ == "__main__":
    asyncio.run(_run())
