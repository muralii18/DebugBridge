import math
from typing import Any, Literal
from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.ml import BUG_CATEGORIES


class ServiceInfoResponse(BaseModel):
    """Metadata returned by the root service discovery endpoint."""

    service: str
    version: str
    status: Literal["running"]
    environment: str
    health_endpoint: str = "/health"
    docs_endpoint: str = "/docs"


class HealthResponse(BaseModel):
    """Health status payload returned by GET /health."""

    status: Literal["ok"]
    service: str
    version: str
    environment: str
    uptime_seconds: float = Field(..., ge=0.0)
    timestamp: str


class ErrorResponse(BaseModel):
    """Consistent JSON error payload for HTTP and validation failures."""

    status: Literal["error"] = "error"
    code: str
    message: str
    details: list[dict[str, Any]] | None = None


class SimilarityCandidateInput(BaseModel):
    """Candidate bug item submitted by an authorized backend project query."""

    bug_id: str = Field(..., min_length=1, max_length=128)
    description: str = Field(..., max_length=50_000)

    @field_validator("bug_id")
    @classmethod
    def validate_non_empty_bug_id(cls, value: str) -> str:
        trimmed = value.strip()
        if not trimmed:
            raise ValueError("bug_id cannot be empty.")
        return trimmed


class SimilaritySearchRequest(BaseModel):
    """Request payload for TF-IDF + cosine similarity ranking within a project scope."""

    query_description: str = Field(..., max_length=50_000)
    candidates: list[SimilarityCandidateInput] = Field(default_factory=list)
    exclude_bug_id: str | None = Field(default=None, max_length=128)
    top_k: int = Field(default=5, ge=1, le=50)
    min_similarity: float = Field(default=0.0, ge=0.0, le=1.0)

    @field_validator("top_k", mode="before")
    @classmethod
    def reject_bool_or_float_top_k(cls, value: Any) -> int:
        if isinstance(value, bool) or not isinstance(value, int):
            raise ValueError("top_k must be an integer.")
        return value

    @field_validator("min_similarity", mode="before")
    @classmethod
    def reject_invalid_min_similarity(cls, value: Any) -> float:
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise ValueError("min_similarity must be numeric.")
        numeric = float(value)
        if not math.isfinite(numeric):
            raise ValueError("min_similarity must be finite.")
        return numeric

    @field_validator("exclude_bug_id")
    @classmethod
    def normalize_exclude_bug_id(cls, value: str | None) -> str | None:
        if value is None:
            return None
        trimmed = value.strip()
        return trimmed if trimmed else None


class SimilarityMatchItem(BaseModel):
    """Ranked candidate bug ID and cosine similarity score."""

    bug_id: str
    score: float = Field(..., ge=0.0, le=1.0)


class SimilaritySearchResponse(BaseModel):
    """Ranked similarity response returned by POST /api/v1/similarity/search."""

    status: Literal["success"] = "success"
    matches: list[SimilarityMatchItem]
    evaluated_candidates: int = Field(..., ge=0)
    total_matches: int = Field(..., ge=0)


class BugClassificationRequest(BaseModel):
    """Request payload for predicting bug taxonomy categories."""

    model_config = ConfigDict(extra="forbid")

    title: str = Field(..., min_length=1, max_length=500)
    description: str = Field(..., min_length=1, max_length=50_000)
    expected_result: str | None = Field(default=None, max_length=50_000)
    actual_result: str | None = Field(default=None, max_length=50_000)
    top_k: int = Field(default=3, ge=1, le=len(BUG_CATEGORIES))

    @field_validator("title", "description")
    @classmethod
    def validate_required_non_blank_text(cls, value: str) -> str:
        trimmed = value.strip()
        if not trimmed:
            raise ValueError("Field cannot be empty or whitespace-only.")
        return trimmed

    @field_validator("expected_result", "actual_result")
    @classmethod
    def normalize_optional_text(cls, value: str | None) -> str | None:
        if value is None:
            return None
        trimmed = value.strip()
        return trimmed if trimmed else None

    @field_validator("top_k", mode="before")
    @classmethod
    def reject_invalid_classification_top_k(cls, value: Any) -> int:
        if isinstance(value, bool) or not isinstance(value, int):
            raise ValueError("top_k must be an integer.")
        return value


class CategoryPredictionItem(BaseModel):
    """Ranked category prediction and predicted probability score."""

    category: str
    confidence: float = Field(
        ...,
        ge=0.0,
        le=1.0,
        description="Predicted probability score in [0.0, 1.0].",
    )


class BugClassificationResponse(BaseModel):
    """Structured classification prediction returned by POST /api/v1/classification/predict."""

    status: Literal["classified", "uncertain"]
    predicted_category: str | None
    top_candidate_category: str | None
    confidence: float = Field(..., ge=0.0, le=1.0)
    is_uncertain: bool
    uncertainty_reason: str | None = None
    predictions: list[CategoryPredictionItem]
    trained_on_synthetic_data: bool = True
