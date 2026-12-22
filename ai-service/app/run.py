import uvicorn

from app.config.settings import get_settings


def main() -> None:
    settings = get_settings()
    uvicorn.run("app.main:app", host=settings.service_host, port=settings.service_port)


if __name__ == "__main__":
    main()
