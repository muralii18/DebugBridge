"""Machine learning preprocessing and vectorization utilities for DebugBridge."""

from app.ml.classification_engine import (
    BUG_CATEGORIES,
    BugClassificationConfig,
    BugClassificationEngine,
    BugClassificationResult,
    CategoryPrediction,
    ClassifierNotFittedError,
    InvalidClassificationDataError,
    compose_bug_classification_text,
)
from app.ml.similarity_engine import (
    BugCandidate,
    BugSimilarityEngine,
    SimilarBugMatch,
    SimilarityConfig,
)
from app.ml.text_preprocessing import preprocess_bug_text, preprocess_bug_texts
from app.ml.tfidf_engine import (
    BugTfidfEngine,
    EmptyCorpusError,
    TfidfConfig,
    VectorizerNotFittedError,
)

__all__ = [
    "BUG_CATEGORIES",
    "BugCandidate",
    "BugClassificationConfig",
    "BugClassificationEngine",
    "BugClassificationResult",
    "BugSimilarityEngine",
    "BugTfidfEngine",
    "CategoryPrediction",
    "ClassifierNotFittedError",
    "EmptyCorpusError",
    "InvalidClassificationDataError",
    "SimilarBugMatch",
    "SimilarityConfig",
    "TfidfConfig",
    "VectorizerNotFittedError",
    "compose_bug_classification_text",
    "preprocess_bug_text",
    "preprocess_bug_texts",
]
