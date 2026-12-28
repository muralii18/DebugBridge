from dataclasses import replace
import pytest
from fastapi.testclient import TestClient

import app.main as main_module
from app.main import app


client = TestClient(app)

TEST_INTERNAL_KEY = "test-internal-ml-secret-key-at-least-32-chars"


def _auth_headers(key: str | None = TEST_INTERNAL_KEY) -> dict[str, str]:
    if key is None:
        return {}
    return {"X-ML-API-Key": key}


def test_similarity_search_requires_configured_key_and_valid_header(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    payload = {
        "query_description": "Login form crash on submit",
        "candidates": [
            {"bug_id": "b1", "description": "Login form crash on submit"},
        ],
    }

    # Fails closed (503) when server key is not configured
    monkeypatch.delenv("ML_INTERNAL_API_KEY", raising=False)
    unconfigured = client.post("/api/v1/similarity/search", json=payload)
    assert unconfigured.status_code == 503
    assert unconfigured.json()["code"] == "HTTP_503"

    monkeypatch.setenv("ML_INTERNAL_API_KEY", TEST_INTERNAL_KEY)

    # Missing header -> 401
    missing_hdr = client.post("/api/v1/similarity/search", json=payload)
    assert missing_hdr.status_code == 401
    assert missing_hdr.json()["code"] == "HTTP_401"

    # Wrong key -> 401 without echoing configured key
    wrong_hdr = client.post(
        "/api/v1/similarity/search",
        json=payload,
        headers=_auth_headers("wrong-key"),
    )
    assert wrong_hdr.status_code == 401
    assert TEST_INTERNAL_KEY not in wrong_hdr.text


def test_similarity_search_ranks_identical_similar_and_unrelated_candidates(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("ML_INTERNAL_API_KEY", TEST_INTERNAL_KEY)

    payload = {
        "query_description": "Authentication refresh token rotation fails with HTTP 401",
        "candidates": [
            {
                "bug_id": "bug-unrelated",
                "description": "CSV export breaks footer margin on portrait PDF",
            },
            {
                "bug_id": "bug-similar",
                "description": "Refresh token rotation triggers unexpected 401 error",
            },
            {
                "bug_id": "bug-identical",
                "description": "Authentication refresh token rotation fails with HTTP 401",
            },
        ],
        "top_k": 5,
        "min_similarity": 0.0,
    }

    res = client.post(
        "/api/v1/similarity/search",
        json=payload,
        headers=_auth_headers(),
    )
    assert res.status_code == 200
    body = res.json()
    assert body["status"] == "success"
    assert body["evaluated_candidates"] == 3
    assert body["total_matches"] == 3

    matches = body["matches"]
    assert matches[0]["bug_id"] == "bug-identical"
    assert matches[0]["score"] > 0.99
    assert matches[1]["bug_id"] == "bug-similar"
    assert matches[2]["bug_id"] == "bug-unrelated"
    assert matches[0]["score"] >= matches[1]["score"] >= matches[2]["score"]


def test_similarity_search_handles_empty_candidates_empty_text_and_exclude_id(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("ML_INTERNAL_API_KEY", TEST_INTERNAL_KEY)

    # Empty candidates list -> 200 zero matches
    empty_res = client.post(
        "/api/v1/similarity/search",
        json={"query_description": "Any bug description", "candidates": []},
        headers=_auth_headers(),
    )
    assert empty_res.status_code == 200
    assert empty_res.json() == {
        "status": "success",
        "matches": [],
        "evaluated_candidates": 0,
        "total_matches": 0,
    }

    # Whitespace-only query + empty candidates corpus handled cleanly without 500
    all_blank_corpus = client.post(
        "/api/v1/similarity/search",
        json={
            "query_description": "   \n  ",
            "candidates": [{"bug_id": "b1", "description": "   "}],
        },
        headers=_auth_headers(),
    )
    assert all_blank_corpus.status_code == 200
    assert all_blank_corpus.json()["matches"] == []
    assert all_blank_corpus.json()["evaluated_candidates"] == 1

    # exclude_bug_id filters candidate out before fitting/evaluation
    excluded_res = client.post(
        "/api/v1/similarity/search",
        json={
            "query_description": "WebSocket timeout during reconnect",
            "candidates": [
                {"bug_id": "bug-self", "description": "WebSocket timeout during reconnect"},
                {"bug_id": "bug-other", "description": "WebSocket reconnect drops connection"},
            ],
            "exclude_bug_id": "bug-self",
        },
        headers=_auth_headers(),
    )
    assert excluded_res.status_code == 200
    body = excluded_res.json()
    assert body["evaluated_candidates"] == 1
    assert [m["bug_id"] for m in body["matches"]] == ["bug-other"]


def test_similarity_search_validates_bounds_and_oversized_requests(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("ML_INTERNAL_API_KEY", TEST_INTERNAL_KEY)

    for bad_payload in (
        {"query_description": "bug", "candidates": [], "top_k": 0},
        {"query_description": "bug", "candidates": [], "top_k": 100},
        {"query_description": "bug", "candidates": [], "top_k": True},
        {"query_description": "bug", "candidates": [], "min_similarity": -0.1},
        {"query_description": "bug", "candidates": [], "min_similarity": 1.2},
    ):
        bad_res = client.post(
            "/api/v1/similarity/search",
            json=bad_payload,
            headers=_auth_headers(),
        )
        assert bad_res.status_code == 422
        assert bad_res.json()["code"] == "VALIDATION_ERROR"

    # Reject duplicate candidate IDs
    dup_res = client.post(
        "/api/v1/similarity/search",
        json={
            "query_description": "bug",
            "candidates": [
                {"bug_id": "dup", "description": "one"},
                {"bug_id": "dup", "description": "two"},
            ],
        },
        headers=_auth_headers(),
    )
    assert dup_res.status_code == 400

    # Reject oversized candidate count / oversized text using tight settings
    monkeypatch.setattr(
        main_module,
        "settings",
        replace(main_module.settings, max_candidates=2, max_text_length=30),
    )

    too_many = client.post(
        "/api/v1/similarity/search",
        json={
            "query_description": "short",
            "candidates": [
                {"bug_id": "1", "description": "a"},
                {"bug_id": "2", "description": "b"},
                {"bug_id": "3", "description": "c"},
            ],
        },
        headers=_auth_headers(),
    )
    assert too_many.status_code == 422

    too_long_query = client.post(
        "/api/v1/similarity/search",
        json={
            "query_description": "x" * 31,
            "candidates": [{"bug_id": "1", "description": "a"}],
        },
        headers=_auth_headers(),
    )
    assert too_long_query.status_code == 422


def test_similarity_search_has_no_cross_request_global_vectorizer_state(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("ML_INTERNAL_API_KEY", TEST_INTERNAL_KEY)

    # First request belongs strictly to Project Alpha corpus
    alpha = client.post(
        "/api/v1/similarity/search",
        json={
            "query_description": "alpha_only_secret_identifier",
            "candidates": [
                {"bug_id": "a1", "description": "alpha_only_secret_identifier failure"}
            ],
        },
        headers=_auth_headers(),
    )
    assert alpha.status_code == 200
    assert alpha.json()["total_matches"] == 1

    # Second request belongs to Project Beta: alpha token must NOT exist in Beta vocabulary
    beta = client.post(
        "/api/v1/similarity/search",
        json={
            "query_description": "alpha_only_secret_identifier",
            "candidates": [
                {"bug_id": "b1", "description": "unrelated billing invoice pdf export"}
            ],
            "min_similarity": 0.01,
        },
        headers=_auth_headers(),
    )
    assert beta.status_code == 200
    assert beta.json()["matches"] == []
