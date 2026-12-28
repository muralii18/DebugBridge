import math
import pytest
from scipy.sparse import csr_matrix, issparse

from app.ml import (
    BugCandidate,
    BugSimilarityEngine,
    BugTfidfEngine,
    SimilarBugMatch,
    SimilarityConfig,
    TfidfConfig,
    VectorizerNotFittedError,
)


def _build_fitted_engine(candidates: list[BugCandidate]) -> BugTfidfEngine:
    engine = BugTfidfEngine(TfidfConfig(ngram_range=(1, 2), max_features=5000))
    engine.fit([c.description for c in candidates])
    return engine


def test_identical_descriptions_receive_high_similarity() -> None:
    candidates = [
        BugCandidate("bug-1", "Login form returns HTTP 500 when password has symbols"),
        BugCandidate("bug-2", "Dashboard sidebar overlaps table on mobile viewport"),
    ]
    tfidf = _build_fitted_engine(candidates)
    sim_engine = BugSimilarityEngine(tfidf)

    results = sim_engine.find_similar_bugs(
        "Login form returns HTTP 500 when password has symbols",
        candidates,
    )
    assert len(results) == 2
    assert results[0].bug_id == "bug-1"
    assert results[0].score > 0.99
    assert results[0].score > results[1].score


def test_similar_descriptions_rank_above_unrelated_ones_descending() -> None:
    candidates = [
        BugCandidate("bug-1", "Sidebar avatar image overflows header on mobile Chrome"),
        BugCandidate("bug-2", "Login error HTTP 500 on password submit in auth controller"),
        BugCandidate("bug-3", "Authentication login error 500 with special characters"),
        BugCandidate("bug-4", "PostgreSQL migration failed on constraint bug_reports_pk"),
    ]
    tfidf = _build_fitted_engine(candidates)
    sim_engine = BugSimilarityEngine(tfidf)

    results = sim_engine.find_similar_bugs(
        "Login error 500 when submitting password",
        candidates,
        top_k=4,
    )
    assert [r.bug_id for r in results[:2]] == ["bug-2", "bug-3"] or set(
        r.bug_id for r in results[:2]
    ) == {"bug-2", "bug-3"}
    assert results[0].score >= results[1].score >= results[2].score >= results[3].score
    assert results[0].score > results[-1].score


def test_top_k_limits_returned_matches() -> None:
    candidates = [
        BugCandidate(f"bug-{i}", f"Timeout error in worker queue task {i}")
        for i in range(1, 7)
    ]
    tfidf = _build_fitted_engine(candidates)
    sim_engine = BugSimilarityEngine(tfidf)

    limited = sim_engine.find_similar_bugs("Timeout error in worker queue", candidates, top_k=2)
    assert len(limited) == 2


def test_minimum_similarity_threshold_filters_low_matches() -> None:
    candidates = [
        BugCandidate("bug-match", "SocketIO disconnect clears typing state prematurely"),
        BugCandidate("bug-other", "Invoice PDF export renders clipped border margin"),
    ]
    tfidf = _build_fitted_engine(candidates)
    sim_engine = BugSimilarityEngine(tfidf)

    filtered = sim_engine.find_similar_bugs(
        "SocketIO disconnect clears typing state",
        candidates,
        min_similarity=0.5,
    )
    assert [m.bug_id for m in filtered] == ["bug-match"]

    impossible = sim_engine.find_similar_bugs(
        "SocketIO disconnect clears typing state",
        candidates,
        min_similarity=1.0,
    )
    assert impossible == []


def test_invalid_threshold_and_top_k_raise_meaningful_errors() -> None:
    candidates = [BugCandidate("bug-1", "Bug description alpha")]
    tfidf = _build_fitted_engine(candidates)
    sim_engine = BugSimilarityEngine(tfidf)

    for bad_threshold in (-0.01, 1.01, float("nan"), float("inf")):
        with pytest.raises(ValueError, match="min_similarity"):
            sim_engine.find_similar_bugs("alpha", candidates, min_similarity=bad_threshold)

    with pytest.raises(TypeError, match="min_similarity"):
        sim_engine.find_similar_bugs("alpha", candidates, min_similarity=True)  # type: ignore[arg-type]

    for bad_k in (0, -3):
        with pytest.raises(ValueError, match="top_k"):
            sim_engine.find_similar_bugs("alpha", candidates, top_k=bad_k)

    for bad_k_type in (1.5, True, "2"):
        with pytest.raises(TypeError, match="top_k"):
            sim_engine.find_similar_bugs("alpha", candidates, top_k=bad_k_type)  # type: ignore[arg-type]


def test_exclude_bug_id_removes_target_bug_from_candidates() -> None:
    candidates = [
        BugCandidate("bug-self", "Refresh token race triggers unexpected 401 logout"),
        BugCandidate("bug-peer", "Refresh token rotation triggers unexpected 401 error"),
        BugCandidate("bug-other", "CSV download encoding corrupts non-ASCII titles"),
    ]
    tfidf = _build_fitted_engine(candidates)
    sim_engine = BugSimilarityEngine(tfidf)

    results = sim_engine.find_similar_bugs(
        candidates[0].description,
        candidates,
        exclude_bug_id="bug-self",
    )
    returned_ids = [r.bug_id for r in results]
    assert "bug-self" not in returned_ids
    assert returned_ids[0] == "bug-peer"

    # When only candidate is the excluded bug itself -> empty result safely
    only_self = sim_engine.find_similar_bugs(
        candidates[0].description,
        [candidates[0]],
        exclude_bug_id="bug-self",
    )
    assert only_self == []


def test_empty_candidates_and_empty_or_unseen_descriptions() -> None:
    candidates = [
        BugCandidate("bug-1", "PostgreSQL connection pool exhausted under load"),
        BugCandidate("bug-2", "totallyUnseenSyntheticTokenOnly"),
    ]
    tfidf = _build_fitted_engine(candidates[:1])
    sim_engine = BugSimilarityEngine(tfidf)

    # Empty candidate list
    assert sim_engine.find_similar_bugs("PostgreSQL timeout", []) == []

    # Query containing only unseen words returns score 0.0 when min_similarity=0.0, empty when >0
    unseen_all = sim_engine.find_similar_bugs("quantumZetaUnseenTerm", candidates)
    assert all(m.score == 0.0 for m in unseen_all)
    assert (
        sim_engine.find_similar_bugs(
            "quantumZetaUnseenTerm", candidates, min_similarity=0.01
        )
        == []
    )

    # Empty or whitespace query handled safely without NaN or errors
    blank_all = sim_engine.find_similar_bugs("   \n  ", candidates)
    assert all(m.score == 0.0 for m in blank_all)
    assert (
        sim_engine.find_similar_bugs("   ", candidates, min_similarity=0.1) == []
    )


def test_similarity_scores_are_finite_and_within_unit_interval() -> None:
    candidates = [
        BugCandidate("bug-a", "Duplicate crash on WebSocket reconnect"),
        BugCandidate("bug-b", "Duplicate crash on WebSocket reconnect " * 5),
        BugCandidate("bug-c", "Dark theme card border alignment"),
    ]
    tfidf = _build_fitted_engine(candidates)
    sim_engine = BugSimilarityEngine(tfidf)

    results = sim_engine.find_similar_bugs(
        "Duplicate crash on WebSocket reconnect",
        candidates,
    )
    assert len(results) == 3
    for match in results:
        assert isinstance(match, SimilarBugMatch)
        assert math.isfinite(match.score)
        assert 0.0 <= match.score <= 1.0


def test_tied_scores_break_ties_deterministically_by_bug_id() -> None:
    candidates = [
        BugCandidate("bug-c", "Crash on export"),
        BugCandidate("bug-a", "Crash on export"),
        BugCandidate("bug-b", "Crash on export"),
    ]
    tfidf = _build_fitted_engine(candidates)
    sim_engine = BugSimilarityEngine(tfidf)

    results = sim_engine.find_similar_bugs("Crash on export", candidates, top_k=3)
    assert [m.bug_id for m in results] == ["bug-a", "bug-b", "bug-c"]
    assert results[0].score == results[1].score == results[2].score


def test_sparse_matrix_handling_and_precomputed_matrix_reuse() -> None:
    candidates = [
        BugCandidate("bug-1", "Error uploading PNG attachment over 5MB"),
        BugCandidate("bug-2", "Search query debounce misses trailing token"),
    ]
    tfidf = BugTfidfEngine()
    candidate_matrix = tfidf.fit_transform([c.description for c in candidates])
    assert issparse(candidate_matrix)

    sim_engine = BugSimilarityEngine(tfidf)
    query_vec = tfidf.transform_one("PNG attachment upload error")
    assert issparse(query_vec)

    sparse_scores = sim_engine.compute_sparse_similarities(query_vec, candidate_matrix)
    assert issparse(sparse_scores)
    assert isinstance(sparse_scores, csr_matrix)
    assert sparse_scores.shape == (1, 2)

    ranked = sim_engine.find_similar_bugs(
        "PNG attachment upload error",
        candidates,
        candidate_matrix=candidate_matrix,
    )
    assert ranked[0].bug_id == "bug-1"


def test_similarity_requires_fitted_engine_and_rejects_invalid_inputs() -> None:
    unfitted = BugTfidfEngine()
    sim_engine = BugSimilarityEngine(unfitted)

    with pytest.raises(VectorizerNotFittedError):
        sim_engine.find_similar_bugs("query", [BugCandidate("bug-1", "desc")])

    with pytest.raises(ValueError, match="cannot be empty"):
        BugCandidate("   ", "desc")

    fitted = _build_fitted_engine([BugCandidate("bug-1", "desc one")])
    ready_sim = BugSimilarityEngine(fitted, SimilarityConfig(top_k=3, min_similarity=0.0))

    with pytest.raises(ValueError, match="Duplicate candidate bug_id"):
        ready_sim.find_similar_bugs(
            "desc one",
            [BugCandidate("bug-1", "desc one"), BugCandidate("bug-1", "desc two")],
        )
