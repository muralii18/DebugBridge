from datetime import datetime
import pytest
from fastapi.testclient import TestClient

from app.config import _parse_port
from app.main import app, create_app


client = TestClient(app)


def test_app_initializes_with_metadata_and_openapi() -> None:
    instance = create_app()
    assert instance.title == "DebugBridge ML Service"
    assert instance.version == "0.1.0"

    openapi_res = client.get("/openapi.json")
    assert openapi_res.status_code == 200
    schema = openapi_res.json()
    assert "/health" in schema["paths"]
    assert "/" in schema["paths"]


def test_health_endpoint_returns_200_and_expected_structure() -> None:
    response = client.get("/health")
    assert response.status_code == 200

    body = response.json()
    assert body["status"] == "ok"
    assert body["service"] == "DebugBridge ML Service"
    assert body["version"] == "0.1.0"
    assert isinstance(body["environment"], str) and len(body["environment"]) > 0
    assert isinstance(body["uptime_seconds"], (int, float))
    assert body["uptime_seconds"] >= 0

    parsed_ts = datetime.fromisoformat(body["timestamp"].replace("Z", "+00:00"))
    assert parsed_ts.tzinfo is not None

    # Must not expose filesystem paths or sensitive configuration keys
    serialized = str(body).lower()
    assert "c:\\" not in serialized
    assert "password" not in serialized
    assert "secret" not in serialized


def test_root_service_info_endpoint() -> None:
    response = client.get("/")
    assert response.status_code == 200

    body = response.json()
    assert body == {
        "service": "DebugBridge ML Service",
        "version": "0.1.0",
        "status": "running",
        "environment": body["environment"],
        "health_endpoint": "/health",
        "docs_endpoint": "/docs",
    }


def test_invalid_route_and_method_return_structured_error_responses() -> None:
    not_found = client.get("/does-not-exist")
    assert not_found.status_code == 404
    assert not_found.json()["status"] == "error"
    assert not_found.json()["code"] == "HTTP_404"

    method_not_allowed = client.post("/health", json={"unexpected": True})
    assert method_not_allowed.status_code == 405
    assert method_not_allowed.json()["status"] == "error"
    assert method_not_allowed.json()["code"] == "HTTP_405"


def test_port_configuration_validation() -> None:
    assert _parse_port(None, 8000) == 8000
    assert _parse_port("", 8000) == 8000
    assert _parse_port("8010", 8000) == 8010

    with pytest.raises(ValueError, match="valid integer"):
        _parse_port("abc")

    with pytest.raises(ValueError, match="between 1 and 65535"):
        _parse_port("70000")
