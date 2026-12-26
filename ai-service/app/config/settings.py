from functools import lru_cache

from pydantic import AnyHttpUrl, Field, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Runtime settings loaded from environment variables or ai-service/.env."""

    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    backend_base_url: AnyHttpUrl = "http://127.0.0.1:5000"
    allowed_origins: str = ""
    service_host: str = "127.0.0.1"
    service_port: int = Field(default=8000, ge=1, le=65535)
    http_timeout_seconds: float = Field(default=10, gt=0, le=120)
    mcp_server_url: AnyHttpUrl = "http://127.0.0.1:8000/mcp"
    llm_base_url: AnyHttpUrl = "https://openrouter.ai/api/v1"
    llm_api_key: str | None = None
    llm_model: str = ""
    llm_temperature: float = Field(default=0.2, ge=0, le=2)
    llm_timeout_seconds: float = Field(default=30, gt=0, le=120)
    llm_max_output_tokens: int = Field(default=1024, ge=64, le=8192)
    llm_input_token_budget: int = Field(default=8000, ge=1024, le=64000)
    llm_max_attempts: int = Field(default=2, ge=1, le=4)
    llm_request_deadline_seconds: float = Field(default=45, gt=0, le=180)
    llm_test_attempt_pacing_seconds: float = Field(default=0, ge=0, le=120)
    agent_max_model_iterations: int = Field(default=8, ge=1, le=8)
    agent_max_tool_calls: int = Field(default=8, ge=1, le=16)
    agent_checkpoint_mongodb_uri: SecretStr | None = None
    agent_checkpoint_db_name: str = Field(default="twiggy_agent_memory", min_length=1, max_length=63)
    agent_conversation_retention_hours: int = Field(default=24, ge=24, le=24)
    agent_conversation_cleanup_interval_seconds: int = Field(default=300, ge=30, le=3600)
    agent_history_max_messages: int = Field(default=40, ge=4, le=200)
    agent_history_token_budget: int = Field(default=3000, ge=512, le=32000)


@lru_cache
def get_settings() -> Settings:
    return Settings()
