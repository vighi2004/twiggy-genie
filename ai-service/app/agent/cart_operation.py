"""Small checkpoint-safe state and deterministic parsing for cart additions."""

from __future__ import annotations

import re
import unicodedata
from datetime import datetime, timedelta, timezone
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError


SELECTION_TTL = timedelta(minutes=10)


class CartCandidate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    option: int = Field(ge=1, le=20)
    dish_id: str = Field(pattern=r"^D\d{4}$")
    restaurant_id: str = Field(pattern=r"^R\d{3}$")
    name: str = Field(min_length=1, max_length=120)
    restaurant: str = Field(min_length=1, max_length=120)
    price: int = Field(ge=0)
    dietary_type: str | None = None
    jain_friendly: bool | None = None
    allergens: list[str] = Field(default_factory=list)


class PendingCartOperation(BaseModel):
    """Validated, bounded state for one user-requested cart addition."""

    model_config = ConfigDict(extra="forbid")

    intended_operation: Literal["add_to_cart", "view_cart", "set_quantity", "increment_quantity", "remove_item", "clear_cart"] = "add_to_cart"
    clarification_type: Literal["dish_or_variant", "restaurant", "quantity", "cart_restaurant", "cart_item"] | None = None
    requested_dish: str | None = Field(default=None, max_length=100)
    requested_restaurant: str | None = Field(default=None, max_length=100)
    requested_quantity: int = Field(default=1, ge=1, le=99)
    max_price: int | None = Field(default=None, ge=1, le=100000)
    candidates: list[CartCandidate] = Field(default_factory=list, max_length=20)
    expires_at: str
    status: Literal["resolving", "awaiting_selection", "ready"] = "resolving"
    selected_dish_id: str | None = Field(default=None, pattern=r"^D\d{4}$")
    quantity_delta: int | None = Field(default=None, ge=1, le=99)
    item_reference: str | None = Field(default=None, max_length=100)


class CartAddRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    dish_query: str | None = Field(default=None, max_length=100)
    restaurant_query: str | None = Field(default=None, max_length=100)
    quantity: int = Field(default=1, ge=1, le=99)
    max_price: int | None = Field(default=None, ge=1, le=100000)
    selection_reference: str | None = Field(default=None, max_length=80)


class CartOperationRequest(BaseModel):
    operation: Literal["add_to_cart", "view_cart", "set_quantity", "increment_quantity", "remove_item", "clear_cart"]
    dish_query: str | None = None
    restaurant_query: str | None = None
    quantity: int | None = Field(default=None, ge=1, le=99)
    quantity_delta: int | None = Field(default=None, ge=1, le=99)
    item_reference: str | None = None
    selection_reference: str | None = None


_ORDINALS = (("first", "पहला", "पहली", "pehla", "pehli"),
             ("second", "दूसरा", "दूसरी", "doosra", "dusra", "dusri"),
             ("third", "तीसरा", "teesra"), ("fourth", "चौथा", "chautha"))


def normalize_cart_text(text: str) -> str:
    """Normalize bounded Hindi/Hinglish cart phrases into the shared English operation grammar."""
    value = unicodedata.normalize("NFC", text.strip())
    # Speech can confuse cart with card; correct only clear shopping language.
    if not re.search(r"\b(?:credit|debit|payment|bank|gift)\s+card\b|\bcard\s+(?:number|details|payment|expiry|cvv)\b", value, re.I):
        if re.search(r"\b(?:cart|basket|add|put|remove|delete|clear|empty|show|view|check|open|quantity|item|dish)\b", value, re.I):
            value = re.sub(r"\bcard\b", "cart", value, flags=re.I)
    value = value.translate(str.maketrans("".join(chr(0x0966 + i) for i in range(10)), "0123456789"))
    value = value.replace("\u0964", ".")
    for canonical, *aliases in _ORDINALS:
        for alias in aliases:
            value = re.sub(rf"(?<!\w){re.escape(alias)}(?:\s+(?:वाला|वाली|विकल्प|wala|wali|option))?(?!\w)", canonical, value, flags=re.I)
    value = re.sub(r"एक चाहिए|एक चाहिये", "one please", value)
    value = re.sub(r"इसकी मात्रा दो कर दो", "make its quantity 2", value)
    value = re.sub(r"(कार्ट में|cart mein)", "to my cart", value, flags=re.I)
    value = re.sub(r"कार्ट से|cart se", "from my cart", value, flags=re.I)
    value = value.replace("कार्ट", "cart")
    value = re.sub(r"(जोड़ दो|जोड़ दीजिए|add karo|add kar[o]?|jod do|jod d[o]?|jodo)", "add", value, flags=re.I)
    value = re.sub(r"(दिखाओ|दिखाइए|dikhao)", "show", value, flags=re.I)
    value = re.sub(r"कार्ट खाली करो|खाली करो", "clear my cart", value)
    value = re.sub(r"(मेरा|मेरी)", "my", value)
    value = re.sub(r"इसे|इसको", "this item", value)
    value = re.sub(r"(हटा दो|हटा दीजिए|remove kar[o]?|hata do)", "remove", value, flags=re.I)
    value = re.sub(r"चाहिए|चाहिये", "please", value)
    value = re.sub(r"इसकी मात्रा (?:दो|2) कर दो", "make its quantity 2", value)
    value = re.sub(r"iski quantity (?:do|2) karo", "make its quantity 2", value, flags=re.I)
    value = re.sub(r"बढ़ा दो", "increase it by one", value)
    value = re.sub(r"badha do", "increase it by one", value, flags=re.I)
    value = re.sub(r"\s+", " ", value).strip()
    # Hindi/Hinglish often places the action after the option reference.
    trailing_add = re.fullmatch(r"(first|second|third|fourth)\s+(?:to my cart\s+)?add(?:\s+to my cart)?[.!?]*", value, re.I)
    if trailing_add:
        value = f"add {trailing_add.group(1)} to my cart"
    trailing_remove = re.fullmatch(r"this item\s+from my cart\s+remove[.!?]*", value, re.I)
    if trailing_remove:
        value = "remove this item from my cart"
    trailing_show = re.fullmatch(r"(?:my\s+)?cart\s+show[.!?]*", value, re.I)
    if trailing_show:
        value = "show my cart"
    return value


def _quantity_prefix(value: str) -> tuple[int, str]:
    match = re.match(r"^(?:(\d{1,2})|one|a|an|two|three|four)\s+(?:of\s+)?(.*)$", value, re.I)
    if not match:
        return 1, value
    token = match.group(1) or value.split(maxsplit=1)[0]
    amount = {"a": 1, "an": 1, "one": 1, "two": 2, "three": 3, "four": 4}.get(token.casefold())
    if amount is None:
        amount = int(token)
    return amount, match.group(2).strip()


def parse_cart_add_request(text: str) -> CartAddRequest | None:
    """Parse only explicit, supported add forms; leave other language to the existing model."""
    clean = normalize_cart_text(text)
    if not clean:
        return None

    # Hindi/Hinglish explicit add forms, including an option reference.
    hindi_add = re.search(r"(?P<ref>पहला\s+वाला|पहली\s+वाली|दूसरा\s+विकल्प|दूसरी\s+वाली|दूसरा\s+वाला|दूसरी\s+विकल्प)\s+(?:को\s+)?(?:जोड़\s+दो|कार्ट\s+में\s+डाल\s+दो)", clean)
    if hindi_add:
        return CartAddRequest(selection_reference=hindi_add.group("ref"))
    hinglish_add = re.search(r"\b(?:pehla|pehli|doosra|dusra|dusri)\s+(?:wala|wali|option)\s+(?:add|jod|jodo)(?:\s+karo)?\b", clean, re.I)
    if hinglish_add:
        return CartAddRequest(selection_reference=hinglish_add.group(0))

    if re.search(r"\b(?:add|put)\b", clean, re.I) is None:
        return None
    if re.search(r"\b(?:don't|dont|do not|never|not|no need to)\s+(?:add|put)\b", clean, re.I):
        return None

    match = re.search(r"\b(?:add|put)\s+(?P<target>.+)$", clean, re.I)
    if not match:
        return None
    # Treat "card" as "cart" only after an explicit add/put action and "my" possessive.
    target = re.sub(r"\s+(?:to|in|into)\s+my\s+(?:cart|basket|card)\s*[.!?]*$", "", match.group("target"), flags=re.I).strip()
    target = re.sub(r"^(?:to|in|into)\s+my\s+(?:cart|basket|card)\s*[.!?]*$", "", target, flags=re.I).strip()
    target = re.sub(r"\s+(?:to|in|into)\s+(?:cart|basket)\s*[.!?]*$", "", target, flags=re.I).strip()
    target = re.sub(r"\s+(?:please|thanks?)\s*[.!?]*$", "", target, flags=re.I).strip()
    price_match = re.search(r"\s+(?:under|below|up to|upto|within|less than)\s+₹?\s*(\d[\d,]*)$", target, re.I)
    max_price = int(price_match.group(1).replace(",", "")) if price_match else None
    if price_match:
        target = target[:price_match.start()].strip()
    quantity, target = _quantity_prefix(target)

    ref = re.fullmatch(
        r"(?:(?:the|option)\s+)?(?P<choice>first|1st|second|2nd|third|3rd|fourth|4th|\d+|one)(?:\s+(?:one|option|item|dish))?(?:\s+.*)?",
        target,
        re.I,
    )
    if ref:
        return CartAddRequest(quantity=quantity, max_price=max_price, selection_reference=ref.group("choice"))
    if not target or target.casefold() in {"one", "a dish", "another dish", "something", "anything"}:
        return CartAddRequest(quantity=quantity, max_price=max_price)

    restaurant = None
    at = re.search(r"\s+at\s+(?P<restaurant>[^,.;!?]+)$", target, re.I)
    if at:
        restaurant = at.group("restaurant").strip()
        target = target[:at.start()].strip()
    target = re.sub(r"^(?:the|a|an|some)\s+", "", target, flags=re.I).strip()
    if re.fullmatch(r"D\d{4}", target, re.I):
        return CartAddRequest(dish_query=target.upper(), restaurant_query=restaurant, quantity=quantity, max_price=max_price)
    return CartAddRequest(dish_query=target[:100], restaurant_query=restaurant, quantity=quantity, max_price=max_price)


def parse_selection_reply(text: str, operation: PendingCartOperation) -> tuple[CartCandidate | None, int, bool]:
    """Return candidate, quantity, and whether the answer is a recognized selection reply."""
    clean = normalize_cart_text(text)
    folded = clean.casefold()
    candidates = operation.candidates
    if not candidates:
        return None, operation.requested_quantity, False

    quantity = operation.requested_quantity
    quantity_match = re.search(r"\b(?:add\s+)?(\d{1,2}|one|two|three|four)\s+of\s+(?:the\s+)?", folded)
    if quantity_match:
        quantity = {"one": 1, "two": 2, "three": 3, "four": 4}.get(quantity_match.group(1), None) or int(quantity_match.group(1))
        folded = folded[quantity_match.end():]

    ordinal_patterns = (
        (1, r"\b(?:the\s+)?(?:first|1st|option\s+1|number\s+1)\b|पहला\s+वाला|पहली\s+वाली|पहला\s+विकल्प|पहली\s+विकल्प|\bpehla\s+wala\b|\bpehli\s+wali\b"),
        (2, r"\b(?:the\s+)?(?:second|2nd|option\s+2|number\s+2)\b|दूसरा\s+वाला|दूसरी\s+वाली|दूसरा\s+विकल्प|दूसरी\s+विकल्प|\bdoosra\s+wala\b|\bdusra\s+wala\b|\bdusri\s+wali\b"),
        (3, r"\b(?:the\s+)?(?:third|3rd|option\s+3|number\s+3)\b|तीसरा\s+वाला|तीसरा\s+विकल्प|\bteesra\s+wala\b"),
        (4, r"\b(?:the\s+)?(?:fourth|4th|option\s+4|number\s+4)\b|चौथा\s+वाला|चौथा\s+विकल्प|\bchautha\s+wala\b"),
    )
    selected_index = next((index for index, pattern in ordinal_patterns if re.search(pattern, folded, re.I)), None)
    if selected_index is None:
        id_match = re.search(r"\bD\d{4}\b", clean, re.I)
        if id_match:
            candidate = next((item for item in candidates if item.dish_id.casefold() == id_match.group(0).casefold()), None)
            return candidate, quantity, True
        price_match = re.search(r"(?:₹|rs\.?\s*)(\d{1,5})", folded)
        if price_match:
            price = int(price_match.group(1))
            matches = [item for item in candidates if item.price == price]
            if len(matches) == 1:
                return matches[0], quantity, True
            return None, quantity, True
        if re.fullmatch(r"(?:add\s+)?(?:one|एक)(?:\s+to\s+(?:my\s+)?(?:cart|basket))?\s*(?:please|चाहिए|चाहिये)?[.!?]*", folded, re.I):
            if len(candidates) == 1:
                return candidates[0], quantity, True
            return None, quantity, True
        # A bare ordinal/name is a selection only while a pending choice is active.
        name_matches = [item for item in candidates if folded.strip(" .!?") in {item.name.casefold(), item.restaurant.casefold()}]
        if len(name_matches) == 1:
            return name_matches[0], quantity, True
        if re.search(r"(?:वाला|वाली|विकल्प|एक चाहिए|एक चाहिये)|\b(?:one|option|first|second|third|fourth|pehla|doosra|dusra)\b", folded, re.I):
            return None, quantity, True
        return None, quantity, False

    candidate = next((item for item in candidates if item.option == selected_index), None)
    return candidate, quantity, True


def parse_cart_operation_request(text: str) -> CartOperationRequest | None:
    """Parse clear, inspect, quantity and removal commands into the shared operation shape."""
    clean = normalize_cart_text(text)
    folded = clean.casefold()
    if re.search(r"\b(?:empty|clear|remove everything|remove all|clear all)\b.*\b(?:cart|basket)\b|\b(?:cart|basket)\b.*\b(?:empty|clear|remove everything|remove all)\b", folded):
        return CartOperationRequest(operation="clear_cart")
    if re.search(r"\b(?:show|view|check|open)\s+(?:my\s+)?cart\b|\bwhat(?:'s| is) in (?:my )?cart\b", folded):
        return CartOperationRequest(operation="view_cart")

    increment = re.search(
        r"\b(?:increase|increment)\s+(?P<item>.+?)\s+by\s+(?P<amount>one|two|three|\d+)\b|"
        r"\badd\s+(?P<add_amount>one|two|three|\d+)\s+more(?:\s+(?:quantity\s+)?(?:of\s+)?)?(?P<add_item>.+)?$",
        folded,
    )
    if increment:
        amount_token = increment.group("amount") or increment.group("add_amount")
        item = (increment.group("item") or increment.group("add_item") or "").strip(" .!?")
        item = re.sub(r"\s+quantity$", "", item, flags=re.I).strip()
        delta = {"one": 1, "two": 2, "three": 3}.get(amount_token)
        selection_reference = None
        choice = re.search(r"\b(?:the\s+)?(first|second|third|fourth|option\s+[1-4]|[1-4](?:st|nd|rd|th)?)\b", item, re.I)
        if choice:
            selection_reference = choice.group(1)
            item = (item[:choice.start()] + " " + item[choice.end():]).strip(" ,.-")
            item = re.sub(r"^(?:option\s+|cart\s+item\s+)", "", item, flags=re.I)
            if "cart item" in (increment.group("item") or "").casefold():
                selection_reference = None
                item = (increment.group("item") or "").strip()
        return CartOperationRequest(operation="increment_quantity", item_reference=item or None,
                                    quantity_delta=delta or int(amount_token),
                                    selection_reference=selection_reference)

    add = parse_cart_add_request(clean)
    if add is not None:
        return CartOperationRequest(operation="add_to_cart", dish_query=add.dish_query,
                                    restaurant_query=add.restaurant_query, quantity=add.quantity,
                                    selection_reference=add.selection_reference)

    absolute = re.search(
        r"\b(?:make|set)\s+(?P<item>.+?)\s+(?:cart\s+item'?s?\s+)?quantity\s+(?:to\s+)?(?P<amount>\d{1,2}|one|two|three|four)\b|"
        r"\b(?P<item2>.+?)\s+quantity\s+(?:to\s+)?(?P<amount2>\d{1,2}|one|two|three|four)\b", folded)
    if absolute:
        item = (absolute.group("item") or absolute.group("item2") or "").strip()
        amount_token = absolute.group("amount") or absolute.group("amount2")
        amount = {"one": 1, "two": 2, "three": 3, "four": 4}.get(amount_token, None) or int(amount_token)
        return CartOperationRequest(operation="set_quantity", item_reference=item, quantity=amount)

    removal = re.search(r"\bremove\s+(?P<item>.+?)(?:\s+from\s+(?:my\s+)?cart)?[.!?]*$", folded)
    if removal:
        item = removal.group("item").strip()
        if item in {"this", "this item", "it", "the first", "the first item", "first", "first cart item", "the second", "second"}:
            item = item.removeprefix("the ")
        return CartOperationRequest(operation="remove_item", item_reference=item)
    return None


def new_pending_operation(request: CartAddRequest | CartOperationRequest, *, now: datetime | None = None) -> dict:
    created = now or datetime.now(timezone.utc)
    return PendingCartOperation(
        intended_operation=request.operation if isinstance(request, CartOperationRequest) else "add_to_cart",
        requested_dish=request.dish_query,
        requested_restaurant=request.restaurant_query,
        requested_quantity=(request.quantity or 1) if isinstance(request, CartOperationRequest) else request.quantity,
        quantity_delta=request.quantity_delta if isinstance(request, CartOperationRequest) else None,
        item_reference=request.item_reference if isinstance(request, CartOperationRequest) else None,
        expires_at=(created + SELECTION_TTL).isoformat(),
        status="resolving",
    ).model_dump(mode="json")


def validate_pending_operation(value: object, *, now: datetime | None = None) -> PendingCartOperation | None:
    if not isinstance(value, dict):
        return None
    try:
        operation = PendingCartOperation.model_validate(value)
        expiry = datetime.fromisoformat(operation.expires_at.replace("Z", "+00:00"))
        if expiry.tzinfo is None:
            expiry = expiry.replace(tzinfo=timezone.utc)
        if expiry <= (now or datetime.now(timezone.utc)):
            return None
        return operation
    except (ValidationError, ValueError, TypeError, AttributeError):
        return None

