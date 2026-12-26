import json
from contextlib import asynccontextmanager
from contextvars import ContextVar, Token
from typing import Any, Literal

import httpx
from langchain_core.tools import StructuredTool
from mcp import ClientSession
from mcp.client.streamable_http import streamable_http_client
from pydantic import BaseModel, ConfigDict, create_model


class MCPClientError(RuntimeError):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


_request_bearer: ContextVar[str | None] = ContextVar("agent_mcp_bearer", default=None)


class MCPToolClient:
    """Stateless official SDK client; bearer credentials exist only in request context."""

    def __init__(self, server_url: str, timeout_seconds: float = 10, backend_base_url: str | None = None):
        self.server_url = server_url
        self.timeout_seconds = timeout_seconds
        self.backend_base_url = backend_base_url

    async def approve_high_value(self, confirmation_id: str) -> dict[str, Any]:
        """Perform one authenticated, fixed-path approval request; never retry a mutation."""
        bearer = _request_bearer.get()
        if not bearer:
            raise MCPClientError("MCP_AUTH_REQUIRED", "An authenticated user context is required.")
        if not self.backend_base_url:
            raise MCPClientError("BACKEND_UNAVAILABLE", "The approval API is not configured.")
        timeout = httpx.Timeout(self.timeout_seconds)
        try:
            async with httpx.AsyncClient(base_url=self.backend_base_url, timeout=timeout) as client:
                response = await client.post(
                    f"/api/orders/confirmations/{confirmation_id}/approve-high-value",
                    headers={"Authorization": f"Bearer {bearer}"}, json={},
                )
        except httpx.TimeoutException as error:
            raise MCPClientError("BACKEND_TIMEOUT", "The approval request timed out; it was not retried.") from error
        except httpx.RequestError as error:
            raise MCPClientError("BACKEND_UNAVAILABLE", "The approval service is unavailable.") from error
        try:
            payload = response.json()
        except ValueError:
            raise MCPClientError("INVALID_BACKEND_RESPONSE", "The approval service returned invalid data.")
        if not response.is_success:
            error = payload.get("error", {}) if isinstance(payload, dict) else {}
            code = error.get("code") if isinstance(error, dict) else None
            safe_code = code if isinstance(code, str) and code.isascii() and code.replace("_", "").isalnum() else "BACKEND_REQUEST_FAILED"
            raise MCPClientError(safe_code, "The backend rejected high-value approval.")
        approval = payload.get("approval") if isinstance(payload, dict) else None
        if not isinstance(approval, dict) or approval.get("confirmation_id") != confirmation_id or approval.get("approved") is not True:
            raise MCPClientError("INVALID_BACKEND_RESPONSE", "The approval service returned invalid data.")
        return approval

    @staticmethod
    @asynccontextmanager
    async def authenticated_as(bearer_token: str):
        if not bearer_token or not bearer_token.strip():
            raise MCPClientError("MCP_AUTH_REQUIRED", "An authenticated user context is required.")
        context_token: Token = _request_bearer.set(bearer_token)
        try:
            yield
        finally:
            _request_bearer.reset(context_token)

    @asynccontextmanager
    async def _session(self):
        bearer = _request_bearer.get()
        if bearer is None:
            raise MCPClientError("MCP_AUTH_REQUIRED", "An authenticated user context is required.")
        timeout = httpx.Timeout(self.timeout_seconds)
        async with httpx.AsyncClient(
            headers={"Authorization": f"Bearer {bearer}"}, timeout=timeout
        ) as http_client:
            try:
                async with streamable_http_client(
                    self.server_url, http_client=http_client
                ) as (read_stream, write_stream, _):
                    async with ClientSession(read_stream, write_stream) as session:
                        await session.initialize()
                        yield session
            except MCPClientError:
                raise
            except httpx.TimeoutException as error:
                raise MCPClientError("MCP_TIMEOUT", "The MCP request timed out.") from error
            except (httpx.HTTPError, OSError) as error:
                raise MCPClientError("MCP_UNAVAILABLE", "The MCP server could not be reached.") from error
            except Exception as error:
                raise MCPClientError("MCP_PROTOCOL_ERROR", "The MCP server request failed.") from error

    async def discover(self):
        async with self._session() as session:
            result = await session.list_tools()
            return result.tools

    async def call(self, name: str, arguments: dict[str, Any]) -> dict[str, Any]:
        async with self._session() as session:
            try:
                result = await session.call_tool(name, arguments)
            except httpx.TimeoutException as error:
                raise MCPClientError("MCP_TIMEOUT", "The MCP tool call timed out.") from error
            except (httpx.HTTPError, OSError) as error:
                raise MCPClientError("MCP_UNAVAILABLE", "The MCP server could not be reached.") from error
            except Exception as error:
                raise MCPClientError("MCP_TOOL_CALL_FAILED", "The MCP tool call failed.") from error
        if result.isError:
            structured = result.structuredContent
            if isinstance(structured, dict):
                return structured
            return {"error": {"code": "MCP_TOOL_ERROR", "message": "The MCP tool returned an error."}}
        if isinstance(result.structuredContent, dict):
            return result.structuredContent
        return {"content": [item.model_dump(mode="json") for item in result.content if getattr(item, "text", None)]}

    async def langchain_tools(self, allowed_names: set[str]) -> list[StructuredTool]:
        discovered = await self.discover()
        schemas = {tool.name: tool for tool in discovered}
        missing = allowed_names - schemas.keys()
        if missing:
            raise MCPClientError("MCP_TOOL_MISSING", "A required read-only MCP tool is unavailable.")
        tools: list[StructuredTool] = []
        for name in sorted(allowed_names):
            spec = schemas[name]
            schema = spec.inputSchema
            fields = {}
            required = set(schema.get("required", []))
            profile_owned_fields = {
                "search_restaurants": {"dietary_preference"},
                "get_menu": {"veg_type", "allergens"},
            }.get(name, set())
            for field_name, definition in schema.get("properties", {}).items():
                # Saved user restrictions are applied by Express from the bearer profile.
                # The model must not invent or override those policy inputs.
                if field_name in profile_owned_fields:
                    continue
                annotation = _json_type(definition, schema.get("$defs", {}))
                default = ... if field_name in required else definition.get("default", None)
                fields[field_name] = (annotation, default)
            args_schema = create_model(
                f"{name.title().replace('_', '')}Arguments",
                __config__=ConfigDict(extra="forbid"),
                **fields,
            )

            async def invoke(_name=name, **kwargs):
                return await self.call(_name, _plain_json(kwargs))

            safe_descriptions = {
                "search_dishes": "Search current eligible dishes by a clear food name across the authenticated user's saved city. Saved profile diet, allergens and budget and current restaurant availability are enforced. Returns current prices, ETA and canonical dish/restaurant IDs. A complete zero-result response proves no match; alternatives never change the cart.",
                "search_restaurants": "Search restaurants using optional name, city, cuisine, price, rating and ETA filters. Do not provide a dietary profile; saved dietary and allergen rules are enforced by the authenticated backend.",
                "get_menu": "Read a restaurant menu by original restaurant ID using price, rating or Jain filters. Do not provide dietary type or allergen profile fields; saved profile restrictions are enforced by the authenticated backend. Results preserve IDs, prices, dietary type, Jain suitability, allergens and ETA.",
                "add_to_cart": "Add a canonical dish ID and quantity to the authenticated cart. Server checks current cart version, price, profile restrictions, restaurant availability and budget.",
                "add_items_to_cart": "Atomically add a list of canonical dish IDs and quantities. Use menu IDs and ask one focused question first if a dish name is ambiguous. Server checks current authoritative prices, diet/Jain/allergens, availability, quantity and whole-cart budget; any failure leaves the cart unchanged.",
                "view_cart": "Read the authoritative current cart including canonical IDs, quantities, prices, total, version and ETA.",
                "update_cart_quantity": "Set a current cart line to an exact quantity by canonical dish ID.",
                "remove_cart_item": "Remove one current cart line by canonical dish ID.",
                "clear_cart": "Remove every line from the current authenticated cart after the user explicitly asks to clear it.",
                "replace_cart_item": "Atomically replace a current cart line with another canonical dish ID from the same restaurant.",
                "preview_order": "Create an authoritative, expiring preview of the current cart. This never places an order; the authenticated app asks the user to approve the exact returned preview.",
                "track_order": "Read authoritative status for one canonical order ID. Delivery status is simulated; never cancel based on a status inquiry.",
                "list_orders": "Read recent orders belonging to the authenticated user to resolve 'my last order'. Ask which order when several match.",
            }
            tools.append(StructuredTool(
                name=name,
                description=safe_descriptions.get(name, "Call an authenticated read-only catalog tool."),
                args_schema=args_schema,
                coroutine=invoke,
            ))
        return tools


def _json_type(schema: dict[str, Any], definitions: dict[str, Any] | None = None):
    definitions = definitions or {}
    variants = schema.get("anyOf") or schema.get("oneOf")
    if isinstance(variants, list):
        concrete = [variant for variant in variants
                    if isinstance(variant, dict) and variant.get("type") != "null"]
        if len(concrete) == 1:
            return _json_type(concrete[0], definitions)
    reference = schema.get("$ref")
    if isinstance(reference, str) and reference.startswith("#/$defs/"):
        definition = definitions.get(reference.removeprefix("#/$defs/"))
        if isinstance(definition, dict):
            return _json_type(definition, definitions)
    schema_type = schema.get("type")
    if isinstance(schema_type, list):
        non_null = [value for value in schema_type if value != "null"]
        schema_type = non_null[0] if non_null else "string"
    enum = schema.get("enum")
    if enum:
        return Literal[tuple(enum)]
    if schema_type == "integer":
        return int
    if schema_type == "number":
        return float
    if schema_type == "boolean":
        return bool
    if schema_type == "array":
        return list[_json_type(schema.get("items", {"type": "string"}), definitions)]
    if schema_type == "object":
        properties = schema.get("properties", {})
        if not isinstance(properties, dict) or not properties:
            return dict[str, Any]
        required = set(schema.get("required", []))
        fields = {
            field_name: (
                _json_type(definition, definitions),
                ... if field_name in required else None,
            )
            for field_name, definition in properties.items()
        }
        model_name = "MCPObject_" + "_".join(sorted(properties))
        return create_model(model_name, __config__=ConfigDict(extra="forbid"), **fields)
    return str


def _plain_json(value: Any) -> Any:
    """Convert dynamically validated nested tool inputs to JSON-native MCP arguments."""
    if isinstance(value, BaseModel):
        return value.model_dump(mode="json")
    if isinstance(value, dict):
        return {key: _plain_json(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_plain_json(item) for item in value]
    return value


def compact_tool_result(result: dict[str, Any], tool_name: str) -> str:
    """Apply an output allowlist so unexpected remote fields never enter model context."""
    if isinstance(result.get("error"), dict):
        error = result["error"]
        safe = {"error": {"code": str(error.get("code", "MCP_TOOL_ERROR"))[:80],
                          "message": str(error.get("message", "The MCP tool returned an error."))[:240]}}
        return json.dumps(safe, ensure_ascii=False, separators=(",", ":"))

    common = {"page", "limit", "total", "pages", "message"}
    if tool_name == "search_restaurants":
        restaurant_fields = {
            "restaurant_id", "name", "city", "cuisine", "rating", "is_open", "price_band",
            "distance_km", "travel_minutes", "prep_minutes", "eta_minutes",
        }
        safe = {key: result[key] for key in common if key in result}
        restaurants = result.get("restaurants", [])
        if not isinstance(restaurants, list):
            restaurants = []
        safe["restaurants"] = [
            {key: item[key] for key in restaurant_fields if key in item}
            for item in restaurants[:10] if isinstance(item, dict)
        ]
    elif tool_name == "get_menu":
        restaurant_fields = {"restaurant_id", "name", "city", "cuisine", "rating", "is_open", "price_band"}
        dish_fields = {
            "dish_id", "restaurant_id", "name", "dietary_type", "jain_friendly", "spice_level",
            "allergens", "price", "prep_minutes", "rating", "distance_km", "travel_minutes", "eta_minutes",
        }
        restaurant = result.get("restaurant")
        safe = {key: result[key] for key in common if key in result}
        safe["restaurant"] = (
            {key: restaurant[key] for key in restaurant_fields if key in restaurant}
            if isinstance(restaurant, dict) else None
        )
        dishes = result.get("dishes", [])
        if not isinstance(dishes, list):
            dishes = []
        safe["dishes"] = [
            {key: item[key] for key in dish_fields if key in item}
            for item in dishes[:20] if isinstance(item, dict)
        ]
    elif tool_name == "search_dishes":
        dish_fields = {"dish_id", "restaurant_id", "name", "restaurant_name", "city", "cuisine",
                       "dietary_type", "jain_friendly", "allergens", "price", "rating", "eta_minutes"}
        safe = {key: result[key] for key in ("query", "city", "max_price", "total", "complete", "offset", "message") if key in result}
        for key in ("matches", "alternatives"):
            values = result.get(key, [])
            safe[key] = [{field: item[field] for field in dish_fields if field in item}
                         for item in values[:10] if isinstance(item, dict)] if isinstance(values, list) else []
    elif tool_name in {"view_cart", "add_to_cart", "add_items_to_cart", "update_cart_quantity", "remove_cart_item", "clear_cart", "replace_cart_item"}:
        cart = result.get("cart")
        safe = {"cart": None}
        if isinstance(cart, dict):
            restaurant = cart.get("restaurant")
            safe["cart"] = {
                "restaurant": restaurant,
                "items": [{key: item[key] for key in ("dish_id", "name", "quantity", "unit_price", "line_total") if key in item}
                          for item in cart.get("items", []) if isinstance(item, dict)],
                "total": cart.get("total"), "currency": cart.get("currency"),
                "version": cart.get("version"), "eta_minutes": cart.get("eta_minutes"),
            }
        if result.get("message"):
            safe["message"] = result["message"]
    elif tool_name == "preview_order":
        safe = {key: result[key] for key in (
            "confirmation_id", "cart_version", "total", "currency", "eta_minutes", "expires_at",
            "high_value", "additional_approval_required", "confirmed", "placed",
        ) if key in result}
        restaurant = result.get("restaurant")
        address = result.get("address")
        safe["restaurant"] = {key: restaurant[key] for key in ("restaurant_id", "name") if key in restaurant} if isinstance(restaurant, dict) else None
        safe["address"] = {key: address[key] for key in ("line", "city") if key in address} if isinstance(address, dict) else None
        safe["items"] = [
            {key: item[key] for key in ("dish_id", "name", "quantity", "unit_price", "line_total") if key in item}
            for item in result.get("items", [])[:40] if isinstance(item, dict)
        ]
    elif tool_name == "track_order":
        fields = {"order_id", "total", "currency", "status", "eta_minutes", "estimated_delivery_at",
                  "simulated_delivery", "cancellation_eligible", "delivery_notice"}
        safe = {key: result[key] for key in fields if key in result}
        restaurant = result.get("restaurant")
        safe["restaurant"] = {key: restaurant[key] for key in ("restaurant_id", "name") if key in restaurant} if isinstance(restaurant, dict) else None
        safe["items"] = [{key: item[key] for key in ("dish_id", "name", "quantity", "unit_price", "line_total") if key in item}
                         for item in result.get("items", [])[:40] if isinstance(item, dict)]
        safe["status_history"] = [{key: item[key] for key in ("status", "at") if key in item}
                                  for item in result.get("status_history", [])[:20] if isinstance(item, dict)]
    elif tool_name == "list_orders":
        safe = {"orders": [{key: order[key] for key in (
            "order_id", "restaurant", "items", "total", "currency", "status", "eta_minutes",
            "estimated_delivery_at", "status_history", "cancellation_eligible", "simulated_delivery", "delivery_notice",
        ) if key in order} for order in result.get("orders", [])[:20] if isinstance(order, dict)]}
        resolved = result.get("resolved_order")
        if isinstance(resolved, dict):
            safe["resolved_order"] = json.loads(compact_tool_result(resolved, "track_order"))
    else:
        safe = {"error": {"code": "UNKNOWN_TOOL", "message": "The requested tool is not enabled."}}
    return json.dumps(safe, ensure_ascii=False, separators=(",", ":"))
