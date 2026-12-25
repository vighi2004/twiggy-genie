import hashlib
import logging
import re
import time
import uuid
import asyncio
from collections import Counter
from datetime import datetime, timezone
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Any
from urllib.parse import urlparse

from langchain_core.messages import AIMessage, HumanMessage
from langgraph.checkpoint.base import BaseCheckpointSaver
from langgraph.checkpoint.memory import InMemorySaver
from langgraph.checkpoint.mongodb import MongoDBSaver
from langgraph.types import Command, Overwrite

from app.agent.graph import build_configured_graph
from app.agent.history import extract_requested_quantities
from app.config.settings import Settings

logger = logging.getLogger(__name__)

_SENSITIVE_PATTERNS = (
    re.compile(r"(?i)\bBearer\s+[A-Za-z0-9._~+/=-]+"),
    re.compile(r"(?i)\bAuthorization\s*:\s*[^\r\n]+"),
    re.compile(r"(?i)\b(?:api[_ -]?key|access[_ -]?token|secret)\s*[:=]\s*[^\s,;]+"),
    re.compile(r"\b(?:gsk_[A-Za-z0-9]{20,}|sk-(?:or-v1-)?[A-Za-z0-9_-]{20,})\b"),
    re.compile(r"(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?![A-Za-z0-9_-])"),
)


def redact_sensitive_text(text: str) -> str:
    redacted = text
    for pattern in _SENSITIVE_PATTERNS:
        redacted = pattern.sub("[REDACTED]", redacted)
    return redacted


class ConversationNotFoundError(LookupError):
    """The conversation does not exist for the authenticated owner."""


class ConversationPendingError(RuntimeError):
    def __init__(self, pending: dict[str, Any], kind: str):
        super().__init__("A confirmation is pending for this conversation.")
        self.pending = pending
        self.kind = kind


@dataclass(frozen=True)
class ConversationTurn:
    conversation_id: str
    response: str
    messages: list[Any]
    context: dict[str, Any]
    cart_snapshot: dict[str, Any]
    metrics: dict[str, Any]
    summary: str
    status: str = "ready"
    error_code: str | None = None
    pending_confirmation: dict[str, Any] | None = None
    placed_order: dict[str, Any] | None = None
    pending_cancellation: dict[str, Any] | None = None
    cancellation_result: dict[str, Any] | None = None
    order_choices: list[dict[str, Any]] | None = None
    tracking_result: dict[str, Any] | None = None


def owner_scoped_thread_id(owner_id: str, conversation_id: str) -> str:
    material = f"twiggy-agent-v1\0{owner_id}\0{conversation_id}".encode("utf-8")
    return hashlib.sha256(material).hexdigest()


def _active_interrupt(snapshot: Any, kind: str = "order_approval") -> dict[str, Any] | None:
    for task in getattr(snapshot, "tasks", ()):
        for item in getattr(task, "interrupts", ()):
            value = getattr(item, "value", None)
            if isinstance(value, dict) and value.get("kind") == kind:
                return value
    return None


def _preview_prompt(preview: dict[str, Any], stage: str) -> str:
    items = preview.get("items", [])
    lines = [f"{item.get('quantity')} × {item.get('name')} — ₹{item.get('line_total')}" for item in items if isinstance(item, dict)]
    address = preview.get("address") or {}
    total = preview.get("total")
    eta = preview.get("eta_minutes")
    if stage == "high_value":
        return (f"Please separately approve this order above ₹2,000: " + "; ".join(lines) +
                f". Total ₹{total}; deliver to "
                f"{address.get('line', '')}, {address.get('city', '')}; estimated {eta} minutes.")
    return ("Order preview: " + "; ".join(lines) + f". Total ₹{total}. Delivery to "
            f"{address.get('line', '')}, {address.get('city', '')}. Estimated delivery: {eta} minutes. "
            + ("A second separate approval is required because the total exceeds ₹2,000." if preview.get("high_value")
               else "Approve this exact preview or reject it."))


def _approval_message(status: str) -> str:
    return {
        "placed": "The order was placed successfully.",
        "rejected": "The order preview was rejected. Nothing was placed.",
        "expired": "This preview expired or became stale. Nothing was placed; review a fresh preview.",
        "stale": "The cart or profile changed after preview. Nothing was placed; request a fresh preview.",
        "failed": "The order could not be placed. Check the current cart and preview before trying again.",
        "invalid": "The approval was invalid. Nothing was placed.",
    }.get(status, "The approval could not be completed safely.")


def _order_choices_prompt(choices: list[dict[str, Any]]) -> str:
    lines = [f"{item.get('order_id')} — {item.get('restaurant', {}).get('name', 'order')} — {item.get('status')} — ₹{item.get('total')}"
             for item in choices if isinstance(item, dict)]
    return "I found multiple orders. Which one should I track? Please reply with an order ID: " + "; ".join(lines)


def _cancellation_prompt(order: dict[str, Any]) -> str:
    restaurant = order.get("restaurant") or {}
    items = "; ".join(f"{item.get('quantity')} × {item.get('name')}" for item in order.get("items", []) if isinstance(item, dict))
    return (f"Do you want me to cancel order {order.get('order_id')} from {restaurant.get('name')} "
            f"({items}, total ₹{order.get('total')}, status {order.get('status')})? "
            "Reply approve or reject. Delivery status is simulated.")


def _cancellation_message(status: str) -> str:
    return {
        "cancelled": "The order was cancelled.",
        "rejected": "Cancellation rejected. The order was not changed.",
        "not_allowed": "The order is no longer eligible for cancellation.",
        "failed": "Cancellation could not be completed. Check the current order status before trying again.",
        "invalid": "The cancellation confirmation was invalid. The order was not changed.",
    }.get(status, "The cancellation could not be completed safely.")


class ConversationManager:
    """Owner-scoped short-term memory over a compiled LangGraph checkpointer."""

    def __init__(
        self, graph: Any, checkpointer: BaseCheckpointSaver, *, history_max_messages: int = 40,
        history_token_budget: int = 3000, provider_url: str = "", model_name: str = "",
    ):
        self.graph = graph
        self.checkpointer = checkpointer
        self.history_max_messages = history_max_messages
        self.history_token_budget = history_token_budget
        self.provider = urlparse(provider_url).hostname or "configured-provider"
        self.model_name = model_name
        self._locks: dict[str, asyncio.Lock] = {}

    def _lock(self, owner_id: str, conversation_id: str) -> asyncio.Lock:
        key = owner_scoped_thread_id(owner_id, conversation_id)
        return self._locks.setdefault(key, asyncio.Lock())

    def _config(self, owner_id: str, conversation_id: str) -> dict[str, Any]:
        return {"configurable": {"thread_id": owner_scoped_thread_id(owner_id, conversation_id)}}

    async def _verify_owner(self, owner_id: str, conversation_id: str) -> bool:
        checkpoint = await self.checkpointer.aget_tuple(self._config(owner_id, conversation_id))
        if checkpoint is None:
            return False
        state_owner = checkpoint.checkpoint.get("channel_values", {}).get("owner_id")
        if state_owner != owner_id:
            # The caller sees the same not-found result as an unknown conversation ID.
            raise ConversationNotFoundError("Conversation not found for this user.")
        return True

    async def turn(self, *, authenticated_owner_id: str, text: str, conversation_id: str | None = None) -> ConversationTurn:
        owner_id = authenticated_owner_id.strip()
        if not owner_id or len(owner_id) > 128:
            raise ValueError("An authenticated owner ID is required.")
        if not text.strip() or len(text) > 4000:
            raise ValueError("Message must contain 1 to 4000 characters.")

        is_new = conversation_id is None
        if is_new:
            conversation_id = str(uuid.uuid4())
        else:
            try:
                parsed = uuid.UUID(conversation_id)
            except (ValueError, TypeError, AttributeError) as error:
                raise ValueError("conversation_id must be a UUID.") from error
            if str(parsed) != conversation_id.lower():
                raise ValueError("conversation_id must use canonical UUID form.")
            conversation_id = str(parsed)
            if not await self._verify_owner(owner_id, conversation_id):
                raise ConversationNotFoundError("Conversation not found for this user.")

        now = time.perf_counter()
        metrics = {
            "provider": self.provider, "model": self.model_name, "input_tokens": 0,
            "output_tokens": 0, "model_calls": 0, "tool_calls": 0,
            "tool_latency_ms": 0, "request_latency_ms": 0,
            "model_attempts": 0, "model_failures": 0, "model_latency_ms": 0, "pacing_wait_ms": 0,
        }
        current_user_message = HumanMessage(content=redact_sensitive_text(text), id=str(uuid.uuid4()))
        graph_input: dict[str, Any] = {
            "owner_id": owner_id,
            "conversation_id": conversation_id,
            "messages": [current_user_message],
            "current_user_message_id": current_user_message.id,
            "cart_verified_this_turn": False,
            # These counters describe this turn only; the messages/context persist across turns.
            "model_iterations": 0,
            "tool_calls": 0,
            "mutation_calls": 0,
            "tool_signatures": [],
            "stop_reason": None,
            "failure_code": None,
            "approval_status": None,
            "cancellation_status": None,
            "placed_order": None,
            "cancellation_result": None,
            "tracking_result": None,
            "request_started_at": now,
            "metrics": metrics,
        }
        if is_new:
            graph_input.update({"conversation_context": {"requested_quantities": extract_requested_quantities(redact_sensitive_text(text))},
                                "conversation_summary": "",
                                "pending_confirmation": None})
        async with self._lock(owner_id, conversation_id):
            # Recheck after acquiring the lock so reset/turn races cannot start from stale state.
            if not is_new and not await self._verify_owner(owner_id, conversation_id):
                raise ConversationNotFoundError("Conversation not found for this user.")
            if not is_new:
                current = await self.graph.aget_state(self._config(owner_id, conversation_id))
                context = dict(current.values.get("conversation_context", {}))
                context["requested_quantities"] = extract_requested_quantities(redact_sensitive_text(text))
                graph_input["conversation_context"] = context
                pending = current.values.get("pending_confirmation")
                if pending and _active_interrupt(current):
                    raise ConversationPendingError(pending, "approval")
                pending_cancel = current.values.get("pending_cancellation")
                if pending_cancel and _active_interrupt(current, "order_cancellation"):
                    raise ConversationPendingError(pending_cancel, "cancellation")
                prior_messages = list(current.values.get("messages", []))
                prior_metrics = current.values.get("metrics", {})
                prior_turn_failed_without_tools = (
                    bool(current.values.get("failure_code"))
                    and int(prior_metrics.get("tool_calls", 0)) == 0
                    and len(prior_messages) >= 2
                    and isinstance(prior_messages[-2], HumanMessage)
                    and isinstance(prior_messages[-1], AIMessage)
                )
                if prior_turn_failed_without_tools:
                    # A provider/budget failure is not useful conversational context. Replace
                    # its user/error pair on the next turn so repeated retries cannot grow history.
                    graph_input["messages"] = Overwrite([*prior_messages[:-2], graph_input["messages"][0]])
                    logger.info("Discarded prior failed model-only turn from conversation history", extra={
                        "history_messages_removed": 2,
                    })
            result = await self.graph.ainvoke(graph_input, config=self._config(owner_id, conversation_id))
            await self._verify_owner(owner_id, conversation_id)
            snapshot = await self.graph.aget_state(self._config(owner_id, conversation_id))
        pending = snapshot.values.get("pending_confirmation")
        active = _active_interrupt(snapshot) or _active_interrupt(snapshot, "order_cancellation")
        if active and pending:
            response = _preview_prompt(pending.get("preview", {}), active.get("stage", "primary"))
            status = "pending_approval"
        elif active and snapshot.values.get("pending_cancellation"):
            pending_cancel = snapshot.values["pending_cancellation"]
            response = _cancellation_prompt(pending_cancel.get("order", {}))
            status = "pending_cancellation"
        else:
            response = next((message.content for message in reversed(result.get("messages", []))
                             if isinstance(message, AIMessage) and isinstance(message.content, str)), "")
            status = "error" if result.get("failure_code") else result.get("approval_status") or "ready"
            if result.get("stop_reason") == "ambiguous_order":
                response = _order_choices_prompt(snapshot.values.get("order_choices", []))
                status = "ambiguous_order"
            elif result.get("stop_reason") == "order_choice_needed":
                response = "Which order should I use? Please provide its order ID."
                status = "ambiguous_order"
            elif result.get("stop_reason") == "no_orders":
                response = "I couldn't find an order in your account."
                status = "ready"
            elif result.get("cancellation_status"):
                status = result["cancellation_status"]
                response = _cancellation_message(status)
        final_message = next((message for message in reversed(result.get("messages", []))
                              if isinstance(message, AIMessage)), None)
        known_tool_names = {
            "search_restaurants", "get_menu", "add_to_cart", "add_items_to_cart", "view_cart",
            "update_cart_quantity", "remove_cart_item", "replace_cart_item", "preview_order",
            "place_order", "track_order", "list_orders", "cancel_order",
        }
        turn_messages = result.get("messages", [])
        current_start = next((index for index, message in enumerate(turn_messages)
                              if getattr(message, "id", None) == current_user_message.id), len(turn_messages))
        observed_tool_names = [message.name for message in turn_messages[current_start:]
                               if getattr(message, "type", None) == "tool"
                               and getattr(message, "name", None) in known_tool_names]
        safe_tool_names = sorted(set(observed_tool_names))
        turn_metrics = dict(result.get("metrics", metrics))
        turn_metrics["tool_names"] = safe_tool_names
        turn_metrics["tool_call_counts"] = dict(Counter(observed_tool_names))
        return ConversationTurn(
            conversation_id=conversation_id,
            response=response or (final_message.content if final_message and isinstance(final_message.content, str) else ""),
            messages=result.get("messages", []),
            context=result.get("conversation_context", {}),
            cart_snapshot=result.get("cart_snapshot", {}),
            metrics=turn_metrics,
            summary=result.get("conversation_summary", ""),
            status=status,
            error_code=result.get("failure_code"),
            pending_confirmation=pending if active else None,
            placed_order=snapshot.values.get("placed_order"),
            pending_cancellation=snapshot.values.get("pending_cancellation") if active and active.get("kind") == "order_cancellation" else None,
            cancellation_result=snapshot.values.get("cancellation_result"),
            order_choices=snapshot.values.get("order_choices"),
            tracking_result=snapshot.values.get("tracking_result"),
        )

    async def resume_approval(self, *, authenticated_owner_id: str, conversation_id: str,
                              pending_preview_id: str, decision: str, stage: str) -> dict[str, Any]:
        try:
            canonical_id = str(uuid.UUID(conversation_id))
        except (ValueError, TypeError, AttributeError) as error:
            raise ValueError("conversation_id must be a UUID.") from error
        owner_id = authenticated_owner_id
        async with self._lock(owner_id, canonical_id):
            if not await self._verify_owner(owner_id, canonical_id):
                raise ConversationNotFoundError("Conversation not found for this user.")
            config = self._config(owner_id, canonical_id)
            current = await self.graph.aget_state(config)
            active = _active_interrupt(current)
            pending = current.values.get("pending_confirmation") or {}
            if not active or not pending:
                raise ValueError("No pending approval exists for this conversation.")
            if pending.get("confirmation_id") != pending_preview_id:
                raise ValueError("Pending preview identifier does not match.")
            if active.get("stage") != stage:
                raise ValueError("Approval stage is stale or already consumed.")
            expiry = pending.get("preview", {}).get("expires_at")
            expired = False
            try:
                expires_at = datetime.fromisoformat(expiry.replace("Z", "+00:00"))
                expired = expires_at <= datetime.now(timezone.utc)
            except (AttributeError, TypeError, ValueError):
                expired = True
            resume_decision = "expire" if expired else decision
            result = await self.graph.ainvoke(
                Command(resume={"pending_preview_id": pending_preview_id, "decision": resume_decision}),
                config=config,
            )
            if not await self._verify_owner(owner_id, canonical_id):
                raise ConversationNotFoundError("Conversation not found for this user.")
            final = await self.graph.aget_state(config)
            following_interrupt = _active_interrupt(final)
            if following_interrupt:
                next_stage = following_interrupt.get("stage")
                return {"conversation_id": canonical_id, "pending_preview_id": pending_preview_id,
                        "status": "pending_approval", "approval_stage": next_stage,
                        "assistant_message": _preview_prompt(pending.get("preview", {}), next_stage),
                        "preview": pending.get("preview", {})}
            values = final.values
            status = values.get("approval_status", "failed")
            return {"conversation_id": canonical_id, "pending_preview_id": pending_preview_id,
                    "status": status, "assistant_message": _approval_message(status),
                    "order": values.get("placed_order"), "error_code": values.get("failure_code")}

    async def resume_cancellation(self, *, authenticated_owner_id: str, conversation_id: str,
                                  order_id: str, decision: str) -> dict[str, Any]:
        try:
            canonical_id = str(uuid.UUID(conversation_id))
        except (ValueError, TypeError, AttributeError) as error:
            raise ValueError("conversation_id must be a UUID.") from error
        async with self._lock(authenticated_owner_id, canonical_id):
            if not await self._verify_owner(authenticated_owner_id, canonical_id):
                raise ConversationNotFoundError("Conversation not found for this user.")
            config = self._config(authenticated_owner_id, canonical_id)
            current = await self.graph.aget_state(config)
            active = _active_interrupt(current, "order_cancellation")
            pending = current.values.get("pending_cancellation") or {}
            if not active or not pending:
                raise ValueError("No pending cancellation exists for this conversation.")
            if active.get("order_id") != order_id or pending.get("order_id") != order_id:
                raise ValueError("Pending order ID does not match.")
            result = await self.graph.ainvoke(Command(resume={"order_id": order_id, "decision": decision}), config=config)
            if not await self._verify_owner(authenticated_owner_id, canonical_id):
                raise ConversationNotFoundError("Conversation not found for this user.")
            final = await self.graph.aget_state(config)
            values = final.values
            status = values.get("cancellation_status", "failed")
            return {"conversation_id": canonical_id, "order_id": order_id, "status": status,
                    "assistant_message": _cancellation_message(status),
                    "cancellation": values.get("cancellation_result"),
                    "error_code": values.get("failure_code")}

    async def history(self, *, authenticated_owner_id: str, conversation_id: str) -> dict[str, Any]:
        try:
            canonical_id = str(uuid.UUID(conversation_id))
        except (ValueError, TypeError, AttributeError) as error:
            raise ValueError("conversation_id must be a UUID.") from error
        owner_id = authenticated_owner_id
        async with self._lock(owner_id, canonical_id):
            if not await self._verify_owner(owner_id, canonical_id):
                raise ConversationNotFoundError("Conversation not found for this user.")
            snapshot = await self.graph.aget_state(self._config(owner_id, canonical_id))
        messages = []
        for item in snapshot.values.get("messages", []):
            kind = getattr(item, "type", "")
            if kind in {"human", "ai"} and isinstance(getattr(item, "content", None), str):
                messages.append({"role": "user" if kind == "human" else "assistant", "content": item.content})
        assistants = [item["content"] for item in messages if item["role"] == "assistant"]
        pending = snapshot.values.get("pending_confirmation")
        active = _active_interrupt(snapshot) or _active_interrupt(snapshot, "order_cancellation")
        pending_cancel = snapshot.values.get("pending_cancellation")
        return {"conversation_id": canonical_id, "messages": messages,
                "assistant_message": (_preview_prompt(pending.get("preview", {}), active.get("stage", "primary"))
                                      if pending and active else _cancellation_prompt(pending_cancel.get("order", {}))
                                      if pending_cancel and active and active.get("kind") == "order_cancellation"
                                      else assistants[-1] if assistants else ""),
                "status": ("pending_approval" if pending and active else "pending_cancellation"
                           if pending_cancel and active and active.get("kind") == "order_cancellation"
                           else snapshot.values.get("approval_status") or snapshot.values.get("cancellation_status") or "ready"),
                "approval_stage": active.get("stage") if active else None,
                "pending_confirmation": pending if active else None,
                "pending_cancellation": pending_cancel if active and active.get("kind") == "order_cancellation" else None,
                "order": snapshot.values.get("placed_order"),
                "tracking": snapshot.values.get("tracking_result"),
                "cart": snapshot.values.get("cart_snapshot", {}),
                "catalog": snapshot.values.get("conversation_context", {})}

    async def reset(self, *, authenticated_owner_id: str, conversation_id: str) -> None:
        try:
            canonical_id = str(uuid.UUID(conversation_id))
        except (ValueError, TypeError, AttributeError) as error:
            raise ValueError("conversation_id must be a UUID.") from error
        if not await self._verify_owner(authenticated_owner_id, canonical_id):
            raise ConversationNotFoundError("Conversation not found for this user.")
        async with self._lock(authenticated_owner_id, canonical_id):
            if not await self._verify_owner(authenticated_owner_id, canonical_id):
                raise ConversationNotFoundError("Conversation not found for this user.")
            await self.checkpointer.adelete_thread(owner_scoped_thread_id(authenticated_owner_id, canonical_id))


@contextmanager
def open_checkpointer(settings: Settings):
    """Use dedicated MongoDB when configured; otherwise expose explicit process-local dev memory."""
    if settings.agent_checkpoint_mongodb_uri is None:
        logger.warning("Agent checkpoints are process-local; configure a dedicated scoped MongoDB URI for durability.")
        yield InMemorySaver()
        return

    uri = settings.agent_checkpoint_mongodb_uri.get_secret_value()
    with MongoDBSaver.from_conn_string(
        uri,
        db_name=settings.agent_checkpoint_db_name,
        checkpoint_collection_name="agent_checkpoints",
        writes_collection_name="agent_checkpoint_writes",
    ) as checkpointer:
        yield checkpointer


@contextmanager
def open_conversation_manager(settings: Settings):
    with open_checkpointer(settings) as checkpointer:
        graph = build_configured_graph(settings, checkpointer=checkpointer)
        yield ConversationManager(
            graph, checkpointer,
            history_max_messages=settings.agent_history_max_messages,
            history_token_budget=settings.agent_history_token_budget,
            provider_url=str(settings.llm_base_url), model_name=settings.llm_model,
        )
