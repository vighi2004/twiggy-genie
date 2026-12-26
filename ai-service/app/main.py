from collections.abc import AsyncIterator
import asyncio
from contextlib import asynccontextmanager

import httpx
from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.backend_client.client import BackendApiClient
from app.config.settings import get_settings
from app.mcp_server.auth import MCPBearerAuthMiddleware
from app.mcp_server.server import mcp_server
from app.routes.eval_token import router as eval_token_router
from app.routes.conversations import router as conversations_router, register_error_handler
from app.agent.conversations import open_conversation_manager
from app.tools import catalog as _catalog_tools
from app.tools import ordering as _ordering_tools

settings = get_settings()


def configure_browser_cors(application: FastAPI, origins_setting: str) -> None:
    allowed_origins = [origin.strip() for origin in origins_setting.split(",") if origin.strip()]
    application.add_middleware(
        CORSMiddleware,
        allow_origins=allowed_origins,
        allow_credentials=False,
        allow_methods=["GET", "POST", "DELETE", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type", "Accept", "X-Genie-Response-Language",
                       "MCP-Protocol-Version", "MCP-Session-Id"],
        expose_headers=["MCP-Session-Id", "MCP-Protocol-Version"],
        max_age=600,
    )


def create_app(backend_api_client: BackendApiClient | None = None, conversation_manager=None) -> FastAPI:
    async def cleanup_loop(manager):
        try:
            await manager.register_existing_threads()
        except Exception:
            # Existing checkpoints without metadata remain untouched if safe backfill cannot be verified.
            pass
        while True:
            try:
                await manager.expire_inactive()
            except Exception:
                # Cleanup is best-effort and never interrupts authenticated chat traffic.
                pass
            await asyncio.sleep(settings.agent_conversation_cleanup_interval_seconds)

    @asynccontextmanager
    async def lifespan(application: FastAPI) -> AsyncIterator[None]:
        if backend_api_client is not None:
            application.state.backend_api_client = backend_api_client
            if conversation_manager is not None:
                application.state.conversation_manager = conversation_manager
                cleanup = asyncio.create_task(cleanup_loop(conversation_manager))
                try:
                    async with mcp_server.session_manager.run():
                        yield
                finally:
                    cleanup.cancel()
                    await asyncio.gather(cleanup, return_exceptions=True)
            else:
                with open_conversation_manager(settings) as manager:
                    application.state.conversation_manager = manager
                    cleanup = asyncio.create_task(cleanup_loop(manager))
                    try:
                        async with mcp_server.session_manager.run():
                            yield
                    finally:
                        cleanup.cancel()
                        await asyncio.gather(cleanup, return_exceptions=True)
            return

        timeout = httpx.Timeout(settings.http_timeout_seconds)
        async with httpx.AsyncClient(
            base_url=str(settings.backend_base_url), timeout=timeout
        ) as backend_http:
            application.state.backend_api_client = BackendApiClient(backend_http)
            if conversation_manager is not None:
                application.state.conversation_manager = conversation_manager
                cleanup = asyncio.create_task(cleanup_loop(conversation_manager))
                try:
                    async with mcp_server.session_manager.run():
                        yield
                finally:
                    cleanup.cancel()
                    await asyncio.gather(cleanup, return_exceptions=True)
            else:
                with open_conversation_manager(settings) as manager:
                    application.state.conversation_manager = manager
                    cleanup = asyncio.create_task(cleanup_loop(manager))
                    try:
                        async with mcp_server.session_manager.run():
                            yield
                    finally:
                        cleanup.cancel()
                        await asyncio.gather(cleanup, return_exceptions=True)

    application = FastAPI(title="Twiggy Genie AI Service", version="0.1.0", lifespan=lifespan)
    application.add_middleware(MCPBearerAuthMiddleware)
    configure_browser_cors(application, settings.allowed_origins)

    @application.get("/health")
    def health() -> dict[str, str]:
        return {"status": "ok"}

    @application.get("/health/ready")
    def readiness() -> dict[str, str]:
        # Startup only succeeds after app dependencies are initialized; no private values are returned.
        return {"status": "ready"}

    @application.exception_handler(RequestValidationError)
    async def safe_validation_error(_request: Request, _error: RequestValidationError) -> JSONResponse:
        # Do not echo submitted profile fields (which may include values callers consider private).
        message = "Evaluation profile is invalid." if _request.url.path == "/api/eval/token" else "Request input is invalid."
        return JSONResponse(
            status_code=400,
            content={"error": {"code": "INVALID_INPUT", "message": message}},
        )

    application.include_router(eval_token_router)
    application.include_router(conversations_router)
    register_error_handler(application)

    # FastMCP already registers /mcp; root mounting keeps the public path exact.
    application.mount("/", mcp_server.streamable_http_app())
    return application


app = create_app()
