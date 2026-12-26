import re
from uuid import uuid4
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, StrictInt

from app.backend_client.errors import BackendApiError
from app.mcp_server.server import mcp_server
from app.tools.backend import backend_request

DISH_ID_PATTERN = re.compile(r"^D\d{4}$")
CONFIRMATION_ID_PATTERN = re.compile(r"^[A-Za-z0-9_-]{40,128}$")
ORDER_ID_PATTERN = re.compile(r"^[a-fA-F0-9]{24}$")


class ToolError(BaseModel):
    model_config = ConfigDict(extra="forbid")

    code: str
    message: str


class CartRestaurant(BaseModel):
    model_config = ConfigDict(extra="forbid")

    restaurant_id: str
    name: str


class CartItem(BaseModel):
    model_config = ConfigDict(extra="forbid")

    dish_id: str
    name: str
    quantity: int
    unit_price: int
    line_total: int


class CartSummary(BaseModel):
    model_config = ConfigDict(extra="forbid")

    restaurant: CartRestaurant | None
    items: list[CartItem]
    total: int
    currency: Literal["INR"]
    version: int
    eta_minutes: int | None


class CartToolOutput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    cart: CartSummary | None = None
    message: str | None = None
    error: ToolError | None = None


class BatchCartItemInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    dish_id: str = Field(pattern=r"^D\d{4}$")
    quantity: StrictInt = Field(ge=1, le=99)


class PreviewItem(BaseModel):
    model_config = ConfigDict(extra="forbid")

    dish_id: str
    name: str
    quantity: int
    unit_price: int
    line_total: int


class PreviewRestaurant(BaseModel):
    model_config = ConfigDict(extra="forbid")

    restaurant_id: str
    name: str


class DeliveryAddressSummary(BaseModel):
    model_config = ConfigDict(extra="forbid")

    line: str
    city: str


class PreviewOrderOutput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    confirmation_id: str | None = None
    cart_version: int | None = None
    restaurant: PreviewRestaurant | None = None
    address: DeliveryAddressSummary | None = None
    items: list[PreviewItem]
    total: int | None = None
    currency: Literal["INR"] = "INR"
    eta_minutes: int | None = None
    expires_at: str | None = None
    high_value: bool | None = None
    additional_approval_required: bool | None = None
    confirmed: bool = False
    placed: bool = False
    error: ToolError | None = None


OrderStatus = Literal[
    "PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED"
]


class OrderStatusHistoryItem(BaseModel):
    model_config = ConfigDict(extra="forbid")

    status: OrderStatus
    at: str


class OrderItemSummary(BaseModel):
    model_config = ConfigDict(extra="forbid")

    dish_id: str
    name: str
    quantity: int
    unit_price: float
    line_total: float


class OrderRestaurantSummary(BaseModel):
    model_config = ConfigDict(extra="forbid")

    restaurant_id: str
    name: str


class PlaceOrderOutput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    order_id: str | None = None
    restaurant: OrderRestaurantSummary | None = None
    items: list[OrderItemSummary] = Field(default_factory=list)
    status: OrderStatus | None = None
    total: float | None = None
    currency: Literal["INR"] = "INR"
    eta_minutes: int | None = None
    placed_at: str | None = None
    estimated_delivery_at: str | None = None
    status_history: list[OrderStatusHistoryItem] = Field(default_factory=list)
    cancellation_eligible: bool = False
    placed: bool = False
    additional_approval_required: bool = False
    error: ToolError | None = None


class TrackOrderOutput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    order_id: str | None = None
    restaurant: OrderRestaurantSummary | None = None
    items: list[OrderItemSummary] = Field(default_factory=list)
    total: float | None = None
    currency: Literal["INR"] = "INR"
    status: OrderStatus | None = None
    eta_minutes: int | None = None
    estimated_delivery_at: str | None = None
    status_history: list[OrderStatusHistoryItem]
    simulated_delivery: bool = True
    cancellation_eligible: bool = False
    delivery_notice: str | None = None
    error: ToolError | None = None


class OrderHistoryItem(BaseModel):
    model_config = ConfigDict(extra="forbid")
    order_id: str
    restaurant: OrderRestaurantSummary
    items: list[OrderItemSummary]
    total: int | float
    currency: Literal["INR"] = "INR"
    status: OrderStatus
    eta_minutes: int | None = None
    estimated_delivery_at: str | None = None
    placed_at: str | None = None
    status_history: list[OrderStatusHistoryItem]
    cancellation_eligible: bool
    simulated_delivery: bool = True
    delivery_notice: str


class ListOrdersOutput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    orders: list[OrderHistoryItem] = Field(default_factory=list)
    error: ToolError | None = None


class CancelOrderOutput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    order_id: str | None = None
    restaurant: OrderRestaurantSummary | None = None
    items: list[OrderItemSummary] = Field(default_factory=list)
    total: float | None = None
    currency: Literal["INR"] = "INR"
    status: OrderStatus | None = None
    eta_minutes: int | None = None
    cancelled: bool = False
    cancellation_eligible: bool = False
    status_history: list[OrderStatusHistoryItem] = Field(default_factory=list)
    error: ToolError | None = None


def _cart_summary(value: dict) -> CartSummary:
    restaurant = value.get("restaurant")
    return CartSummary(
        restaurant=(
            CartRestaurant(restaurant_id=restaurant["id"], name=restaurant["name"])
            if restaurant is not None
            else None
        ),
        items=[
            CartItem(
                dish_id=item["dish_id"],
                name=item["name"],
                quantity=item["quantity"],
                unit_price=item["unit_price"],
                line_total=item["line_total"],
            )
            for item in value.get("items", [])
        ],
        total=value["total"],
        currency=value["currency"],
        version=value["version"],
        eta_minutes=value.get("eta_minutes"),
    )


def _cart_error(code: str, message: str) -> CartToolOutput:
    return CartToolOutput(error=ToolError(code=code, message=message))


def _order_item_summary(item: dict) -> OrderItemSummary:
    """Whitelist public item fields; Express detail responses also carry guardrail tags."""
    return OrderItemSummary(
        dish_id=item["dish_id"],
        name=item["name"],
        quantity=item["quantity"],
        unit_price=item["unit_price"],
        line_total=item["line_total"],
    )


@mcp_server.tool(
    name="add_to_cart",
    description=(
        "Add a canonical dish ID to the authenticated user's cart. Quantity must be 1–99. "
        "Express rechecks current price, profile diet/Jain/allergens, restaurant open/city status and budget. "
        "The server handles cart versioning; a conflict is returned without retrying. One restaurant per cart."
    ),
    structured_output=True,
)
async def add_to_cart(dish_id: str, quantity: StrictInt = 1) -> CartToolOutput:
    """Add a dish once using the current cart version; never retry the mutation."""
    if not DISH_ID_PATTERN.fullmatch(dish_id):
        return _cart_error("INVALID_DISH_ID", "dish_id must use the original D#### format.")
    if not 1 <= quantity <= 99:
        return _cart_error("INVALID_QUANTITY", "quantity must be an integer from 1 to 99.")

    try:
        current_result = await backend_request("GET", "/api/cart")
        current_cart = current_result["cart"]
        version = current_cart["version"]
        if not isinstance(version, int) or version < 0:
            return _cart_error("INVALID_BACKEND_RESPONSE", "The cart API returned an invalid version.")

        # This POST is never retried. A competing edit is surfaced as a version conflict.
        result = await backend_request(
            "POST",
            "/api/cart/items",
            json={"dish_id": dish_id, "quantity": quantity, "version": version},
        )
        return CartToolOutput(cart=_cart_summary(result["cart"]))
    except BackendApiError as error:
        return _cart_error(error.code, error.message)
    except (KeyError, TypeError, ValueError):
        return _cart_error("INVALID_BACKEND_RESPONSE", "The cart API returned an invalid response.")


@mcp_server.tool(name="add_items_to_cart", description="Add several canonical menu dish IDs and positive quantities in one atomic cart change. Use only IDs from the current menu. If the name maps to multiple menu dishes, ask which one first. Every item must pass current profile, Jain, allergen, open restaurant, city, quantity and whole-cart budget checks. The whole batch fails unchanged if any item fails.", structured_output=True)
async def add_items_to_cart(items: list[BatchCartItemInput]) -> CartToolOutput:
    """Apply a validated multi-item addition once against the observed cart version."""
    try:
        current_result = await backend_request("GET", "/api/cart")
        current_cart = current_result["cart"]
        version = current_cart["version"]
        if not isinstance(version, int) or version < 0:
            return _cart_error("INVALID_BACKEND_RESPONSE", "The cart API returned an invalid version.")
        result = await backend_request("POST", "/api/cart/items/batch", json={
            "items": [item.model_dump() for item in items], "version": version,
            "mutation_id": uuid4().hex,
        })
        return CartToolOutput(cart=_cart_summary(result["cart"]))
    except BackendApiError as error:
        return _cart_error(error.code, error.message)
    except (KeyError, TypeError, ValueError):
        return _cart_error("INVALID_BACKEND_RESPONSE", "The cart API returned an invalid response.")


@mcp_server.tool(
    name="view_cart",
    description=(
        "View the authenticated user's current cart with canonical dish IDs, quantities, authoritative unit and line prices, "
        "total, cart version and estimated delivery time. Cart ownership and all current profile rules are enforced by Express."
    ),
    structured_output=True,
)
async def view_cart() -> CartToolOutput:
    """Return the current owner-scoped cart and canonical totals."""
    try:
        result = await backend_request("GET", "/api/cart")
        cart = _cart_summary(result["cart"])
        return CartToolOutput(
            cart=cart,
            message="Your cart is empty." if not cart.items else None,
        )
    except BackendApiError as error:
        return _cart_error(error.code, error.message)
    except (KeyError, TypeError, ValueError):
        return _cart_error("INVALID_BACKEND_RESPONSE", "The cart API returned an invalid response.")


async def _cart_mutation(method: str, path: str, body: dict | None = None, params: dict | None = None) -> CartToolOutput:
    try:
        result = await backend_request(method, path, json=body, params=params)
        return CartToolOutput(cart=_cart_summary(result["cart"]))
    except BackendApiError as error:
        return _cart_error(error.code, error.message)
    except (KeyError, TypeError, ValueError):
        return _cart_error("INVALID_BACKEND_RESPONSE", "The cart API returned an invalid response.")


@mcp_server.tool(name="update_cart_quantity", description="Set a cart line to an exact quantity using its canonical dish ID. This is a protected, single-attempt mutation.", structured_output=True)
async def update_cart_quantity(dish_id: str, quantity: StrictInt) -> CartToolOutput:
    if not DISH_ID_PATTERN.fullmatch(dish_id) or not 1 <= quantity <= 99:
        return _cart_error("INVALID_INPUT", "Provide a canonical dish ID and quantity from 1 to 99.")
    current = await view_cart()
    if current.error:
        return current
    return await _cart_mutation("PATCH", f"/api/cart/items/{dish_id}", {"quantity": quantity, "version": current.cart.version})


@mcp_server.tool(name="remove_cart_item", description="Remove one cart line by canonical dish ID. This is a protected, single-attempt mutation.", structured_output=True)
async def remove_cart_item(dish_id: str) -> CartToolOutput:
    if not DISH_ID_PATTERN.fullmatch(dish_id):
        return _cart_error("INVALID_DISH_ID", "dish_id must use the original D#### format.")
    current = await view_cart()
    if current.error:
        return current
    return await _cart_mutation("DELETE", f"/api/cart/items/{dish_id}", params={"version": current.cart.version})


@mcp_server.tool(name="clear_cart", description="Remove every item from the authenticated user's cart after the current cart was explicitly reviewed. This is a protected, single-attempt mutation.", structured_output=True)
async def clear_cart() -> CartToolOutput:
    """Clear the current cart once using the version from an authoritative read."""
    current = await view_cart()
    if current.error:
        return current
    return await _cart_mutation("DELETE", "/api/cart", {"version": current.cart.version})


@mcp_server.tool(name="replace_cart_item", description="Atomically replace one cart line with a canonical dish ID, preserving the original if any replacement check fails. Replacement must remain at the same restaurant.", structured_output=True)
async def replace_cart_item(old_dish_id: str, new_dish_id: str, quantity: StrictInt = 1) -> CartToolOutput:
    if not DISH_ID_PATTERN.fullmatch(old_dish_id) or not DISH_ID_PATTERN.fullmatch(new_dish_id) or not 1 <= quantity <= 99:
        return _cart_error("INVALID_INPUT", "Provide canonical dish IDs and quantity from 1 to 99.")
    current = await view_cart()
    if current.error:
        return current
    return await _cart_mutation("POST", "/api/cart/items/replace", {
        "old_dish_id": old_dish_id, "new_dish_id": new_dish_id,
        "quantity": quantity, "version": current.cart.version,
    })


@mcp_server.tool(
    name="preview_order",
    description=(
        "Create a validated, expiring preview for the authenticated user's current cart. Returns its confirmation ID, "
        "item and price snapshot, delivery summary, ETA, expiry and whether additional high-value approval is required. "
        "Preview does not place an order and does not grant high-value approval. Ask the user to review this exact snapshot."
    ),
    structured_output=True,
)
async def preview_order() -> PreviewOrderOutput:
    """Create a backend-validated order preview only; never approve or place it."""
    try:
        result = await backend_request("POST", "/api/orders/preview", json={})
        preview = result["preview"]
        restaurant = preview["restaurant"]
        address = preview["address"]
        return PreviewOrderOutput(
            confirmation_id=preview["confirmation_id"],
            cart_version=preview["cart_version"],
            restaurant=PreviewRestaurant(restaurant_id=restaurant["id"], name=restaurant["name"]),
            address=DeliveryAddressSummary(line=address["line"], city=address["city"]),
            items=[
                PreviewItem(
                    dish_id=item["dish_id"],
                    name=item["name"],
                    quantity=item["quantity"],
                    unit_price=item["unit_price"],
                    line_total=item["line_total"],
                )
                for item in preview["items"]
            ],
            total=preview["total"],
            currency=preview["currency"],
            eta_minutes=preview["eta_minutes"],
            expires_at=preview["expires_at"],
            high_value=preview["high_value"],
            additional_approval_required=preview["additional_approval_required"],
            confirmed=False,
            placed=False,
        )
    except BackendApiError as error:
        return PreviewOrderOutput(items=[], error=ToolError(code=error.code, message=error.message))
    except (KeyError, TypeError, ValueError):
        return PreviewOrderOutput(
            items=[], error=ToolError(code="INVALID_BACKEND_RESPONSE", message="The preview API returned an invalid response.")
        )


@mcp_server.tool(
    name="place_order",
    description=(
        "Place an order only from the exact confirmation ID returned by preview_order. The confirmation must still be "
        "valid, unused, owned by this authenticated user, and bound to the current cart/profile/catalog snapshot. "
        "High-value previews require a separate persisted approval and return an approval-required error until that exists. "
        "This tool never creates a preview, grants approval, or retries placement."
    ),
    structured_output=True,
)
async def place_order(confirmation_id: str) -> PlaceOrderOutput:
    """Submit only the caller-provided, still-valid preview confirmation; do not retry."""
    if not CONFIRMATION_ID_PATTERN.fullmatch(confirmation_id):
        return PlaceOrderOutput(error=ToolError(
            code="INVALID_CONFIRMATION", message="A valid preview confirmation ID is required."
        ))
    try:
        result = await backend_request(
            "POST", "/api/orders/place", json={"confirmation_id": confirmation_id}
        )
        order = result["order"]
        return PlaceOrderOutput(
            order_id=order["order_id"],
            restaurant=OrderRestaurantSummary(
                restaurant_id=order["restaurant"]["id"], name=order["restaurant"]["name"]
            ),
            items=[_order_item_summary(item) for item in order["items"]],
            status=order["status"],
            total=order["total"],
            currency=order["currency"],
            eta_minutes=order["eta_minutes"],
            placed_at=order["placed_at"],
            estimated_delivery_at=order["estimated_delivery_at"],
            status_history=[OrderStatusHistoryItem(**item) for item in order["status_history"]],
            cancellation_eligible=order["cancellation_eligible"],
            placed=True,
        )
    except BackendApiError as error:
        return PlaceOrderOutput(
            additional_approval_required=error.code == "HIGH_VALUE_APPROVAL_REQUIRED",
            error=ToolError(code=error.code, message=error.message),
        )
    except (KeyError, TypeError, ValueError):
        return PlaceOrderOutput(error=ToolError(
            code="INVALID_BACKEND_RESPONSE", message="The placement API returned an invalid response."
        ))


@mcp_server.tool(
    name="track_order",
    description=(
        "Return the authenticated user's current simulated order status, estimated remaining delivery time and status history. "
        "Express enforces ownership and advances only due simulated milestones. This is not live courier tracking."
    ),
    structured_output=True,
)
async def track_order(order_id: str) -> TrackOrderOutput:
    """Fetch owner-scoped simulated tracking from Express."""
    if not ORDER_ID_PATTERN.fullmatch(order_id):
        return TrackOrderOutput(status_history=[], error=ToolError(
            code="INVALID_ORDER_ID", message="order_id must be a valid order identifier."
        ))
    try:
        result = await backend_request("GET", f"/api/orders/{order_id}/track")
        tracking = result["tracking"]
        return TrackOrderOutput(
            order_id=tracking["order_id"],
            restaurant=OrderRestaurantSummary(
                restaurant_id=tracking["restaurant"]["id"], name=tracking["restaurant"]["name"]
            ),
            items=[_order_item_summary(item) for item in tracking["items"]],
            total=tracking["total"],
            status=tracking["status"],
            eta_minutes=tracking["eta_minutes"],
            estimated_delivery_at=tracking["estimated_delivery_at"],
            status_history=[
                OrderStatusHistoryItem(status=item["status"], at=item["at"])
                for item in tracking["status_history"]
            ],
            simulated_delivery=tracking["simulated_delivery"],
            cancellation_eligible=tracking["cancellation_eligible"],
            delivery_notice=tracking["delivery_notice"],
        )
    except BackendApiError as error:
        return TrackOrderOutput(status_history=[], error=ToolError(code=error.code, message=error.message))
    except (KeyError, TypeError, ValueError):
        return TrackOrderOutput(status_history=[], error=ToolError(
            code="INVALID_BACKEND_RESPONSE", message="The tracking API returned an invalid response."
        ))


@mcp_server.tool(
    name="list_orders",
    description=("List the authenticated user's recent simulated orders to resolve phrases such as 'my last order'. "
                 "Returns canonical order IDs and authoritative status summaries; multiple matches require clarification."),
    structured_output=True,
)
async def list_orders() -> ListOrdersOutput:
    """Read recent orders for the principal authenticated by the MCP bearer."""
    try:
        result = await backend_request("GET", "/api/orders")
        orders = result.get("orders")
        if not isinstance(orders, list):
            raise ValueError("invalid orders")
        return ListOrdersOutput(orders=[OrderHistoryItem(
            order_id=order["order_id"],
            restaurant=OrderRestaurantSummary(restaurant_id=order["restaurant"]["id"], name=order["restaurant"]["name"]),
            items=[_order_item_summary(item) for item in order["items"]],
            total=order["total"], currency=order["currency"], status=order["status"],
            eta_minutes=order.get("eta_minutes"),
            estimated_delivery_at=(order.get("estimated_delivery_at").isoformat()
                if hasattr(order.get("estimated_delivery_at"), "isoformat")
                else str(order["estimated_delivery_at"]) if order.get("estimated_delivery_at") is not None else None),
            placed_at=(order.get("placed_at").isoformat() if hasattr(order.get("placed_at"), "isoformat")
                       else str(order["placed_at"]) if order.get("placed_at") is not None else None),
            status_history=[OrderStatusHistoryItem(status=item["status"],
                at=item["at"].isoformat() if hasattr(item["at"], "isoformat") else str(item["at"]))
                for item in order["status_history"]],
            cancellation_eligible=order.get("cancellation_eligible", order["status"] in {"PLACED", "ACCEPTED", "PREPARING"}),
            simulated_delivery=order.get("simulated_delivery", True),
            delivery_notice=order.get("delivery_notice", "Delivery status is simulated."),
        ) for order in orders[:100]])
    except BackendApiError as error:
        return ListOrdersOutput(error=ToolError(code=error.code, message=error.message))
    except KeyError as error:
        field = error.args[0] if error.args else "required field"
        return ListOrdersOutput(error=ToolError(code="INVALID_BACKEND_RESPONSE", message=f"The order history API omitted {field}."))
    except (TypeError, ValueError):
        return ListOrdersOutput(error=ToolError(code="INVALID_BACKEND_RESPONSE", message="The order history API returned an invalid response."))


@mcp_server.tool(
    name="cancel_order",
    description=(
        "Request cancellation of an authenticated user's order through Express. Cancellation is allowed only before the "
        "simulated OUT_FOR_DELIVERY stage; delivered/cancelled orders are terminal. This mutation is never retried."
    ),
    structured_output=True,
)
async def cancel_order(order_id: str) -> CancelOrderOutput:
    """Request one owner-scoped cancellation attempt; preserve backend cutoff and terminal rules."""
    if not ORDER_ID_PATTERN.fullmatch(order_id):
        return CancelOrderOutput(status_history=[], error=ToolError(
            code="INVALID_ORDER_ID", message="order_id must be a valid order identifier."
        ))
    try:
        result = await backend_request(
            "POST", f"/api/orders/{order_id}/cancel", json={}
        )
        order = result["order"]
        return CancelOrderOutput(
            order_id=order["order_id"],
            restaurant=OrderRestaurantSummary(
                restaurant_id=order["restaurant"]["id"], name=order["restaurant"]["name"]
            ),
            items=[_order_item_summary(item) for item in order["items"]],
            total=order["total"],
            status=order["status"],
            eta_minutes=order["eta_minutes"],
            cancelled=order["status"] == "CANCELLED",
            cancellation_eligible=False,
            status_history=[
                OrderStatusHistoryItem(status=item["status"], at=item["at"])
                for item in order["status_history"]
            ],
        )
    except BackendApiError as error:
        return CancelOrderOutput(status_history=[], error=ToolError(code=error.code, message=error.message))
    except (KeyError, TypeError, ValueError):
        return CancelOrderOutput(status_history=[], error=ToolError(
            code="INVALID_BACKEND_RESPONSE", message="The cancellation API returned an invalid response."
        ))
