import json
from contextlib import asynccontextmanager
from contextvars import ContextVar, Token
from typing import Any, Literal

import httpx
from langchain_core.tools import StructuredTool
from mcp import ClientSession
from mcp.client.streamable_http import streamable_http_client
from pydantic import ConfigDict, create_model


class MCPClientError(RuntimeError):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


_request_bearer: ContextVar[str | None] = ContextVar("agent_mcp_bearer", default=None)


class MCPToolClient:
    """Stateless official SDK client; bearer credentials exist only in request context."""

    def __init__(self, server_url: str, timeout_seconds: float = 10):
        self.server_url = server_url
        self.timeout_seconds = timeout_seconds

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
                annotation = _json_type(definition)
                default = ... if field_name in required else definition.get("default", None)
                fields[field_name] = (annotation, default)
            args_schema = create_model(
                f"{name.title().replace('_', '')}Arguments",
                __config__=ConfigDict(extra="forbid"),
                **fields,
            )

            async def invoke(_name=name, **kwargs):
                return await self.call(_name, kwargs)

            safe_descriptions = {
                "search_restaurants": "Search restaurants using optional name, city, cuisine, price, rating and ETA filters. Do not provide a dietary profile; saved dietary and allergen rules are enforced by the authenticated backend.",
                "get_menu": "Read a restaurant menu by original restaurant ID using price, rating or Jain filters. Do not provide dietary type or allergen profile fields; saved profile restrictions are enforced by the authenticated backend. Results preserve IDs, prices, dietary type, Jain suitability, allergens and ETA.",
                "add_to_cart": "Add a canonical dish ID and quantity to the authenticated cart. Server checks current cart version, price, profile restrictions, restaurant availability and budget.",
                "view_cart": "Read the authoritative current cart including canonical IDs, quantities, prices, total, version and ETA.",
                "update_cart_quantity": "Set a current cart line to an exact quantity by canonical dish ID.",
                "remove_cart_item": "Remove one current cart line by canonical dish ID.",
                "replace_cart_item": "Atomically replace a current cart line with another canonical dish ID from the same restaurant.",
            }
            tools.append(StructuredTool(
                name=name,
                description=safe_descriptions.get(name, "Call an authenticated read-only catalog tool."),
                args_schema=args_schema,
                coroutine=invoke,
            ))
        return tools


def _json_type(schema: dict[str, Any]):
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
        return list[_json_type(schema.get("items", {"type": "string"}))]
    return str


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
    elif tool_name in {"view_cart", "add_to_cart", "update_cart_quantity", "remove_cart_item", "replace_cart_item"}:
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
    else:
        safe = {"error": {"code": "UNKNOWN_TOOL", "message": "The requested tool is not enabled."}}
    return json.dumps(safe, ensure_ascii=False, separators=(",", ":"))
