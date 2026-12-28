"""Comprehensive unit and isolation tests for BugClassificationEngine (Phase 7.2.2)."""

from __future__ import annotations

import math

import pytest

from app.ml import (
    BUG_CATEGORIES,
    BugCandidate,
    BugClassificationConfig,
    BugClassificationEngine,
    BugSimilarityEngine,
    BugTfidfEngine,
    ClassifierNotFittedError,
    InvalidClassificationDataError,
    TfidfConfig,
    compose_bug_classification_text,
)
from evaluation.classification_dataset import ALLOWED_CATEGORIES, load_classification_dataset


def _build_balanced_training_corpus() -> tuple[list[str], list[str], dict[str, str]]:
    """Build synthetic distinct training samples + held-out probes per supported category."""
    samples_by_category: dict[str, list[str]] = {
        "authentication_authorization": [
            "JWT refresh token rotation fails with 401 unauthorized on /api/auth/refresh",
            "Argon2id login password verification returns 401 invalid credentials",
            "Login JWT refresh token returns 401 unauthorized credentials error",
        ],
        "api_backend_errors": [
            "PATCH /api/bugs/:bugId clears module_name when omitted in Express controller",
            "Duplicate POST /api/projects archive request throws 500 instead of 409 conflict",
            "Express controller PATCH endpoint throws 500 error on malformed request body",
        ],
        "database_issues": [
            "PostgreSQL SQLSTATE 23505 unique constraint violation on issue_number insert",
            "pg.Pool connection leaks inside manual PostgreSQL transaction rollback",
            "PostgreSQL pg.Pool transaction fails SQLSTATE unique constraint check",
        ],
        "ui_frontend_issues": [
            "React bug severity dropdown resets after inline assignee change on BugReportsPage",
            "Mobile navigation drawer backdrop stays stuck open on 375px Tailwind viewport",
            "React Tailwind dropdown menu clips inside mobile BugReportsPage viewport",
        ],
        "performance_issues": [
            "ILIKE bug search scans 50000 rows slowly causing 4 second response latency",
            "N+1 database queries spike latency loading timeline events on busy bugs",
            "Slow response latency spikes scanning 50000 database rows during query",
        ],
        "security_issues": [
            "Stored XSS script tag executes inside uploaded HTML attachment preview",
            "Cross-workspace attachment download allows Workspace B user to read Workspace A file",
            "XSS script exploit exposes Workspace A confidential data to Workspace B user",
        ],
        "file_upload_storage": [
            "Evidence .webp screenshot fails magic byte validation inside multer upload",
            "Downloaded MP4 attachment stream truncates cleanly at 64KB chunk boundary",
            "Multer screenshot upload truncates stored MP4 attachment chunk validation",
        ],
        "realtime_communication": [
            "Socket.IO ghost typing indicator stays stuck after abrupt tab disconnect",
            "Multi-tab participant presence drops offline when one Socket.IO tab closes",
            "Socket.IO multi-tab presence typing indicator breaks after tab disconnect",
        ],
        "other_unclassified": [
            "README markdown typo lists wrong local npm startup command",
            "Git CRLF line ending formatting difference triggers Windows lint warning",
            "README markdown formatting typo triggers Windows startup guide warning",
        ],
    }

    texts: list[str] = []
    labels: list[str] = []
    probes: dict[str, str] = {}
    for cat in BUG_CATEGORIES:
        texts.extend(samples_by_category[cat][:2])
        labels.extend([cat, cat])
        probes[cat] = samples_by_category[cat][2]
    return texts, labels, probes


def test_supported_categories_match_documented_taxonomy() -> None:
    assert BUG_CATEGORIES == ALLOWED_CATEGORIES
    assert len(BUG_CATEGORIES) == 9


def test_model_trains_and_predicts_all_nine_categories() -> None:
    texts, labels, probes = _build_balanced_training_corpus()
    engine = BugClassificationEngine(
        config=BugClassificationConfig(
            top_k=9,
            confidence_threshold=0.10,
            min_margin=0.0,
        )
    )
    assert not engine.is_fitted
    engine.fit(texts, labels)
    assert engine.is_fitted
    assert set(engine.trained_categories) == set(BUG_CATEGORIES)

    for category, probe in probes.items():
        result = engine.predict(probe)
        assert result.predictions
        assert len(result.predictions) == 9
        # Ranked scores strictly non-increasing and valid probabilities
        scores = [item.confidence for item in result.predictions]
        assert scores == sorted(scores, reverse=True)
        assert all(math.isfinite(s) and 0.0 <= s <= 1.0 for s in scores)
        assert sum(scores) == pytest.approx(1.0, abs=1e-5)
        assert result.top_candidate_category == category


def test_predictions_are_deterministic_and_top_k_is_respected() -> None:
    texts, labels, probes = _build_balanced_training_corpus()

    engine_a = BugClassificationEngine(BugClassificationConfig(top_k=3, random_state=42))
    engine_b = BugClassificationEngine(BugClassificationConfig(top_k=3, random_state=42))
    engine_a.fit(texts, labels)
    engine_b.fit(texts, labels)

    sample = probes["database_issues"]
    res_a = engine_a.predict(sample)
    res_b = engine_b.predict(sample)

    assert res_a == res_b
    assert len(res_a.predictions) == 3

    res_top1 = engine_a.predict(sample, top_k=1)
    assert len(res_top1.predictions) == 1


def test_empty_whitespace_and_unseen_descriptions_flag_uncertain() -> None:
    texts, labels, _ = _build_balanced_training_corpus()
    engine = BugClassificationEngine(BugClassificationConfig(confidence_threshold=0.15))
    engine.fit(texts, labels)

    for blank in ("", "   \n\t  ", "!!! ??? ---"):
        res = engine.predict(blank)
        assert res.status == "uncertain"
        assert res.is_uncertain is True
        assert res.uncertainty_reason == "empty_input"
        assert res.predicted_category is None
        assert res.confidence == 0.0
        assert res.predictions == ()

    unseen = engine.predict("zxqvwert completely_unknown_xylophone_token_xyz")
    assert unseen.status == "uncertain"
    assert unseen.is_uncertain is True
    assert unseen.uncertainty_reason == "no_known_tokens"
    assert unseen.predicted_category is None
    assert unseen.predictions == ()


def test_low_confidence_prediction_never_forces_definitive_label() -> None:
    texts, labels, probes = _build_balanced_training_corpus()
    strict_engine = BugClassificationEngine(
        BugClassificationConfig(confidence_threshold=0.95, min_margin=0.0)
    )
    strict_engine.fit(texts, labels)

    res = strict_engine.predict(probes["security_issues"])
    assert res.status == "uncertain"
    assert res.is_uncertain is True
    assert res.uncertainty_reason == "below_confidence_threshold"
    assert res.predicted_category is None
    assert res.top_candidate_category is not None
    assert len(res.predictions) > 0


def test_low_margin_tie_flags_uncertain() -> None:
    texts, labels, probes = _build_balanced_training_corpus()
    engine = BugClassificationEngine(
        BugClassificationConfig(confidence_threshold=0.05, min_margin=0.99)
    )
    engine.fit(texts, labels)

    res = engine.predict(probes["api_backend_errors"])
    assert res.status == "uncertain"
    assert res.is_uncertain is True
    assert res.uncertainty_reason == "low_margin"
    assert res.predicted_category is None


def test_invalid_inputs_labels_top_k_and_insufficient_data_raise_clear_errors() -> None:
    unfitted = BugClassificationEngine()
    with pytest.raises(ClassifierNotFittedError):
        unfitted.predict("HTTP 500 error")
    with pytest.raises(ClassifierNotFittedError):
        _ = unfitted.trained_categories

    # Config / parameter validation
    for bad_top_k in (0, -2, 10, True, "3"):
        with pytest.raises(ValueError, match="top_k"):
            BugClassificationConfig(top_k=bad_top_k)  # type: ignore[arg-type]

    # Data validation on fit
    with pytest.raises(TypeError):
        unfitted.fit("single string", ["api_backend_errors"])  # type: ignore[arg-type]
    with pytest.raises(InvalidClassificationDataError, match="empty"):
        unfitted.fit([], [])
    with pytest.raises(InvalidClassificationDataError, match="length"):
        unfitted.fit(["bug one", "bug two"], ["api_backend_errors"])
    with pytest.raises(InvalidClassificationDataError, match="Unsupported bug category"):
        unfitted.fit(
            ["bug one text", "bug two text", "bug three text", "bug four text"],
            ["made_up_cat", "api_backend_errors", "database_issues", "database_issues"],
        )
    with pytest.raises(InvalidClassificationDataError, match="At least 2 distinct"):
        unfitted.fit(
            ["database lock bug", "postgres constraint bug"],
            ["database_issues", "database_issues"],
        )
    with pytest.raises(InvalidClassificationDataError, match="Insufficient training examples"):
        unfitted.fit(
            ["postgres issue", "login issue one", "login issue two"],
            ["database_issues", "authentication_authorization", "authentication_authorization"],
        )
    with pytest.raises(InvalidClassificationDataError, match="empty after preprocessing"):
        unfitted.fit(
            ["postgres crash", "postgres deadlock", "   ", "login failed", "login 401"],
            [
                "database_issues",
                "database_issues",
                "api_backend_errors",
                "authentication_authorization",
                "authentication_authorization",
            ],
        )

    texts, labels, _ = _build_balanced_training_corpus()
    fitted = BugClassificationEngine().fit(texts, labels)
    with pytest.raises(TypeError):
        fitted.predict(123)  # type: ignore[arg-type]
    for bad_k in (0, -1, 99, True, "2"):
        with pytest.raises(ValueError, match="top_k"):
            fitted.predict("PostgreSQL error", top_k=bad_k)  # type: ignore[arg-type]
    with pytest.raises(ValueError, match="confidence_threshold"):
        fitted.predict("PostgreSQL error", confidence_threshold="0.5")  # type: ignore[arg-type]


def test_tfidf_vocabulary_fitted_only_on_training_split_no_leakage() -> None:
    train_texts = [
        "Authentication login failed with invalid JWT token",
        "Authentication refresh endpoint returned 401",
        "Database PostgreSQL unique constraint violation",
        "Database pg pool timeout rolling back SQL transaction",
    ]
    train_labels = [
        "authentication_authorization",
        "authentication_authorization",
        "database_issues",
        "database_issues",
    ]
    held_out_text = "UniqueSecretTestOnlyTokenxyz PostgreSQL transaction crash"

    engine = BugClassificationEngine()
    engine.fit(train_texts, train_labels)

    vocab = engine.tfidf_engine.vocabulary
    assert "uniquesecrettestonlytokenxyz" not in vocab

    # Predicting on held-out text must not mutate vocabulary
    engine.predict(held_out_text)
    assert "uniquesecrettestonlytokenxyz" not in engine.tfidf_engine.vocabulary


def test_independent_classifier_instances_share_no_global_mutable_state() -> None:
    engine_1 = BugClassificationEngine()
    engine_1.fit(
        [
            "Socket room typing indicator timeout",
            "Socket multi-tab presence failed",
            "Upload PNG magic byte rejected",
            "Upload MP4 attachment truncated",
        ],
        [
            "realtime_communication",
            "realtime_communication",
            "file_upload_storage",
            "file_upload_storage",
        ],
    )

    engine_2 = BugClassificationEngine()
    engine_2.fit(
        [
            "XSS script executes inside comment",
            "Cross-workspace data leak security bug",
            "PostgreSQL query deadlock 40P01",
            "SQL migration transaction failed",
        ],
        [
            "security_issues",
            "security_issues",
            "database_issues",
            "database_issues",
        ],
    )

    assert engine_1.trained_categories != engine_2.trained_categories
    assert "socket" in engine_1.tfidf_engine.vocabulary
    assert "socket" not in engine_2.tfidf_engine.vocabulary
    assert "xss" in engine_2.tfidf_engine.vocabulary
    assert "xss" not in engine_1.tfidf_engine.vocabulary


def test_compose_helper_and_duplicate_similarity_engine_coexist_cleanly() -> None:
    composed = compose_bug_classification_text(
        title="OAuth error",
        description="Refresh fails with 401",
        expected_result=None,
        actual_result="Returns 401",
    )
    assert "OAuth error" in composed
    assert "Returns 401" in composed

    # Existing similarity engine remains completely operational
    tfidf = BugTfidfEngine(TfidfConfig())
    candidates = [
        BugCandidate("b1", "OAuth refresh fails with 401"),
        BugCandidate("b2", "CSS grid spacing wrong on footer"),
    ]
    matrix = tfidf.fit_transform([c.description for c in candidates])
    matches = BugSimilarityEngine(tfidf).find_similar_bugs(
        "OAuth token refresh returns 401", candidates, candidate_matrix=matrix
    )
    assert matches[0].bug_id == "b1"


def test_end_to_end_synthetic_dataset_trains_without_errors() -> None:
    ds = load_classification_dataset()
    texts = [
        compose_bug_classification_text(
            title=ex.title,
            description=ex.description,
            expected_result=ex.expected_result,
            actual_result=ex.actual_result,
        )
        for ex in ds.examples
    ]
    labels = [ex.category for ex in ds.examples]

    engine = BugClassificationEngine().fit(texts, labels)
    assert engine.is_fitted
    assert len(engine.trained_categories) == 9
