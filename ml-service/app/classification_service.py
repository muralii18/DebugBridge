"""Lifecycle-managed bug classification service wrapper for FastAPI."""

from __future__ import annotations

import sys
import threading
from collections.abc import Callable
from pathlib import Path

ML_SERVICE_ROOT = Path(__file__).resolve().parent.parent
if str(ML_SERVICE_ROOT) not in sys.path:
    sys.path.insert(0, str(ML_SERVICE_ROOT))

from app.ml import (  # noqa: E402
    BugClassificationConfig,
    BugClassificationEngine,
    BugClassificationResult,
    compose_bug_classification_text,
)
from evaluation.classification_dataset import (  # noqa: E402
    ClassificationDataset,
    DEFAULT_CLASSIFICATION_DATASET_PATH,
    load_classification_dataset,
)


class ClassifierInitializationError(RuntimeError):
    """Raised when the bug classifier cannot be loaded or trained."""


class ClassifierPredictionError(RuntimeError):
    """Raised when bug category inference fails unexpectedly."""


class BugClassifierLifecycle:
    """Thread-safe, per-app lifecycle container holding one trained classification engine."""

    def __init__(
        self,
        *,
        dataset_loader: Callable[[], ClassificationDataset] | None = None,
        engine_factory: Callable[[], BugClassificationEngine] | None = None,
        config: BugClassificationConfig | None = None,
        trained_on_synthetic_data: bool = True,
    ) -> None:
        self._lock = threading.Lock()
        self._dataset_loader = dataset_loader or (
            lambda: load_classification_dataset(DEFAULT_CLASSIFICATION_DATASET_PATH)
        )
        self._engine_factory = engine_factory or (
            lambda: BugClassificationEngine(config=config or BugClassificationConfig())
        )
        self._trained_on_synthetic_data = trained_on_synthetic_data
        self._engine: BugClassificationEngine | None = None
        self._initialized = False
        self._initialization_failed = False

    @property
    def is_ready(self) -> bool:
        return self._engine is not None and self._engine.is_fitted and not self._initialization_failed

    @property
    def trained_on_synthetic_data(self) -> bool:
        return self._trained_on_synthetic_data

    def ensure_initialized(self) -> None:
        """Trains or prepares the classifier once per lifecycle without exposing internals."""
        if self._initialized:
            if self._initialization_failed or self._engine is None:
                raise ClassifierInitializationError(
                    "Bug classification service is currently unavailable."
                )
            return

        with self._lock:
            if self._initialized:
                if self._initialization_failed or self._engine is None:
                    raise ClassifierInitializationError(
                        "Bug classification service is currently unavailable."
                    )
                return

            try:
                engine = self._engine_factory()
                if not engine.is_fitted:
                    dataset = self._dataset_loader()
                    texts = [
                        compose_bug_classification_text(
                            title=ex.title,
                            description=ex.description,
                            expected_result=ex.expected_result,
                            actual_result=ex.actual_result,
                        )
                        for ex in dataset.examples
                    ]
                    labels = [ex.category for ex in dataset.examples]
                    engine.fit(texts, labels)
                    self._trained_on_synthetic_data = bool(dataset.synthetic)

                self._engine = engine
                self._initialized = True
                self._initialization_failed = False
            except Exception as exc:
                self._engine = None
                self._initialized = True
                self._initialization_failed = True
                raise ClassifierInitializationError(
                    "Bug classification service is currently unavailable."
                ) from exc

    def predict(
        self,
        *,
        title: str,
        description: str,
        expected_result: str | None = None,
        actual_result: str | None = None,
        top_k: int = 3,
    ) -> BugClassificationResult:
        """Composes bug text and runs inference cleanly through the initialized engine."""
        self.ensure_initialized()
        engine = self._engine
        if engine is None:
            raise ClassifierInitializationError(
                "Bug classification service is currently unavailable."
            )

        try:
            composed = compose_bug_classification_text(
                title=title,
                description=description,
                expected_result=expected_result,
                actual_result=actual_result,
            )
            return engine.predict(composed, top_k=top_k)
        except ClassifierInitializationError:
            raise
        except Exception as exc:
            raise ClassifierPredictionError(
                "Unable to process bug classification request."
            ) from exc
