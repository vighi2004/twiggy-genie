"""Minimal live Groq check. Run explicitly; never prints credentials or full prompts."""
import asyncio
import json
import time

from langchain_core.messages import HumanMessage
from langchain_core.tools import tool

from app.agent.graph import build_graph
from app.agent.llm import create_llm
from app.config.settings import get_settings


def _usage(message) -> dict[str, int]:
    usage = message.usage_metadata or {}
    return {
        "input_tokens": int(usage.get("input_tokens", 0)),
        "output_tokens": int(usage.get("output_tokens", 0)),
        "total_tokens": int(usage.get("total_tokens", 0)),
    }


async def main() -> None:
    settings = get_settings()
    model = create_llm(settings)
    graph = build_graph(model, provider_url=str(settings.llm_base_url), model_name=settings.llm_model)
    report = {"provider": "Groq", "model": settings.llm_model, "temperature": settings.llm_temperature, "checks": []}

    for label, prompt in [
        ("english", "Reply in English with exactly: English understanding OK."),
        ("hinglish", "Hinglish samjho: chai chahiye, coffee nahi. Reply exactly: Hinglish understanding OK."),
    ]:
        started = time.perf_counter()
        result = await graph.ainvoke({
            "messages": [HumanMessage(content=prompt)], "conversation_context": {},
            "tool_iterations": 0, "pending_confirmation": None,
        })
        response = result["messages"][-1]
        report["checks"].append({"name": label, "response": response.content,
                                 "latency_ms": round((time.perf_counter() - started) * 1000),
                                 **_usage(response)})

    @tool
    def twiggy_test_greeting(name: str) -> str:
        """Return a harmless greeting for a supplied name."""
        return f"Hello, {name}."

    tool_model = model.bind_tools([twiggy_test_greeting], tool_choice="required")
    started = time.perf_counter()
    tool_response = await tool_model.ainvoke([HumanMessage(content="Call twiggy_test_greeting with name set to Genie.")])
    report["checks"].append({"name": "native_tool_call", "tool_calls": tool_response.tool_calls,
                             "latency_ms": round((time.perf_counter() - started) * 1000),
                             **_usage(tool_response)})
    report["total_tokens"] = sum(item["total_tokens"] for item in report["checks"])
    report["total_latency_ms"] = sum(item["latency_ms"] for item in report["checks"])
    print(json.dumps(report, ensure_ascii=False))


if __name__ == "__main__":
    asyncio.run(main())
