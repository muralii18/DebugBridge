"""Classification taxonomy definitions and synthetic dataset validation for Phase 7.2.1."""

from __future__ import annotations

import json
from collections import Counter
from dataclasses import dataclass
from pathlib import Path
from typing import Any

DEFAULT_CLASSIFICATION_DATASET_PATH = (
    Path(__file__).resolve().parent / "synthetic_classification_dataset.json"
)

ALLOWED_CATEGORIES: tuple[str, ...] = (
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

# Exact PostgreSQL CHECK / Zod enums observed in DebugBridge (Phase 5.1)
ALLOWED_SEVERITIES: tuple[str, ...] = ("critical", "high", "medium", "low")
ALLOWED_PRIORITIES: tuple[str, ...] = ("urgent", "high", "medium", "low")

ALLOWED_DIFFICULTIES: tuple[str, ...] = (
    "standard",
    "paraphrase",
    "technical_identifier",
    "stack_trace",
    "short_incomplete",
    "cross_category_overlap",
    "ambiguous",
)

CATEGORY_DESCRIPTIONS: dict[str, str] = {
    "authentication_authorization": (
        "Login, registration, password verification, JWT/refresh token lifecycle, "
        "CSRF checks, session revocation, and workspace/project role authorization."
    ),
    "api_backend_errors": (
        "Express REST handlers, request validation, HTTP 4xx/5xx controller failures, "
        "state-transition bugs, and server logic errors outside specific domains."
    ),
    "database_issues": (
        "PostgreSQL connectivity, pg.Pool management, SQL queries, transactions, "
        "constraint errors, migrations, soft-delete filtering, and trigger logic."
    ),
    "ui_frontend_issues": (
        "React component rendering, client state/routing, Tailwind CSS layout/overflow, "
        "form resets, stale dashboard state, and browser UI defects."
    ),
    "performance_issues": (
        "High latency, query/API timeouts under load, N+1 queries, missing indexes, "
        "memory leaks, UI lag, and throughput bottlenecks."
    ),
    "security_issues": (
        "Cross-workspace data leaks, XSS/HTML injection, secret/token/hash exposure, "
        "rate-limit bypass, privilege escalation, and insecure transport settings."
    ),
    "file_upload_storage": (
        "Multipart evidence uploads, MIME/magic-byte validation, file size limits, "
        "attachment storage paths, corrupted downloads, and file preview rendering."
    ),
    "realtime_communication": (
        "Socket.IO transport, debugging room join/leave, multi-tab presence, "
        "real-time chat delivery, typing indicators, and reconnect catch-up."
    ),
    "other_unclassified": (
        "Underspecified reports lacking domain signal, build/tooling/documentation issues, "
        "or out-of-taxonomy defects."
    ),
}


@dataclass(frozen=True)
class ClassificationExample:
    """Single labeled bug example in the synthetic classification dataset."""

    example_id: str
    title: str
    description: str
    expected_result: str | None
    actual_result: str | None
    category: str
    difficulty: str
    synthetic: bool
    severity: str | None = None
    priority: str | None = None
    rationale: str | None = None


@dataclass(frozen=True)
class ClassificationDataset:
    """Loaded synthetic classification dataset with metadata and labeled examples."""

    dataset_name: str
    version: str
    synthetic: bool
    severity_priority_included: bool
    examples: tuple[ClassificationExample, ...]


def load_classification_dataset(
    path: Path = DEFAULT_CLASSIFICATION_DATASET_PATH,
) -> ClassificationDataset:
    """Load and structurally validate the synthetic bug classification dataset."""
    raw: dict[str, Any] = json.loads(path.read_text(encoding="utf-8"))
    metadata = raw.get("metadata", {})

    if raw.get("synthetic") is not True or metadata.get("synthetic") is not True:
        raise ValueError("Classification dataset must be explicitly marked synthetic=True.")

    raw_examples = raw.get("examples")
    if not isinstance(raw_examples, list) or not raw_examples:
        raise ValueError("Classification dataset must include a non-empty 'examples' list.")

    seen_ids: set[str] = set()
    examples: list[ClassificationExample] = []

    for index, item in enumerate(raw_examples):
        if not isinstance(item, dict):
            raise ValueError(f"Example at index {index} must be a JSON object.")

        example_id = str(item.get("example_id", "")).strip()
        title = str(item.get("title", "")).strip()
        description = str(item.get("description", "")).strip()
        category = str(item.get("category", "")).strip()
        difficulty = str(item.get("difficulty", "")).strip()

        if not example_id:
            raise ValueError(f"Example at index {index} is missing 'example_id'.")
        if example_id in seen_ids:
            raise ValueError(f"Duplicate example_id detected: {example_id}")
        seen_ids.add(example_id)

        if not title:
            raise ValueError(f"Example {example_id} is missing non-empty 'title'.")
        if not description:
            raise ValueError(f"Example {example_id} is missing non-empty 'description'.")
        if item.get("synthetic") is not True:
            raise ValueError(f"Example {example_id} must explicitly set synthetic=true.")
        if category not in ALLOWED_CATEGORIES:
            raise ValueError(
                f"Example {example_id} has invalid category '{category}'."
            )
        if difficulty not in ALLOWED_DIFFICULTIES:
            raise ValueError(
                f"Example {example_id} has invalid difficulty '{difficulty}'."
            )

        severity = item.get("severity")
        if severity is not None and severity not in ALLOWED_SEVERITIES:
            raise ValueError(
                f"Example {example_id} has invalid severity '{severity}'."
            )

        priority = item.get("priority")
        if priority is not None and priority not in ALLOWED_PRIORITIES:
            raise ValueError(
                f"Example {example_id} has invalid priority '{priority}'."
            )

        expected_raw = item.get("expected_result")
        actual_raw = item.get("actual_result")
        rationale_raw = item.get("rationale")

        examples.append(
            ClassificationExample(
                example_id=example_id,
                title=title,
                description=description,
                expected_result=str(expected_raw).strip() if expected_raw else None,
                actual_result=str(actual_raw).strip() if actual_raw else None,
                category=category,
                difficulty=difficulty,
                synthetic=True,
                severity=severity,
                priority=priority,
                rationale=str(rationale_raw).strip() if rationale_raw else None,
            )
        )

    return ClassificationDataset(
        dataset_name=str(metadata.get("name", path.stem)),
        version=str(metadata.get("version", "1.0.0")),
        synthetic=True,
        severity_priority_included=bool(metadata.get("severity_priority_included", False)),
        examples=tuple(examples),
    )


def summarize_dataset(dataset: ClassificationDataset) -> dict[str, Any]:
    """Compute category and difficulty counts for reporting and validation."""
    category_counts = Counter(ex.category for ex in dataset.examples)
    difficulty_counts = Counter(ex.difficulty for ex in dataset.examples)
    return {
        "total_examples": len(dataset.examples),
        "synthetic": dataset.synthetic,
        "severity_priority_included": dataset.severity_priority_included,
        "categories": {cat: category_counts.get(cat, 0) for cat in ALLOWED_CATEGORIES},
        "difficulties": {diff: difficulty_counts.get(diff, 0) for diff in ALLOWED_DIFFICULTIES},
    }
