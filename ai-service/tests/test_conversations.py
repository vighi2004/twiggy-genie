import asyncio
import json
import time

import pytest
from langchain_core.messages import AIMessage, HumanMessage, SystemMessage, ToolMessage
from langchain_core.language_models import BaseChatModel
from langchain_core.outputs import ChatGeneration, ChatResult
from langchain_core.tools import StructuredTool
from pydantic import BaseModel
from langgraph.checkpoint.memory import InMemorySaver
from langchain_core.tools import StructuredTool
from pydantic import BaseModel

from app.agent.conversations import (ConversationManager, ConversationNotFoundError, ConversationPendingError,
                                    _normalize_contextual_cart_transcript, redact_sensitive_text)
from app.agent.graph import _explicit_cancel_request, build_graph
from app.agent.history import message_token_estimate, summarize_trimmed_user_context, text_token_estimate, trim_history


def _conversation_tools():
    async def search(city: str | None = None):
        city = city or "Pune"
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
        city: str | None = None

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
        assert first.metrics["model_calls"] == 1 and first.metrics["tool_calls"] == 1
        assert first.metrics["tool_names"] == ["search_restaurants"]
        assert first.metrics["tool_call_counts"] == {"search_restaurants": 1}

        second = await first_manager.turn(
            authenticated_owner_id="owner-a", conversation_id=first.conversation_id,
            text="Show the menu for that restaurant",
        )
        assert second.response == "Dosa House has Idli and Plain Dosa."
        assert second.context["selected_dish_ids"] == ["D0001", "D0002"]
        assert second.metrics["model_calls"] == 1 and second.metrics["tool_calls"] == 1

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


def test_activity_callbacks_measure_each_model_and_tool_span_separately() -> None:
    async def search(city: str | None = None, **_kwargs):
        await asyncio.sleep(0.02)
        return {"restaurants": [{"restaurant_id": "R001", "name": "Cafe", "city": city or "Mumbai"}],
                "page": 1, "limit": 20, "total": 1, "pages": 1}

    class SearchArgs(BaseModel):
        city: str | None = None
        sort: str = "eta"
        limit: int = 20

    tool = StructuredTool.from_function(coroutine=search, name="search_restaurants", description="safe", args_schema=SearchArgs)
    class Client:
        async def langchain_tools(self, _allowed): return [tool]
    class Model(BaseChatModel):
        calls: int = 0

        @property
        def _llm_type(self): return "duration-test"

        def bind_tools(self, _tools, **_kwargs): return self

        def _generate(self, _messages, stop=None, run_manager=None, **_kwargs):
            time.sleep(0.05)
            self.calls += 1
            return ChatResult(generations=[ChatGeneration(message=AIMessage(content="A current restaurant is available."))])

    async def run():
        checkpointer = InMemorySaver()
        manager = ConversationManager(build_graph(Model(), mcp_client=Client(), checkpointer=checkpointer), checkpointer)
        events = []
        await manager.turn(authenticated_owner_id="activity-owner", text="Find places in Mumbai",
                           event_callback=lambda name, data: events.append((name, data)))
        tool_event = next((data for name, data in events if name == "tool_completed"), None)
        model_event = next((data for name, data in events if name == "model_completed"), None)
        assert tool_event is not None, events
        assert model_event is not None, events
        assert tool_event["duration_ms"] >= 15
        assert model_event["duration_ms"] >= 40
        assert tool_event["duration_ms"] != model_event["duration_ms"]
        assert tool_event["event_id"] != model_event["event_id"]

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
        assert values["conversation_context"] == {"requested_quantities": []}
        assert values["pending_confirmation"] is None
        assert values["model_iterations"] == 1
        assert values["metrics"]["model_calls"] == 1

    asyncio.run(run())


def test_repeated_model_only_failures_replace_the_previous_failed_exchange() -> None:
    class FirstSuccessThenFailure:
        calls = 0

        async def ainvoke(self, _messages):
            self.calls += 1
            if self.calls == 1:
                return AIMessage(content="Earlier conversation context remains.")
            raise TimeoutError("mock timeout")

    async def run():
        checkpointer = InMemorySaver()
        manager = ConversationManager(build_graph(FirstSuccessThenFailure(), checkpointer=checkpointer), checkpointer)
        first = await manager.turn(authenticated_owner_id="owner-failure", text="Keep this successful turn")
        await manager.turn(authenticated_owner_id="owner-failure", conversation_id=first.conversation_id,
                           text="126 wala, 2 quantity")
        await manager.turn(authenticated_owner_id="owner-failure", conversation_id=first.conversation_id,
                           text="126 wala, 2 quantity")
        state = await manager.graph.aget_state(manager._config("owner-failure", first.conversation_id))
        messages = state.values["messages"]
        assert [message.type for message in messages] == ["human", "ai", "human", "ai"]
        assert messages[0].content == "Keep this successful turn"
        assert messages[2].content == "126 wala, 2 quantity"
        assert sum(isinstance(message, HumanMessage) and message.content == "126 wala, 2 quantity"
                   for message in messages) == 1
        assert state.values["failure_code"] == "LLM_TIMEOUT"

    asyncio.run(run())


def test_dessert_clarification_flow_fits_dynamic_context_and_updates_cart() -> None:
    class SearchArgs(BaseModel):
        city: str | None = None

    class MenuArgs(BaseModel):
        restaurant_id: str

    class CartItem(BaseModel):
        dish_id: str
        quantity: int

    class AddItemsArgs(BaseModel):
        items: list[CartItem]
        version: int

    menu_items = [{
        "dish_id": "D125", "restaurant_id": "R001", "name": "Gulab Jamun", "price": 60,
        "dietary_type": "veg", "jain_friendly": False, "allergens": ["dairy"],
        "spice_level": "mild", "eta_minutes": 25, "prep_minutes": 15, "rating": 4.4,
    }, {
        "dish_id": "D126", "restaurant_id": "R001", "name": "Gulab Jamun", "price": 65,
        "dietary_type": "veg", "jain_friendly": False, "allergens": ["dairy"],
        "spice_level": "mild", "eta_minutes": 25, "prep_minutes": 16, "rating": 4.5,
    }]
    menu_items.extend({
        "dish_id": f"D{index:03d}", "restaurant_id": "R001", "name": f"Dessert special {index} with saffron and pistachio",
        "price": 90 + index, "dietary_type": "veg", "jain_friendly": False,
        "allergens": ["dairy", "tree_nut"], "spice_level": "mild", "eta_minutes": 28,
        "prep_minutes": 18, "rating": 4.2,
    } for index in range(127, 145))

    async def search_restaurants(city: str | None = None):
        city = city or "Pune"
        return {"restaurants": [{"restaurant_id": "R001", "name": "Sweet House", "city": city,
                                 "cuisine": ["Indian desserts"], "rating": 4.5, "is_open": True,
                                 "price_band": 1, "eta_minutes": 25}]}

    async def get_menu(restaurant_id: str):
        return {"restaurant": {"restaurant_id": restaurant_id, "name": "Sweet House", "city": "Pune",
                                "cuisine": ["Indian desserts"], "rating": 4.5, "is_open": True, "price_band": 1},
                "dishes": menu_items}

    async def add_items_to_cart(items: list[CartItem], version: int):
        lines = [{"dish_id": item.dish_id, "name": "Gulab Jamun", "quantity": item.quantity,
                  "unit_price": 65, "line_total": 65 * item.quantity} for item in items]
        return {"cart": {"restaurant": {"restaurant_id": "R001", "name": "Sweet House"},
                          "items": lines, "total": sum(item["line_total"] for item in lines),
                          "version": version + 1, "eta_minutes": 25}}

    tools = [
        StructuredTool.from_function(coroutine=search_restaurants, name="search_restaurants", description="Search restaurants.", args_schema=SearchArgs),
        StructuredTool.from_function(coroutine=get_menu, name="get_menu", description="Read current restaurant menu.", args_schema=MenuArgs),
        StructuredTool.from_function(coroutine=add_items_to_cart, name="add_items_to_cart", description="Add canonical dish IDs and quantities.", args_schema=AddItemsArgs),
    ]

    class FakeMcpClient:
        async def langchain_tools(self, _allowlist):
            return tools

    class ScriptedModel:
        def __init__(self):
            self.bound_tools = []
            self.prompts = []
            self.system_prompts = []

        def bind_tools(self, selected):
            self.bound_tools = selected
            return self

        async def ainvoke(self, messages):
            self.prompts.append(messages)
            self.system_prompts.append(messages[0].content)
            latest_user = next(item.content for item in reversed(messages) if isinstance(item, HumanMessage))
            if latest_user == "Find vegetarian options":
                if not any(isinstance(item, ToolMessage) and item.name == "search_restaurants" for item in messages):
                    return AIMessage(content="", tool_calls=[{"name": "search_restaurants", "args": {"city": "Pune"},
                                                               "id": f"search-{len(self.prompts)}", "type": "tool_call"}])
                if not any(isinstance(item, ToolMessage) and item.name == "get_menu" for item in messages):
                    return AIMessage(content="", tool_calls=[{"name": "get_menu", "args": {"restaurant_id": "R001"},
                                                               "id": f"menu-{len(self.prompts)}", "type": "tool_call"}])
                return AIMessage(content="I found two Gulab Jamun options: D125 and D126. Which one do you mean?")
            system = messages[0].content
            if not any(isinstance(item, ToolMessage) and item.name == "add_items_to_cart" for item in messages):
                return AIMessage(content="", tool_calls=[{"name": "add_items_to_cart", "args": {
                    "items": [{"dish_id": "D126", "quantity": 2}], "version": 0,
                }, "id": f"cart-{len(self.prompts)}", "type": "tool_call"}])
            return AIMessage(content="Added two Gulab Jamun (D126) to your cart.")

    async def run():
        model = ScriptedModel()
        checkpointer = InMemorySaver()
        budget = 3500
        manager = ConversationManager(build_graph(
            model, mcp_client=FakeMcpClient(), input_token_budget=budget,
            history_token_budget=6000, history_max_messages=40,
            checkpointer=checkpointer,
        ), checkpointer, history_token_budget=6000, history_max_messages=40)
        first = await manager.turn(authenticated_owner_id="dessert-owner", text="Find vegetarian options")
        assert "Which one do you mean?" in first.response
        second = await manager.turn(authenticated_owner_id="dessert-owner", conversation_id=first.conversation_id,
                                    text="126 wala, 2 quantity")
        assert "Added two" in second.response, second.metrics
        assert '"dish_reference":"126 wala","quantity":2' in model.system_prompts[-2]
        assert '"dish_id":"D126"' in model.system_prompts[-2]
        assert second.metrics["system_instruction_tokens"] > 0
        assert second.metrics["bound_tool_schema_tokens"] > 0
        assert second.metrics["conversation_history_tokens"] > 0
        assert second.metrics["tool_result_tokens"] > 0
        assert second.metrics["current_user_message_tokens"] > 0
        assert second.metrics["estimated_input_tokens"] == sum(second.metrics[key] for key in (
            "system_instruction_tokens", "bound_tool_schema_tokens", "conversation_history_tokens",
            "tool_result_tokens", "current_user_message_tokens",
        ))
        assert second.metrics["estimated_input_tokens"] + second.metrics["safety_headroom_tokens"] <= budget
        assert second.cart_snapshot["items"] == [{"dish_id": "D126", "name": "Gulab Jamun", "quantity": 2,
                                                 "unit_price": 65, "line_total": 130}]
        context = (await manager.graph.aget_state(manager._config("dessert-owner", first.conversation_id))).values["conversation_context"]
        selected = next(item for item in context["selected_dish_refs"] if item["dish_id"] == "D126")
        assert selected["price"] == 65 and selected["dietary_type"] == "veg"
        assert selected["allergens"] == ["dairy"]
        assert context["ambiguous_dish_candidates"]["gulab jamun"][1]["dish_id"] == "D126"
        assert context["selected_restaurant_refs"][0]["restaurant_id"] == "R001"
        assert context["requested_quantities"] == []
        assert context["cart_item_refs"][0]["quantity"] == 2
        for prompt in model.prompts:
            expected_tool_ids = {call["id"] for item in prompt if isinstance(item, AIMessage)
                                 for call in item.tool_calls}
            received_tool_ids = {item.tool_call_id for item in prompt if isinstance(item, ToolMessage)}
            assert expected_tool_ids == received_tool_ids
            schema_text = "".join(
                f"{tool.name}:{tool.description}:{json.dumps(tool.args_schema.model_json_schema(), ensure_ascii=False, separators=(',', ':'))}"
                for tool in model.bound_tools
            )
            system_tokens = message_token_estimate(prompt[0])
            schema_tokens = text_token_estimate(schema_text)
            message_tokens = sum(message_token_estimate(item) for item in prompt[1:])
            assert system_tokens + schema_tokens + message_tokens + max(512, (budget + 9) // 10) <= budget
        checkpoint = await manager.checkpointer.aget_tuple(manager._config("dessert-owner", first.conversation_id))
        menu_results = [item for item in checkpoint.checkpoint["channel_values"]["messages"]
                        if isinstance(item, ToolMessage) and item.name == "get_menu"]
        assert all("prep_minutes" not in item.content for item in menu_results)
        compact_menu = json.loads(menu_results[-1].content)
        compact_candidate = next(item for item in compact_menu["dishes"] if item["dish_id"] == "D126")
        assert compact_candidate["name"] == "Gulab Jamun" and compact_candidate["price"] == 65
        assert compact_candidate["dietary_type"] == "veg" and compact_candidate["allergens"] == ["dairy"]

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


def _approval_graph(checkpointer, *, high_value=False, expired=False, stale=False):
    confirmation_id = "C" * 43
    expiry = "2000-01-01T00:00:00+00:00" if expired else "2999-01-01T00:00:00+00:00"
    preview = {
        "confirmation_id": confirmation_id, "cart_version": 4, "restaurant": {"restaurant_id": "R001", "name": "Dosa"},
        "address": {"line": "1 Test Road", "city": "Pune"},
        "items": [{"dish_id": "D0001", "name": "Idli", "quantity": 2, "unit_price": 80, "line_total": 160}],
        "total": 160 if not high_value else 2400, "currency": "INR", "eta_minutes": 25,
        "expires_at": expiry, "high_value": high_value,
        "additional_approval_required": high_value, "confirmed": False, "placed": False,
    }

    class NoArgs(BaseModel):
        pass

    async def preview_order():
        return preview

    async def view_cart():
        return {"cart": {"restaurant": {"restaurant_id": "R001", "name": "Dosa"},
                          "items": [{"dish_id": "D0001", "name": "Idli", "quantity": 2,
                                     "unit_price": 80, "line_total": 160}], "total": 160,
                          "version": 4, "eta_minutes": 25}}

    preview_tool = StructuredTool.from_function(coroutine=preview_order, name="preview_order",
                                               description="Create a mocked authoritative preview.", args_schema=NoArgs)
    cart_tool = StructuredTool.from_function(coroutine=view_cart, name="view_cart",
                                             description="Read current authoritative cart.", args_schema=NoArgs)

    class FakeMCP:
        def __init__(self):
            self.placements = 0
            self.high_approvals = 0

        async def langchain_tools(self, allowed):
            assert "preview_order" in allowed
            return [preview_tool, cart_tool]

        async def approve_high_value(self, requested_id):
            assert requested_id == confirmation_id
            self.high_approvals += 1
            return {"confirmation_id": requested_id, "approved": True}

        async def call(self, name, args):
            assert name == "place_order" and args == {"confirmation_id": confirmation_id}
            self.placements += 1
            if stale:
                return {"error": {"code": "CONFIRMATION_STALE", "message": "stale"}}
            return {"order_id": "order-1", "status": "PLACED", "total": preview["total"]}

    class PreviewModel:
        def bind_tools(self, _tools):
            return self

        async def ainvoke(self, messages):
            if not any(isinstance(item, ToolMessage) and item.name == "view_cart" for item in messages):
                return AIMessage(content="", tool_calls=[{
                    "name": "view_cart", "args": {}, "id": "view-cart-call", "type": "tool_call"
                }])
            return AIMessage(content="", tool_calls=[{
                "name": "preview_order", "args": {}, "id": "preview-call", "type": "tool_call"
            }])

    mcp = FakeMCP()
    return build_graph(PreviewModel(), mcp_client=mcp, checkpointer=checkpointer), mcp, confirmation_id


def test_interrupt_approval_rejection_high_value_expiry_stale_replay_and_recovery():
    async def run():
        # Ordinary approval resumes a paused checkpoint and places exactly once.
        checkpointer = InMemorySaver()
        graph, mcp, confirm_id = _approval_graph(checkpointer)
        manager = ConversationManager(graph, checkpointer)
        pending = await manager.turn(authenticated_owner_id="owner-approve", text="Preview my order")
        assert pending.status == "pending_approval"
        assert pending.pending_confirmation["confirmation_id"] == confirm_id
        assert "2 × Idli" in pending.response and "1 Test Road" in pending.response
        recovered = ConversationManager(graph, checkpointer)
        result = await recovered.resume_approval(authenticated_owner_id="owner-approve",
            conversation_id=pending.conversation_id, pending_preview_id=confirm_id, decision="approve", stage="primary")
        assert result["status"] == "placed" and mcp.placements == 1
        with pytest.raises(ValueError):
            await manager.resume_approval(authenticated_owner_id="owner-approve", conversation_id=pending.conversation_id,
                pending_preview_id=confirm_id, decision="approve", stage="primary")

        # Rejection resumes without either high-value approval or placement.
        rejected_store = InMemorySaver()
        reject_graph, reject_mcp, reject_id = _approval_graph(rejected_store)
        reject_manager = ConversationManager(reject_graph, rejected_store)
        rejected = await reject_manager.turn(authenticated_owner_id="owner-reject", text="Preview")
        response = await reject_manager.resume_approval(authenticated_owner_id="owner-reject",
            conversation_id=rejected.conversation_id, pending_preview_id=reject_id, decision="reject", stage="primary")
        assert response["status"] == "rejected" and reject_mcp.placements == 0

        # A different authenticated owner cannot resume this checkpoint.
        with pytest.raises(ConversationNotFoundError):
            await reject_manager.resume_approval(authenticated_owner_id="other", conversation_id=rejected.conversation_id,
                pending_preview_id=reject_id, decision="approve", stage="primary")

        # High-value first approval causes a distinct second interrupt; only that second stage may place.
        high_store = InMemorySaver()
        high_graph, high_mcp, high_id = _approval_graph(high_store, high_value=True)
        high_manager = ConversationManager(high_graph, high_store)
        high_pending = await high_manager.turn(authenticated_owner_id="owner-high", text="Preview my order")
        first = await high_manager.resume_approval(authenticated_owner_id="owner-high", conversation_id=high_pending.conversation_id,
            pending_preview_id=high_id, decision="approve", stage="primary")
        assert first["status"] == "pending_approval" and first["approval_stage"] == "high_value"
        assert high_mcp.placements == 0 and high_mcp.high_approvals == 0
        with pytest.raises(ValueError):
            await high_manager.resume_approval(authenticated_owner_id="owner-high", conversation_id=high_pending.conversation_id,
                pending_preview_id=high_id, decision="approve", stage="primary")
        second = await high_manager.resume_approval(authenticated_owner_id="owner-high", conversation_id=high_pending.conversation_id,
            pending_preview_id=high_id, decision="approve", stage="high_value")
        assert second["status"] == "placed" and high_mcp.high_approvals == 1 and high_mcp.placements == 1

        # Expired and stale confirmations never create an order; stale is detected by Express on the one placement attempt.
        expired_store = InMemorySaver()
        expired_graph, expired_mcp, expired_id = _approval_graph(expired_store, expired=True)
        expired_manager = ConversationManager(expired_graph, expired_store)
        expired_pending = await expired_manager.turn(authenticated_owner_id="owner-expired", text="Preview")
        expired_result = await expired_manager.resume_approval(authenticated_owner_id="owner-expired",
            conversation_id=expired_pending.conversation_id, pending_preview_id=expired_id, decision="approve", stage="primary")
        assert expired_result["status"] == "expired" and expired_mcp.placements == 0

        stale_store = InMemorySaver()
        stale_graph, stale_mcp, stale_id = _approval_graph(stale_store, stale=True)
        stale_manager = ConversationManager(stale_graph, stale_store)
        stale_pending = await stale_manager.turn(authenticated_owner_id="owner-stale", text="Preview")
        stale_result = await stale_manager.resume_approval(authenticated_owner_id="owner-stale",
            conversation_id=stale_pending.conversation_id, pending_preview_id=stale_id, decision="approve", stage="primary")
        assert stale_result["status"] == "stale" and stale_mcp.placements == 1

    asyncio.run(run())


def test_existing_cart_checkout_routes_to_mcp_preview_and_interrupts_without_model_search():
    async def run():
        calls = []
        preview_id = "P" * 43
        cart = {"restaurant": {"restaurant_id": "R001", "name": "Masala Kitchen"},
                "items": [{"dish_id": "D0404", "name": "Jeera Rice", "quantity": 1,
                           "unit_price": 286, "line_total": 286}], "total": 286, "version": 8,
                "eta_minutes": 25}
        preview = {"confirmation_id": preview_id, "cart_version": 8, "restaurant": cart["restaurant"],
                   "address": {"line": "1 Test Road", "city": "Mumbai"},
                   "items": cart["items"], "total": 286, "currency": "INR", "eta_minutes": 25,
                   "expires_at": "2999-01-01T00:00:00+00:00", "high_value": False,
                   "additional_approval_required": False, "confirmed": False, "placed": False}

        class NoArgs(BaseModel):
            pass

        async def view_cart():
            calls.append("view_cart")
            return {"cart": cart}

        async def preview_order():
            calls.append("preview_order")
            return preview

        cart_tool = StructuredTool.from_function(coroutine=view_cart, name="view_cart",
            description="Read authenticated cart", args_schema=NoArgs)
        preview_tool = StructuredTool.from_function(coroutine=preview_order, name="preview_order",
            description="Create authoritative preview", args_schema=NoArgs)

        class FakeMCP:
            async def langchain_tools(self, _allowed):
                return [cart_tool, preview_tool]

            async def call(self, _name, _arguments):
                raise AssertionError("No placement call is allowed before an approval interrupt.")

        class NeverCalledModel:
            def bind_tools(self, _tools):
                return self

            async def ainvoke(self, _messages):
                raise AssertionError("Deterministic checkout should not call the model before preview.")

        store = InMemorySaver()
        graph = build_graph(NeverCalledModel(), mcp_client=FakeMCP(), checkpointer=store)
        manager = ConversationManager(graph, store)
        result = await manager.turn(authenticated_owner_id="checkout-owner",
            text="placed order all which are there in cart")
        assert calls == ["view_cart", "preview_order"]
        assert result.status == "pending_approval"
        assert result.pending_confirmation["confirmation_id"] == preview_id
        assert result.pending_confirmation["preview"]["items"][0]["dish_id"] == "D0404"
        with pytest.raises(ConversationPendingError):
            await manager.turn(authenticated_owner_id="checkout-owner", conversation_id=result.conversation_id,
                               text="approve")
        assert calls == ["view_cart", "preview_order"], "free text cannot resume or place the pending order"

    asyncio.run(run())


def test_independent_named_food_request_replaces_old_restaurant_context():
    async def run():
        calls = []

        class SearchArgs(BaseModel):
            query: str
            limit: int = 10
            sort: str = "rating"

        async def search_dishes(query, limit=10, sort="rating"):
            calls.append(("search_dishes", query))
            return {"query": query, "city": "Pune", "max_price": 500,
                    "matches": [{"dish_id": "D0404", "restaurant_id": "R017", "name": "Jeera Rice",
                                 "restaurant_name": "Masala Kitchen 17", "city": "Pune", "cuisine": "North Indian",
                                 "dietary_type": "veg", "jain_friendly": True, "allergens": [],
                                 "price": 286, "rating": 4.7, "eta_minutes": 25}],
                    "alternatives": [], "total": 1, "complete": True}

        dish_tool = StructuredTool.from_function(coroutine=search_dishes, name="search_dishes",
            description="Search current dishes", args_schema=SearchArgs)
        class RestaurantArgs(BaseModel):
            city: str | None = None
            sort: str = "eta"
            limit: int = 20
        async def search_restaurants(city=None, sort="eta", limit=20):
            return {"restaurants": [{"restaurant_id": "R001", "name": "Dosa House", "city": city or "Pune",
                                     "cuisine": "South Indian", "rating": 4.5, "is_open": True,
                                     "price_band": 1, "eta_minutes": 20}], "total": 1}
        restaurant_tool = StructuredTool.from_function(coroutine=search_restaurants,
            name="search_restaurants", description="Search current restaurants", args_schema=RestaurantArgs)

        class FakeMCP:
            async def langchain_tools(self, _allowed):
                return [restaurant_tool, dish_tool]

        class Model:
            def bind_tools(self, _tools): return self
            async def ainvoke(self, _messages):
                return AIMessage(content="Dosa House was found.")

        store = InMemorySaver()
        manager = ConversationManager(build_graph(Model(), mcp_client=FakeMCP(), checkpointer=store), store)
        first = await manager.turn(authenticated_owner_id="food-owner", text="Find a place in Pune")
        assert first.context["last_restaurant_id"] == "R001"
        second = await manager.turn(authenticated_owner_id="food-owner", conversation_id=first.conversation_id,
                                    text="i need jeera rice")
        assert calls == [("search_dishes", "jeera rice")]
        assert second.metrics["tool_names"] == ["search_dishes"]
        assert second.context["selected_dish_ids"] == ["D0404"]
        assert "selected_restaurant_ids" not in second.context

    asyncio.run(run())


def test_more_options_continues_the_grounded_search_and_maps_only_displayed_page():
    async def run():
        calls = []
        records = [{"dish_id": f"D{i:04d}", "restaurant_id": "R001", "name": f"Biryani {i}",
                    "restaurant_name": "Cafe", "city": "Mumbai", "cuisine": "Biryani",
                    "dietary_type": "veg", "jain_friendly": True, "allergens": [],
                    "price": 200 + i, "rating": 4.8 - i / 20, "eta_minutes": 25}
                   for i in range(1, 8)]

        class SearchArgs(BaseModel):
            query: str
            original_query: str | None = None
            limit: int = 10
            offset: int = 0
            sort: str = "rating"

        async def search_dishes(query, original_query=None, limit=10, offset=0, sort="rating"):
            calls.append({"query": query, "original_query": original_query, "offset": offset, "sort": sort})
            return {"query": original_query or query, "city": "Mumbai", "max_price": 500,
                    "offset": offset, "matches": records[offset:offset + limit], "alternatives": [],
                    "total": len(records), "complete": True}

        dish_tool = StructuredTool.from_function(coroutine=search_dishes, name="search_dishes",
            description="Search current dishes", args_schema=SearchArgs)

        class FakeMCP:
            async def langchain_tools(self, _allowed): return [dish_tool]

        class Model:
            def bind_tools(self, _tools): return self
            async def ainvoke(self, _messages): return AIMessage(content="Search finished.")

        saver = InMemorySaver()
        manager = ConversationManager(build_graph(Model(), mcp_client=FakeMCP(), checkpointer=saver), saver)
        first = await manager.turn(authenticated_owner_id="paging-owner", text="List all biryani options")
        assert first.context["dish_search_context"]["next_offset"] == 3
        assert [item["dish_id"] for item in first.context["displayed_dish_refs"]] == ["D0001", "D0002", "D0003"]
        second = await manager.turn(authenticated_owner_id="paging-owner", conversation_id=first.conversation_id,
                                    text="Show more")
        assert calls == [
            {"query": "biryani", "original_query": None, "offset": 0, "sort": "rating"},
            {"query": "biryani", "original_query": "biryani", "offset": 3, "sort": "rating"},
        ]
        assert [item["dish_id"] for item in second.context["displayed_dish_refs"]] == ["D0004", "D0005", "D0006"]
        assert "Showing 4–6 of 7 eligible dish records" in second.messages[-1].content

    asyncio.run(run())


def test_speech_card_correction_requires_a_displayed_valid_option():
    refs = [{"dish_id": "D0001"}, {"dish_id": "D0002"}, {"dish_id": "D0003"}]
    assert _normalize_contextual_cart_transcript("And second to card", refs) == "Add second to my cart"
    assert _normalize_contextual_cart_transcript("And fourth to card", refs) == "And fourth to card"
    assert _normalize_contextual_cart_transcript("And second to card", []) == "And second to card"


def _tracking_graph(checkpointer, *, order_count=1, cancellation_error=None):
    order_id = "0123456789abcdef01234567"
    base_order = {
        "order_id": order_id, "restaurant": {"restaurant_id": "R001", "name": "Dosa House"},
        "items": [{"dish_id": "D0001", "name": "Idli", "quantity": 1, "unit_price": 80, "line_total": 80}],
        "total": 80, "currency": "INR", "status": "PLACED", "eta_minutes": 20,
        "estimated_delivery_at": "2099-01-01T00:20:00+00:00", "status_history": [{"status": "PLACED", "at": "2099-01-01T00:00:00+00:00"}],
        "simulated_delivery": True, "cancellation_eligible": True,
        "delivery_notice": "Delivery status is simulated.",
    }

    class OrderArgs(BaseModel):
        order_id: str

    class EmptyArgs(BaseModel):
        pass

    async def track(order_id: str):
        assert order_id == base_order["order_id"]
        return base_order

    async def list_orders():
        return {"orders": [base_order, {**base_order, "order_id": "fedcba9876543210fedcba98"}][:order_count]}

    track_tool = StructuredTool.from_function(coroutine=track, name="track_order", description="Read actual order status.", args_schema=OrderArgs)
    list_tool = StructuredTool.from_function(coroutine=list_orders, name="list_orders", description="List owner orders.", args_schema=EmptyArgs)

    class FakeMCP:
        def __init__(self):
            self.cancellations = 0

        async def langchain_tools(self, allowed):
            assert {"track_order", "list_orders"}.issubset(allowed)
            assert "cancel_order" not in allowed
            return [track_tool, list_tool]

        async def call(self, name, arguments):
            if name == "list_orders":
                return await list_orders()
            if name == "track_order":
                return base_order
            if name == "cancel_order":
                self.cancellations += 1
                if cancellation_error:
                    return {"error": {"code": cancellation_error, "message": "backend rule"}}
                return {"order_id": arguments["order_id"], "status": "CANCELLED", "cancelled": True}
            raise AssertionError(f"unexpected deterministic call {name}")

    class TrackModel:
        def bind_tools(self, tools):
            names = {tool.name for tool in tools}
            assert {"track_order", "list_orders"}.issubset(names)
            assert "cancel_order" not in names
            return self

        async def ainvoke(self, messages):
            latest_index = max(i for i, message in enumerate(messages) if isinstance(message, HumanMessage))
            if not any(isinstance(message, ToolMessage) for message in messages[latest_index + 1:]):
                return AIMessage(content="", tool_calls=[{
                    "name": "track_order", "args": {"order_id": order_id}, "id": "track-call", "type": "tool_call"
                }])
            return AIMessage(content=f"Order {order_id} is PLACED. Delivery is simulated.")

    mcp = FakeMCP()
    graph = build_graph(TrackModel(), mcp_client=mcp, checkpointer=checkpointer)
    return graph, mcp, order_id


def test_tracking_ambiguity_and_deterministic_cancellation_confirmation():
    assert not _explicit_cancel_request("Can I cancel my order?")
    assert not _explicit_cancel_request("Should I cancel this order now?")
    assert not _explicit_cancel_request("Don't cancel my order")
    assert _explicit_cancel_request("Please cancel my order")

    async def run():
        store = InMemorySaver()
        graph, mcp, order_id = _tracking_graph(store)
        manager = ConversationManager(graph, store)
        status = await manager.turn(authenticated_owner_id="track-owner", text="Where is my order?")
        assert status.status == "ready" and "simulated" in status.response
        assert status.tracking_result["order_id"] == "0123456789abcdef01234567"
        assert mcp.cancellations == 0

        # One explicit cancellation request creates a checkpointed interrupt; reject does not call cancel_order.
        pending = await manager.turn(authenticated_owner_id="track-owner", text="Please cancel my order.")
        assert pending.status == "pending_cancellation"
        assert pending.pending_cancellation["order_id"] == order_id
        assert "Reply approve or reject" in pending.response
        rejected = await manager.resume_cancellation(authenticated_owner_id="track-owner",
            conversation_id=pending.conversation_id, order_id=order_id, decision="reject")
        assert rejected["status"] == "rejected" and mcp.cancellations == 0

        pending_again = await manager.turn(authenticated_owner_id="track-owner", text="Please cancel my order.")
        cancelled = await manager.resume_cancellation(authenticated_owner_id="track-owner",
            conversation_id=pending_again.conversation_id, order_id=order_id, decision="approve")
        assert cancelled["status"] == "cancelled" and mcp.cancellations == 1
        with pytest.raises(ValueError):
            await manager.resume_cancellation(authenticated_owner_id="track-owner",
                conversation_id=pending_again.conversation_id, order_id=order_id, decision="approve")
        with pytest.raises(ConversationNotFoundError):
            await manager.resume_cancellation(authenticated_owner_id="foreign-owner",
                conversation_id=pending_again.conversation_id, order_id=order_id, decision="approve")

        ambiguous_store = InMemorySaver()
        ambiguous_graph, ambiguous_mcp, _ = _tracking_graph(ambiguous_store, order_count=2)
        ambiguous_manager = ConversationManager(ambiguous_graph, ambiguous_store)
        ambiguous = await ambiguous_manager.turn(authenticated_owner_id="multi-owner", text="Where is my order?")
        assert ambiguous.status == "ambiguous_order" and "multiple orders" in ambiguous.response.lower()
        assert len(ambiguous.order_choices) == 2 and ambiguous_mcp.cancellations == 0

        cutoff_store = InMemorySaver()
        cutoff_graph, cutoff_mcp, cutoff_id = _tracking_graph(cutoff_store, cancellation_error="CANCELLATION_NOT_ALLOWED")
        cutoff_manager = ConversationManager(cutoff_graph, cutoff_store)
        cutoff_pending = await cutoff_manager.turn(authenticated_owner_id="cutoff-owner", text="Cancel my order")
        cutoff = await cutoff_manager.resume_cancellation(authenticated_owner_id="cutoff-owner",
            conversation_id=cutoff_pending.conversation_id, order_id=cutoff_id, decision="approve")
        assert cutoff["status"] == "not_allowed" and cutoff_mcp.cancellations == 1

        terminal_store = InMemorySaver()
        terminal_graph, terminal_mcp, terminal_id = _tracking_graph(terminal_store, cancellation_error="ORDER_TERMINAL")
        terminal_manager = ConversationManager(terminal_graph, terminal_store)
        terminal_pending = await terminal_manager.turn(authenticated_owner_id="terminal-owner", text="Cancel my order")
        terminal = await terminal_manager.resume_cancellation(authenticated_owner_id="terminal-owner",
            conversation_id=terminal_pending.conversation_id, order_id=terminal_id, decision="approve")
        assert terminal["status"] == "not_allowed" and terminal_mcp.cancellations == 1

    asyncio.run(run())
