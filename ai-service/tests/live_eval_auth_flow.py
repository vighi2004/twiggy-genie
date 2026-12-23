r"""Verify FastAPI eval-token proxy -> Express authenticated profile against Atlas; no LLM use.

Run from ai-service:
    .venv\Scripts\python.exe -m tests.live_eval_auth_flow
"""
import asyncio
import json
import logging
import os
import socket
import subprocess

import httpx
import uvicorn

from tests.live_mcp_e2e import ROOT, _token_subject

logging.getLogger("httpx").setLevel(logging.WARNING)


def _port():
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        return listener.getsockname()[1]


def _failure(label, response):
    safe = {}
    try:
        payload = response.json()
        error = payload.get("error") if isinstance(payload, dict) else None
        if isinstance(error, dict):
            code, message = error.get("code"), error.get("message")
            if isinstance(code, str) and code.isascii() and code.replace("_", "").isalnum():
                safe["code"] = code[:80]
            if isinstance(message, str):
                safe["message"] = message[:200]
        elif isinstance(payload, dict) and isinstance(payload.get("detail"), str):
            safe["detail"] = payload["detail"][:200]
    except ValueError:
        pass
    if response.status_code == 404 and not safe and response.text:
        safe["body"] = " ".join(response.text.split())[:80]
    suffix = f"; {json.dumps(safe, ensure_ascii=False)}" if safe else ""
    return f"{label}: HTTP {response.status_code}{suffix}"


async def _run():
    backend_port, ai_port = _port(), _port()
    backend_url, ai_url = f"http://127.0.0.1:{backend_port}", f"http://127.0.0.1:{ai_port}"
    os.environ["PORT"] = str(backend_port)
    os.environ["BACKEND_BASE_URL"] = backend_url
    process = subprocess.Popen(
        ["node", "src/server.js"], cwd=ROOT / "backend", env=os.environ.copy(),
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    created = []
    backend_http = None
    server_task = None
    server = None
    try:
        async with httpx.AsyncClient(timeout=2) as health:
            for _ in range(200):
                if process.poll() is not None:
                    raise RuntimeError("Temporary Express process exited before readiness.")
                try:
                    if (await health.get(f"{backend_url}/api/health")).status_code == 200:
                        break
                except httpx.HTTPError:
                    pass
                await asyncio.sleep(.1)
            else:
                raise RuntimeError("Temporary Express health check timed out; check backend/.env/Atlas.")

        from app.backend_client.client import BackendApiClient
        from app.config.settings import get_settings
        from app.main import create_app

        get_settings.cache_clear()
        backend_http = httpx.AsyncClient(base_url=backend_url, timeout=15)
        backend_client = BackendApiClient(backend_http)
        # Conversation routes are not called. This avoids model construction and any Groq request.
        application = create_app(backend_client, conversation_manager=object())
        server = uvicorn.Server(uvicorn.Config(application, host="127.0.0.1", port=ai_port, log_level="error"))
        server_task = asyncio.create_task(server.serve())
        for _ in range(200):
            if server.started:
                break
            await asyncio.sleep(.05)
        assert server.started, "Temporary FastAPI proxy did not become ready."

        async with httpx.AsyncClient(base_url=ai_url, timeout=20) as proxy:
            issued = await proxy.post("/api/eval/token", json={
                "diet": "jain", "allergens": ["peanut"], "city": "Pune", "budget": 1800,
            })
            if issued.status_code != 200:
                raise RuntimeError(_failure("FastAPI evaluation-token proxy", issued))
            payload = issued.json()
            assert isinstance(payload, dict) and set(payload) == {"token"}, (
                "FastAPI eval-token proxy did not preserve the exact {token} response."
            )
            token = payload["token"]
            subject = _token_subject(token)
            created.append(subject)
            headers = {"Authorization": f"Bearer {token}"}
            assert headers["Authorization"] == f"Bearer {token}" and token
            wrong_origin = await proxy.get("/api/auth/me", headers=headers)
            assert wrong_origin.status_code == 404, _failure("FastAPI wrong-origin reproduction", wrong_origin)
            # This URL is deliberately the temporary Express origin, not the FastAPI origin.
            identity = await backend_http.get("/api/auth/me", headers=headers)
            if identity.status_code != 200:
                raise RuntimeError(_failure("Express authenticated profile", identity))
            identity_payload = identity.json()
            user = identity_payload.get("user") if isinstance(identity_payload, dict) else None
            assert isinstance(user, dict) and user.get("_id") == subject
            assert user.get("dietaryPreference") == "jain" and "peanut" in user.get("allergens", [])
            assert user.get("city") == "Pune" and user.get("defaultBudget") == 1800
            print(json.dumps({
                "eval_token_proxy_status": issued.status_code,
                "wrong_origin_identity_probe": _failure("FastAPI-origin identity request", wrong_origin),
                "express_identity_status": identity.status_code,
                "profile_subject_matches_token": True,
                "profile_constraints_verified": True,
                "llm_calls": 0,
            }))
    finally:
        if server is not None:
            server.should_exit = True
            if server_task is not None:
                await server_task
        if backend_http is not None:
            await backend_http.aclose()
        if created:
            cleanup = subprocess.run(
                ["node", str(ROOT / "backend" / "scripts" / "cleanup-eval-users.js"), *created],
                cwd=ROOT / "backend", capture_output=True, text=True, check=False,
            )
            print(cleanup.stdout.strip())
            if cleanup.returncode:
                print(cleanup.stderr.strip())
                raise RuntimeError("Exact-ID eval cleanup failed.")
        if process.poll() is None:
            process.terminate()
            try:
                process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait(timeout=5)


def main():
    asyncio.run(_run())


if __name__ == "__main__":
    main()
