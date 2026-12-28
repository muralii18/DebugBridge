"""Reusable TF-IDF vectorization engine scoped per corpus instance."""

from collections.abc import Iterable, Sequence
from dataclasses import dataclass

from scipy.sparse import csr_matrix
from sklearn.feature_extraction.text import TfidfVectorizer

from app.ml.text_preprocessing import preprocess_bug_text, preprocess_bug_texts


class VectorizerNotFittedError(RuntimeError):
    """Raised when transform or vocabulary access is attempted before fitting."""


class EmptyCorpusError(ValueError):
    """Raised when fitting is attempted on an empty or unusable text corpus."""


@dataclass(frozen=True)
class TfidfConfig:
    """Explicit configuration for bug report TF-IDF vectorization."""

    ngram_range: tuple[int, int] = (1, 2)
    max_features: int | None = 10_000
    min_df: int | float = 1
    max_df: int | float = 1.0
    sublinear_tf: bool = True
    token_pattern: str = r"(?u)\b\w\w+\b"

    def __post_init__(self) -> None:
        if (
            not isinstance(self.ngram_range, tuple)
            or len(self.ngram_range) != 2
            or self.ngram_range[0] < 1
            or self.ngram_range[1] < self.ngram_range[0]
        ):
            raise ValueError(
                "ngram_range must be a (min_n, max_n) tuple with 1 <= min_n <= max_n."
            )
        if self.max_features is not None and self.max_features < 1:
            raise ValueError("max_features must be None or a positive integer.")


class BugTfidfEngine:
    """Converts preprocessed bug descriptions into sparse TF-IDF feature matrices.

    Each instance encapsulates its own fitted ``TfidfVectorizer`` vocabulary so
    separate projects or workspaces never share or leak fitted corpora.
    """

    def __init__(self, config: TfidfConfig | None = None) -> None:
        self.config = config or TfidfConfig()
        self._vectorizer: TfidfVectorizer | None = None

    @property
    def is_fitted(self) -> bool:
        return self._vectorizer is not None

    @property
    def vocabulary(self) -> dict[str, int]:
        if self._vectorizer is None:
            raise VectorizerNotFittedError(
                "TF-IDF vectorizer must be fitted before accessing vocabulary."
            )
        return dict(self._vectorizer.vocabulary_)

    @property
    def feature_names(self) -> list[str]:
        if self._vectorizer is None:
            raise VectorizerNotFittedError(
                "TF-IDF vectorizer must be fitted before accessing feature names."
            )
        return list(self._vectorizer.get_feature_names_out())

    def _build_vectorizer(self) -> TfidfVectorizer:
        return TfidfVectorizer(
            lowercase=False,
            stop_words=None,
            ngram_range=self.config.ngram_range,
            max_features=self.config.max_features,
            min_df=self.config.min_df,
            max_df=self.config.max_df,
            sublinear_tf=self.config.sublinear_tf,
            token_pattern=self.config.token_pattern,
            norm="l2",
        )

    def _prepare_training_corpus(self, documents: Iterable[str]) -> list[str]:
        cleaned = preprocess_bug_texts(documents)
        if len(cleaned) == 0:
            raise EmptyCorpusError(
                "Cannot fit TF-IDF vectorizer on an empty document collection."
            )
        if not any(doc for doc in cleaned):
            raise EmptyCorpusError(
                "Cannot fit TF-IDF vectorizer: all documents are empty after preprocessing."
            )
        return cleaned

    def fit(self, documents: Sequence[str] | Iterable[str]) -> "BugTfidfEngine":
        """Preprocesses and fits the TF-IDF vocabulary on a complete document collection."""
        cleaned = self._prepare_training_corpus(documents)
        vectorizer = self._build_vectorizer()
        try:
            vectorizer.fit(cleaned)
        except ValueError as exc:
            raise EmptyCorpusError(
                "Cannot fit TF-IDF vectorizer: corpus produced an empty vocabulary."
            ) from exc

        self._vectorizer = vectorizer
        return self

    def fit_transform(self, documents: Sequence[str] | Iterable[str]) -> csr_matrix:
        """Fits the TF-IDF vocabulary and returns a sparse CSR TF-IDF matrix."""
        cleaned = self._prepare_training_corpus(documents)
        vectorizer = self._build_vectorizer()
        try:
            matrix = vectorizer.fit_transform(cleaned)
        except ValueError as exc:
            raise EmptyCorpusError(
                "Cannot fit TF-IDF vectorizer: corpus produced an empty vocabulary."
            ) from exc

        self._vectorizer = vectorizer
        return matrix.tocsr()

    def transform(self, documents: Sequence[str] | Iterable[str]) -> csr_matrix:
        """Transforms bug descriptions into a sparse CSR matrix using the fitted vocabulary."""
        if self._vectorizer is None:
            raise VectorizerNotFittedError(
                "TF-IDF vectorizer must be fitted before calling transform."
            )

        cleaned = preprocess_bug_texts(documents)
        if len(cleaned) == 0:
            return csr_matrix((0, len(self._vectorizer.vocabulary_)), dtype=float)

        matrix = self._vectorizer.transform(cleaned)
        return matrix.tocsr()

    def transform_one(self, description: str) -> csr_matrix:
        """Preprocesses and transforms a single bug description using the fitted vocabulary."""
        if not isinstance(description, str):
            raise TypeError(
                f"Bug description must be a string, got {type(description).__name__}."
            )
        cleaned = preprocess_bug_text(description)
        if self._vectorizer is None:
            raise VectorizerNotFittedError(
                "TF-IDF vectorizer must be fitted before calling transform_one."
            )
        return self._vectorizer.transform([cleaned]).tocsr()
