import asyncio

import httpx
import pytest

from app.backend_client.client import BackendApiClient
from app.backend_client.errors import BackendTimeoutError, BackendUnavailableError


def test_read_retries_but_mutation_does_not_retry() -> None:
    async def exercise() -> None:
        calls = {"GET": 0, "POST": 0}

        async def handler(request: httpx.Request) -> httpx.Response:
            calls[request.method] += 1
            if calls[request.method] == 1:
                return httpx.Response(503, json={"error": {"code": "BUSY"}})
            return httpx.Response(200, json={"ok": True})

        async with httpx.AsyncClient(
            base_url="http://commerce.test", transport=httpx.MockTransport(handler)
        ) as http:
            client = BackendApiClient(http)
            assert await client.request("GET", "/api/restaurants") == {"ok": True}
            with pytest.raises(BackendUnavailableError):
                await client.request("POST", "/api/cart/items", json={"quantity": 1})

        assert calls == {"GET": 2, "POST": 1}

    asyncio.run(exercise())


def test_read_timeout_retries_with_a_bounded_attempt_count() -> None:
    async def exercise() -> None:
        calls = 0

        async def handler(request: httpx.Request) -> httpx.Response:
            nonlocal calls
            calls += 1
            raise httpx.ReadTimeout("simulated timeout", request=request)

        async with httpx.AsyncClient(
            base_url="http://commerce.test", transport=httpx.MockTransport(handler)
        ) as http:
            with pytest.raises(BackendTimeoutError):
                await BackendApiClient(http).request("GET", "/api/restaurants")

        assert calls == 2

    asyncio.run(exercise())
