import re
from contextvars import ContextVar
from dataclasses import dataclass, field

from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Receive, Scope, Send

from app.backend_client.client import BackendApiClient
from app.backend_client.errors import (
    BackendAuthenticationError,
    BackendResponseError,
    BackendTimeoutError,
    BackendUnavailableError,
)

BEARER_PATTERN = re.compile(r"^Bearer ([^\s]+)$", re.IGNORECASE)


@dataclass(frozen=True)
class AuthenticatedPrincipal:
    user_id: str
    dietary_preference: str = field(repr=False)
    access_token: str = field(repr=False)
    backend_client: BackendApiClient = field(repr=False, compare=False)
    city: str | None = None
    allergens: tuple[str, ...] = field(default_factory=tuple, repr=False)
    default_budget: int | None = field(default=None, repr=False)

    @property
    def profile_context(self) -> dict:
        profile = {"diet": self.dietary_preference}
        if self.city:
            profile["city"] = self.city
        if self.allergens:
            profile["allergens"] = list(self.allergens)
        if self.default_budget is not None:
            profile["budget"] = self.default_budget
        return profile


_current_principal: ContextVar[AuthenticatedPrincipal | None] = ContextVar(
    "twiggy_mcp_principal", default=None
)


def get_current_principal() -> AuthenticatedPrincipal:
    principal = _current_principal.get()
    if principal is None:
        raise RuntimeError("No authenticated MCP request is active.")
    return principal


class MCPBearerAuthMiddleware:
    """Validate each MCP request through Express and scope its token to that request."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or not _is_mcp_path(scope.get("path", "")):
            await self.app(scope, receive, send)
            return

        authorization_values = [
            value.decode("latin-1")
            for name, value in scope.get("headers", [])
            if name.lower() == b"authorization"
        ]
        token = _parse_bearer(authorization_values)
        if token is None:
            await _error(scope, receive, send, 401, "UNAUTHENTICATED", "A valid bearer token is required.")
            return

        backend_client: BackendApiClient = scope["app"].state.backend_api_client
        try:
            user = await backend_client.validate_bearer(token)
        except BackendAuthenticationError:
            await _error(scope, receive, send, 401, "INVALID_TOKEN", "The bearer token is invalid or expired.")
            return
        except BackendTimeoutError:
            await _error(scope, receive, send, 504, "BACKEND_TIMEOUT", "The authentication service timed out.")
            return
        except BackendUnavailableError:
            await _error(scope, receive, send, 503, "BACKEND_UNAVAILABLE", "The authentication service is unavailable.")
            return
        except BackendResponseError:
            await _error(scope, receive, send, 502, "BACKEND_FAILURE", "The authentication service returned an invalid response.")
            return
        except Exception:
            await _error(scope, receive, send, 503, "BACKEND_UNAVAILABLE", "The authentication service is unavailable.")
            return

        user_id = user.get("_id", user.get("id"))
        if not isinstance(user_id, str) or not user_id:
            await _error(scope, receive, send, 502, "BACKEND_FAILURE", "The authentication service returned an invalid profile.")
            return
        dietary_preference = user.get("dietaryPreference")
        if dietary_preference not in {"veg", "jain", "eggetarian", "nonveg"}:
            await _error(scope, receive, send, 502, "BACKEND_FAILURE", "The authentication service returned an invalid profile.")
            return

        principal_token = _current_principal.set(
            AuthenticatedPrincipal(
                user_id, dietary_preference, token, backend_client,
                city=user.get("city") if isinstance(user.get("city"), str) else None,
                allergens=tuple(item for item in user.get("allergens", []) if isinstance(item, str))
                if isinstance(user.get("allergens", []), list) else (),
                default_budget=user.get("defaultBudget") if isinstance(user.get("defaultBudget"), int) else None,
            )
        )
        try:
            await self.app(scope, receive, send)
        finally:
            _current_principal.reset(principal_token)


def _parse_bearer(values: list[str]) -> str | None:
    if len(values) != 1:
        return None
    match = BEARER_PATTERN.fullmatch(values[0])
    return match.group(1) if match else None


def _is_mcp_path(path: str) -> bool:
    return path == "/mcp" or path.startswith("/mcp/")


async def _error(scope: Scope, receive: Receive, send: Send, status: int, code: str, message: str) -> None:
    response = JSONResponse(status_code=status, content={"error": {"code": code, "message": message}})
    await response(scope, receive, send)
