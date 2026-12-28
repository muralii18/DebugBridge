"""Supervised bug category classification engine using TF-IDF + Logistic Regression."""

from __future__ import annotations

import math
from collections import Counter
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from typing import Literal

from scipy.sparse import csr_matrix
from sklearn.linear_model import LogisticRegression

from app.ml.text_preprocessing import preprocess_bug_text
from app.ml.tfidf_engine import BugTfidfEngine, TfidfConfig

BUG_CATEGORIES: tuple[str, ...] = (
    "authentication_authorization",
    "api_backend_errors",
    "database_issues",
    "ui_frontend_issues",
    "performance_issues",
    "security_issues",
    "file_upload_storage",
    "realtime_communication",
    "other_unclassified",
)

_BUG_CATEGORY_SET = frozenset(BUG_CATEGORIES)


class ClassifierNotFittedError(RuntimeError):
    """Raised when prediction or inspection is attempted before training."""


class InvalidClassificationDataError(ValueError):
    """Raised when training texts, labels, or counts are invalid or insufficient."""


@dataclass(frozen=True)
class BugClassificationConfig:
    """Explicit configuration for TF-IDF + LogisticRegression bug classification."""

    top_k: int = 3
    confidence_threshold: float = 0.15
    min_margin: float = 0.015
    alpha: float = 1.0
    max_iter: int = 1000
    class_weight: Literal["balanced"] | None = "balanced"
    random_state: int = 42
    min_examples_per_class: int = 2

    def __post_init__(self) -> None:
        if isinstance(self.top_k, bool) or not isinstance(self.top_k, int):
            raise ValueError("top_k must be an integer.")
        if self.top_k < 1 or self.top_k > len(BUG_CATEGORIES):
            raise ValueError(
                f"top_k must be between 1 and {len(BUG_CATEGORIES)}."
            )

        if (
            isinstance(self.confidence_threshold, bool)
            or not isinstance(self.confidence_threshold, (int, float))
            or not math.isfinite(float(self.confidence_threshold))
            or float(self.confidence_threshold) < 0.0
            or float(self.confidence_threshold) > 1.0
        ):
            raise ValueError("confidence_threshold must be a finite float in [0.0, 1.0].")

        if (
            isinstance(self.min_margin, bool)
            or not isinstance(self.min_margin, (int, float))
            or not math.isfinite(float(self.min_margin))
            or float(self.min_margin) < 0.0
            or float(self.min_margin) > 1.0
        ):
            raise ValueError("min_margin must be a finite float in [0.0, 1.0].")

        if (
            isinstance(self.alpha, bool)
            or not isinstance(self.alpha, (int, float))
            or not math.isfinite(float(self.alpha))
            or float(self.alpha) <= 0.0
        ):
            raise ValueError("alpha must be a finite positive number.")

        if isinstance(self.max_iter, bool) or not isinstance(self.max_iter, int) or self.max_iter < 1:
            raise ValueError("max_iter must be a positive integer.")

        if self.class_weight not in (None, "balanced"):
            raise ValueError("class_weight must be None or 'balanced'.")

        if isinstance(self.random_state, bool) or not isinstance(self.random_state, int):
            raise ValueError("random_state must be an integer.")

        if (
            isinstance(self.min_examples_per_class, bool)
            or not isinstance(self.min_examples_per_class, int)
            or self.min_examples_per_class < 2
        ):
            raise ValueError("min_examples_per_class must be an integer >= 2.")


@dataclass(frozen=True)
class CategoryPrediction:
    """Single ranked bug category prediction with calibrated probability."""

    category: str
    confidence: float


@dataclass(frozen=True)
class BugClassificationResult:
    """Structured prediction result supporting explicit low-confidence uncertainty."""

    status: Literal["classified", "uncertain"]
    is_uncertain: bool
    uncertainty_reason: str | None
    predicted_category: str | None
    top_candidate_category: str | None
    confidence: float
    predictions: tuple[CategoryPrediction, ...]


def compose_bug_classification_text(
    title: str = "",
    description: str = "",
    expected_result: str | None = None,
    actual_result: str | None = None,
) -> str:
    """Combine bug report text fields deterministically into one document string."""
    parts: list[str] = []
    for value in (title, description, expected_result, actual_result):
        if value is None:
            continue
        if not isinstance(value, str):
            raise TypeError(
                f"Bug text fields must be strings or None, got {type(value).__name__}."
            )
        stripped = value.strip()
        if stripped:
            parts.append(stripped)
    return "\n".join(parts)


class BugClassificationEngine:
    """Independent TF-IDF + LogisticRegression classifier scoped per instance."""

    def __init__(
        self,
        config: BugClassificationConfig | None = None,
        tfidf_config: TfidfConfig | None = None,
        tfidf_engine: BugTfidfEngine | None = None,
    ) -> None:
        self.config = config or BugClassificationConfig()
        self._tfidf_engine = tfidf_engine or BugTfidfEngine(tfidf_config or TfidfConfig())
        self._classifier: LogisticRegression | None = None
        self._classes: tuple[str, ...] = ()

    @property
    def is_fitted(self) -> bool:
        return self._classifier is not None and self._tfidf_engine.is_fitted

    @property
    def trained_categories(self) -> tuple[str, ...]:
        if not self.is_fitted:
            raise ClassifierNotFittedError(
                "Classification engine must be fitted before inspecting categories."
            )
        return self._classes

    @property
    def tfidf_engine(self) -> BugTfidfEngine:
        return self._tfidf_engine

    def fit(
        self,
        descriptions: Sequence[str] | Iterable[str],
        labels: Sequence[str] | Iterable[str],
    ) -> "BugClassificationEngine":
        """Fits TF-IDF vocabulary strictly on training texts and trains LogisticRegression."""
        if descriptions is None or isinstance(descriptions, (str, bytes)):
            raise TypeError("descriptions must be a collection of strings.")
        if labels is None or isinstance(labels, (str, bytes)):
            raise TypeError("labels must be a collection of strings.")

        text_list = list(descriptions)
        label_list = list(labels)

        if not text_list or not label_list:
            raise InvalidClassificationDataError(
                "Cannot train classifier on empty descriptions or labels."
            )
        if len(text_list) != len(label_list):
            raise InvalidClassificationDataError(
                f"descriptions length ({len(text_list)}) must match labels length ({len(label_list)})."
            )

        cleaned_texts: list[str] = []
        valid_labels: list[str] = []
        for idx, (raw_text, raw_label) in enumerate(zip(text_list, label_list)):
            if not isinstance(raw_text, str):
                raise TypeError(
                    f"Training description at index {idx} must be a string, got {type(raw_text).__name__}."
                )
            if not isinstance(raw_label, str):
                raise TypeError(
                    f"Training label at index {idx} must be a string, got {type(raw_label).__name__}."
                )

            normalized_label = raw_label.strip()
            if normalized_label not in _BUG_CATEGORY_SET:
                raise InvalidClassificationDataError(
                    f"Unsupported bug category '{raw_label}' at index {idx}."
                )

            preprocessed = preprocess_bug_text(raw_text)
            if not preprocessed:
                raise InvalidClassificationDataError(
                    f"Training description at index {idx} is empty after preprocessing."
                )

            cleaned_texts.append(preprocessed)
            valid_labels.append(normalized_label)

        label_counts = Counter(valid_labels)
        if len(label_counts) < 2:
            raise InvalidClassificationDataError(
                "At least 2 distinct bug categories are required to train a classifier."
            )

        too_small = {
            cat: count
            for cat, count in sorted(label_counts.items())
            if count < self.config.min_examples_per_class
        }
        if too_small:
            raise InvalidClassificationDataError(
                f"Insufficient training examples (min {self.config.min_examples_per_class} per class): {too_small}"
            )

        # Fit TF-IDF ONLY on training descriptions inside this engine instance
        train_matrix: csr_matrix = self._tfidf_engine.fit_transform(cleaned_texts)

        classifier = LogisticRegression(
            alpha=float(self.config.alpha),
            max_iter=self.config.max_iter,
            class_weight=self.config.class_weight,
            random_state=self.config.random_state,
            solver="lbfgs",
        )
        classifier.fit(train_matrix, valid_labels)

        self._classifier = classifier
        self._classes = tuple(str(c) for c in classifier.classes_)
        return self

    def _validate_top_k(self, top_k: int | None) -> int:
        if top_k is None:
            return min(self.config.top_k, len(self._classes))
        if isinstance(top_k, bool) or not isinstance(top_k, int):
            raise ValueError("top_k must be an integer.")
        if top_k < 1 or top_k > len(BUG_CATEGORIES):
            raise ValueError(
                f"top_k must be between 1 and {len(BUG_CATEGORIES)}."
            )
        return min(top_k, len(self._classes))

    def predict(
        self,
        description: str,
        *,
        top_k: int | None = None,
        confidence_threshold: float | None = None,
    ) -> BugClassificationResult:
        """Predicts ranked bug categories for a single description with uncertainty gating."""
        if not self.is_fitted or self._classifier is None:
            raise ClassifierNotFittedError(
                "Classification engine must be fitted before calling predict."
            )
        if not isinstance(description, str):
            raise TypeError(
                f"Bug description must be a string, got {type(description).__name__}."
            )

        effective_top_k = self._validate_top_k(top_k)
        if confidence_threshold is None:
            threshold = self.config.confidence_threshold
        else:
            if (
                isinstance(confidence_threshold, bool)
                or not isinstance(confidence_threshold, (int, float))
            ):
                raise ValueError("confidence_threshold must be a finite float in [0.0, 1.0].")
            threshold = float(confidence_threshold)
            if not math.isfinite(threshold) or threshold < 0.0 or threshold > 1.0:
                raise ValueError("confidence_threshold must be a finite float in [0.0, 1.0].")

        cleaned = preprocess_bug_text(description)
        if not cleaned:
            return BugClassificationResult(
                status="uncertain",
                is_uncertain=True,
                uncertainty_reason="empty_input",
                predicted_category=None,
                top_candidate_category=None,
                confidence=0.0,
                predictions=(),
            )

        vector: csr_matrix = self._tfidf_engine.transform_one(description)
        if vector.nnz == 0:
            return BugClassificationResult(
                status="uncertain",
                is_uncertain=True,
                uncertainty_reason="no_known_tokens",
                predicted_category=None,
                top_candidate_category=None,
                confidence=0.0,
                predictions=(),
            )

        raw_probs = self._classifier.predict_proba(vector)[0]
        scored: list[tuple[str, float]] = []
        for cat, prob in zip(self._classes, raw_probs):
            val = float(prob)
            if not math.isfinite(val):
                val = 0.0
            val = min(1.0, max(0.0, val))
            scored.append((cat, val))

        # Deterministic descending sort by probability, breaking exact ties by category name
        scored.sort(key=lambda item: (-item[1], item[0]))

        top_category, top_confidence = scored[0]
        second_confidence = scored[1][1] if len(scored) > 1 else 0.0

        uncertainty_reason: str | None = None
        if top_confidence < threshold:
            uncertainty_reason = "below_confidence_threshold"
        elif (top_confidence - second_confidence) < self.config.min_margin:
            uncertainty_reason = "low_margin"

        is_uncertain = uncertainty_reason is not None
        ranked_predictions = tuple(
            CategoryPrediction(category=cat, confidence=score)
            for cat, score in scored[:effective_top_k]
        )

        return BugClassificationResult(
            status="uncertain" if is_uncertain else "classified",
            is_uncertain=is_uncertain,
            uncertainty_reason=uncertainty_reason,
            predicted_category=None if is_uncertain else top_category,
            top_candidate_category=top_category,
            confidence=top_confidence,
            predictions=ranked_predictions,
        )

    def predict_batch(
        self,
        descriptions: Sequence[str] | Iterable[str],
        *,
        top_k: int | None = None,
        confidence_threshold: float | None = None,
    ) -> list[BugClassificationResult]:
        """Predicts bug categories for a collection of descriptions."""
        if not self.is_fitted:
            raise ClassifierNotFittedError(
                "Classification engine must be fitted before calling predict_batch."
            )
        if descriptions is None or isinstance(descriptions, (str, bytes)):
            raise TypeError("descriptions must be a collection of strings.")
        return [
            self.predict(
                desc,
                top_k=top_k,
                confidence_threshold=confidence_threshold,
            )
            for desc in descriptions
        ]
