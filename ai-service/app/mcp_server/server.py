from mcp.server.fastmcp import FastMCP

from app.config.settings import get_settings

settings = get_settings()

mcp_server = FastMCP(
    "Twiggy Genie",
    host=settings.service_host,
    port=settings.service_port,
    stateless_http=True,
)
