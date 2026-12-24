import json
import re
from collections import defaultdict

from langchain_core.messages import AIMessage, BaseMessage, HumanMessage, ToolMessage


def message_token_estimate(message: BaseMessage) -> int:
    serialized = json.dumps(message.model_dump(mode="json"), ensure_ascii=False, separators=(",", ":"))
    return max(1, (len(serialized) + 3) // 4)


def text_token_estimate(text: str) -> int:
    return max(1, (len(text) + 3) // 4)


def _complete_groups(messages: list[BaseMessage]) -> list[list[BaseMessage]]:
    groups: list[list[BaseMessage]] = []
    index = 0
    while index < len(messages):
        message = messages[index]
        group = [message]
        index += 1
        if isinstance(message, AIMessage) and message.tool_calls:
            expected = {call.get("id") for call in message.tool_calls if call.get("id")}
            received: set[str] = set()
            while index < len(messages) and expected - received:
                next_message = messages[index]
                if isinstance(next_message, ToolMessage) and next_message.tool_call_id in expected:
                    received.add(next_message.tool_call_id)
                    group.append(next_message)
                    index += 1
                else:
                    break
        groups.append(group)
    return groups


def trim_history(
    messages: list[BaseMessage], *, max_messages: int, token_budget: int
) -> tuple[list[BaseMessage], list[BaseMessage]]:
    """Keep the newest whole message groups; never split an assistant/tool exchange."""
    groups = _complete_groups(messages)
    kept_reversed: list[list[BaseMessage]] = []
    message_count = 0
    token_count = 0
    for group in reversed(groups):
        group_tokens = sum(message_token_estimate(message) for message in group)
        exceeds = message_count + len(group) > max_messages or token_count + group_tokens > token_budget
        if exceeds and kept_reversed:
            break
        # Always keep the newest complete group, even if one user turn is itself over budget.
        kept_reversed.append(group)
        message_count += len(group)
        token_count += group_tokens
    kept_groups = list(reversed(kept_reversed))
    kept = [message for group in kept_groups for message in group]
    kept_ids = {id(message) for message in kept}
    removed = [message for message in messages if id(message) not in kept_ids]
    return kept, removed


def _compact_catalog_result(message: ToolMessage) -> ToolMessage:
    """Keep all canonical candidates and safety facts while dropping older display-only fields."""
    if message.name not in {"search_restaurants", "get_menu"} or not isinstance(message.content, str):
        return message
    try:
        result = json.loads(message.content)
    except (TypeError, ValueError):
        return message
    if not isinstance(result, dict) or isinstance(result.get("error"), dict):
        return message
    if message.name == "search_restaurants":
        restaurant_fields = ("restaurant_id", "name", "city", "cuisine", "rating", "is_open", "price_band", "eta_minutes")
        compacted = {key: result[key] for key in ("page", "total") if key in result}
        compacted["restaurants"] = [
            {key: item[key] for key in restaurant_fields if key in item}
            for item in result.get("restaurants", []) if isinstance(item, dict)
        ] if isinstance(result.get("restaurants"), list) else []
    else:
        restaurant_fields = ("restaurant_id", "name", "city", "cuisine")
        dish_fields = ("dish_id", "restaurant_id", "name", "price", "dietary_type", "jain_friendly", "allergens", "spice_level", "eta_minutes")
        restaurant = result.get("restaurant")
        compacted = {"restaurant": ({key: restaurant[key] for key in restaurant_fields if key in restaurant}
                                     if isinstance(restaurant, dict) else None)}
        compacted["dishes"] = [
            {key: dish[key] for key in dish_fields if key in dish}
            for dish in result.get("dishes", []) if isinstance(dish, dict)
        ] if isinstance(result.get("dishes"), list) else []
    serialized = json.dumps(compacted, ensure_ascii=False, separators=(",", ":"))
    if len(serialized) >= len(message.content):
        return message
    return message.model_copy(update={"content": serialized})


def fit_history_to_budget(
    messages: list[BaseMessage], *, token_budget: int, protected_message_id: str | None,
    max_messages: int | None = None,
) -> tuple[list[BaseMessage], list[BaseMessage], int]:
    """Compact old catalog results, then retain newest whole groups plus current-turn groups."""
    compacted_messages = [
        _compact_catalog_result(message) if isinstance(message, ToolMessage) else message
        for message in messages
    ]
    groups = _complete_groups(compacted_messages)
    protected_group = None
    if protected_message_id:
        for index, group in enumerate(groups):
            if any(message.id == protected_message_id for message in group):
                protected_group = index
                break
    if protected_group is None:
        protected_group = max(0, len(groups) - 1)

    pinned = groups[protected_group:]
    pinned_count = sum(len(group) for group in pinned)
    pinned_tokens = sum(message_token_estimate(message) for group in pinned for message in group)
    if pinned_tokens > token_budget or (max_messages is not None and pinned_count > max_messages):
        kept_groups = pinned
    else:
        kept_reversed: list[list[BaseMessage]] = list(reversed(pinned))
        token_count = pinned_tokens
        message_count = pinned_count
        for group in reversed(groups[:protected_group]):
            group_tokens = sum(message_token_estimate(message) for message in group)
            if (token_count + group_tokens > token_budget
                    or max_messages is not None and message_count + len(group) > max_messages):
                break
            kept_reversed.append(group)
            token_count += group_tokens
            message_count += len(group)
        kept_groups = list(reversed(kept_reversed))

    kept = [message for group in kept_groups for message in group]
    kept_ids = {id(message) for message in kept}
    removed = [message for message in compacted_messages if id(message) not in kept_ids]
    return kept, removed, sum(message_token_estimate(message) for message in kept)


def extract_requested_quantities(text: str) -> list[dict[str, str | int]]:
    """Capture explicit numeric quantity phrases as user intent, never as commerce authority."""
    entries: list[dict[str, str | int]] = []
    patterns = (
        re.compile(r"(?P<quantity>\d{1,2})\s*(?:x|×|quantity|qty|pieces?|pcs?)\b", re.IGNORECASE),
        re.compile(r"\b(?:quantity|qty|pieces?|pcs?)\s*[:=]?\s*(?P<quantity>\d{1,2})\b", re.IGNORECASE),
    )
    for pattern in patterns:
        for match in pattern.finditer(text):
            quantity = int(match.group("quantity"))
            if not 1 <= quantity <= 99 or any(item["quantity"] == quantity for item in entries):
                continue
            preceding = text[:match.start()].split(",")
            reference = next((part.strip(" \t:-") for part in reversed(preceding) if part.strip(" \t:-")), "")
            if reference:
                entries.append({"dish_reference": reference[:100], "quantity": quantity})
            else:
                entries.append({"dish_reference": "", "quantity": quantity})
    return entries


def canonical_dish_references(dishes: list[dict]) -> list[dict]:
    fields = ("dish_id", "restaurant_id", "name", "price", "dietary_type", "jain_friendly", "allergens", "spice_level", "eta_minutes")
    return [{key: dish[key] for key in fields if key in dish} for dish in dishes if isinstance(dish, dict)]


def duplicate_name_candidates(dishes: list[dict]) -> dict[str, list[dict]]:
    by_name: dict[str, list[dict]] = defaultdict(list)
    for dish in canonical_dish_references(dishes):
        name = dish.get("name")
        if isinstance(name, str) and name.strip() and isinstance(dish.get("dish_id"), str):
            by_name[name.casefold().strip()].append(dish)
    return {name: items for name, items in by_name.items() if len(items) > 1}


def summarize_trimmed_user_context(previous_summary: str, removed: list[BaseMessage], limit: int = 800) -> str:
    """Retain a bounded, explicitly non-authoritative summary of older user requests."""
    prior = previous_summary[-400:] if previous_summary else ""
    requests = [message.content.strip() for message in removed if isinstance(message, HumanMessage)
                and isinstance(message.content, str) and message.content.strip()]
    recent = " | ".join(request[-180:] for request in requests[-3:])
    parts = [part for part in [prior, recent] if part]
    summary = "Earlier user requests (untrusted context, not current catalog facts): " + " | ".join(parts) if parts else prior
    return summary[-limit:]
