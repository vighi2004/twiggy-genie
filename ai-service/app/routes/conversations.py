import re
from contextlib import asynccontextmanager
from typing import Literal
from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, StrictStr

from app.agent.conversations import ConversationManager, ConversationNotFoundError, ConversationPendingError
from app.agent.mcp_client import MCPToolClient
from app.backend_client.errors import BackendApiError, BackendAuthenticationError
from app.mcp_server.auth import AuthenticatedPrincipal

router = APIRouter(prefix="/api/conversations")
BEARER = re.compile(r"^Bearer ([^\s]+)$", re.IGNORECASE)


class MessageInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    message: StrictStr = Field(min_length=1, max_length=4000)


class ApprovalInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    pending_preview_id: StrictStr = Field(min_length=40, max_length=128)
    decision: Literal["approve", "reject"]
    stage: Literal["primary", "high_value"]


class CancellationInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    order_id: StrictStr = Field(min_length=24, max_length=24, pattern=r"^[a-fA-F0-9]{24}$")
    decision: Literal["approve", "reject"]


async def authenticated_principal(request: Request) -> AuthenticatedPrincipal:
    values = request.headers.getlist("authorization")
    match = BEARER.fullmatch(values[0]) if len(values) == 1 else None
    if not match:
        raise _HttpAuthError(401, "UNAUTHENTICATED", "A valid bearer token is required.")
    token = match.group(1)
    try:
        user = await request.app.state.backend_api_client.validate_bearer(token)
    except BackendAuthenticationError as error:
        raise _HttpAuthError(401, "INVALID_TOKEN", "The bearer token is invalid or expired.") from error
    except BackendApiError as error:
        status = 504 if error.code == "BACKEND_TIMEOUT" else 503 if error.status_code is None or error.status_code >= 500 else 502
        code = error.code if error.code in {"BACKEND_TIMEOUT", "BACKEND_UNAVAILABLE"} else "BACKEND_FAILURE"
        raise _HttpAuthError(status, code, "Authentication service is unavailable.") from error
    user_id = user.get("_id", user.get("id"))
    if not isinstance(user_id, str) or not user_id:
        raise _HttpAuthError(502, "INVALID_BACKEND_RESPONSE", "Authentication service returned an invalid profile.")
    return AuthenticatedPrincipal(user_id=user_id, dietary_preference="", access_token=token,
                                  backend_client=request.app.state.backend_api_client)


class _HttpAuthError(Exception):
    def __init__(self, status: int, code: str, message: str):
        self.status, self.code, self.message = status, code, message


def _manager(request: Request) -> ConversationManager:
    return request.app.state.conversation_manager


def _error(status: int, code: str, message: str) -> JSONResponse:
    return JSONResponse(status_code=status, content={"error": {"code": code, "message": message}})


async def _turn(principal: AuthenticatedPrincipal, manager: ConversationManager,
                message: str, conversation_id: str | None = None) -> JSONResponse:
    try:
        async with MCPToolClient.authenticated_as(principal.access_token):
            result = await manager.turn(authenticated_owner_id=principal.user_id,
                                        conversation_id=conversation_id, text=message)
    except ConversationNotFoundError:
        return _error(404, "CONVERSATION_NOT_FOUND", "Conversation not found for this user.")
    except ConversationPendingError as error:
        if error.kind == "cancellation":
            return JSONResponse(status_code=409, content={"error": {"code": "CANCELLATION_PENDING",
                                                                      "message": "Resolve the pending order cancellation first."},
                                                           "status": "pending_cancellation",
                                                           "pending_cancellation": error.pending})
        return JSONResponse(status_code=409, content={"error": {"code": "APPROVAL_PENDING",
                                                                  "message": "Resolve the pending order preview first."},
                                                       "status": "pending_approval", "preview": error.pending.get("preview", {})})
    except ValueError:
        return _error(400, "INVALID_INPUT", "Conversation message or ID is invalid.")
    response = {"conversation_id": result.conversation_id, "assistant_message": result.response,
                "status": result.status, "cart": result.cart_snapshot,
                "catalog": result.context, "metrics": result.metrics,
                "pending_confirmation": result.pending_confirmation, "order": result.placed_order,
                "tracking": result.tracking_result,
                "pending_cancellation": result.pending_cancellation,
                "cancellation": result.cancellation_result, "order_choices": result.order_choices}
    if result.error_code:
        error_status = {
            "LLM_RATE_LIMITED": 429,
            "LLM_INPUT_BUDGET_EXCEEDED": 413,
            "LLM_TIMEOUT": 504,
            "LLM_RETRY_DEADLINE_EXCEEDED": 503,
            "LLM_UNAVAILABLE": 503,
        }.get(result.error_code, 502)
        return JSONResponse(status_code=error_status,
                            content={**response, "error": {"code": result.error_code,
                                                              "message": result.response}})
    return JSONResponse(status_code=200, content=response)


@router.post("")
async def create_conversation(body: MessageInput, request: Request,
                              principal: AuthenticatedPrincipal = Depends(authenticated_principal)):
    return await _turn(principal, _manager(request), body.message)


@router.post("/{conversation_id}/messages")
async def send_message(conversation_id: str, body: MessageInput, request: Request,
                       principal: AuthenticatedPrincipal = Depends(authenticated_principal)):
    return await _turn(principal, _manager(request), body.message, conversation_id)


@router.get("/{conversation_id}")
async def get_conversation(conversation_id: str, request: Request,
                           principal: AuthenticatedPrincipal = Depends(authenticated_principal)):
    try:
        history = await _manager(request).history(authenticated_owner_id=principal.user_id,
                                                  conversation_id=conversation_id)
        return JSONResponse(status_code=200, content=history)
    except ConversationNotFoundError:
        return _error(404, "CONVERSATION_NOT_FOUND", "Conversation not found for this user.")
    except ValueError:
        return _error(400, "INVALID_INPUT", "Conversation ID is invalid.")


@router.post("/{conversation_id}/approval")
async def approve_conversation(conversation_id: str, body: ApprovalInput, request: Request,
                               principal: AuthenticatedPrincipal = Depends(authenticated_principal)):
    try:
        async with MCPToolClient.authenticated_as(principal.access_token):
            result = await _manager(request).resume_approval(
                authenticated_owner_id=principal.user_id, conversation_id=conversation_id,
                pending_preview_id=body.pending_preview_id, decision=body.decision, stage=body.stage,
            )
    except ConversationNotFoundError:
        return _error(404, "CONVERSATION_NOT_FOUND", "Conversation not found for this user.")
    except ValueError as error:
        code = "CONFIRMATION_REPLAYED" if "consumed" in str(error).lower() or "stale" in str(error).lower() else "INVALID_APPROVAL"
        return _error(409, code, "Approval is invalid, stale, or already consumed.")
    status_code = 200
    if result["status"] in {"expired", "stale"}:
        status_code = 409
    elif result["status"] == "failed":
        status_code = 409 if result.get("error_code") in {"CONFIRMATION_STALE", "CONFIRMATION_EXPIRED", "CONFIRMATION_CONSUMED"} else 502
    return JSONResponse(status_code=status_code, content=result)


@router.post("/{conversation_id}/cancellation")
async def confirm_cancellation(conversation_id: str, body: CancellationInput, request: Request,
                               principal: AuthenticatedPrincipal = Depends(authenticated_principal)):
    try:
        async with MCPToolClient.authenticated_as(principal.access_token):
            result = await _manager(request).resume_cancellation(
                authenticated_owner_id=principal.user_id, conversation_id=conversation_id,
                order_id=body.order_id, decision=body.decision,
            )
    except ConversationNotFoundError:
        return _error(404, "CONVERSATION_NOT_FOUND", "Conversation not found for this user.")
    except ValueError:
        return _error(409, "CANCELLATION_REPLAYED", "No matching pending cancellation exists.")
    status_code = 200 if result["status"] not in {"not_allowed", "failed"} else 409 if result["status"] == "not_allowed" else 502
    return JSONResponse(status_code=status_code, content=result)


@router.delete("/{conversation_id}")
async def reset_conversation(conversation_id: str, request: Request,
                             principal: AuthenticatedPrincipal = Depends(authenticated_principal)):
    try:
        await _manager(request).reset(authenticated_owner_id=principal.user_id,
                                      conversation_id=conversation_id)
        return JSONResponse(status_code=200, content={"conversation_id": conversation_id,
                                                      "assistant_message": "Conversation reset.",
                                                      "status": "reset", "cart": {}, "catalog": {}})
    except ConversationNotFoundError:
        return _error(404, "CONVERSATION_NOT_FOUND", "Conversation not found for this user.")
    except ValueError:
        return _error(400, "INVALID_INPUT", "Conversation ID is invalid.")


def register_error_handler(application):
    @application.exception_handler(_HttpAuthError)
    async def auth_error(_request: Request, error: _HttpAuthError):
        return _error(error.status, error.code, error.message)
