from typing import Any

from app.mcp_server.auth import get_current_principal


async def backend_request(
    method: str,
    path: str,
    *,
    params: dict[str, Any] | None = None,
    json: Any = None,
) -> dict[str, Any]:
    """Call a fixed Express API path using this request's validated bearer."""
    principal = get_current_principal()
    response = await principal.backend_client.request(
        method, path, bearer_token=principal.access_token, params=params, json=json
    )
    if not isinstance(response, dict):
        raise ValueError("Expected a JSON object from Express.")
    return response
