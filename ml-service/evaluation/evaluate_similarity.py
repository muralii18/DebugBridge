"""Reproducible similarity threshold and ranking evaluation for DebugBridge ML."""

from __future__ import annotations

import json
import sys
from dataclasses import dataclass
from pathlib import Path

ML_SERVICE_ROOT = Path(__file__).resolve().parent.parent
if str(ML_SERVICE_ROOT) not in sys.path:
    sys.path.insert(0, str(ML_SERVICE_ROOT))

from app.ml import (  # noqa: E402
    BugCandidate,
    BugSimilarityEngine,
    BugTfidfEngine,
    SimilarityConfig,
    TfidfConfig,
)

DEFAULT_DATASET_PATH = Path(__file__).resolve().parent / "synthetic_bug_dataset.json"
DEFAULT_THRESHOLDS: tuple[float, ...] = (0.15, 0.25, 0.35, 0.45, 0.55, 0.65, 0.75)
DEFAULT_TOP_K_VALUES: tuple[int, ...] = (1, 3, 5)


@dataclass(frozen=True)
class EvaluationQuery:
    """Single query bug and its expected positive candidate bug IDs."""

    query_id: str
    category: str
    query_description: str
    positive_bug_ids: frozenset[str]


@dataclass(frozen=True)
class EvaluationDataset:
    """Structured synthetic dataset for reproducible similarity evaluation."""

    dataset_name: str
    synthetic: bool
    candidates: tuple[BugCandidate, ...]
    queries: tuple[EvaluationQuery, ...]


@dataclass(frozen=True)
class ThresholdMetrics:
    """Binary classification metrics aggregated across all (query, candidate) pairs."""

    threshold: float
    tp: int
    fp: int
    tn: int
    fn: int
    precision: float
    recall: float
    f1: float
    fpr: float
    fnr: float


@dataclass(frozen=True)
class RankingMetrics:
    """Un-thresholded Top-K and Mean Reciprocal Rank metrics across all queries."""

    k: int
    recall_at_k: float
    precision_at_k: float
    hit_at_k: float


@dataclass(frozen=True)
class EvaluationReport:
    """Complete evaluation output combining threshold sweeps and ranking metrics."""

    dataset_name: str
    synthetic: bool
    candidate_count: int
    query_count: int
    total_pairs: int
    total_positives: int
    total_negatives: int
    threshold_metrics: tuple[ThresholdMetrics, ...]
    ranking_metrics: tuple[RankingMetrics, ...]
    mrr: float


def load_evaluation_dataset(path: Path = DEFAULT_DATASET_PATH) -> EvaluationDataset:
    """Load and validate the synthetic bug similarity evaluation JSON dataset."""
    raw = json.loads(path.read_text(encoding="utf-8"))

    candidates = tuple(
        BugCandidate(
            bug_id=str(item["bug_id"]),
            description=str(item["description"]),
        )
        for item in raw["candidates"]
    )
    candidate_ids = {c.bug_id for c in candidates}

    queries: list[EvaluationQuery] = []
    for item in raw["queries"]:
        pos_ids = frozenset(str(pid) for pid in item["positive_bug_ids"])
        missing = pos_ids - candidate_ids
        if missing:
            raise ValueError(
                f"Query {item['query_id']} references unknown positive bug IDs: {sorted(missing)}"
            )
        queries.append(
            EvaluationQuery(
                query_id=str(item["query_id"]),
                category=str(item["category"]),
                query_description=str(item["query_description"]),
                positive_bug_ids=pos_ids,
            )
        )

    return EvaluationDataset(
        dataset_name=str(raw.get("dataset_name", path.stem)),
        synthetic=bool(raw.get("synthetic", True)),
        candidates=candidates,
        queries=tuple(queries),
    )


def _safe_divide(numerator: float, denominator: float) -> float:
    return numerator / denominator if denominator > 0 else 0.0


def run_evaluation(
    dataset: EvaluationDataset,
    thresholds: tuple[float, ...] = DEFAULT_THRESHOLDS,
    top_k_values: tuple[int, ...] = DEFAULT_TOP_K_VALUES,
) -> EvaluationReport:
    """Evaluate existing BugTfidfEngine and BugSimilarityEngine across thresholds and K."""
    if not dataset.candidates:
        raise ValueError("Evaluation dataset must include at least one candidate.")
    if not dataset.queries:
        raise ValueError("Evaluation dataset must include at least one query.")

    tfidf_engine = BugTfidfEngine(TfidfConfig())
    candidate_matrix = tfidf_engine.fit_transform(
        [candidate.description for candidate in dataset.candidates]
    )
    similarity_engine = BugSimilarityEngine(
        tfidf_engine=tfidf_engine,
        default_config=SimilarityConfig(
            top_k=len(dataset.candidates),
            min_similarity=0.0,
        ),
    )

    # Precompute full ranked score maps per query using the single fitted corpus matrix.
    query_scores: list[tuple[EvaluationQuery, list[str], dict[str, float]]] = []
    for query in dataset.queries:
        matches = similarity_engine.find_similar_bugs(
            query_description=query.query_description,
            candidates=dataset.candidates,
            top_k=len(dataset.candidates),
            min_similarity=0.0,
            candidate_matrix=candidate_matrix,
        )
        ranked_ids = [match.bug_id for match in matches]
        score_map = {match.bug_id: match.score for match in matches}
        query_scores.append((query, ranked_ids, score_map))

    candidate_ids = [candidate.bug_id for candidate in dataset.candidates]
    total_pairs = len(dataset.queries) * len(dataset.candidates)
    total_positives = sum(len(q.positive_bug_ids) for q in dataset.queries)
    total_negatives = total_pairs - total_positives

    threshold_results: list[ThresholdMetrics] = []
    for threshold in thresholds:
        tp = fp = tn = fn = 0
        for query, _, score_map in query_scores:
            for cid in candidate_ids:
                predicted_pos = score_map.get(cid, 0.0) >= threshold
                actual_pos = cid in query.positive_bug_ids
                if predicted_pos and actual_pos:
                    tp += 1
                elif predicted_pos and not actual_pos:
                    fp += 1
                elif not predicted_pos and not actual_pos:
                    tn += 1
                else:
                    fn += 1

        precision = _safe_divide(tp, tp + fp)
        recall = _safe_divide(tp, tp + fn)
        f1 = _safe_divide(2 * precision * recall, precision + recall)
        fpr = _safe_divide(fp, fp + tn)
        fnr = _safe_divide(fn, fn + tp)
        threshold_results.append(
            ThresholdMetrics(
                threshold=threshold,
                tp=tp,
                fp=fp,
                tn=tn,
                fn=fn,
                precision=precision,
                recall=recall,
                f1=f1,
                fpr=fpr,
                fnr=fnr,
            )
        )

    ranking_results: list[RankingMetrics] = []
    for k in top_k_values:
        recalls: list[float] = []
        precisions: list[float] = []
        hits: list[float] = []
        for query, ranked_ids, _ in query_scores:
            top_ids = ranked_ids[:k]
            hits_in_k = sum(1 for cid in top_ids if cid in query.positive_bug_ids)
            if query.positive_bug_ids:
                recalls.append(hits_in_k / len(query.positive_bug_ids))
                hits.append(1.0 if hits_in_k > 0 else 0.0)
            precisions.append(hits_in_k / k if k > 0 else 0.0)

        ranking_results.append(
            RankingMetrics(
                k=k,
                recall_at_k=_safe_divide(sum(recalls), len(recalls)),
                precision_at_k=_safe_divide(sum(precisions), len(precisions)),
                hit_at_k=_safe_divide(sum(hits), len(hits)),
            )
        )

    reciprocal_ranks: list[float] = []
    for query, ranked_ids, _ in query_scores:
        if not query.positive_bug_ids:
            continue
        rr = 0.0
        for rank, cid in enumerate(ranked_ids, start=1):
            if cid in query.positive_bug_ids:
                rr = 1.0 / rank
                break
        reciprocal_ranks.append(rr)

    return EvaluationReport(
        dataset_name=dataset.dataset_name,
        synthetic=dataset.synthetic,
        candidate_count=len(dataset.candidates),
        query_count=len(dataset.queries),
        total_pairs=total_pairs,
        total_positives=total_positives,
        total_negatives=total_negatives,
        threshold_metrics=tuple(threshold_results),
        ranking_metrics=tuple(ranking_results),
        mrr=_safe_divide(sum(reciprocal_ranks), len(reciprocal_ranks)),
    )


def format_report(report: EvaluationReport) -> str:
    """Format the evaluation report as readable plain-text tables."""
    lines = [
        f"Dataset: {report.dataset_name} (synthetic={report.synthetic})",
        (
            f"Corpus: {report.candidate_count} candidates | {report.query_count} queries | "
            f"{report.total_pairs} pairs ({report.total_positives} positives, "
            f"{report.total_negatives} negatives)"
        ),
        "",
        "Threshold Sweep:",
        "Threshold |  TP |  FP |  TN |  FN | Precision | Recall |    F1 |   FPR |   FNR",
        "----------+-----+-----+-----+-----+-----------+--------+-------+-------+------",
    ]
    for m in report.threshold_metrics:
        lines.append(
            f"   {m.threshold:0.2f}   | {m.tp:3d} | {m.fp:3d} | {m.tn:3d} | {m.fn:3d} | "
            f"   {m.precision:0.4f} | {m.recall:0.4f} | {m.f1:0.4f} | {m.fpr:0.4f} | {m.fnr:0.4f}"
        )

    lines.extend(
        [
            "",
            f"Ranking Metrics (Un-thresholded TF-IDF Cosine Ranking, MRR = {report.mrr:.4f}):",
            "  K | Recall@K | Precision@K | Hit@K",
            "----+----------+-------------+-------",
        ]
    )
    for r in report.ranking_metrics:
        lines.append(
            f" {r.k:2d} |   {r.recall_at_k:0.4f} |      {r.precision_at_k:0.4f} | {r.hit_at_k:0.4f}"
        )
    return "\n".join(lines)


def main() -> int:
    dataset = load_evaluation_dataset()
    report = run_evaluation(dataset)
    print(format_report(report))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
