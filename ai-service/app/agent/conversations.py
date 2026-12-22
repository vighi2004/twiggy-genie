import hashlib
import logging
import re
import time
import uuid
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Any
from urllib.parse import urlparse

from langchain_core.messages import AIMessage, HumanMessage
from langgraph.checkpoint.base import BaseCheckpointSaver
from langgraph.checkpoint.memory import InMemorySaver
from langgraph.checkpoint.mongodb import MongoDBSaver

from app.agent.graph import build_configured_graph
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


@dataclass(frozen=True)
class ConversationTurn:
    conversation_id: str
    response: str
    messages: list[Any]
    context: dict[str, Any]
    cart_snapshot: dict[str, Any]
    metrics: dict[str, int | float | str]
    summary: str


def owner_scoped_thread_id(owner_id: str, conversation_id: str) -> str:
    material = f"twiggy-agent-v1\0{owner_id}\0{conversation_id}".encode("utf-8")
    return hashlib.sha256(material).hexdigest()


class ConversationManager:
    """Owner-scoped short-term memory over a compiled LangGraph checkpointer."""

    def __init__(
        self, graph: Any, checkpointer: BaseCheckpointSaver, *, history_max_messages: int = 40,
        history_token_budget: int = 6000, provider_url: str = "", model_name: str = "",
    ):
        self.graph = graph
        self.checkpointer = checkpointer
        self.history_max_messages = history_max_messages
        self.history_token_budget = history_token_budget
        self.provider = urlparse(provider_url).hostname or "configured-provider"
        self.model_name = model_name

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
        }
        graph_input: dict[str, Any] = {
            "owner_id": owner_id,
            "conversation_id": conversation_id,
            "messages": [HumanMessage(content=redact_sensitive_text(text))],
            # These counters describe this turn only; the messages/context persist across turns.
            "model_iterations": 0,
            "tool_calls": 0,
            "mutation_calls": 0,
            "tool_signatures": [],
            "stop_reason": None,
            "request_started_at": now,
            "metrics": metrics,
        }
        if is_new:
            graph_input.update({"conversation_context": {}, "conversation_summary": "",
                                "pending_confirmation": None})
        result = await self.graph.ainvoke(graph_input, config=self._config(owner_id, conversation_id))
        await self._verify_owner(owner_id, conversation_id)
        final_message = next((message for message in reversed(result.get("messages", []))
                              if isinstance(message, AIMessage)), None)
        return ConversationTurn(
            conversation_id=conversation_id,
            response=final_message.content if final_message and isinstance(final_message.content, str) else "",
            messages=result.get("messages", []),
            context=result.get("conversation_context", {}),
            cart_snapshot=result.get("cart_snapshot", {}),
            metrics=result.get("metrics", metrics),
            summary=result.get("conversation_summary", ""),
        )

    async def reset(self, *, authenticated_owner_id: str, conversation_id: str) -> None:
        try:
            canonical_id = str(uuid.UUID(conversation_id))
        except (ValueError, TypeError, AttributeError) as error:
            raise ValueError("conversation_id must be a UUID.") from error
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
