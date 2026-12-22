import asyncio
from typing import Any

import httpx

from app.backend_client.errors import (
    BackendApiError,
    BackendAuthenticationError,
    BackendResponseError,
    BackendTimeoutError,
    BackendUnavailableError,
)

READ_RETRY_LIMIT = 2
RETRYABLE_STATUS_CODES = {502, 503, 504}


class BackendApiClient:
    """Reusable HTTP client for fixed Express API paths."""

    def __init__(self, client: httpx.AsyncClient) -> None:
        self._client = client

    async def validate_bearer(self, token: str) -> dict[str, Any]:
        result = await self.request("GET", "/api/auth/me", bearer_token=token)
        user = result.get("user") if isinstance(result, dict) else None
        if not isinstance(user, dict):
            raise BackendResponseError("INVALID_BACKEND_RESPONSE", "Authentication service returned an invalid profile.")
        return user

    async def create_eval_token(self, profile: dict[str, Any]) -> httpx.Response:
        """Make exactly one unauthenticated request to the fixed Express eval endpoint."""
        try:
            return await self._client.post("/api/eval/token", json=profile)
        except httpx.TimeoutException as error:
            raise BackendTimeoutError("BACKEND_TIMEOUT", "The evaluation service timed out.") from error
        except httpx.RequestError as error:
            raise BackendUnavailableError("BACKEND_UNAVAILABLE", "The evaluation service is unavailable.") from error

    async def request(
        self,
        method: str,
        path: str,
        *,
        bearer_token: str | None = None,
        json: Any = None,
        params: dict[str, Any] | None = None,
    ) -> Any:
        method = method.upper()
        if not path.startswith("/api/") or path.startswith("//"):
            raise ValueError("Backend requests must use a fixed /api/ path.")

        headers = {"Authorization": f"Bearer {bearer_token}"} if bearer_token else None
        attempts = READ_RETRY_LIMIT if method == "GET" else 1
        for attempt in range(attempts):
            try:
                response = await self._client.request(
                    method, path, headers=headers, json=json, params=params
                )
            except httpx.TimeoutException as error:
                if attempt + 1 < attempts:
                    await asyncio.sleep(0.05)
                    continue
                raise BackendTimeoutError("BACKEND_TIMEOUT", "The commerce API request timed out.") from error
            except httpx.RequestError as error:
                if attempt + 1 < attempts:
                    await asyncio.sleep(0.05)
                    continue
                raise BackendUnavailableError(
                    "BACKEND_UNAVAILABLE", "The commerce API is unavailable."
                ) from error

            if response.status_code in RETRYABLE_STATUS_CODES and attempt + 1 < attempts:
                await asyncio.sleep(0.05)
                continue
            if response.status_code == 401:
                raise BackendAuthenticationError(
                    "INVALID_TOKEN", "The bearer token is invalid or expired.", status_code=401
                )
            if response.status_code >= 500:
                raise BackendUnavailableError(
                    "BACKEND_UNAVAILABLE", "The commerce API is unavailable.", status_code=response.status_code
                )
            if not response.is_success:
                payload = _response_payload(response)
                raise BackendResponseError(
                    _safe_backend_code(payload),
                    _safe_backend_message(payload),
                    status_code=response.status_code,
                )
            try:
                return response.json()
            except ValueError as error:
                raise BackendResponseError(
                    "INVALID_BACKEND_RESPONSE", "The commerce API returned invalid JSON.", status_code=response.status_code
                ) from error

        raise BackendApiError("BACKEND_REQUEST_FAILED", "The commerce API request failed.")


def _response_payload(response: httpx.Response) -> dict[str, Any]:
    try:
        payload = response.json()
    except ValueError:
        return {}
    return payload if isinstance(payload, dict) else {}


def _safe_backend_message(payload: dict[str, Any]) -> str:
    error = payload.get("error")
    if isinstance(error, dict) and isinstance(error.get("message"), str):
        return error["message"]
    return "The commerce API rejected the request."


def _safe_backend_code(payload: dict[str, Any]) -> str:
    error = payload.get("error")
    code = error.get("code") if isinstance(error, dict) else None
    if isinstance(code, str) and code.replace("_", "").isalnum() and code.isascii():
        return code
    return "BACKEND_REQUEST_FAILED"
