"""Sparse cosine similarity scoring and project-scoped ranking for bug reports."""

from collections.abc import Iterable, Sequence
from dataclasses import dataclass
import math

from scipy.sparse import csr_matrix, issparse
from sklearn.metrics.pairwise import cosine_similarity

from app.ml.tfidf_engine import BugTfidfEngine, VectorizerNotFittedError

_FLOAT_DRIFT_EPSILON = 1e-12


@dataclass(frozen=True)
class BugCandidate:
    """Candidate bug report participating in similarity comparison."""

    bug_id: str
    description: str

    def __post_init__(self) -> None:
        if not isinstance(self.bug_id, str):
            raise TypeError(
                f"bug_id must be a string, got {type(self.bug_id).__name__}."
            )
        normalized_id = self.bug_id.strip()
        if not normalized_id:
            raise ValueError("bug_id cannot be empty.")
        object.__setattr__(self, "bug_id", normalized_id)

        if not isinstance(self.description, str):
            raise TypeError(
                f"description must be a string, got {type(self.description).__name__}."
            )


@dataclass(frozen=True)
class SimilarBugMatch:
    """Structured similarity result pairing a candidate bug ID with its cosine score."""

    bug_id: str
    score: float


def validate_top_k(top_k: int) -> int:
    """Validates that top_k is a strictly positive integer (excluding booleans)."""
    if isinstance(top_k, bool) or not isinstance(top_k, int):
        raise TypeError(f"top_k must be an integer, got {type(top_k).__name__}.")
    if top_k < 1:
        raise ValueError("top_k must be at least 1.")
    return top_k


def validate_min_similarity(min_similarity: float) -> float:
    """Validates that min_similarity is a finite number in [0.0, 1.0]."""
    if isinstance(min_similarity, bool) or not isinstance(min_similarity, (int, float)):
        raise TypeError(
            f"min_similarity must be numeric, got {type(min_similarity).__name__}."
        )
    value = float(min_similarity)
    if not math.isfinite(value):
        raise ValueError("min_similarity must be finite.")
    if value < 0.0 or value > 1.0:
        raise ValueError("min_similarity must be between 0.0 and 1.0.")
    return value


def _normalize_similarity_score(raw_value: float) -> float:
    """Clamps tiny floating-point rounding drift and verifies score bounds in [0.0, 1.0]."""
    value = float(raw_value)
    if not math.isfinite(value):
        raise ValueError("Computed similarity score is not finite.")
    if -_FLOAT_DRIFT_EPSILON <= value < 0.0:
        return 0.0
    if 1.0 < value <= 1.0 + _FLOAT_DRIFT_EPSILON:
        return 1.0
    if value < 0.0 or value > 1.0:
        return max(0.0, min(1.0, value))
    return value


@dataclass(frozen=True)
class SimilarityConfig:
    """Configurable ranking limits and minimum similarity filter.

    Note: ``min_similarity`` intentionally defaults to ``0.0`` rather than a hardcoded
    production duplicate cutoff; threshold tuning belongs to dedicated evaluation.
    """

    top_k: int = 5
    min_similarity: float = 0.0

    def __post_init__(self) -> None:
        validate_top_k(self.top_k)
        object.__setattr__(
            self, "min_similarity", validate_min_similarity(self.min_similarity)
        )


class BugSimilarityEngine:
    """Compares a target bug description against authorized project-scoped candidates.

    Uses a caller-supplied, already fitted ``BugTfidfEngine`` instance so vocabularies
    and corpora remain strictly isolated per workspace/project integration scope.
    """

    def __init__(
        self,
        tfidf_engine: BugTfidfEngine,
        default_config: SimilarityConfig | None = None,
    ) -> None:
        if not isinstance(tfidf_engine, BugTfidfEngine):
            raise TypeError("tfidf_engine must be an instance of BugTfidfEngine.")
        self.tfidf_engine = tfidf_engine
        self.default_config = default_config or SimilarityConfig()

    def compute_sparse_similarities(
        self,
        query_vector: csr_matrix,
        candidate_matrix: csr_matrix,
    ) -> csr_matrix:
        """Computes sparse cosine similarity (1 x N) without densifying TF-IDF matrices."""
        if not issparse(query_vector) or not issparse(candidate_matrix):
            raise TypeError(
                "query_vector and candidate_matrix must be SciPy sparse matrices."
            )

        q_csr = query_vector.tocsr()
        c_csr = candidate_matrix.tocsr()

        if q_csr.shape[0] != 1:
            raise ValueError("query_vector must contain exactly one row.")
        if q_csr.shape[1] != c_csr.shape[1]:
            raise ValueError(
                "query_vector and candidate_matrix must share the same vocabulary dimension."
            )
        if c_csr.shape[0] == 0:
            return csr_matrix((1, 0), dtype=float)

        similarity_sparse = cosine_similarity(q_csr, c_csr, dense_output=False)
        return similarity_sparse.tocsr()

    def find_similar_bugs(
        self,
        query_description: str,
        candidates: Sequence[BugCandidate] | Iterable[BugCandidate],
        *,
        exclude_bug_id: str | None = None,
        top_k: int | None = None,
        min_similarity: float | None = None,
        candidate_matrix: csr_matrix | None = None,
    ) -> list[SimilarBugMatch]:
        """Ranks candidate bugs by cosine similarity descending with deterministic tie-breaking.

        Future backend integration MUST filter ``candidates`` strictly to the authorized
        workspace and project before calling this method.
        """
        if not self.tfidf_engine.is_fitted:
            raise VectorizerNotFittedError(
                "tfidf_engine must be fitted before finding similar bugs."
            )
        if not isinstance(query_description, str):
            raise TypeError(
                f"query_description must be a string, got {type(query_description).__name__}."
            )
        if isinstance(candidates, (str, bytes)) or candidates is None:
            raise TypeError(
                "candidates must be a collection of BugCandidate instances."
            )
        if exclude_bug_id is not None and not isinstance(exclude_bug_id, str):
            raise TypeError(
                f"exclude_bug_id must be a string or None, got {type(exclude_bug_id).__name__}."
            )

        effective_top_k = (
            validate_top_k(top_k) if top_k is not None else self.default_config.top_k
        )
        effective_min_similarity = (
            validate_min_similarity(min_similarity)
            if min_similarity is not None
            else self.default_config.min_similarity
        )

        normalized_exclude = (
            exclude_bug_id.strip() if exclude_bug_id is not None else None
        )

        raw_candidates = list(candidates)
        seen_ids: set[str] = set()
        for item in raw_candidates:
            if not isinstance(item, BugCandidate):
                raise TypeError(
                    "Each candidate must be a BugCandidate instance."
                )
            if item.bug_id in seen_ids:
                raise ValueError(f"Duplicate candidate bug_id detected: {item.bug_id}")
            seen_ids.add(item.bug_id)

        if candidate_matrix is not None:
            if not issparse(candidate_matrix):
                raise TypeError("candidate_matrix must be a SciPy sparse matrix.")
            vocab_size = len(self.tfidf_engine.vocabulary)
            if candidate_matrix.shape != (len(raw_candidates), vocab_size):
                raise ValueError(
                    "candidate_matrix dimensions must match (len(candidates), vocabulary size)."
                )
            keep_indices = [
                idx
                for idx, item in enumerate(raw_candidates)
                if normalized_exclude is None or item.bug_id != normalized_exclude
            ]
            if not keep_indices:
                return []
            filtered_candidates = [raw_candidates[idx] for idx in keep_indices]
            effective_candidate_matrix = candidate_matrix.tocsr()[keep_indices]
        else:
            filtered_candidates = [
                item
                for item in raw_candidates
                if normalized_exclude is None or item.bug_id != normalized_exclude
            ]
            if not filtered_candidates:
                return []
            effective_candidate_matrix = self.tfidf_engine.transform(
                [item.description for item in filtered_candidates]
            )

        query_vec = self.tfidf_engine.transform_one(query_description)
        similarity_sparse = self.compute_sparse_similarities(
            query_vec, effective_candidate_matrix
        )

        # Build score lookup directly from sparse non-zero indices without densifying matrices
        nonzero_scores: dict[int, float] = {
            int(col_idx): _normalize_similarity_score(float(val))
            for col_idx, val in zip(similarity_sparse.indices, similarity_sparse.data)
        }

        matches: list[SimilarBugMatch] = []
        if effective_min_similarity > 0.0:
            for col_idx, score in nonzero_scores.items():
                if score >= effective_min_similarity:
                    matches.append(
                        SimilarBugMatch(
                            bug_id=filtered_candidates[col_idx].bug_id,
                            score=score,
                        )
                    )
        else:
            for col_idx, candidate in enumerate(filtered_candidates):
                score = nonzero_scores.get(col_idx, 0.0)
                matches.append(
                    SimilarBugMatch(
                        bug_id=candidate.bug_id,
                        score=score,
                    )
                )

        matches.sort(key=lambda m: (-m.score, m.bug_id))
        return matches[:effective_top_k]
