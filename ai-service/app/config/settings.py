from functools import lru_cache

from pydantic import AnyHttpUrl, Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Runtime settings loaded from environment variables or ai-service/.env."""

    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    backend_base_url: AnyHttpUrl = "http://127.0.0.1:5000"
    service_host: str = "127.0.0.1"
    service_port: int = Field(default=8000, ge=1, le=65535)
    http_timeout_seconds: float = Field(default=10, gt=0, le=120)


@lru_cache
def get_settings() -> Settings:
    return Settings()
