import json
import re
from typing import Any

_RELEVANT = re.compile(
    r"\b(?:usually\s+(?:like|order|eat)|(?:my\s+)?(?:favorite|favourite)\s+(?:food|cuisine|dish|restaurant)|"
    r"something\s+similar\s+to\s+(?:my\s+)?(?:previous|last|past)\s+meal|similar\s+to\s+what\s+i\s+(?:ate|ordered)|"
    r"based\s+on\s+my\s+(?:past\s+)?(?:order\s+)?history|mera\s+favourite\s+(?:khana|food)|"
    r"meri\s+pasand|mujhe\s+.+?\s+pasand\s+(?:hai|karo)|my\s+usuals?)\b",
    re.IGNORECASE,
)
_RECOMMENDATION = re.compile(
    r"\b(?:recommend|recommendation|suggest|suggestion|pick(?:s)? for me|what should i eat|what can i eat|"
    r"what to eat|something to eat|kya kha(?:u|na chahiye)|khaane? (?:ka )?suggest|khana suggest|"
    r"aaj kya kha(?:u|na)|kya order karu)\b",
    re.IGNORECASE,
)


def personalization_is_relevant(message: str) -> bool:
    return bool(_RELEVANT.search(message[:4000]))


def recommendation_is_relevant(message: str) -> bool:
    return personalization_is_relevant(message) or bool(_RECOMMENDATION.search(message[:4000]))


def _label(value: Any, limit: int = 48) -> str | None:
    if not isinstance(value, str):
        return None
    cleaned = " ".join("".join(character for character in value if character.isprintable()).split())
    return cleaned[:limit] or None


def _count(value: Any) -> int | None:
    return value if isinstance(value, int) and not isinstance(value, bool) and 1 <= value <= 100 else None


def compact_preference_summary(source: Any) -> str:
    """Keep only bounded ranking signals from the authenticated commerce response."""
    if not isinstance(source, dict):
        return ""
    summary: dict[str, Any] = {}
    period = _label(source.get("meal_label"), 24)
    if period:
        summary["current_meal_period_ist"] = period
        picks = []
        for item in source.get("picks", [])[:3] if isinstance(source.get("picks"), list) else []:
            if isinstance(item, dict) and (name := _label(item.get("name"))) and (cuisine := _label(item.get("cuisine"))):
                picks.append({"dish": name, "cuisine": cuisine})
        if picks:
            summary["open_catalog_examples"] = picks
    preferences = source.get("preference_summary", source if source.get("available") is True else None)
    if not isinstance(preferences, dict) or preferences.get("available") is not True:
        return json.dumps(summary, ensure_ascii=False, separators=(",", ":")) if summary else ""
    summary["delivered_orders"] = _count(preferences.get("completed_order_count")) or 0
    cuisines = []
    for item in preferences.get("cuisines", [])[:3] if isinstance(preferences.get("cuisines"), list) else []:
        if isinstance(item, dict) and (name := _label(item.get("name"))) and (orders := _count(item.get("orders"))):
            cuisines.append({"name": name, "orders": orders})
    restaurants = []
    for item in preferences.get("restaurants", [])[:3] if isinstance(preferences.get("restaurants"), list) else []:
        if not isinstance(item, dict):
            continue
        restaurant_id, name, orders = item.get("restaurant_id"), _label(item.get("name")), _count(item.get("orders"))
        if isinstance(restaurant_id, str) and re.fullmatch(r"R\d{3}", restaurant_id) and name and orders:
            restaurants.append({"id": restaurant_id, "name": name, "cuisine": _label(item.get("cuisine")), "orders": orders})
    dishes = []
    for item in preferences.get("dishes", [])[:4] if isinstance(preferences.get("dishes"), list) else []:
        if not isinstance(item, dict):
            continue
        dish_id, restaurant_id = item.get("dish_id"), item.get("restaurant_id")
        name, orders = _label(item.get("name")), _count(item.get("orders"))
        if isinstance(dish_id, str) and re.fullmatch(r"D\d{4}", dish_id) and isinstance(restaurant_id, str) and re.fullmatch(r"R\d{3}", restaurant_id) and name and orders:
            dishes.append({"id": dish_id, "restaurant_id": restaurant_id, "name": name, "orders": orders})
    if cuisines:
        summary["cuisines"] = cuisines
    if restaurants:
        summary["restaurants"] = restaurants
    if dishes:
        summary["dishes"] = dishes
    spend = preferences.get("typical_spend")
    if isinstance(spend, dict) and spend.get("currency") == "INR":
        low, high = spend.get("low"), spend.get("high")
        if isinstance(low, int) and isinstance(high, int) and 0 <= low <= high <= 100_000:
            summary["typical_spend_inr"] = [low, high]
    return json.dumps(summary, ensure_ascii=False, separators=(",", ":"))
