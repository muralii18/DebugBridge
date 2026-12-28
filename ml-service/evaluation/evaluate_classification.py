"""Reproducible train/test evaluation and error analysis for bug classification (Phase 7.2.2)."""

from __future__ import annotations

import sys
from collections import Counter
from dataclasses import dataclass
from pathlib import Path

ML_SERVICE_ROOT = Path(__file__).resolve().parent.parent
if str(ML_SERVICE_ROOT) not in sys.path:
    sys.path.insert(0, str(ML_SERVICE_ROOT))

from sklearn.metrics import (  # noqa: E402
    accuracy_score,
    classification_report,
    confusion_matrix,
    f1_score,
    precision_score,
    recall_score,
)
from sklearn.model_selection import StratifiedKFold, train_test_split  # noqa: E402

from app.ml.classification_engine import (  # noqa: E402
    BUG_CATEGORIES,
    BugClassificationConfig,
    BugClassificationEngine,
    BugClassificationResult,
    compose_bug_classification_text,
)
from evaluation.classification_dataset import (  # noqa: E402
    ClassificationDataset,
    ClassificationExample,
    load_classification_dataset,
)


@dataclass(frozen=True)
class MisclassifiedItem:
    """Single misclassified or uncertain test example captured for error analysis."""

    example_id: str
    title: str
    difficulty: str
    true_category: str
    top_candidate_category: str | None
    predicted_category: str | None
    confidence: float
    status: str
    uncertainty_reason: str | None


@dataclass(frozen=True)
class ClassificationEvaluationReport:
    """Structured metrics and error-analysis summary from held-out evaluation."""

    dataset_name: str
    synthetic: bool
    train_size: int
    test_size: int
    random_state: int
    train_distribution: dict[str, int]
    test_distribution: dict[str, int]
    train_vocab_size: int
    train_cv_macro_f1: float
    accuracy: float
    top3_accuracy: float
    macro_precision: float
    macro_recall: float
    macro_f1: float
    weighted_f1: float
    confident_count: int
    uncertain_count: int
    confident_accuracy: float
    avg_confidence_correct: float
    avg_confidence_incorrect: float
    labels: tuple[str, ...]
    confusion: list[list[int]]
    report_text: str
    misclassified_items: tuple[MisclassifiedItem, ...]
    uncertain_items: tuple[MisclassifiedItem, ...]


def _run_training_cv(
    train_texts: list[str],
    train_labels: list[str],
    config: BugClassificationConfig,
) -> float:
    """Estimate macro F1 strictly within training folds (never touches test split)."""
    cv = StratifiedKFold(n_splits=5, shuffle=True, random_state=config.random_state)
    fold_f1s: list[float] = []
    for fit_idx, val_idx in cv.split(train_texts, train_labels):
        fold_texts = [train_texts[i] for i in fit_idx]
        fold_labels = [train_labels[i] for i in fit_idx]
        val_texts = [train_texts[i] for i in val_idx]
        val_labels = [train_labels[i] for i in val_idx]

        fold_engine = BugClassificationEngine(config=config)
        fold_engine.fit(fold_texts, fold_labels)
        fold_preds = [
            fold_engine.predict(text, top_k=len(BUG_CATEGORIES)).top_candidate_category
            or "other_unclassified"
            for text in val_texts
        ]
        fold_f1s.append(
            float(f1_score(val_labels, fold_preds, average="macro", zero_division=0))
        )
    return sum(fold_f1s) / len(fold_f1s)


def run_classification_evaluation(
    dataset: ClassificationDataset | None = None,
    *,
    test_size: float = 0.25,
    config: BugClassificationConfig | None = None,
) -> ClassificationEvaluationReport:
    """Split synthetic data stratified by category, train on train-only split, evaluate on test."""
    loaded = dataset or load_classification_dataset()
    cfg = config or BugClassificationConfig()

    examples: list[ClassificationExample] = list(loaded.examples)
    texts = [
        compose_bug_classification_text(
            title=ex.title,
            description=ex.description,
            expected_result=ex.expected_result,
            actual_result=ex.actual_result,
        )
        for ex in examples
    ]
    labels = [ex.category for ex in examples]

    idx_all = list(range(len(examples)))
    train_idx, test_idx = train_test_split(
        idx_all,
        test_size=test_size,
        random_state=cfg.random_state,
        stratify=labels,
    )

    train_texts = [texts[i] for i in train_idx]
    train_labels = [labels[i] for i in train_idx]
    test_examples = [examples[i] for i in test_idx]
    test_texts = [texts[i] for i in test_idx]
    test_labels = [labels[i] for i in test_idx]

    train_cv_macro_f1 = _run_training_cv(train_texts, train_labels, cfg)

    # Fit TF-IDF vocabulary and Logistic Regression strictly on training split
    engine = BugClassificationEngine(config=cfg)
    engine.fit(train_texts, train_labels)

    results: list[BugClassificationResult] = engine.predict_batch(
        test_texts, top_k=len(BUG_CATEGORIES)
    )
    top1_preds = [res.top_candidate_category or "other_unclassified" for res in results]

    top3_hits = sum(
        1
        for true_cat, res in zip(test_labels, results)
        if any(pred.category == true_cat for pred in res.predictions[:3])
    )
    top3_acc = top3_hits / len(test_labels)

    acc = float(accuracy_score(test_labels, top1_preds))
    macro_p = float(
        precision_score(
            test_labels,
            top1_preds,
            labels=list(BUG_CATEGORIES),
            average="macro",
            zero_division=0,
        )
    )
    macro_r = float(
        recall_score(
            test_labels,
            top1_preds,
            labels=list(BUG_CATEGORIES),
            average="macro",
            zero_division=0,
        )
    )
    macro_f1 = float(
        f1_score(
            test_labels,
            top1_preds,
            labels=list(BUG_CATEGORIES),
            average="macro",
            zero_division=0,
        )
    )
    weighted_f1 = float(
        f1_score(
            test_labels,
            top1_preds,
            labels=list(BUG_CATEGORIES),
            average="weighted",
            zero_division=0,
        )
    )

    cm = confusion_matrix(test_labels, top1_preds, labels=list(BUG_CATEGORIES)).tolist()
    report_str = str(
        classification_report(
            test_labels,
            top1_preds,
            labels=list(BUG_CATEGORIES),
            digits=4,
            zero_division=0,
        )
    )

    confident_pairs = [
        (true_cat, res.predicted_category)
        for true_cat, res in zip(test_labels, results)
        if not res.is_uncertain
    ]
    confident_acc = (
        sum(1 for t, p in confident_pairs if t == p) / len(confident_pairs)
        if confident_pairs
        else 0.0
    )

    correct_confs = [
        res.confidence
        for true_cat, top1, res in zip(test_labels, top1_preds, results)
        if top1 == true_cat
    ]
    incorrect_confs = [
        res.confidence
        for true_cat, top1, res in zip(test_labels, top1_preds, results)
        if top1 != true_cat
    ]

    misclassified: list[MisclassifiedItem] = []
    uncertain: list[MisclassifiedItem] = []
    for ex, res in zip(test_examples, results):
        item = MisclassifiedItem(
            example_id=ex.example_id,
            title=ex.title,
            difficulty=ex.difficulty,
            true_category=ex.category,
            top_candidate_category=res.top_candidate_category,
            predicted_category=res.predicted_category,
            confidence=res.confidence,
            status=res.status,
            uncertainty_reason=res.uncertainty_reason,
        )
        if (res.top_candidate_category or "") != ex.category:
            misclassified.append(item)
        if res.is_uncertain:
            uncertain.append(item)

    train_dist = Counter(train_labels)
    test_dist = Counter(test_labels)

    return ClassificationEvaluationReport(
        dataset_name=loaded.dataset_name,
        synthetic=loaded.synthetic,
        train_size=len(train_texts),
        test_size=len(test_texts),
        random_state=cfg.random_state,
        train_distribution={cat: train_dist.get(cat, 0) for cat in BUG_CATEGORIES},
        test_distribution={cat: test_dist.get(cat, 0) for cat in BUG_CATEGORIES},
        train_vocab_size=len(engine.tfidf_engine.vocabulary),
        train_cv_macro_f1=train_cv_macro_f1,
        accuracy=acc,
        top3_accuracy=top3_acc,
        macro_precision=macro_p,
        macro_recall=macro_r,
        macro_f1=macro_f1,
        weighted_f1=weighted_f1,
        confident_count=len(confident_pairs),
        uncertain_count=len(uncertain),
        confident_accuracy=confident_acc,
        avg_confidence_correct=(
            sum(correct_confs) / len(correct_confs) if correct_confs else 0.0
        ),
        avg_confidence_incorrect=(
            sum(incorrect_confs) / len(incorrect_confs) if incorrect_confs else 0.0
        ),
        labels=BUG_CATEGORIES,
        confusion=cm,
        report_text=report_str,
        misclassified_items=tuple(misclassified),
        uncertain_items=tuple(uncertain),
    )


def format_classification_report(report: ClassificationEvaluationReport) -> str:
    """Format metrics, split counts, confusion matrix, and error cases cleanly."""
    lines = [
        f"Dataset: {report.dataset_name} (synthetic={report.synthetic})",
        (
            f"Split (seed={report.random_state}): Train={report.train_size} examples | "
            f"Test={report.test_size} examples | Train TF-IDF vocab={report.train_vocab_size} features"
        ),
        f"Training-Only 5-Fold CV Macro F1: {report.train_cv_macro_f1:.4f}",
        "",
        "Category Split Distribution (Train / Test):",
    ]
    for cat in report.labels:
        lines.append(
            f"  - {cat:30s}: {report.train_distribution[cat]:2d} train / "
            f"{report.test_distribution[cat]:2d} test"
        )

    lines.extend(
        [
            "",
            "Held-Out Test Metrics (Top-1 Candidate Category):",
            f"  Accuracy          : {report.accuracy:.4f}",
            f"  Top-3 Accuracy    : {report.top3_accuracy:.4f}",
            f"  Macro Precision   : {report.macro_precision:.4f}",
            f"  Macro Recall      : {report.macro_recall:.4f}",
            f"  Macro F1-Score    : {report.macro_f1:.4f}",
            f"  Weighted F1-Score : {report.weighted_f1:.4f}",
            "",
            "Confidence & Uncertainty Summary:",
            f"  Confident predictions : {report.confident_count}/{report.test_size} "
            f"(accuracy on confident = {report.confident_accuracy:.4f})",
            f"  Uncertain predictions : {report.uncertain_count}/{report.test_size}",
            f"  Avg confidence (correct Top-1)   : {report.avg_confidence_correct:.4f}",
            f"  Avg confidence (incorrect Top-1) : {report.avg_confidence_incorrect:.4f}",
            "",
            "Per-Category Classification Report:",
            report.report_text.rstrip(),
            "",
            "Confusion Matrix (rows=true, cols=predicted; short codes C0..C8):",
        ]
    )

    short_headers = [f"C{i}" for i in range(len(report.labels))]
    lines.append("      " + " ".join(f"{h:>3s}" for h in short_headers))
    for i, (cat, row) in enumerate(zip(report.labels, report.confusion)):
        lines.append(
            f"C{i}   " + " ".join(f"{val:3d}" for val in row) + f"   ({cat})"
        )

    lines.extend(["", f"Incorrect Top-1 Predictions ({len(report.misclassified_items)}):"])
    if not report.misclassified_items:
        lines.append("  None")
    else:
        for item in report.misclassified_items:
            lines.append(
                f"  - {item.example_id} [{item.difficulty}] true={item.true_category} "
                f"pred={item.top_candidate_category} conf={item.confidence:.4f} "
                f"status={item.status} ({item.uncertainty_reason or 'ok'}) | {item.title}"
            )

    lines.extend(["", f"Uncertain Predictions ({len(report.uncertain_items)}):"])
    if not report.uncertain_items:
        lines.append("  None")
    else:
        for item in report.uncertain_items:
            lines.append(
                f"  - {item.example_id} [{item.difficulty}] true={item.true_category} "
                f"top={item.top_candidate_category} conf={item.confidence:.4f} "
                f"reason={item.uncertainty_reason} | {item.title}"
            )

    lines.extend(
        [
            "",
            "NOTE: Dataset contains 144 synthetic examples (36 held-out test cases). "
            "Metrics measure synthetic generalization only and do not represent real-world accuracy.",
        ]
    )
    return "\n".join(lines)


def main() -> int:
    report = run_classification_evaluation()
    print(format_classification_report(report))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
