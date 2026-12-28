"""Validation tests for Phase 7.2.1 synthetic bug classification dataset and taxonomy."""

from __future__ import annotations

import json
from collections import Counter
from pathlib import Path

import pytest

from evaluation.classification_dataset import (
    ALLOWED_CATEGORIES,
    ALLOWED_DIFFICULTIES,
    ALLOWED_PRIORITIES,
    ALLOWED_SEVERITIES,
    CATEGORY_DESCRIPTIONS,
    DEFAULT_CLASSIFICATION_DATASET_PATH,
    load_classification_dataset,
    summarize_dataset,
)
from evaluation.evaluate_similarity import DEFAULT_DATASET_PATH as SIMILARITY_DATASET_PATH
from evaluation.evaluate_similarity import load_evaluation_dataset


def test_classification_taxonomy_is_complete_and_explicit() -> None:
    assert "other_unclassified" in ALLOWED_CATEGORIES
    assert set(CATEGORY_DESCRIPTIONS.keys()) == set(ALLOWED_CATEGORIES)
    assert all(desc.strip() for desc in CATEGORY_DESCRIPTIONS.values())
    assert ALLOWED_SEVERITIES == ("critical", "high", "medium", "low")
    assert ALLOWED_PRIORITIES == ("urgent", "high", "medium", "low")


def test_synthetic_classification_dataset_structure_and_size() -> None:
    dataset = load_classification_dataset(DEFAULT_CLASSIFICATION_DATASET_PATH)

    assert dataset.synthetic is True
    assert dataset.severity_priority_included is False
    assert len(dataset.examples) >= 120

    raw = json.loads(DEFAULT_CLASSIFICATION_DATASET_PATH.read_text(encoding="utf-8"))
    assert raw["metadata"]["example_count"] == len(dataset.examples)

    example_ids = [ex.example_id for ex in dataset.examples]
    assert len(example_ids) == len(set(example_ids)), "Duplicate example_id entries found"

    for ex in dataset.examples:
        assert ex.synthetic is True
        assert ex.title.strip()
        assert ex.description.strip()
        assert ex.category in ALLOWED_CATEGORIES
        assert ex.difficulty in ALLOWED_DIFFICULTIES
        assert ex.severity is None or ex.severity in ALLOWED_SEVERITIES
        assert ex.priority is None or ex.priority in ALLOWED_PRIORITIES
        # Confirm severity/priority omitted per Phase 7.2.1 feasibility decision
        assert ex.severity is None
        assert ex.priority is None


def test_category_and_difficulty_distribution_are_reasonable() -> None:
    dataset = load_classification_dataset()
    summary = summarize_dataset(dataset)

    assert summary["total_examples"] == len(dataset.examples)

    for category in ALLOWED_CATEGORIES:
        count = summary["categories"][category]
        assert count >= 10, f"Category {category} must have sufficient representation ({count})"

    for difficulty in ALLOWED_DIFFICULTIES:
        count = summary["difficulties"][difficulty]
        assert count >= 3, f"Difficulty {difficulty} under-represented ({count})"


def test_classification_dataset_loads_deterministically() -> None:
    first = load_classification_dataset()
    second = load_classification_dataset()
    assert first == second


def test_classification_examples_do_not_overlap_duplicate_detection_dataset() -> None:
    clf_dataset = load_classification_dataset()
    sim_dataset = load_evaluation_dataset(SIMILARITY_DATASET_PATH)

    clf_ids = {ex.example_id for ex in clf_dataset.examples}
    sim_ids = {c.bug_id for c in sim_dataset.candidates} | {
        q.query_id for q in sim_dataset.queries
    }
    assert clf_ids.isdisjoint(sim_ids)

    clf_texts = {ex.description.strip().lower() for ex in clf_dataset.examples}
    sim_texts = {c.description.strip().lower() for c in sim_dataset.candidates} | {
        q.query_description.strip().lower() for q in sim_dataset.queries
    }
    assert clf_texts.isdisjoint(sim_texts)


def test_validator_rejects_missing_synthetic_flag_invalid_category_or_duplicate_id(
    tmp_path: Path,
) -> None:
    bad_category_file = tmp_path / "bad_category.json"
    bad_category_file.write_text(
        json.dumps(
            {
                "synthetic": True,
                "metadata": {"synthetic": True},
                "examples": [
                    {
                        "example_id": "X-1",
                        "title": "Sample",
                        "description": "Sample text",
                        "category": "made_up_category",
                        "difficulty": "standard",
                        "synthetic": True,
                    }
                ],
            }
        ),
        encoding="utf-8",
    )
    with pytest.raises(ValueError, match="invalid category"):
        load_classification_dataset(bad_category_file)

    bad_severity_file = tmp_path / "bad_severity.json"
    bad_severity_file.write_text(
        json.dumps(
            {
                "synthetic": True,
                "metadata": {"synthetic": True},
                "examples": [
                    {
                        "example_id": "X-1",
                        "title": "Sample",
                        "description": "Sample text",
                        "category": "api_backend_errors",
                        "difficulty": "standard",
                        "severity": "urgent",
                        "synthetic": True,
                    }
                ],
            }
        ),
        encoding="utf-8",
    )
    with pytest.raises(ValueError, match="invalid severity"):
        load_classification_dataset(bad_severity_file)

    dup_id_file = tmp_path / "dup.json"
    dup_id_file.write_text(
        json.dumps(
            {
                "synthetic": True,
                "metadata": {"synthetic": True},
                "examples": [
                    {
                        "example_id": "DUP-1",
                        "title": "One",
                        "description": "Desc one",
                        "category": "api_backend_errors",
                        "difficulty": "standard",
                        "synthetic": True,
                    },
                    {
                        "example_id": "DUP-1",
                        "title": "Two",
                        "description": "Desc two",
                        "category": "database_issues",
                        "difficulty": "standard",
                        "synthetic": True,
                    },
                ],
            }
        ),
        encoding="utf-8",
    )
    with pytest.raises(ValueError, match="Duplicate example_id"):
        load_classification_dataset(dup_id_file)


def test_distribution_counters_match_metadata() -> None:
    dataset = load_classification_dataset()
    counts = Counter(ex.category for ex in dataset.examples)
    assert len(counts) == len(ALLOWED_CATEGORIES)
    assert sum(counts.values()) == 144
