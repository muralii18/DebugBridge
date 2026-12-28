import numpy as np
import pytest
from scipy.sparse import csr_matrix, issparse

from app.ml.text_preprocessing import preprocess_bug_text, preprocess_bug_texts
from app.ml.tfidf_engine import (
    BugTfidfEngine,
    EmptyCorpusError,
    TfidfConfig,
    VectorizerNotFittedError,
)


# ---------------------------------------------------------------------------
# Text Preprocessing Tests
# ---------------------------------------------------------------------------


def test_preprocess_normalizes_case_and_whitespace() -> None:
    raw = "   LOGIN   Endpoint\t\tReturns   HTTP_500\n\nWhen  Idle  "
    assert preprocess_bug_text(raw) == "login endpoint returns http_500 when idle"


def test_preprocess_handles_empty_and_whitespace_only_descriptions() -> None:
    assert preprocess_bug_text("") == ""
    assert preprocess_bug_text("   \n\t\r  ") == ""


def test_preprocess_preserves_negation_words() -> None:
    text = "User is NOT authenticated; NO refresh cookie and NEVER redirects."
    result = preprocess_bug_text(text)
    tokens = result.split()
    assert "not" in tokens
    assert "no" in tokens
    assert "never" in tokens


def test_preprocess_preserves_technical_terms_identifiers_and_paths() -> None:
    raw = (
        "Error: `ERR_CONNECTION_REFUSED` in `auth.service.ts` -> "
        "POST /api/auth/refresh returned HTTP 401 (JWT expired)!"
    )
    cleaned = preprocess_bug_text(raw)
    assert "err_connection_refused" in cleaned
    assert "auth.service.ts" in cleaned
    assert "/api/auth/refresh" in cleaned
    assert "401" in cleaned


def test_preprocess_is_deterministic() -> None:
    sample = "Bug in `RoomChatPanel.tsx`: Socket.IO room:join did NOT fire [HTTP 403]!"
    first = preprocess_bug_text(sample)
    second = preprocess_bug_text(sample)
    assert first == second


def test_preprocess_rejects_invalid_input_types() -> None:
    with pytest.raises(TypeError, match="must be a string"):
        preprocess_bug_text(None)  # type: ignore[arg-type]

    with pytest.raises(TypeError, match="must be a string"):
        preprocess_bug_text(404)  # type: ignore[arg-type]

    with pytest.raises(TypeError, match="collection of strings"):
        preprocess_bug_texts("single raw string")  # type: ignore[arg-type]


# ---------------------------------------------------------------------------
# TF-IDF Vectorization Tests
# ---------------------------------------------------------------------------


def test_tfidf_fit_transform_returns_sparse_matrix_with_expected_shape() -> None:
    corpus = [
        "Login error HTTP 500 when password has symbols",
        "Dashboard chart does not render on mobile Safari",
        "WebSocket room chat disconnects after token refresh error",
    ]
    engine = BugTfidfEngine()
    matrix = engine.fit_transform(corpus)

    assert engine.is_fitted is True
    assert issparse(matrix)
    assert isinstance(matrix, csr_matrix)
    assert matrix.shape == (len(corpus), len(engine.vocabulary))
    assert "login error" in engine.vocabulary
    assert "not" in engine.vocabulary


def test_tfidf_repeated_fitting_with_same_config_is_consistent() -> None:
    corpus = [
        "Cannot upload PNG attachment in BugDetailPage.tsx",
        "Postgres trigger rejects duplicate issue key prefix",
        "Refresh token rotation fails under concurrent 401 requests",
    ]
    config = TfidfConfig(ngram_range=(1, 2), max_features=500)

    engine_a = BugTfidfEngine(config=config)
    engine_b = BugTfidfEngine(config=config)

    mat_a = engine_a.fit_transform(corpus)
    mat_b = engine_b.fit_transform(corpus)

    assert engine_a.vocabulary == engine_b.vocabulary
    assert engine_a.feature_names == engine_b.feature_names
    assert mat_a.shape == mat_b.shape
    assert np.allclose(mat_a.toarray(), mat_b.toarray())


def test_tfidf_transforms_new_descriptions_using_learned_vocabulary() -> None:
    corpus = [
        "Login error during SSO authentication redirect",
        "Database migration failed on constraint bug_reports_pk",
    ]
    engine = BugTfidfEngine()
    engine.fit(corpus)
    vocab_before = dict(engine.vocabulary)

    new_matrix = engine.transform(["Another login error on authentication"])
    single_matrix = engine.transform_one("Another login error on authentication")

    assert issparse(new_matrix)
    assert issparse(single_matrix)
    assert new_matrix.shape == (1, len(vocab_before))
    assert single_matrix.shape == (1, len(vocab_before))
    assert new_matrix.nnz > 0
    assert engine.vocabulary == vocab_before


def test_tfidf_handles_unseen_words_safely() -> None:
    corpus = [
        "PostgreSQL connection timeout during bug submission",
        "Socket disconnect leaves stale typing state",
    ]
    engine = BugTfidfEngine()
    engine.fit(corpus)

    unseen = engine.transform(["Completely novel quantumFluxCapacitor anomaly"])
    assert issparse(unseen)
    assert unseen.shape == (1, len(engine.vocabulary))
    assert unseen.nnz == 0


def test_tfidf_handles_empty_and_all_empty_corpora_safely() -> None:
    engine = BugTfidfEngine()

    with pytest.raises(EmptyCorpusError, match="empty document collection"):
        engine.fit([])

    with pytest.raises(EmptyCorpusError, match="empty document collection"):
        engine.fit_transform([])

    with pytest.raises(EmptyCorpusError, match="all documents are empty"):
        engine.fit(["", "   \n\t  "])

    # Empty transform on an already-fitted vectorizer returns a 0-row sparse matrix cleanly
    engine.fit(["Valid bug report description", "Another valid report"])
    empty_transform = engine.transform([])
    assert issparse(empty_transform)
    assert empty_transform.shape == (0, len(engine.vocabulary))


def test_tfidf_rejects_unfitted_and_invalid_inputs() -> None:
    engine = BugTfidfEngine()

    with pytest.raises(VectorizerNotFittedError):
        engine.transform(["Bug before fit"])

    with pytest.raises(VectorizerNotFittedError):
        engine.transform_one("Single bug before fit")

    with pytest.raises(VectorizerNotFittedError):
        _ = engine.vocabulary

    with pytest.raises(TypeError):
        engine.fit("bare string instead of list")  # type: ignore[arg-type]

    with pytest.raises(TypeError):
        engine.fit(["valid bug", 123])  # type: ignore[list-item]

    with pytest.raises(ValueError, match="ngram_range"):
        TfidfConfig(ngram_range=(2, 1))


def test_tfidf_engines_keep_separate_project_vocabularies_isolated() -> None:
    project_alpha_engine = BugTfidfEngine()
    project_beta_engine = BugTfidfEngine()

    project_alpha_engine.fit(["alpha_payment_gateway error HTTP 502"])
    project_beta_engine.fit(["beta_video_encoder crash in decoder"])

    assert "alpha_payment_gateway" in project_alpha_engine.vocabulary
    assert "alpha_payment_gateway" not in project_beta_engine.vocabulary
    assert "beta_video_encoder" in project_beta_engine.vocabulary
    assert "beta_video_encoder" not in project_alpha_engine.vocabulary
