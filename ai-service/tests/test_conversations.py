import asyncio
import json

import pytest
from langchain_core.messages import AIMessage, HumanMessage, SystemMessage, ToolMessage
from langchain_core.tools import StructuredTool
from pydantic import BaseModel
from langgraph.checkpoint.memory import InMemorySaver

from app.agent.conversations import ConversationManager, ConversationNotFoundError, redact_sensitive_text
from app.agent.graph import build_graph
from app.agent.history import summarize_trimmed_user_context, trim_history


def _conversation_tools():
    async def search(city: str):
        return {"restaurants": [{"restaurant_id": "R001", "name": "Dosa House", "city": city,
                                 "price_band": 1, "eta_minutes": 20}]}

    async def menu(restaurant_id: str):
        return {"restaurant": {"restaurant_id": restaurant_id, "name": "Dosa House", "city": "Pune"},
                "dishes": [
                    {"dish_id": "D0001", "name": "Idli", "price": 80, "dietary_type": "veg",
                     "jain_friendly": True, "allergens": [], "eta_minutes": 20},
                    {"dish_id": "D0002", "name": "Plain Dosa", "price": 120, "dietary_type": "veg",
                     "jain_friendly": True, "allergens": [], "eta_minutes": 25},
                ]}

    class SearchArgs(BaseModel):
        city: str

    class MenuArgs(BaseModel):
        restaurant_id: str

    tools = [
        StructuredTool.from_function(coroutine=search, name="search_restaurants", description="safe", args_schema=SearchArgs),
        StructuredTool.from_function(coroutine=menu, name="get_menu", description="safe", args_schema=MenuArgs),
    ]

    class FakeClient:
        async def langchain_tools(self, allowed):
            assert {"search_restaurants", "get_menu"}.issubset(allowed)
            return tools

    return FakeClient()


class MultiTurnLLM:
    def bind_tools(self, tools):
        assert {"search_restaurants", "get_menu"}.issubset({tool.name for tool in tools})
        return self

    async def ainvoke(self, messages):
        latest_user = next(message.content for message in reversed(messages) if isinstance(message, HumanMessage))
        system_text = next(message.content for message in messages if isinstance(message, SystemMessage))
        messages_after_user = messages[max(i for i, message in enumerate(messages)
                                           if isinstance(message, HumanMessage)):]
        tool_results = [message for message in messages_after_user if isinstance(message, ToolMessage)]
        if latest_user == "Find a place in Pune":
            if not tool_results:
                return AIMessage(content="", tool_calls=[{
                    "name": "search_restaurants", "args": {"city": "Pune"}, "id": "thread-search", "type": "tool_call"
                }])
            return AIMessage(content="Dosa House was found.")
        if latest_user == "Show the menu for that restaurant":
            if not tool_results:
                assert '"last_restaurant_id":"R001"' in system_text
                return AIMessage(content="", tool_calls=[{
                    "name": "get_menu", "args": {"restaurant_id": "R001"}, "id": "thread-menu", "type": "tool_call"
                }])
            return AIMessage(content="Dosa House has Idli and Plain Dosa.")
        if latest_user == "What was the second dish ID?":
            assert "D0002" in system_text
            return AIMessage(content="The second dish ID was D0002.")
        raise AssertionError(f"Unexpected test message: {latest_user}")


def test_multi_turn_memory_refs_checkpoint_recovery_reset_and_owner_isolation() -> None:
    async def run():
        checkpointer = InMemorySaver()
        model = MultiTurnLLM()
        graph = build_graph(model, mcp_client=_conversation_tools(), checkpointer=checkpointer)
        first_manager = ConversationManager(graph, checkpointer, history_max_messages=40, history_token_budget=3000)

        first = await first_manager.turn(authenticated_owner_id="owner-a", text="Find a place in Pune")
        assert first.response == "Dosa House was found."
        assert first.context["last_restaurant_id"] == "R001"
        assert first.metrics["model_calls"] == 2 and first.metrics["tool_calls"] == 1

        second = await first_manager.turn(
            authenticated_owner_id="owner-a", conversation_id=first.conversation_id,
            text="Show the menu for that restaurant",
        )
        assert second.response == "Dosa House has Idli and Plain Dosa."
        assert second.context["selected_dish_ids"] == ["D0001", "D0002"]
        assert second.metrics["model_calls"] == 2 and second.metrics["tool_calls"] == 1

        recovered_graph = build_graph(model, mcp_client=_conversation_tools(), checkpointer=checkpointer)
        recovered_manager = ConversationManager(recovered_graph, checkpointer)
        third = await recovered_manager.turn(
            authenticated_owner_id="owner-a", conversation_id=first.conversation_id,
            text="What was the second dish ID?",
        )
        assert third.response == "The second dish ID was D0002."
        assert third.metrics["model_calls"] == 1 and third.metrics["tool_calls"] == 0
        assert len([message for message in third.messages if isinstance(message, HumanMessage)]) == 3
        assert not any(isinstance(message, SystemMessage) for message in third.messages)

        with pytest.raises(ConversationNotFoundError):
            await recovered_manager.turn(
                authenticated_owner_id="owner-b", conversation_id=first.conversation_id,
                text="Show the menu for that restaurant",
            )
        with pytest.raises(ConversationNotFoundError):
            await recovered_manager.reset(authenticated_owner_id="owner-b", conversation_id=first.conversation_id)

        await recovered_manager.reset(authenticated_owner_id="owner-a", conversation_id=first.conversation_id)
        with pytest.raises(ConversationNotFoundError):
            await recovered_manager.turn(
                authenticated_owner_id="owner-a", conversation_id=first.conversation_id, text="Hello again",
            )

    asyncio.run(run())


def test_history_trimming_preserves_complete_tool_groups_and_summary() -> None:
    messages = [
        HumanMessage(content="Old request about looking for a restaurant"),
        AIMessage(content="", tool_calls=[
            {"name": "search_restaurants", "args": {"city": "Pune"}, "id": "group-a", "type": "tool_call"},
            {"name": "get_menu", "args": {"restaurant_id": "R001"}, "id": "group-b", "type": "tool_call"},
        ]),
        ToolMessage(content=json.dumps({"restaurants": [{"restaurant_id": "R001"}]}), tool_call_id="group-a"),
        ToolMessage(content=json.dumps({"dishes": [{"dish_id": "D0001"}]}), tool_call_id="group-b"),
        HumanMessage(content="Latest follow-up"),
    ]
    kept, removed = trim_history(messages, max_messages=4, token_budget=2000)
    assert len(kept) == 4
    assert [message.tool_call_id for message in kept if isinstance(message, ToolMessage)] == ["group-a", "group-b"]
    assert removed == [messages[0]]
    summary = summarize_trimmed_user_context("", removed)
    assert "Old request about looking for a restaurant" in summary
    assert "D0001" not in summary


def test_token_budget_trims_old_history_and_summarizes_only_removed_turns() -> None:
    old = HumanMessage(content="Please find a restaurant. " * 40)
    latest = HumanMessage(content="What is that restaurant ID?")
    kept, removed = trim_history([old, latest], max_messages=20, token_budget=12)
    assert kept == [latest]
    assert removed == [old]
    assert "Please find a restaurant." in summarize_trimmed_user_context("", removed)


def test_configured_history_limit_trims_checkpoint_but_keeps_summary_and_state() -> None:
    async def run():
        checkpointer = InMemorySaver()

        class FlatLLM:
            async def ainvoke(self, _messages):
                return AIMessage(content="Acknowledged.")

        graph = build_graph(FlatLLM(), checkpointer=checkpointer, history_max_messages=4,
                            history_token_budget=512)
        manager = ConversationManager(graph, checkpointer, history_max_messages=4, history_token_budget=512)
        first = await manager.turn(authenticated_owner_id="owner-limit", text="First bounded history request")
        await manager.turn(authenticated_owner_id="owner-limit", conversation_id=first.conversation_id,
                           text="Second bounded history request")
        third = await manager.turn(authenticated_owner_id="owner-limit", conversation_id=first.conversation_id,
                                   text="Third bounded history request")
        assert len(third.messages) <= 4
        assert "First bounded history request" in third.summary
        checkpoint = await checkpointer.aget_tuple(manager._config("owner-limit", first.conversation_id))
        values = checkpoint.checkpoint["channel_values"]
        assert values["owner_id"] == "owner-limit"
        assert values["conversation_id"] == first.conversation_id
        assert values["conversation_context"] == {}
        assert values["pending_confirmation"] is None
        assert values["model_iterations"] == 1
        assert values["metrics"]["model_calls"] == 1

    asyncio.run(run())


def test_conversation_ids_are_unique_and_malformed_ids_are_rejected() -> None:
    async def run():
        checkpointer = InMemorySaver()

        class FlatLLM:
            async def ainvoke(self, _messages):
                return AIMessage(content="New conversation response.")

        manager = ConversationManager(
            build_graph(FlatLLM(), checkpointer=checkpointer), checkpointer
        )
        one = await manager.turn(authenticated_owner_id="owner-a", text="Hello one")
        two = await manager.turn(authenticated_owner_id="owner-a", text="Hello two")
        assert one.conversation_id != two.conversation_id
        with pytest.raises(ValueError, match="UUID"):
            await manager.turn(authenticated_owner_id="owner-a", conversation_id="not-a-uuid", text="Hello")

    asyncio.run(run())


def test_conversation_input_redacts_credentials_before_checkpoint_or_model_use() -> None:
    secret_text = (
        "Please search Pune. Authorization: Bearer abc.def_123 "
        "api_key=sk-or-v1-abcdefghijklmnopqrstuvwxyz1234567890"
    )
    redacted = redact_sensitive_text(secret_text)
    assert "abc.def_123" not in redacted
    assert "sk-or-v1-abcdefghijklmnopqrstuvwxyz1234567890" not in redacted
    assert "Please search Pune." in redacted


def test_mocked_ambiguous_cart_reference_asks_once_without_mutating() -> None:
    class AmbiguousReferenceModel:
        async def ainvoke(self, _messages):
            return AIMessage(content="Which cart item would you like me to remove?")

    async def run():
        graph = build_graph(AmbiguousReferenceModel())
        result = await graph.ainvoke({
            "messages": [HumanMessage(content="Remove that item")],
            "conversation_context": {"cart_item_ids": ["D0001", "D0002"]},
            "cart_snapshot": {"items": [{"dish_id": "D0001"}, {"dish_id": "D0002"}]},
            "pending_confirmation": None,
        })
        assert result["messages"][-1].content == "Which cart item would you like me to remove?"
        assert result.get("mutation_calls", 0) == 0
        assert not any(getattr(message, "tool_calls", []) for message in result["messages"])

    asyncio.run(run())
