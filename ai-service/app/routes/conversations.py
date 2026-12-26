import re
import asyncio
import hashlib
import json
import time
import uuid
from contextlib import asynccontextmanager
from typing import Literal
from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictStr

from app.agent.conversations import ConversationManager, ConversationNotFoundError, ConversationPendingError
from app.agent.mcp_client import MCPToolClient
from app.agent.personalization import compact_preference_summary, recommendation_is_relevant
from app.backend_client.errors import BackendApiError, BackendAuthenticationError
from app.mcp_server.auth import AuthenticatedPrincipal

router = APIRouter(prefix="/api/conversations")
BEARER = re.compile(r"^Bearer ([^\s]+)$", re.IGNORECASE)


class MessageInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    message: StrictStr = Field(min_length=1, max_length=4000)
    personalization_enabled: StrictBool = True


class StreamMessageInput(MessageInput):
    request_id: StrictStr = Field(min_length=36, max_length=36, pattern=r"^[0-9a-fA-F-]{36}$")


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
    allergens = user.get("allergens", [])
    return AuthenticatedPrincipal(
        user_id=user_id, dietary_preference=user.get("dietaryPreference", ""), access_token=token,
        backend_client=request.app.state.backend_api_client,
        city=user.get("city") if isinstance(user.get("city"), str) else None,
        allergens=tuple(value for value in allergens if isinstance(value, str)) if isinstance(allergens, list) else (),
        default_budget=user.get("defaultBudget") if isinstance(user.get("defaultBudget"), int) else None,
    )


class _HttpAuthError(Exception):
    def __init__(self, status: int, code: str, message: str):
        self.status, self.code, self.message = status, code, message


def _manager(request: Request) -> ConversationManager:
    return request.app.state.conversation_manager


def _error(status: int, code: str, message: str) -> JSONResponse:
    return JSONResponse(status_code=status, content={"error": {"code": code, "message": message}})


def _turn_body(result) -> dict:
    return {"conversation_id": result.conversation_id, "assistant_message": result.response,
            "status": result.status, "cart": result.cart_snapshot,
            "catalog": result.context, "metrics": result.metrics,
            "pending_confirmation": result.pending_confirmation, "order": result.placed_order,
            "tracking": result.tracking_result, "pending_cancellation": result.pending_cancellation,
            "cancellation": result.cancellation_result, "order_choices": result.order_choices,
            "orders": result.order_history,
            "error_code": result.error_code}


def _response_language(request: Request, message: str = "") -> str:
    selected = request.headers.get("x-genie-response-language", "").strip().lower()
    if re.search(r"[\u0900-\u097f]", message):
        return "hi-IN"
    if selected in {"hi-in", "hinglish"}:
        return "hi-IN" if selected == "hi-in" else "hinglish"
    if re.search(r"\b(?:mujhe|chahiye|chahie|hai|karo|batao|khana|mangwao|mein|mera|meri|kya)\b", message, re.IGNORECASE):
        return "hinglish"
    return "en-IN"


async def _turn(principal: AuthenticatedPrincipal, manager: ConversationManager,
                message: str, conversation_id: str | None = None,
                personalization_enabled: bool = True, backend_client=None,
                response_language_hint: str = "en-IN") -> JSONResponse:
    try:
        preference_summary = await _preference_summary(backend_client, principal, message, personalization_enabled)
        async with MCPToolClient.authenticated_as(principal.access_token):
            result = await manager.turn(authenticated_owner_id=principal.user_id,
                                        conversation_id=conversation_id, text=message,
                                        personalization_summary=preference_summary,
                                        response_language_hint=response_language_hint,
                                        profile_context=principal.profile_context)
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
    response = _turn_body(result)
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


async def _preference_summary(backend_client, principal: AuthenticatedPrincipal, message: str,
                              enabled: bool) -> str:
    if not backend_client or not recommendation_is_relevant(message):
        return ""
    try:
        result = await backend_client.request(
            "GET", "/api/recommendations/time-aware", bearer_token=principal.access_token,
            params={"personalization_enabled": "true" if enabled else "false"},
        )
        return compact_preference_summary(result)
    except BackendApiError:
        # Personalization is optional; catalog search and the user's explicit request remain available.
        return ""


def _stream_records(request: Request) -> dict:
    records = getattr(request.app.state, "chat_stream_records", None)
    if records is None:
        records = {}
        request.app.state.chat_stream_records = records
    return records


async def _publish(record: dict, name: str, data: dict):
    async with record["condition"]:
        record["events"].append({"id": str(len(record["events"]) + 1), "event": name, "data": data})
        record["condition"].notify_all()


async def _run_stream_turn(record: dict, principal: AuthenticatedPrincipal, manager: ConversationManager,
                           message: str, conversation_id: str | None, personalization_enabled: bool,
                           backend_client, response_language_hint: str):
    began = time.perf_counter()
    try:
        preference_summary = await _preference_summary(backend_client, principal, message, personalization_enabled)
        async with MCPToolClient.authenticated_as(principal.access_token):
            result = await manager.turn(authenticated_owner_id=principal.user_id, conversation_id=conversation_id,
                                        text=message,
                                        personalization_summary=preference_summary,
                                        response_language_hint=response_language_hint,
                                        profile_context=principal.profile_context,
                                        event_callback=lambda name, data: _publish(record, name, data))
        body = _turn_body(result)
        if result.pending_confirmation or result.pending_cancellation:
            await _publish(record, "pending_approval", {"kind": "order" if result.pending_confirmation else "cancellation"})
        if result.error_code:
            await _publish(record, "error", {"code": result.error_code, "message": "Genie could not complete this request safely."})
        await _publish(record, "final_response", {"assistant_message": result.response, "status": result.status,
                                                    "conversation_id": result.conversation_id,
                                                    "result": body,
                                                    "duration_ms": round((time.perf_counter() - began) * 1000)})
    except ConversationNotFoundError:
        await _publish(record, "error", {"code": "CONVERSATION_NOT_FOUND", "message": "Conversation not found for this user."})
    except ConversationPendingError as error:
        await _publish(record, "error", {"code": "APPROVAL_PENDING" if error.kind == "approval" else "CANCELLATION_PENDING",
                                          "message": "Resolve the pending confirmation before sending another message."})
    except ValueError:
        await _publish(record, "error", {"code": "INVALID_INPUT", "message": "Conversation message or ID is invalid."})
    except Exception:
        await _publish(record, "error", {"code": "AGENT_REQUEST_FAILED", "message": "Genie could not complete this request safely."})
    finally:
        async with record["condition"]:
            record["done"] = True
            record["condition"].notify_all()


@router.post("/stream")
async def stream_new_conversation(body: StreamMessageInput, request: Request,
                                  principal: AuthenticatedPrincipal = Depends(authenticated_principal)):
    return await _stream_chat(body, request, principal, None)


@router.post("/{conversation_id}/messages/stream")
async def stream_conversation_message(conversation_id: str, body: StreamMessageInput, request: Request,
                                      principal: AuthenticatedPrincipal = Depends(authenticated_principal)):
    return await _stream_chat(body, request, principal, conversation_id)


async def _stream_chat(body: StreamMessageInput, request: Request, principal: AuthenticatedPrincipal,
                       conversation_id: str | None):
    try:
        request_id = str(uuid.UUID(body.request_id))
    except ValueError:
        return _error(400, "INVALID_REQUEST_ID", "A UUID request_id is required.")
    key = f"{principal.user_id}:{request_id}"
    response_language_hint = _response_language(request, body.message)
    fingerprint = hashlib.sha256(f"{conversation_id or ''}\0{body.message}\0{response_language_hint}".encode()).hexdigest()
    records = _stream_records(request)
    record = records.get(key)
    if record and record["fingerprint"] != fingerprint:
        return _error(409, "REQUEST_ID_REUSED", "This request ID was already used for different input.")
    if not record:
        if len(records) >= 256:
            return _error(503, "STREAM_CAPACITY", "The stream replay window is full. Retry after the service restarts.")
        record = {"fingerprint": fingerprint, "events": [], "done": False, "condition": asyncio.Condition()}
        records[key] = record
        await _publish(record, "request_started", {})
        record["task"] = asyncio.create_task(_run_stream_turn(record, principal, _manager(request),
                                                              body.message, conversation_id,
                                                              body.personalization_enabled,
                                                              request.app.state.backend_api_client,
                                                              response_language_hint))

    async def events():
        cursor = 0
        while True:
            async with record["condition"]:
                await record["condition"].wait_for(lambda: cursor < len(record["events"]) or record["done"])
                available = list(record["events"][cursor:])
                cursor += len(available)
                done = record["done"]
            for event in available:
                yield f"id: {event['id']}\nevent: {event['event']}\ndata: {json.dumps(event['data'], separators=(',', ':'), ensure_ascii=False)}\n\n"
            if done and cursor >= len(record["events"]):
                yield "event: done\ndata: {}\n\n"
                break

    return StreamingResponse(events(), media_type="text/event-stream", headers={
        "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no",
        "X-Request-ID": request_id,
    })


@router.post("")
async def create_conversation(body: MessageInput, request: Request,
                              principal: AuthenticatedPrincipal = Depends(authenticated_principal)):
    return await _turn(principal, _manager(request), body.message,
                       personalization_enabled=body.personalization_enabled,
                       backend_client=request.app.state.backend_api_client,
                       response_language_hint=_response_language(request))


@router.post("/{conversation_id}/messages")
async def send_message(conversation_id: str, body: MessageInput, request: Request,
                       principal: AuthenticatedPrincipal = Depends(authenticated_principal)):
    return await _turn(principal, _manager(request), body.message, conversation_id,
                       personalization_enabled=body.personalization_enabled,
                       backend_client=request.app.state.backend_api_client,
                       response_language_hint=_response_language(request))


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
    except ConversationPendingError as error:
        return _error(409, "CONVERSATION_APPROVAL_PENDING" if error.kind == "approval"
                      else "CONVERSATION_CANCELLATION_PENDING",
                      "Resolve the pending user approval before starting a new chat.")
    except ConversationNotFoundError:
        return _error(404, "CONVERSATION_NOT_FOUND", "Conversation not found for this user.")
    except ValueError:
        return _error(400, "INVALID_INPUT", "Conversation ID is invalid.")


def register_error_handler(application):
    @application.exception_handler(_HttpAuthError)
    async def auth_error(_request: Request, error: _HttpAuthError):
        return _error(error.status, error.code, error.message)
