from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

import httpx
from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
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


def create_app(backend_api_client: BackendApiClient | None = None, conversation_manager=None) -> FastAPI:
    @asynccontextmanager
    async def lifespan(application: FastAPI) -> AsyncIterator[None]:
        if backend_api_client is not None:
            application.state.backend_api_client = backend_api_client
            if conversation_manager is not None:
                application.state.conversation_manager = conversation_manager
                async with mcp_server.session_manager.run():
                    yield
            else:
                with open_conversation_manager(settings) as manager:
                    application.state.conversation_manager = manager
                    async with mcp_server.session_manager.run():
                        yield
            return

        timeout = httpx.Timeout(settings.http_timeout_seconds)
        async with httpx.AsyncClient(
            base_url=str(settings.backend_base_url), timeout=timeout
        ) as backend_http:
            application.state.backend_api_client = BackendApiClient(backend_http)
            if conversation_manager is not None:
                application.state.conversation_manager = conversation_manager
                async with mcp_server.session_manager.run():
                    yield
            else:
                with open_conversation_manager(settings) as manager:
                    application.state.conversation_manager = manager
                    async with mcp_server.session_manager.run():
                        yield

    application = FastAPI(title="Twiggy Genie AI Service", version="0.1.0", lifespan=lifespan)
    application.add_middleware(MCPBearerAuthMiddleware)

    @application.get("/health")
    def health() -> dict[str, str]:
        return {"status": "ok"}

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
