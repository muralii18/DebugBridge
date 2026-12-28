"""FastAPI endpoint and security tests for POST /api/v1/classification/predict."""

from __future__ import annotations

from dataclasses import replace
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

import app.main as main_module
from app.classification_service import BugClassifierLifecycle
from app.main import app, create_app
from app.ml import BUG_CATEGORIES, BugClassificationConfig, BugClassificationEngine
from app.schemas import BugClassificationResponse

client = TestClient(app)
TEST_INTERNAL_KEY = "test-internal-ml-secret-key-at-least-32-chars"


def _auth_headers(key: str | None = TEST_INTERNAL_KEY) -> dict[str, str]:
    if key is None:
        return {}
    return {"X-ML-API-Key": key}


def _build_controlled_engine(
    *,
    confidence_threshold: float = 0.10,
    min_margin: float = 0.0,
) -> BugClassificationEngine:
    samples: dict[str, list[str]] = {
        "authentication_authorization": [
            "JWT refresh token rotation fails with HTTP 401 unauthorized",
            "Login Argon2id verification fails returning 401 invalid credentials",
        ],
        "api_backend_errors": [
            "Express controller PATCH endpoint throws HTTP 500 error",
            "Duplicate POST project archive route returns 500 instead of 409",
        ],
        "database_issues": [
            "PostgreSQL unique constraint 23505 violation on issue_number",
            "pg.Pool SQL transaction rollback leaks database client",
        ],
        "ui_frontend_issues": [
            "React Tailwind dropdown layout clips inside mobile BugReportsPage",
            "Mobile drawer backdrop stays open on Tailwind 375px screen",
        ],
        "performance_issues": [
            "Slow query latency scans 50000 rows causing 4 second response",
            "N+1 database queries spike latency under concurrent load",
        ],
        "security_issues": [
            "Stored XSS script tag executes inside uploaded attachment preview",
            "Cross-workspace download exposes Workspace A file to outsider",
        ],
        "file_upload_storage": [
            "Multer image upload fails magic byte validation check",
            "Downloaded MP4 attachment stream truncates cleanly at 64KB",
        ],
        "realtime_communication": [
            "Socket.IO ghost typing indicator stays stuck after disconnect",
            "Multi-tab participant presence drops when Socket.IO tab closes",
        ],
        "other_unclassified": [
            "README markdown typo lists wrong local npm startup guide",
            "Git CRLF line ending formatting triggers Windows lint warning",
        ],
    }
    texts: list[str] = []
    labels: list[str] = []
    for cat in BUG_CATEGORIES:
        texts.extend(samples[cat])
        labels.extend([cat, cat])

    engine = BugClassificationEngine(
        config=BugClassificationConfig(
            top_k=3,
            confidence_threshold=confidence_threshold,
            min_margin=min_margin,
        )
    )
    return engine.fit(texts, labels)


def test_classification_requires_configured_key_and_valid_header(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    payload = {
        "title": "PostgreSQL error",
        "description": "PostgreSQL unique constraint 23505 violation during save",
    }

    monkeypatch.delenv("ML_INTERNAL_API_KEY", raising=False)
    unconfigured = client.post("/api/v1/classification/predict", json=payload)
    assert unconfigured.status_code == 503
    assert unconfigured.json()["code"] == "HTTP_503"

    monkeypatch.setenv("ML_INTERNAL_API_KEY", TEST_INTERNAL_KEY)

    missing_hdr = client.post("/api/v1/classification/predict", json=payload)
    assert missing_hdr.status_code == 401
    assert missing_hdr.json()["code"] == "HTTP_401"

    wrong_hdr = client.post(
        "/api/v1/classification/predict",
        json=payload,
        headers=_auth_headers("wrong-api-key"),
    )
    assert wrong_hdr.status_code == 401
    assert TEST_INTERNAL_KEY not in wrong_hdr.text


def test_controlled_confident_prediction_and_response_schema_validation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("ML_INTERNAL_API_KEY", TEST_INTERNAL_KEY)

    controlled_engine = _build_controlled_engine(confidence_threshold=0.10, min_margin=0.0)
    service = BugClassifierLifecycle(
        engine_factory=lambda: controlled_engine,
        trained_on_synthetic_data=True,
    )
    test_app = create_app(classifier_service=service)

    with TestClient(test_app) as test_client:
        res = test_client.post(
            "/api/v1/classification/predict",
            json={
                "title": "PostgreSQL unique constraint 23505",
                "description": "PostgreSQL unique constraint 23505 violation on pg.Pool transaction",
                "expected_result": "Sequential issue_number commits cleanly",
                "actual_result": "PostgreSQL throws 23505 error",
                "top_k": 3,
            },
            headers=_auth_headers(),
        )
        assert res.status_code == 200
        validated = BugClassificationResponse.model_validate(res.json())
        assert validated.status == "classified"
        assert validated.is_uncertain is False
        assert validated.uncertainty_reason is None
        assert validated.predicted_category == "database_issues"
        assert validated.top_candidate_category == "database_issues"
        assert validated.trained_on_synthetic_data is True
        assert len(validated.predictions) == 3

        probs = [item.confidence for item in validated.predictions]
        assert probs == sorted(probs, reverse=True)
        assert all(0.0 <= p <= 1.0 for p in probs)


def test_controlled_uncertain_prediction_preserves_uncertainty(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("ML_INTERNAL_API_KEY", TEST_INTERNAL_KEY)

    strict_engine = _build_controlled_engine(confidence_threshold=0.95, min_margin=0.0)
    service = BugClassifierLifecycle(engine_factory=lambda: strict_engine)
    test_app = create_app(classifier_service=service)

    with TestClient(test_app) as test_client:
        res = test_client.post(
            "/api/v1/classification/predict",
            json={
                "title": "Something went wrong with database",
                "description": "pg.Pool error reported by tester",
            },
            headers=_auth_headers(),
        )
        assert res.status_code == 200
        validated = BugClassificationResponse.model_validate(res.json())
        assert validated.status == "uncertain"
        assert validated.is_uncertain is True
        assert validated.uncertainty_reason == "below_confidence_threshold"
        assert validated.predicted_category is None
        assert validated.top_candidate_category is not None
        assert len(validated.predictions) == 3

        # Symbol-only title/description yields empty_input uncertainty cleanly
        symbol_res = test_client.post(
            "/api/v1/classification/predict",
            json={
                "title": "---",
                "description": "!!! ???",
            },
            headers=_auth_headers(),
        )
        assert symbol_res.status_code == 200
        symbol_body = BugClassificationResponse.model_validate(symbol_res.json())
        assert symbol_body.status == "uncertain"
        assert symbol_body.is_uncertain is True
        assert symbol_body.uncertainty_reason == "empty_input"
        assert symbol_body.predicted_category is None
        assert symbol_body.predictions == []


def test_real_synthetic_dataset_lifespan_initializes_once_and_predicts(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("ML_INTERNAL_API_KEY", TEST_INTERNAL_KEY)

    train_calls = 0
    original_fit = BugClassificationEngine.fit

    def counting_fit(
        self: BugClassificationEngine, descriptions: list[str], labels: list[str]
    ) -> BugClassificationEngine:
        nonlocal train_calls
        train_calls += 1
        return original_fit(self, descriptions, labels)

    monkeypatch.setattr(BugClassificationEngine, "fit", counting_fit)

    fresh_app = create_app()
    with TestClient(fresh_app) as test_client:
        # Trained once at startup, not on requests
        assert train_calls == 1

        first = test_client.post(
            "/api/v1/classification/predict",
            json={
                "title": "JWT refresh token HTTP 401",
                "description": "OAuth refresh token fails with HTTP 401 unauthorized in AuthContext",
                "top_k": 5,
            },
            headers=_auth_headers(),
        )
        second = test_client.post(
            "/api/v1/classification/predict",
            json={
                "title": "Socket.IO typing banner stuck",
                "description": "Developer is typing indicator remains stuck after disconnect",
            },
            headers=_auth_headers(),
        )
        assert first.status_code == 200
        assert second.status_code == 200
        assert train_calls == 1

        parsed_first = BugClassificationResponse.model_validate(first.json())
        assert len(parsed_first.predictions) == 5
        assert parsed_first.trained_on_synthetic_data is True


def test_validation_missing_fields_empty_strings_extra_fields_and_top_k_bounds(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("ML_INTERNAL_API_KEY", TEST_INTERNAL_KEY)

    # Missing title / missing description / blank inputs / disallowed extra keys / invalid top_k
    invalid_payloads = [
        {"description": "Missing title"},
        {"title": "Missing description"},
        {"title": "", "description": "Valid description"},
        {"title": "   ", "description": "Valid description"},
        {"title": "Valid title", "description": ""},
        {"title": "Valid title", "description": "   \n\t  "},
        {"title": "Valid title", "description": "Valid desc", "top_k": 0},
        {"title": "Valid title", "description": "Valid desc", "top_k": -1},
        {"title": "Valid title", "description": "Valid desc", "top_k": 10},
        {"title": "Valid title", "description": "Valid desc", "top_k": True},
        {"title": "Valid title", "description": "Valid desc", "top_k": "3"},
        {"title": "Valid title", "description": "Valid desc", "top_k": 2.5},
        {
            "title": "Valid title",
            "description": "Valid desc",
            "categories": ["custom_label"],
        },
        {
            "title": "Valid title",
            "description": "Valid desc",
            "training_data": [],
        },
    ]

    for bad_payload in invalid_payloads:
        res = client.post(
            "/api/v1/classification/predict",
            json=bad_payload,
            headers=_auth_headers(),
        )
        assert res.status_code == 422, f"Expected 422 for payload: {bad_payload}"
        assert res.json()["code"] == "VALIDATION_ERROR"

    # Reject text exceeding configured max_text_length
    monkeypatch.setattr(
        main_module,
        "settings",
        replace(main_module.settings, max_text_length=120),
    )
    too_long = client.post(
        "/api/v1/classification/predict",
        json={"title": "Valid", "description": "x" * 121},
        headers=_auth_headers(),
    )
    assert too_long.status_code == 422
    assert too_long.json()["code"] == "HTTP_422"


def test_top_k_boundaries_1_and_9(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("ML_INTERNAL_API_KEY", TEST_INTERNAL_KEY)

    controlled_engine = _build_controlled_engine(confidence_threshold=0.05, min_margin=0.0)
    service = BugClassifierLifecycle(engine_factory=lambda: controlled_engine)
    test_app = create_app(classifier_service=service)

    with TestClient(test_app) as test_client:
        res_1 = test_client.post(
            "/api/v1/classification/predict",
            json={
                "title": "Socket.IO typing disconnect",
                "description": "Socket.IO typing indicator remains stuck after disconnect",
                "top_k": 1,
            },
            headers=_auth_headers(),
        )
        assert res_1.status_code == 200
        body_1 = BugClassificationResponse.model_validate(res_1.json())
        assert len(body_1.predictions) == 1

        res_9 = test_client.post(
            "/api/v1/classification/predict",
            json={
                "title": "Socket.IO typing disconnect",
                "description": "Socket.IO typing indicator remains stuck after disconnect",
                "top_k": 9,
            },
            headers=_auth_headers(),
        )
        assert res_9.status_code == 200
        body_9 = BugClassificationResponse.model_validate(res_9.json())
        assert len(body_9.predictions) == 9
        assert {item.category for item in body_9.predictions} == set(BUG_CATEGORIES)


def test_initialization_failure_fails_closed_without_breaking_health_or_similarity(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("ML_INTERNAL_API_KEY", TEST_INTERNAL_KEY)

    secret_fs_path = str(Path("C:/secret/internal/dataset.json"))

    def failing_loader():
        raise FileNotFoundError(f"Missing private path: {secret_fs_path}")

    broken_service = BugClassifierLifecycle(dataset_loader=failing_loader)
    isolated_app = create_app(classifier_service=broken_service)

    with TestClient(isolated_app) as isolated_client:
        # Classification fails cleanly with 503 and leaks no internal paths
        clf_res = isolated_client.post(
            "/api/v1/classification/predict",
            json={
                "title": "Login fails",
                "description": "POST /api/auth/login returns 500",
            },
            headers=_auth_headers(),
        )
        assert clf_res.status_code == 503
        assert clf_res.json()["code"] == "HTTP_503"
        assert secret_fs_path not in clf_res.text
        assert "FileNotFoundError" not in clf_res.text

        # Health & Similarity endpoints remain completely operational
        health_res = isolated_client.get("/health")
        assert health_res.status_code == 200
        assert health_res.json()["status"] == "ok"

        sim_res = isolated_client.post(
            "/api/v1/similarity/search",
            json={
                "query_description": "Login returns 500",
                "candidates": [{"bug_id": "b1", "description": "Login returns 500"}],
            },
            headers=_auth_headers(),
        )
        assert sim_res.status_code == 200
        assert sim_res.json()["total_matches"] == 1


def test_prediction_failure_returns_safe_500(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("ML_INTERNAL_API_KEY", TEST_INTERNAL_KEY)

    broken_engine = _build_controlled_engine()

    def exploding_predict(*_args, **_kwargs):
        raise RuntimeError("sensitive internal traceback marker: /var/private/weights.pkl")

    monkeypatch.setattr(broken_engine, "predict", exploding_predict)

    service = BugClassifierLifecycle(engine_factory=lambda: broken_engine)
    isolated_app = create_app(classifier_service=service)

    with TestClient(isolated_app) as isolated_client:
        res = isolated_client.post(
            "/api/v1/classification/predict",
            json={
                "title": "Database deadlock",
                "description": "PostgreSQL deadlock 40P01 in checklist reorder",
            },
            headers=_auth_headers(),
        )
        assert res.status_code == 500
        assert res.json()["code"] == "HTTP_500"
        assert "sensitive internal" not in res.text
        assert "weights.pkl" not in res.text


def test_health_openapi_and_similarity_regression(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("ML_INTERNAL_API_KEY", TEST_INTERNAL_KEY)

    health = client.get("/health")
    assert health.status_code == 200
    assert health.json()["status"] == "ok"

    openapi = client.get("/openapi.json")
    assert openapi.status_code == 200
    assert "/api/v1/classification/predict" in openapi.json()["paths"]
    assert "/api/v1/similarity/search" in openapi.json()["paths"]

    sim = client.post(
        "/api/v1/similarity/search",
        json={
            "query_description": "OAuth token refresh returns HTTP 401",
            "candidates": [
                {"bug_id": "bug-1", "description": "OAuth token refresh returns HTTP 401"},
                {"bug_id": "bug-2", "description": "Footer spacing issue on landing page"},
            ],
        },
        headers=_auth_headers(),
    )
    assert sim.status_code == 200
    assert sim.json()["matches"][0]["bug_id"] == "bug-1"
