"""Evaluation sanity checks and ML edge-case / API boundary tests for Phase 7.1.6."""

from __future__ import annotations

import math

import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.ml import (
    BugCandidate,
    BugSimilarityEngine,
    BugTfidfEngine,
    TfidfConfig,
    preprocess_bug_text,
)
from evaluation.evaluate_similarity import (
    DEFAULT_THRESHOLDS,
    load_evaluation_dataset,
    run_evaluation,
)

client = TestClient(app)
TEST_INTERNAL_KEY = "test-internal-ml-secret-key-at-least-32-chars"


def _auth_headers() -> dict[str, str]:
    return {"X-ML-API-Key": TEST_INTERNAL_KEY}


def test_synthetic_dataset_integrity_and_label_validity() -> None:
    dataset = load_evaluation_dataset()

    assert dataset.synthetic is True
    assert len(dataset.candidates) >= 25
    assert len(dataset.queries) >= 10

    candidate_ids = [c.bug_id for c in dataset.candidates]
    assert len(candidate_ids) == len(set(candidate_ids)), "Duplicate candidate bug_id"

    query_ids = [q.query_id for q in dataset.queries]
    assert len(query_ids) == len(set(query_ids)), "Duplicate query_id"

    candidate_id_set = set(candidate_ids)
    for query in dataset.queries:
        assert query.query_description.strip()
        assert query.positive_bug_ids.issubset(candidate_id_set)


def test_evaluation_pipeline_produces_consistent_confusion_matrices() -> None:
    dataset = load_evaluation_dataset()
    report_a = run_evaluation(dataset, thresholds=DEFAULT_THRESHOLDS)
    report_b = run_evaluation(dataset, thresholds=DEFAULT_THRESHOLDS)

    # Deterministic across repeated runs
    assert report_a == report_b
    assert report_a.total_pairs == len(dataset.candidates) * len(dataset.queries)
    assert report_a.total_positives + report_a.total_negatives == report_a.total_pairs
    assert 0.0 <= report_a.mrr <= 1.0

    prev_recall = 1.0
    for tm in report_a.threshold_metrics:
        assert tm.tp + tm.fp + tm.tn + tm.fn == report_a.total_pairs
        assert tm.tp + tm.fn == report_a.total_positives
        assert tm.fp + tm.tn == report_a.total_negatives
        assert 0.0 <= tm.precision <= 1.0
        assert 0.0 <= tm.recall <= 1.0
        assert 0.0 <= tm.f1 <= 1.0
        assert 0.0 <= tm.fpr <= 1.0
        assert 0.0 <= tm.fnr <= 1.0
        # Higher similarity threshold cannot increase recall
        assert tm.recall <= prev_recall + 1e-12
        prev_recall = tm.recall

    for rm in report_a.ranking_metrics:
        assert 0.0 <= rm.recall_at_k <= 1.0
        assert 0.0 <= rm.precision_at_k <= 1.0
        assert 0.0 <= rm.hit_at_k <= 1.0


def test_paraphrases_outscore_unrelated_reports_in_synthetic_corpus() -> None:
    dataset = load_evaluation_dataset()
    tfidf = BugTfidfEngine(TfidfConfig())
    matrix = tfidf.fit_transform([c.description for c in dataset.candidates])
    engine = BugSimilarityEngine(tfidf)

    # For Q02 (OAuth refresh race paraphrase), matched positive BUG-C02 ranks #1 ahead of unrelated BUG-C17
    q02 = next(q for q in dataset.queries if q.query_id == "Q02")
    matches = engine.find_similar_bugs(
        query_description=q02.query_description,
        candidates=dataset.candidates,
        top_k=len(dataset.candidates),
        min_similarity=0.0,
        candidate_matrix=matrix,
    )
    scores = {m.bug_id: m.score for m in matches}
    assert matches[0].bug_id in q02.positive_bug_ids
    assert scores["BUG-C02"] > scores.get("BUG-C17", 0.0)


def test_short_descriptions_and_technical_identifiers_edge_cases() -> None:
    candidates = [
        BugCandidate("c-http500", "HTTP 500 error in auth refresh"),
        BugCandidate("c-http401", "HTTP 401 unauthorized from /api/auth/refresh"),
        BugCandidate("c-stack", "TypeError: Cannot read properties of undefined (reading 'userId') at AuthProvider.tsx:88"),
        BugCandidate("c-symbols", "!!! --- ???"),
    ]
    tfidf = BugTfidfEngine(TfidfConfig())
    matrix = tfidf.fit_transform([c.description for c in candidates])
    engine = BugSimilarityEngine(tfidf)

    # Very short query should match cleanly without raising errors
    short_matches = engine.find_similar_bugs(
        query_description="HTTP 500",
        candidates=candidates,
        top_k=4,
        min_similarity=0.0,
        candidate_matrix=matrix,
    )
    assert short_matches[0].bug_id == "c-http500"
    assert all(math.isfinite(m.score) and 0.0 <= m.score <= 1.0 for m in short_matches)

    # Multi-line stack trace preserves identifiers and matches the TypeError bug
    stack_query = (
        "Unhandled crash in frontend auth context:\n"
        "TypeError: Cannot read properties of undefined (reading 'userId')\n"
        "    at AuthProvider.tsx:88"
    )
    stack_matches = engine.find_similar_bugs(
        query_description=stack_query,
        candidates=candidates,
        top_k=4,
        min_similarity=0.0,
        candidate_matrix=matrix,
    )
    assert stack_matches[0].bug_id == "c-stack"
    assert stack_matches[0].score > 0.3

    # Symbol-only candidate yields zero score and never produces NaN/Inf
    assert preprocess_bug_text("   \n\t  ") == ""
    for match in short_matches:
        if match.bug_id == "c-symbols":
            assert match.score == 0.0


def test_hard_negative_disambiguation_preserves_meaningful_ranking() -> None:
    """Shared keywords ('PostgreSQL', 'connection', 'pool') must not beat exact root-cause terms."""
    candidates = [
        BugCandidate(
            "pool-exhaustion",
            "PostgreSQL pg Pool max connections exhausted causing 503 under burst load",
        ),
        BugCandidate(
            "pool-tls-ssl",
            "PostgreSQL pg Pool fails SSL certificate verification on RDS replica",
        ),
        BugCandidate(
            "pool-migration-lock",
            "PostgreSQL pg Pool migration hangs waiting on table lock",
        ),
    ]
    tfidf = BugTfidfEngine(TfidfConfig())
    matrix = tfidf.fit_transform([c.description for c in candidates])
    engine = BugSimilarityEngine(tfidf)

    matches = engine.find_similar_bugs(
        query_description="pg Pool runs out of database connections during traffic spike returning 503",
        candidates=candidates,
        top_k=3,
        min_similarity=0.0,
        candidate_matrix=matrix,
    )
    assert matches[0].bug_id == "pool-exhaustion"
    assert matches[0].score > matches[1].score


def test_similarity_api_boundary_values_and_single_candidate_corpus(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("ML_INTERNAL_API_KEY", TEST_INTERNAL_KEY)

    # Boundary: single candidate, min_similarity=1.0 on identical text
    exact_payload = {
        "query_description": "Socket.IO reconnect skips missed messages",
        "candidates": [
            {"bug_id": "single-1", "description": "Socket.IO reconnect skips missed messages"},
        ],
        "top_k": 1,
        "min_similarity": 1.0,
    }
    res = client.post("/api/v1/similarity/search", json=exact_payload, headers=_auth_headers())
    assert res.status_code == 200
    body = res.json()
    assert body["evaluated_candidates"] == 1
    assert body["total_matches"] == 1
    assert body["matches"][0]["bug_id"] == "single-1"
    assert body["matches"][0]["score"] == pytest.approx(1.0, abs=1e-6)

    # Boundary: top_k=50 (schema upper bound) with min_similarity=0.0
    max_top_k_payload = {
        "query_description": "Socket.IO reconnect skips missed messages",
        "candidates": [
            {"bug_id": "c-1", "description": "Socket.IO reconnect drops chat messages"},
            {"bug_id": "c-2", "description": "Tooltip clipping on small viewport"},
        ],
        "top_k": 50,
        "min_similarity": 0.0,
    }
    res_max = client.post(
        "/api/v1/similarity/search",
        json=max_top_k_payload,
        headers=_auth_headers(),
    )
    assert res_max.status_code == 200
    assert res_max.json()["total_matches"] == 2
