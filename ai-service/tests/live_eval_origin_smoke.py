"""Verify an Express eval token can use MCP at the same FastAPI origin."""

import asyncio
import os
import subprocess
import time
from pathlib import Path

import httpx
from mcp import ClientSession
from mcp.client.streamable_http import streamable_http_client

from tests.live_mcp_e2e import ROOT, _free_port, _mcp_service, _token_subject


async def _run(base_url: str, api_process: subprocess.Popen) -> None:
    created_ids: list[str] = []
    cleanup_script = ROOT / "backend" / "scripts" / "cleanup-eval-users.js"
    try:
        os.environ["BACKEND_BASE_URL"] = base_url
        from app.config.settings import get_settings

        get_settings.cache_clear()
        async with _mcp_service() as port:
            origin = f"http://127.0.0.1:{port}"
            async with httpx.AsyncClient(base_url=origin, timeout=20) as api:
                token_response = await api.post("/api/eval/token", json={
                    "diet": "veg", "allergens": [], "city": "Pune", "budget": 1000,
                })
                assert token_response.status_code == 200
                assert set(token_response.json()) == {"token"}
                token = token_response.json()["token"]
                created_ids.append(_token_subject(token))

            async with httpx.AsyncClient(
                base_url=origin, headers={"Authorization": f"Bearer {token}"}, timeout=20
            ) as mcp_http:
                async with streamable_http_client(
                    f"{origin}/mcp", http_client=mcp_http
                ) as (read_stream, write_stream, _):
                    async with ClientSession(read_stream, write_stream) as session:
                        initialized = await session.initialize()
                        assert initialized.serverInfo.name == "Twiggy Genie"
                        tool_names = {tool.name for tool in (await session.list_tools()).tools}
                        assert "search_restaurants" in tool_names
                        result = await session.call_tool("search_restaurants", {
                            "city": "Pune", "page": 1, "limit": 1,
                        })
                        assert not result.isError and isinstance(result.structuredContent, dict)
                        assert result.structuredContent["error"] is None
                        assert result.structuredContent["page"] == 1
                        print("PASS: eval token issued at the FastAPI origin authenticated real MCP SDK initialize/list/call on that same origin.")
    finally:
        if created_ids:
            cleanup = subprocess.run(
                ["node", str(cleanup_script), *created_ids],
                cwd=ROOT / "backend", check=False, capture_output=True, text=True,
            )
            print(cleanup.stdout.strip())
            if cleanup.returncode != 0:
                print(cleanup.stderr.strip())
                raise RuntimeError("Exact-ID cleanup of the origin smoke user failed.")
        if api_process.poll() is None:
            api_process.terminate()
            try:
                api_process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                api_process.kill()
                api_process.wait(timeout=5)


def main() -> None:
    api_port = _free_port()
    os.environ["PORT"] = str(api_port)
    api_process = subprocess.Popen(
        ["node", "src/server.js"], cwd=ROOT / "backend",
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    base_url = f"http://127.0.0.1:{api_port}"
    try:
        for _ in range(200):
            if api_process.poll() is not None:
                raise RuntimeError(f"Express exited before health check (code {api_process.returncode}).")
            try:
                if httpx.get(f"{base_url}/api/health", timeout=1).is_success:
                    break
            except httpx.HTTPError:
                pass
            time.sleep(0.1)
        else:
            raise RuntimeError("Express did not become healthy; verify backend/.env and Atlas access.")
        asyncio.run(_run(base_url, api_process))
    finally:
        if api_process.poll() is None:
            api_process.terminate()
            try:
                api_process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                api_process.kill()
                api_process.wait(timeout=5)


if __name__ == "__main__":
    main()
