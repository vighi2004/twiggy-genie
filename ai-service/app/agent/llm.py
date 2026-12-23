import asyncio
import email.utils
import re
import time
from datetime import datetime, timezone

from langchain_openai import ChatOpenAI
from openai import APIConnectionError, APITimeoutError, APIStatusError, AuthenticationError, BadRequestError, RateLimitError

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
        max_tokens=settings.llm_max_output_tokens,
        # Retry policy lives in invoke_with_retry so attempts and the deadline
        # are visible and bounded in one place.
        max_retries=0,
    )


def _retry_after_seconds(error: Exception) -> float | None:
    response = getattr(error, "response", None)
    headers = getattr(response, "headers", {}) or {}
    value = headers.get("retry-after")
    if value:
        try:
            return max(0.0, float(value))
        except (TypeError, ValueError):
            try:
                date = email.utils.parsedate_to_datetime(value)
                if date.tzinfo is None:
                    date = date.replace(tzinfo=timezone.utc)
                return max(0.0, (date - datetime.now(timezone.utc)).total_seconds())
            except (TypeError, ValueError, OverflowError):
                pass
    # Providers commonly send reset as a duration (e.g. "1.5s") or seconds.
    for name in ("x-ratelimit-reset-requests", "x-ratelimit-reset-tokens", "ratelimit-reset"):
        raw = headers.get(name)
        if not raw:
            continue
        try:
            value = str(raw).strip().lower()
            match = re.fullmatch(r"(?:(\d+(?:\.\d+)?)h)?(?:(\d+(?:\.\d+)?)m)?(?:(\d+(?:\.\d+)?)s)?", value)
            if match and any(match.groups()):
                hours, minutes, seconds = (float(part or 0) for part in match.groups())
                number = hours * 3600 + minutes * 60 + seconds
            else:
                number = float(value)
            if number > 10_000_000:  # Unix timestamp
                number -= time.time()
            return max(0.0, number)
        except (TypeError, ValueError):
            continue
    return None


def _is_transient(error: Exception) -> bool:
    return isinstance(error, (APIConnectionError, APITimeoutError, RateLimitError, TimeoutError)) or (
        isinstance(error, APIStatusError) and error.status_code in {408, 409, 500, 502, 503, 504}
    )


async def invoke_with_retry(model, messages, *, max_attempts: int, deadline_seconds: float, before_attempt=None):
    """Retry only provider invocation; no application tool is executed here."""
    started = time.monotonic()
    pacing_seconds = 0.0
    attempts = 0
    failures = 0
    while True:
        if before_attempt is not None:
            pacing_started = time.monotonic()
            await before_attempt()
            pacing_seconds += time.monotonic() - pacing_started
        attempts += 1
        try:
            remaining = deadline_seconds - (time.monotonic() - started - pacing_seconds)
            if remaining <= 0:
                raise TimeoutError("Configured LLM request deadline elapsed.")
            result = await asyncio.wait_for(model.ainvoke(messages), timeout=remaining)
            return result, {"model_attempts": attempts, "model_failures": failures,
                            "model_latency_ms": round((time.monotonic() - started - pacing_seconds) * 1000),
                            "pacing_wait_ms": round(pacing_seconds * 1000)}
        except (AuthenticationError, BadRequestError) as error:
            setattr(error, "twiggy_model_metrics", {"model_attempts": attempts, "model_failures": 1,
                                                       "model_latency_ms": round((time.monotonic() - started - pacing_seconds) * 1000),
                                                       "pacing_wait_ms": round(pacing_seconds * 1000)})
            raise
        except Exception as error:
            failures += 1
            if not _is_transient(error) or attempts >= max_attempts:
                setattr(error, "twiggy_model_metrics", {"model_attempts": attempts, "model_failures": failures,
                                                           "model_latency_ms": round((time.monotonic() - started - pacing_seconds) * 1000),
                                                           "pacing_wait_ms": round(pacing_seconds * 1000)})
                raise
            wait = _retry_after_seconds(error)
            if wait is None:
                wait = min(2 ** (attempts - 1), 4)
            remaining = deadline_seconds - (time.monotonic() - started - pacing_seconds)
            if wait >= remaining:
                rate_limited = isinstance(error, RateLimitError)
                code = "LLM_RATE_LIMITED" if rate_limited else "LLM_RETRY_DEADLINE_EXCEEDED"
                failure = RuntimeError("Provider retry wait exceeds the configured request deadline.")
                failure.code = code
                setattr(failure, "twiggy_model_metrics", {"model_attempts": attempts, "model_failures": failures,
                                                            "model_latency_ms": round((time.monotonic() - started - pacing_seconds) * 1000),
                                                            "pacing_wait_ms": round(pacing_seconds * 1000)})
                raise failure from error
            await asyncio.sleep(wait)
