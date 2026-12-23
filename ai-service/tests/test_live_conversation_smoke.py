from types import SimpleNamespace

from langchain_core.messages import ToolMessage

from tests.live_conversation_smoke import _execution_telemetry


def test_smoke_telemetry_counts_per_turn_execution_metrics_not_repeated_history() -> None:
    first = ToolMessage(content="{}", tool_call_id="call-a", name="search_restaurants")
    second = ToolMessage(content="{}", tool_call_id="call-b", name="get_menu")
    turns = [
        SimpleNamespace(messages=[first], metrics={"tool_calls": 1}),
        # ConversationTurn messages are checkpointed history, so old tool messages recur.
        SimpleNamespace(messages=[first, second], metrics={"tool_calls": 1}),
    ]

    count, trace = _execution_telemetry(turns)

    assert count == 2
    assert trace == ["search_restaurants", "get_menu"]
