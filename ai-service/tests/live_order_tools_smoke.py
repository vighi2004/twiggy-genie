"""Manual live order-tool test. The PowerShell/Node caller owns fixture cleanup."""

import asyncio
import json
import logging
import os
import socket
from contextlib import AsyncExitStack, asynccontextmanager

import httpx
import uvicorn
from mcp import ClientSession
from mcp.client.streamable_http import streamable_http_client

from app.main import create_app

logging.getLogger("mcp").setLevel(logging.WARNING)
logging.getLogger("httpx").setLevel(logging.WARNING)
EXPECTED_TOOLS = {
    "search_restaurants", "get_menu", "add_to_cart", "view_cart", "preview_order",
    "place_order", "track_order", "cancel_order",
}


@asynccontextmanager
async def _server():
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]
    server = uvicorn.Server(uvicorn.Config(create_app(), host="127.0.0.1", port=port, log_level="error"))
    task = asyncio.create_task(server.serve())
    try:
        for _ in range(100):
            if server.started:
                break
            await asyncio.sleep(0.05)
        assert server.started
        yield port
    finally:
        server.should_exit = True
        await task


@asynccontextmanager
async def _client(port: int, token: str):
    async with httpx.AsyncClient(headers={"Authorization": f"Bearer {token}"}) as http:
        async with streamable_http_client(f"http://127.0.0.1:{port}/mcp", http_client=http) as (read, write, _):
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


async def _prepare() -> None:
    primary, foreign, high_value = os.environ["TWIGGY_TEST_TOKENS"].split(";")
    fixture_path = os.environ["TWIGGY_FIXTURE_PATH"]
    async with _server() as port:
        async with AsyncExitStack() as stack:
            owner = await stack.enter_async_context(_client(port, primary))
            other = await stack.enter_async_context(_client(port, foreign))
            high = await stack.enter_async_context(_client(port, high_value))

            found = await _call(owner, "search_restaurants", {
                "city": "Pune", "availability": True, "page": 1, "limit": 100,
            })
            safe_dish = None
            for restaurant in found["restaurants"]:
                menu = await _call(owner, "get_menu", {
                    "restaurant_id": restaurant["restaurant_id"], "page": 1, "limit": 100,
                })
                safe_dish = next((dish for dish in menu["dishes"] if 21 <= dish["price"] <= 1000), None)
                if safe_dish:
                    break
            assert safe_dish, "Seeded catalog has no suitable low-price test dish."

            missing = await _call(owner, "place_order", {"confirmation_id": ""})
            assert missing["error"]["code"] == "INVALID_CONFIRMATION"

            first_add = await _call(owner, "add_to_cart", {"dish_id": safe_dish["dish_id"], "quantity": 1})
            assert first_add["cart"] is not None
            stale_preview = await _call(owner, "preview_order", {})
            changed = await _call(owner, "add_to_cart", {"dish_id": safe_dish["dish_id"], "quantity": 1})
            assert changed["cart"]["version"] > first_add["cart"]["version"]
            stale = await _call(owner, "place_order", {"confirmation_id": stale_preview["confirmation_id"]})
            assert stale["error"]["code"] == "CONFIRMATION_STALE"

            preview = await _call(owner, "preview_order", {})
            foreign_confirmation = await _call(other, "place_order", {"confirmation_id": preview["confirmation_id"]})
            assert foreign_confirmation["error"]["code"] == "CONFIRMATION_NOT_FOUND"
            placed = await _call(owner, "place_order", {"confirmation_id": preview["confirmation_id"]})
            assert placed["placed"] and placed["status"] == "PLACED"
            duplicate = await _call(owner, "place_order", {"confirmation_id": preview["confirmation_id"]})
            assert duplicate["error"]["code"] == "CONFIRMATION_CONSUMED"
            initial_track = await _call(owner, "track_order", {"order_id": placed["order_id"]})
            assert initial_track["order_id"] == placed["order_id"] and initial_track["status_history"]
            foreign_track = await _call(other, "track_order", {"order_id": placed["order_id"]})
            foreign_cancel = await _call(other, "cancel_order", {"order_id": placed["order_id"]})
            assert foreign_track["error"]["code"] == "ORDER_NOT_FOUND"
            assert foreign_cancel["error"]["code"] == "ORDER_NOT_FOUND"
            cancelled = await _call(owner, "cancel_order", {"order_id": placed["order_id"]})
            assert cancelled["cancelled"] and cancelled["status"] == "CANCELLED"
            cancelled_track = await _call(owner, "track_order", {"order_id": placed["order_id"]})
            assert cancelled_track["status"] == "CANCELLED"
            terminal_cancel = await _call(owner, "cancel_order", {"order_id": placed["order_id"]})
            assert terminal_cancel["error"]["code"] == "ORDER_TERMINAL"

            second_add = await _call(owner, "add_to_cart", {"dish_id": safe_dish["dish_id"], "quantity": 1})
            second_preview = await _call(owner, "preview_order", {})
            second_order = await _call(owner, "place_order", {"confirmation_id": second_preview["confirmation_id"]})
            assert second_order["placed"]

            high_quantity = min(99, 2000 // safe_dish["price"] + 1)
            assert safe_dish["price"] * high_quantity > 2000
            high_add = await _call(high, "add_to_cart", {"dish_id": safe_dish["dish_id"], "quantity": high_quantity})
            assert high_add["cart"] is not None
            high_preview = await _call(high, "preview_order", {})
            assert high_preview["additional_approval_required"] is True
            high_blocked = await _call(high, "place_order", {"confirmation_id": high_preview["confirmation_id"]})
            assert high_blocked["error"]["code"] == "HIGH_VALUE_APPROVAL_REQUIRED"
            assert high_blocked["additional_approval_required"] is True and not high_blocked["placed"]

            with open(fixture_path, "w", encoding="utf-8") as fixture:
                json.dump({
                    "order_id": second_order["order_id"],
                    "confirmation_id": high_preview["confirmation_id"],
                }, fixture)


async def _cutoff() -> None:
    primary = os.environ["TWIGGY_TEST_TOKENS"].split(";")[0]
    fixture = json.loads(open(os.environ["TWIGGY_FIXTURE_PATH"], encoding="utf-8").read())
    async with _server() as port:
        async with _client(port, primary) as client:
            tracking = await _call(client, "track_order", {"order_id": fixture["order_id"]})
            assert tracking["status"] == "OUT_FOR_DELIVERY"
            denied = await _call(client, "cancel_order", {"order_id": fixture["order_id"]})
            assert denied["error"]["code"] == "CANCELLATION_NOT_ALLOWED"


async def _delivered_and_expired() -> None:
    primary, _, high_value = os.environ["TWIGGY_TEST_TOKENS"].split(";")
    fixture = json.loads(open(os.environ["TWIGGY_FIXTURE_PATH"], encoding="utf-8").read())
    async with _server() as port:
        async with AsyncExitStack() as stack:
            owner = await stack.enter_async_context(_client(port, primary))
            high = await stack.enter_async_context(_client(port, high_value))
            delivered = await _call(owner, "track_order", {"order_id": fixture["order_id"]})
            assert delivered["status"] == "DELIVERED"
            terminal = await _call(owner, "cancel_order", {"order_id": fixture["order_id"]})
            assert terminal["error"]["code"] == "ORDER_TERMINAL"
            expired = await _call(high, "place_order", {"confirmation_id": fixture["confirmation_id"]})
            assert expired["error"]["code"] == "CONFIRMATION_EXPIRED"


async def main() -> None:
    phase = os.environ["TWIGGY_SMOKE_PHASE"]
    if phase == "prepare":
        await _prepare()
    elif phase == "cutoff":
        await _cutoff()
    elif phase == "terminal":
        await _delivered_and_expired()
    else:
        raise ValueError("Unknown smoke-test phase.")


if __name__ == "__main__":
    asyncio.run(main())
