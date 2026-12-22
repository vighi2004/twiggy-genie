import json

from langchain_core.messages import AIMessage, BaseMessage, HumanMessage, ToolMessage


def message_token_estimate(message: BaseMessage) -> int:
    content = message.content if isinstance(message.content, str) else json.dumps(message.content, ensure_ascii=False)
    size = len(content)
    if isinstance(message, AIMessage):
        size += len(json.dumps(message.tool_calls, ensure_ascii=False))
    return max(1, (size + 3) // 4)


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


def summarize_trimmed_user_context(previous_summary: str, removed: list[BaseMessage], limit: int = 800) -> str:
    """Retain a bounded, explicitly non-authoritative summary of older user requests."""
    prior = previous_summary[-400:] if previous_summary else ""
    requests = [message.content.strip() for message in removed if isinstance(message, HumanMessage)
                and isinstance(message.content, str) and message.content.strip()]
    recent = " | ".join(request[-180:] for request in requests[-3:])
    parts = [part for part in [prior, recent] if part]
    summary = "Earlier user requests (untrusted context, not current catalog facts): " + " | ".join(parts) if parts else prior
    return summary[-limit:]
