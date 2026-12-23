import httpx
import pytest

from tests.live_agent_e2e import (
    MANDATORY, _cart_state, _choose_pair, _conversation_timeout, _is_clarification,
    _safe_http_failure, _trace_from_paths,
)


def test_live_agent_smoke_pair_uses_selected_unique_eligible_ids_and_budget():
    menu = {"items": [
        {"id": "D0001", "name": "Paneer Tikka", "veg_type": "veg", "jain_friendly": True,
         "allergens": [], "price": 400},
        {"id": "D0002", "name": "Plain Dosa", "veg_type": "veg", "jain_friendly": True,
         "allergens": [], "price": 300},
        {"id": "D0003", "name": "Unsafe", "veg_type": "nonveg", "jain_friendly": False,
         "allergens": ["peanut"], "price": 10},
        {"id": "D0004", "name": "Not in agent results", "veg_type": "veg", "jain_friendly": True,
         "allergens": [], "price": 10},
    ]}
    first, second = _choose_pair(menu, ["D0001", "D0002", "D0003"])
    assert (first["id"], second["id"]) == ("D0001", "D0002")
    assert first["price"] * 2 + second["price"] <= 1800


def test_live_agent_smoke_rejects_ambiguous_names_and_tracks_actual_mcp_paths():
    menu = {"items": [
        {"id": "D0001", "name": "Dosa", "veg_type": "veg", "jain_friendly": True, "allergens": [], "price": 100},
        {"id": "D0002", "name": "dosa", "veg_type": "veg", "jain_friendly": True, "allergens": [], "price": 100},
        {"id": "D0003", "name": "Idli", "veg_type": "veg", "jain_friendly": True, "allergens": [], "price": 100},
        {"id": "D0004", "name": "Crisp Idli", "veg_type": "veg", "jain_friendly": True, "allergens": [], "price": 100},
    ]}
    first, second = _choose_pair(menu, ["D0001", "D0002", "D0003", "D0004"])
    assert (first["id"], second["id"]) == ("D0003", "D0004")
    assert MANDATORY == {
        "search_restaurants", "get_menu", "add_to_cart", "view_cart", "preview_order",
        "place_order", "track_order", "cancel_order",
    }
    trace = _trace_from_paths([
        "/api/restaurants", "/api/restaurants/R001/menu", "/api/cart/items/batch",
        "/api/orders/preview", "/api/orders", "/api/orders/0123456789abcdef01234567/track",
    ])
    assert trace == ["search_restaurants", "get_menu", "add_items_to_cart",
                     "preview_order", "list_orders", "track_order"]


def test_live_auth_failure_reports_status_and_sanitized_error_fields():
    response = httpx.Response(401, json={"error": {
        "code": "UNAUTHENTICATED", "message": "The bearer token is invalid.", "private": "discard",
    }})
    detail = _safe_http_failure("Express authenticated profile check", response)
    assert "HTTP 401" in detail
    assert "UNAUTHENTICATED" in detail
    assert "The bearer token is invalid." in detail
    assert "private" not in detail and "discard" not in detail
    bearer_error = httpx.Response(401, json={"error": {
        "code": "UNAUTHENTICATED",
        "message": "Rejected Bearer " + "a" * 24 + "." + "b" * 12 + "." + "c" * 12,
    }})
    assert "a" * 24 not in _safe_http_failure("Identity", bearer_error)
    missing_route = httpx.Response(404, text="Not Found")
    assert "HTTP 404" in _safe_http_failure("FastAPI identity path", missing_route)
    assert '"body": "Not Found"' in _safe_http_failure("FastAPI identity path", missing_route)


def test_live_conversation_timeout_is_long_read_only_and_configurable(monkeypatch):
    monkeypatch.delenv("LIVE_CONVERSATION_READ_TIMEOUT_SECONDS", raising=False)
    default = _conversation_timeout(30)
    assert default.read == 900
    assert default.connect == 10 and default.write == 10 and default.pool == 10

    monkeypatch.setenv("LIVE_CONVERSATION_READ_TIMEOUT_SECONDS", "1200")
    configured = _conversation_timeout(4)
    assert configured.read == 1200
    assert configured.connect == 4 and configured.write == 4 and configured.pool == 4

    monkeypatch.setenv("LIVE_CONVERSATION_READ_TIMEOUT_SECONDS", "not-a-number")
    with pytest.raises(ValueError, match="must be numeric"):
        _conversation_timeout(5)


def test_live_runner_handles_only_a_single_ready_clarification_turn():
    question = {"status": "ready", "assistant_message": "Which exact dish IDs should I add?"}
    assert _is_clarification(question)
    assert not _is_clarification({"status": "error", "assistant_message": "Which dish?"})
    assert not _is_clarification({"status": "ready", "assistant_message": "Added to cart."})


def test_live_runner_cart_snapshot_detects_any_pending_clarification_mutation():
    before = {"cart": {"version": 4, "total": 250, "items": [
        {"dish_id": "D1001", "quantity": 1},
    ]}}
    unchanged = {"cart": {"version": 4, "total": 250, "items": [
        {"dish_id": "D1001", "quantity": 1},
    ]}}
    mutated = {"cart": {"version": 5, "total": 550, "items": [
        {"dish_id": "D1001", "quantity": 1}, {"dish_id": "D1002", "quantity": 2},
    ]}}
    assert _cart_state(before) == _cart_state(unchanged)
    assert _cart_state(before) != _cart_state(mutated)
