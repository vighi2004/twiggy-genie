from fastapi import FastAPI
from fastapi.testclient import TestClient

import app.main as main
from app.main import app


def test_health_endpoint() -> None:
    response = TestClient(app).get("/health")

    assert response.status_code == 200
    assert response.json() == {"status": "ok"}

    ready = TestClient(app).get("/health/ready")
    assert ready.status_code == 200
    assert ready.json() == {"status": "ready"}


def test_cors_allows_only_configured_production_origin() -> None:
    cors_app = FastAPI()
    main.configure_browser_cors(cors_app, "https://twiggy.example,https://preview.twiggy.example")

    with TestClient(cors_app) as client:
        accepted = client.options(
            "/api/conversations/stream",
            headers={"Origin": "https://twiggy.example", "Access-Control-Request-Method": "POST",
                     "Access-Control-Request-Headers": "authorization,content-type"},
        )
        rejected = client.options(
            "/api/conversations/stream",
            headers={"Origin": "https://unknown.example", "Access-Control-Request-Method": "POST",
                     "Access-Control-Request-Headers": "authorization,content-type"},
        )

    assert accepted.status_code == 200
    assert accepted.headers["access-control-allow-origin"] == "https://twiggy.example"
    assert rejected.status_code == 400
