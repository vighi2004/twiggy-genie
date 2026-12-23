r"""Manual live Groq + authenticated conversation + MCP + Express/Atlas smoke.

Run from ai-service only when ready to spend configured provider quota:
    .venv\Scripts\python.exe -m tests.live_agent_e2e
"""
import asyncio
from contextlib import asynccontextmanager
import json
import logging
import math
import os
import re
import socket
import subprocess
import time
from pathlib import Path

import httpx
import uvicorn
from langgraph.checkpoint.memory import InMemorySaver
from mcp import ClientSession
from mcp.client.streamable_http import streamable_http_client

from tests.live_conversation_smoke import _model_pacer
from tests.live_mcp_e2e import ROOT, _token_subject

logging.getLogger("mcp").setLevel(logging.WARNING)
logging.getLogger("httpx").setLevel(logging.WARNING)

MANDATORY = {
    "search_restaurants", "get_menu", "add_to_cart", "view_cart", "preview_order",
    "place_order", "track_order", "cancel_order",
}
MANDATORY_INPUTS = {
    "search_restaurants": {"name", "city", "cuisine", "dietary_preference", "price_band", "min_rating",
                           "availability", "max_distance_km", "max_eta_minutes", "sort", "page", "limit"},
    "get_menu": {"restaurant_id", "veg_type", "jain", "allergens", "min_price", "max_price",
                 "min_rating", "page", "limit"},
    "add_to_cart": {"dish_id", "quantity"}, "view_cart": set(), "preview_order": set(),
    "place_order": {"confirmation_id"}, "track_order": {"order_id"}, "cancel_order": {"order_id"},
}


def _conversation_timeout(backend_timeout_seconds: float, read_timeout_seconds: float | None = None) -> httpx.Timeout:
    """Long test-only read budget; keep connection/write/pool limits short."""
    if read_timeout_seconds is None:
        raw = os.getenv("LIVE_CONVERSATION_READ_TIMEOUT_SECONDS", "900")
        try:
            read_timeout_seconds = float(raw)
        except ValueError as error:
            raise ValueError("LIVE_CONVERSATION_READ_TIMEOUT_SECONDS must be numeric.") from error
    if not math.isfinite(read_timeout_seconds) or not 1 <= read_timeout_seconds <= 3600:
        raise ValueError("LIVE_CONVERSATION_READ_TIMEOUT_SECONDS must be between 1 and 3600 seconds.")
    bounded = min(max(float(backend_timeout_seconds), 0.1), 10.0)
    return httpx.Timeout(connect=bounded, read=read_timeout_seconds, write=bounded, pool=bounded)


def _port():
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        return listener.getsockname()[1]


def _choose_pair(menu, selected_ids, budget=1800):
    selected = set(selected_ids)
    dishes = [dish for dish in menu.get("items", [])
              if dish.get("id") in selected and dish.get("veg_type") == "veg"
              and dish.get("jain_friendly") is True and "peanut" not in dish.get("allergens", [])
              and isinstance(dish.get("price"), int)]
    counts = {}
    for dish in dishes:
        counts[dish["name"].casefold()] = counts.get(dish["name"].casefold(), 0) + 1
    dishes = [dish for dish in dishes if counts[dish["name"].casefold()] == 1]
    for i, first in enumerate(dishes):
        for second in dishes[i + 1:]:
            if first["id"] != second["id"] and first["price"] * 2 + second["price"] <= budget:
                return first, second
    raise AssertionError("No two uniquely named agent-selected compatible dishes fit the smoke budget.")


def _safe_http_failure(label, response):
    detail = {}
    try:
        payload = response.json()
        error = payload.get("error") if isinstance(payload, dict) else None
        if isinstance(error, dict):
            code, message = error.get("code"), error.get("message")
            if isinstance(code, str) and code.isascii() and code.replace("_", "").isalnum():
                detail["code"] = code[:80]
            if isinstance(message, str):
                sanitized = re.sub(
                    r"(?i)\bBearer\s+[A-Za-z0-9._~+/=-]{20,}",
                    "Bearer [REDACTED]", message,
                )
                sanitized = re.sub(
                    r"\b[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b",
                    "[REDACTED]", sanitized,
                )
                detail["message"] = sanitized[:200]
        elif isinstance(payload, dict) and isinstance(payload.get("detail"), str):
            detail["detail"] = payload["detail"][:200]
    except ValueError:
        pass
    if response.status_code == 404 and not detail and response.text:
        detail["body"] = " ".join(response.text.split())[:80]
    suffix = "; " + json.dumps(detail, ensure_ascii=False) if detail else ""
    return f"{label}: HTTP {response.status_code}{suffix}"


def _require_status(label, response, expected=200):
    if response.status_code != expected:
        raise RuntimeError(_safe_http_failure(label, response))
    try:
        return response.json()
    except ValueError as error:
        raise RuntimeError(f"{label}: HTTP {response.status_code}; expected a JSON response.") from error


@asynccontextmanager
async def _serve(app, port):
    server = uvicorn.Server(uvicorn.Config(
        app, host="127.0.0.1", port=port, log_level="error", timeout_graceful_shutdown=30,
    ))
    task = asyncio.create_task(server.serve())
    try:
        for _ in range(200):
            if server.started:
                break
            await asyncio.sleep(.05)
        assert server.started, "FastAPI conversation/MCP service did not start."
        yield
    finally:
        server.should_exit = True
        await task


async def _run(model_override=None):
    backend_port, ai_port = _port(), _port()
    backend_url, ai_url = f"http://127.0.0.1:{backend_port}", f"http://127.0.0.1:{ai_port}"
    os.environ["PORT"] = str(backend_port)
    os.environ["BACKEND_BASE_URL"] = backend_url
    os.environ["ORDER_SIM_MIN_OUT_FOR_DELIVERY_MS"] = "3600000"
    backend_process = subprocess.Popen(
        ["node", "src/server.js"], cwd=ROOT / "backend", env=os.environ.copy(),
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    created_ids, conversation_id, owner_id = [], None, None
    token, backend_http = None, None
    metrics, tool_paths = [], []
    pacing = {"pacing_wait_ms": 0, "pacing_wait_count": 0}
    try:
        async with httpx.AsyncClient(timeout=2) as health:
            for _ in range(200):
                if backend_process.poll() is not None:
                    raise RuntimeError("Express exited before its health check.")
                try:
                    if (await health.get(f"{backend_url}/api/health")).is_success:
                        break
                except httpx.HTTPError:
                    pass
                await asyncio.sleep(.1)
            else:
                raise RuntimeError("Express is not healthy; check backend/.env and Atlas access.")

        os.environ["BACKEND_BASE_URL"] = backend_url
        from app.agent.conversations import ConversationManager
        from app.agent.graph import build_graph
        from app.agent.llm import create_llm
        from app.agent.mcp_client import MCPToolClient
        from app.backend_client.client import BackendApiClient
        from app.config.settings import get_settings
        from app.main import create_app

        get_settings.cache_clear()
        settings = get_settings()
        provider_url = str(settings.llm_base_url) if model_override is None else "scripted-mock://local"
        model_name = settings.llm_model if model_override is None else type(model_override).__name__
        pace_hook, pacing = _model_pacer(
            float(os.getenv("LIVE_MODEL_MIN_INTERVAL_SECONDS", "60")) if model_override is None else 0
        )
        backend_http = httpx.AsyncClient(base_url=backend_url, timeout=settings.http_timeout_seconds)
        backend_client = BackendApiClient(backend_http)
        original_request = backend_client.request

        async def recorded_request(method, path, **kwargs):
            if path != "/api/auth/me" and path != "/api/eval/token":
                tool_paths.append(path)
            return await original_request(method, path, **kwargs)

        backend_client.request = recorded_request
        checkpointer = InMemorySaver()
        mcp_client = MCPToolClient(f"{ai_url}/mcp", settings.http_timeout_seconds, backend_url)
        graph = build_graph(
            model_override or create_llm(settings),
            provider_url=provider_url, model_name=model_name,
            mcp_client=mcp_client, checkpointer=checkpointer,
            max_model_iterations=settings.agent_max_model_iterations,
            max_tool_calls=settings.agent_max_tool_calls,
            history_max_messages=settings.agent_history_max_messages,
            history_token_budget=settings.agent_history_token_budget,
            input_token_budget=settings.llm_input_token_budget,
            max_model_attempts=settings.llm_max_attempts,
            model_deadline_seconds=settings.llm_request_deadline_seconds,
            model_attempt_hook=pace_hook,
        )
        manager = ConversationManager(
            graph, checkpointer, history_max_messages=settings.agent_history_max_messages,
            history_token_budget=settings.agent_history_token_budget,
            provider_url=provider_url, model_name=model_name,
        )
        application = create_app(backend_client, manager)
        conversation_read_timeout = _conversation_timeout(settings.http_timeout_seconds)
        async with _serve(application, ai_port):
            # This test-only client makes one attempt per request. Long reads are supplied
            # only to conversation create/message calls; setup, cart and approval stay bounded.
            async with httpx.AsyncClient(base_url=ai_url, timeout=settings.http_timeout_seconds) as api:
                issued = await api.post("/api/eval/token", json={
                    "diet": "jain", "allergens": ["peanut"], "city": "Pune", "budget": 1800,
                })
                token_payload = _require_status("FastAPI evaluation-token proxy", issued)
                if not isinstance(token_payload, dict) or set(token_payload) != {"token"} or not isinstance(token_payload["token"], str):
                    raise RuntimeError("Evaluation token endpoint did not return exactly one token field.")
                token = token_payload["token"]
                created_ids.append(_token_subject(token))
                headers = {"Authorization": f"Bearer {token}"}
                # /api/auth/me belongs to Express. The FastAPI origin intentionally exposes
                # /api/eval/token and conversation routes, not a generic commerce proxy.
                identity = await backend_http.get("/api/auth/me", headers=headers)
                if identity.status_code != 200:
                    raise RuntimeError(_safe_http_failure("Express authenticated profile check", identity))
                identity_payload = identity.json()
                profile = identity_payload.get("user") if isinstance(identity_payload, dict) else None
                if not isinstance(profile, dict) or profile.get("_id") != created_ids[0]:
                    raise RuntimeError("Express authenticated profile did not match the eval token subject.")
                owner_id = profile["_id"]
                started = time.perf_counter()

                # Actual official SDK initialize/list verifies the unchanged required contracts.
                async with httpx.AsyncClient(headers=headers, timeout=20) as mcp_http:
                    async with streamable_http_client(f"{ai_url}/mcp", http_client=mcp_http) as (read, write, _):
                        async with ClientSession(read, write) as session:
                            assert (await session.initialize()).serverInfo.name == "Twiggy Genie"
                            listed = await session.list_tools()
                            by_name = {tool.name: tool for tool in listed.tools}
                            assert MANDATORY <= by_name.keys()
                            assert all(isinstance(by_name[name].inputSchema, dict)
                                       and isinstance(by_name[name].outputSchema, dict) for name in MANDATORY)
                            assert all(set(by_name[name].inputSchema.get("properties", {})) == MANDATORY_INPUTS[name]
                                       for name in MANDATORY)
                            batch_input_schema = by_name["add_items_to_cart"].inputSchema

                response = await api.post("/api/conversations", headers=headers, json={"message":
                    "Find an open restaurant in Pune and show me its current menu. My saved diet is Jain and I have a peanut allergy."},
                    timeout=conversation_read_timeout)
                discovery = _require_status("FastAPI conversation create", response)
                conversation_id = discovery["conversation_id"]
                metrics.append(discovery["metrics"])
                context = discovery["catalog"]
                assert discovery["status"] == "ready" and context.get("selected_dish_ids"), discovery
                restaurant_id = context["last_restaurant_id"]
                # Restaurant/menu is an Express commerce API, never a FastAPI conversation route.
                menu_response = await backend_http.get(f"/api/restaurants/{restaurant_id}/menu", headers=headers)
                menu_payload = _require_status("Express restaurant menu", menu_response)
                first, second = _choose_pair(menu_payload, context["selected_dish_ids"])

                async def send(text):
                    result = await api.post(f"/api/conversations/{conversation_id}/messages",
                                            headers=headers, json={"message": text},
                                            timeout=conversation_read_timeout)
                    data = _require_status("FastAPI conversation message", result)
                    metrics.append(data["metrics"])
                    return data

                expected = {first["id"]: 2, second["id"]: 1}
                natural_request = f"Add two servings of {first['name']} and one serving of {second['name']} to my cart."
                cart_before_add_response = await backend_http.get("/api/cart", headers=headers)
                cart_before_add = _require_status("Express cart before requested batch", cart_before_add_response)
                cart_before_add_state = _cart_state(cart_before_add)
                batch_path_count_before = tool_paths.count("/api/cart/items/batch")
                added = await send(natural_request)
                clarification_asked = False
                clarification_cart_unchanged = False
                if _is_clarification(added):
                    clarification_asked = True
                    if tool_paths.count("/api/cart/items/batch") != batch_path_count_before:
                        raise AssertionError("A batch mutation reached Express before the clarification was answered.")
                    cart_after_question_response = await backend_http.get("/api/cart", headers=headers)
                    cart_after_question = _require_status(
                        "Express cart while clarification is pending", cart_after_question_response,
                    )
                    if _cart_state(cart_after_question) != cart_before_add_state:
                        raise AssertionError("Cart changed while the agent was asking for dish clarification.")
                    clarification_cart_unchanged = True
                    exact_reply = (
                        f"Use exactly these canonical dish IDs and quantities: "
                        f"{first['id']} quantity 2; {second['id']} quantity 1. Add only those items."
                    )
                    added = await send(exact_reply)
                    if _is_clarification(added):
                        raise AssertionError(json.dumps({
                            "error": "Agent asked a second clarification after exact canonical IDs and quantities.",
                            "assistant_message": added.get("assistant_message"),
                            "status": added.get("status"), "metrics": added.get("metrics"),
                            "tool_paths": tool_paths,
                        }, ensure_ascii=False))
                added_cart = added.get("cart")
                if (added.get("status") != "ready" or not isinstance(added_cart, dict)
                        or not isinstance(added_cart.get("items"), list)):
                    from langchain_core.messages import ToolMessage
                    snapshot = await manager.graph.aget_state(manager._config(owner_id, conversation_id))
                    last_results = [
                        {"name": item.name, "content": item.content[:500]}
                        for item in snapshot.values.get("messages", [])
                        if isinstance(item, ToolMessage)
                    ][-3:]
                    raise AssertionError(json.dumps({
                        "scenario": "natural-language batch cart response",
                        "status": added.get("status"), "assistant_message": added.get("assistant_message"),
                        "metrics": added.get("metrics"), "observed_commerce_paths": tool_paths,
                        "batch_input_schema": batch_input_schema,
                        "last_tool_results": last_results,
                        "error": added.get("error"),
                    }, ensure_ascii=False))
                assert {item["dish_id"]: item["quantity"] for item in added_cart["items"]} == expected, (
                    "Natural-language batch cart result did not match the requested canonical dishes."
                )
                cart = await backend_http.get("/api/cart", headers=headers)
                cart_payload = _require_status("Express cart read", cart)
                total = first["price"] * 2 + second["price"]
                assert cart_payload["cart"]["total"] == total <= 1800
                assert {item["dish_id"]: item["quantity"] for item in cart_payload["cart"]["items"]} == expected

                preview = await send("Create an authoritative order preview for my current cart.")
                assert preview["status"] == "pending_approval", preview
                pending = preview.get("pending_confirmation") or {}
                confirmation_id = pending.get("confirmation_id")
                assert isinstance(confirmation_id, str) and len(confirmation_id) >= 40
                preview_snapshot = pending.get("preview") or {}
                assert preview_snapshot.get("total") == total
                assert {item["dish_id"]: item["quantity"] for item in preview_snapshot.get("items", [])} == expected
                before = await backend_http.get("/api/orders", headers=headers)
                before_payload = _require_status("Express pre-approval order list", before)
                assert before_payload["orders"] == [], "An order exists before explicit approval."

                # No LLM request or unnecessary operation between preview and explicit approval.
                approved = await api.post(f"/api/conversations/{conversation_id}/approval", headers=headers, json={
                    "pending_preview_id": confirmation_id, "decision": "approve", "stage": "primary",
                })
                approval_payload = _require_status("FastAPI authenticated preview approval", approved)
                assert approval_payload.get("status") == "placed", "Approval did not place the previewed order."
                order_id = approval_payload["order"]["order_id"]
                if not re.fullmatch(r"[a-fA-F0-9]{24}", order_id):
                    raise AssertionError("Approval returned an invalid canonical order ID.")
                persisted = await backend_http.get(f"/api/orders/{order_id}", headers=headers)
                persisted_payload = _require_status("Express persisted order detail", persisted)
                order = persisted_payload["order"]
                assert order["order_id"] == order_id and order["total"] == total
                assert {item["dish_id"]: item["quantity"] for item in order["items"]} == expected

                tracked = await send("Track my last order.")
                assert tracked["status"] == "ready" and tracked.get("tracking", {}).get("order_id") == order_id, tracked
                assert tracked["tracking"]["status"] in {
                    "PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED",
                }
                trace = _trace_from_paths(tool_paths)
                assert "search_restaurants" in trace and "get_menu" in trace, trace
                assert "add_items_to_cart" in trace and "preview_order" in trace and "track_order" in trace, trace
                elapsed = round((time.perf_counter() - started) * 1000)
                final_state = await manager.graph.aget_state(manager._config(owner_id, conversation_id))
                recovered_errors = _mcp_error_codes(final_state.values.get("messages", []))
                print(json.dumps({
                    "provider": "Groq" if model_override is None else "scripted_mock",
                    "model": model_name,
                    "mandatory_mcp_contracts_verified": True, "mandatory_tools": sorted(MANDATORY),
                    "conversation_id": conversation_id, "restaurant_id": restaurant_id,
                    "dish_ids": [first["id"], second["id"]], "order_id": order_id, "total": total,
                    "preapproval_order_count": 0, "persisted_order_verified": True,
                    "clarification_asked": clarification_asked,
                    "clarification_cart_unchanged": clarification_cart_unchanged,
                    "clarification_resolved_by": (
                        [{"dish_id": first["id"], "quantity": 2}, {"dish_id": second["id"], "quantity": 1}]
                        if clarification_asked else None
                    ),
                    "recovered_mcp_tool_errors": recovered_errors,
                    "tracking_status": tracked["tracking"]["status"], "tool_trace": trace,
                    "model_calls": sum(int(x.get("model_calls", 0)) for x in metrics),
                    "tool_executions": sum(int(x.get("tool_calls", 0)) for x in metrics),
                    "input_tokens": sum(int(x.get("input_tokens", 0)) for x in metrics),
                    "output_tokens": sum(int(x.get("output_tokens", 0)) for x in metrics),
                    "turn_metrics": metrics, "pacing_wait_ms": pacing["pacing_wait_ms"],
                    "pacing_wait_count": pacing["pacing_wait_count"], "elapsed_ms": elapsed,
                    "active_graph_latency_ms": sum(int(x.get("request_latency_ms", 0)) for x in metrics),
                    "elapsed_excluding_pacing_ms": max(0, elapsed - pacing["pacing_wait_ms"]),
                }, ensure_ascii=False))
    finally:
        # This manual runner uses InMemorySaver; stopping its local FastAPI process discards its thread.
        if backend_http is not None:
            await backend_http.aclose()
        if created_ids:
            cleaned = subprocess.run(
                ["node", str(ROOT / "backend" / "scripts" / "cleanup-eval-users.js"), *created_ids],
                cwd=ROOT / "backend", capture_output=True, text=True, check=False,
            )
            print(cleaned.stdout.strip())
            if cleaned.returncode:
                print(cleaned.stderr.strip())
                raise RuntimeError("Exact-ID eval cleanup failed.")
        if backend_process.poll() is None:
            backend_process.terminate()
            try:
                backend_process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                backend_process.kill()
                backend_process.wait(timeout=5)


def main():
    asyncio.run(_run())


def _trace_from_paths(paths):
    trace = []
    for path in paths:
        if path.startswith("/api/restaurants"):
            name = "get_menu" if "/menu" in path else "search_restaurants"
        elif path == "/api/cart/items/batch":
            name = "add_items_to_cart"
        elif path == "/api/cart":
            name = "view_cart"
        elif path == "/api/orders/preview":
            name = "preview_order"
        elif path == "/api/orders":
            name = "list_orders"
        elif path.endswith("/track"):
            name = "track_order"
        else:
            continue
        trace.append(name)
    return trace


def _is_clarification(response):
    if not isinstance(response, dict) or response.get("status") not in {"ready", "clarification_needed"}:
        return False
    text = response.get("assistant_message")
    if not isinstance(text, str):
        return False
    normalized = text.casefold()
    return "?" in text or any(phrase in normalized for phrase in ("which one", "which dish", "please clarify"))


def _cart_state(cart_payload):
    cart = cart_payload.get("cart") if isinstance(cart_payload, dict) else None
    if not isinstance(cart, dict) or not isinstance(cart.get("items"), list):
        raise AssertionError("Express cart response did not contain a canonical cart snapshot.")
    items = tuple(sorted((item["dish_id"], item["quantity"]) for item in cart["items"]))
    return cart.get("version"), cart.get("total"), items


def _mcp_error_codes(messages):
    from langchain_core.messages import ToolMessage

    errors = []
    for item in messages:
        if not isinstance(item, ToolMessage) or not isinstance(item.content, str):
            continue
        try:
            payload = json.loads(item.content)
        except ValueError:
            continue
        error = payload.get("error") if isinstance(payload, dict) else None
        code = error.get("code") if isinstance(error, dict) else None
        if isinstance(code, str) and code.isascii() and code.replace("_", "").isalnum():
            errors.append({"tool": item.name, "code": code[:80]})
    return errors


if __name__ == "__main__":
    main()
