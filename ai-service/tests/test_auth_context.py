import asyncio
from types import SimpleNamespace

from app.mcp_server.auth import MCPBearerAuthMiddleware, get_current_principal


def test_concurrent_requests_keep_bearer_context_isolated() -> None:
    async def exercise() -> None:
        observed: list[tuple[str, str]] = []

        class FakeBackend:
            async def validate_bearer(self, token: str) -> dict[str, str]:
                await asyncio.sleep(0.02 if token == "alpha" else 0.01)
                return {"_id": f"user-{token}", "dietaryPreference": "veg"}

        async def downstream(scope, receive, send) -> None:
            await asyncio.sleep(0.01)
            principal = get_current_principal()
            observed.append((principal.user_id, principal.access_token))

        middleware = MCPBearerAuthMiddleware(downstream)
        app_reference = SimpleNamespace(
            state=SimpleNamespace(backend_api_client=FakeBackend())
        )

        async def make_request(token: str) -> None:
            scope = {
                "type": "http",
                "path": "/mcp",
                "headers": [(b"authorization", f"Bearer {token}".encode())],
                "app": app_reference,
            }

            async def receive():
                return {"type": "http.request", "body": b"", "more_body": False}

            async def send(message):
                return None

            await middleware(scope, receive, send)

        await asyncio.gather(make_request("alpha"), make_request("beta"))
        assert sorted(observed) == [("user-alpha", "alpha"), ("user-beta", "beta")]

    asyncio.run(exercise())
