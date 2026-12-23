"""Run the complete live_agent_e2e HTTP/service flow with scripted LLM responses.

Uses temporary Express, FastAPI, MCP and the configured Atlas database; never calls Groq.
"""
import asyncio
import json
import re

from langchain_core.messages import AIMessage, ToolMessage

from tests.live_agent_e2e import _run


class ScriptedMenuOrderModel:
    """Deterministic tool-calling responses grounded in actual preceding MCP results."""

    def __init__(self):
        self.sequence = 0

    def bind_tools(self, tools):
        self.tool_names = {tool.name for tool in tools}
        return self

    def _call(self, name, args):
        if name not in self.tool_names:
            raise AssertionError(f"Graph did not bind required tool {name}.")
        self.sequence += 1
        return AIMessage(content="", tool_calls=[{
            "name": name, "args": args, "id": f"scripted-{self.sequence}", "type": "tool_call",
        }])

    async def ainvoke(self, messages):
        latest_human_index = max(
            index for index, message in enumerate(messages)
            if getattr(message, "type", None) == "human"
        )
        current_text = messages[latest_human_index].content
        current_tools = [item for item in messages[latest_human_index + 1:]
                         if isinstance(item, ToolMessage)]
        normalized = current_text.casefold()

        if "find an open restaurant" in normalized:
            if not current_tools:
                return self._call("search_restaurants", {"city": "Pune", "page": 1, "limit": 20})
            if current_tools[-1].name == "search_restaurants":
                result = json.loads(current_tools[-1].content)
                restaurants = result.get("restaurants", [])
                if not restaurants:
                    raise AssertionError("Scripted search returned no restaurants.")
                return self._call("get_menu", {"restaurant_id": restaurants[0]["restaurant_id"], "page": 1, "limit": 20})
            return AIMessage(content="I found a current restaurant menu.")

        if normalized.startswith("add two servings of "):
            if current_tools:
                return AIMessage(content="I added the requested menu items.")
            # Exercise the real runner's clarification branch deterministically. The
            # follow-up is checked against the menu returned by the real MCP server.
            return AIMessage(content=(
                "I found multiple matching dishes. Which exact canonical dish IDs should I add?"
            ))

        if normalized.startswith("use exactly these canonical dish ids and quantities:"):
            if current_tools:
                return AIMessage(content="I added only those canonical dishes at the requested quantities.")
            requested = re.findall(r"\b(D\d{4})\s+quantity\s+(\d+)\b", current_text, re.IGNORECASE)
            if len(requested) != 2:
                raise AssertionError("Clarification reply must provide two canonical IDs and quantities.")
            menu_tool = next((item for item in reversed(messages) if isinstance(item, ToolMessage)
                              and item.name == "get_menu"), None)
            menu_ids = {dish.get("dish_id") for dish in json.loads(menu_tool.content).get("dishes", [])} if menu_tool else set()
            if any(dish_id not in menu_ids for dish_id, _ in requested):
                raise AssertionError("Clarification reply contained an ID outside the actual MCP menu.")
            return self._call("add_items_to_cart", {"items": [
                {"dish_id": dish_id.upper(), "quantity": int(quantity)} for dish_id, quantity in requested
            ]})

        if "authoritative order preview" in normalized:
            return self._call("preview_order", {})

        if "track my last order" in normalized:
            if current_tools:
                return AIMessage(content="I checked your latest order status.")
            return self._call("track_order", {"order_id": "000000000000000000000000"})

        raise AssertionError(f"Unexpected scripted conversation request: {current_text}")


def main():
    asyncio.run(_run(ScriptedMenuOrderModel()))


if __name__ == "__main__":
    main()
