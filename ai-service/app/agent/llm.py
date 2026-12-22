from langchain_openai import ChatOpenAI

from app.config.settings import Settings


def create_llm(settings: Settings) -> ChatOpenAI:
    """Build an OpenAI-compatible chat model without putting credentials in state."""
    if not settings.llm_api_key or not settings.llm_api_key.strip():
        raise ValueError("LLM_API_KEY must be configured before invoking the agent.")
    if not settings.llm_model.strip():
        raise ValueError("LLM_MODEL must be configured before invoking the agent.")

    return ChatOpenAI(
        model=settings.llm_model,
        api_key=settings.llm_api_key,
        base_url=str(settings.llm_base_url),
        temperature=settings.llm_temperature,
        timeout=settings.llm_timeout_seconds,
        # The OpenAI client applies capped exponential backoff with jitter for
        # retryable connection, timeout, 408/409/429 and 5xx failures.
        max_retries=2,
    )
