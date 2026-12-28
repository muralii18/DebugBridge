import hmac
import time
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from fastapi import Depends, FastAPI, Header, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.classification_service import (
    BugClassifierLifecycle,
    ClassifierInitializationError,
    ClassifierPredictionError,
)
from app.config import get_configured_internal_api_key, settings
from app.ml import (
    BugCandidate,
    BugSimilarityEngine,
    BugTfidfEngine,
    EmptyCorpusError,
    SimilarityConfig,
    TfidfConfig,
)
from app.schemas import (
    BugClassificationRequest,
    BugClassificationResponse,
    CategoryPredictionItem,
    ErrorResponse,
    HealthResponse,
    ServiceInfoResponse,
    SimilarityMatchItem,
    SimilaritySearchRequest,
    SimilaritySearchResponse,
)


def require_internal_api_key(
    x_ml_api_key: str | None = Header(default=None, alias="X-ML-API-Key"),
) -> None:
    """Verifies the shared internal backend-to-ML API key using constant-time comparison."""
    configured_key = get_configured_internal_api_key()
    if not configured_key:
        raise HTTPException(
            status_code=503,
            detail="ML service internal authentication is not configured.",
        )

    provided_key = x_ml_api_key.strip() if isinstance(x_ml_api_key, str) else ""
    if not provided_key or not hmac.compare_digest(provided_key, configured_key):
        raise HTTPException(
            status_code=401,
            detail="Invalid or missing internal ML API key.",
        )


def create_app(
    classifier_service: BugClassifierLifecycle | None = None,
) -> FastAPI:
    """Creates and configures the DebugBridge FastAPI ML application."""
    started_at = time.monotonic()
    lifecycle_service = classifier_service or BugClassifierLifecycle()

    @asynccontextmanager
    async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
        try:
            lifecycle_service.ensure_initialized()
        except ClassifierInitializationError:
            # Classification endpoints fail closed cleanly (503) without breaking health or similarity
            pass
        yield

    application = FastAPI(
        title=settings.service_name,
        description=(
            "Independent Python ML foundation service for DebugBridge "
            "intelligent bug analysis."
        ),
        version=settings.service_version,
        docs_url="/docs",
        redoc_url="/redoc",
        openapi_url="/openapi.json",
        lifespan=lifespan,
    )
    application.state.classifier_service = lifecycle_service

    @application.exception_handler(StarletteHTTPException)
    async def http_exception_handler(
        _request: Request, exc: StarletteHTTPException
    ) -> JSONResponse:
        message = (
            exc.detail
            if isinstance(exc.detail, str) and exc.detail.strip()
            else "Request could not be processed."
        )
        payload = ErrorResponse(
            code=f"HTTP_{exc.status_code}",
            message=message,
        )
        return JSONResponse(status_code=exc.status_code, content=payload.model_dump())

    @application.exception_handler(RequestValidationError)
    async def validation_exception_handler(
        _request: Request, exc: RequestValidationError
    ) -> JSONResponse:
        sanitized_errors = [
            {
                "location": [str(part) for part in err.get("loc", ())],
                "message": str(err.get("msg", "Invalid value.")),
                "type": str(err.get("type", "validation_error")),
            }
            for err in exc.errors()
        ]
        payload = ErrorResponse(
            code="VALIDATION_ERROR",
            message="Invalid request parameters.",
            details=sanitized_errors,
        )
        return JSONResponse(status_code=422, content=payload.model_dump())

    @application.exception_handler(Exception)
    async def unhandled_exception_handler(
        _request: Request, _exc: Exception
    ) -> JSONResponse:
        payload = ErrorResponse(
            code="INTERNAL_ERROR",
            message="An unexpected internal error occurred.",
        )
        return JSONResponse(status_code=500, content=payload.model_dump())

    @application.get(
        "/",
        response_model=ServiceInfoResponse,
        summary="Get ML service metadata",
        tags=["Service"],
    )
    async def get_service_info() -> ServiceInfoResponse:
        return ServiceInfoResponse(
            service=settings.service_name,
            version=settings.service_version,
            status="running",
            environment=settings.environment,
        )

    @application.get(
        "/health",
        response_model=HealthResponse,
        summary="Check ML service health",
        tags=["Health"],
    )
    async def get_health() -> HealthResponse:
        uptime_seconds = round(max(0.0, time.monotonic() - started_at), 3)
        now_utc = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
        return HealthResponse(
            status="ok",
            service=settings.service_name,
            version=settings.service_version,
            environment=settings.environment,
            uptime_seconds=uptime_seconds,
            timestamp=now_utc,
        )

    @application.post(
        "/api/v1/similarity/search",
        response_model=SimilaritySearchResponse,
        dependencies=[Depends(require_internal_api_key)],
        summary="Compare a bug description against project candidates",
        tags=["Similarity"],
    )
    async def search_similar_bugs(
        payload: SimilaritySearchRequest,
    ) -> SimilaritySearchResponse:
        if len(payload.candidates) > settings.max_candidates:
            raise HTTPException(
                status_code=422,
                detail=f"Candidate count exceeds maximum limit of {settings.max_candidates}.",
            )

        if len(payload.query_description) > settings.max_text_length:
            raise HTTPException(
                status_code=422,
                detail=f"query_description exceeds maximum length of {settings.max_text_length} characters.",
            )

        for candidate in payload.candidates:
            if len(candidate.description) > settings.max_text_length:
                raise HTTPException(
                    status_code=422,
                    detail=f"Candidate description exceeds maximum length of {settings.max_text_length} characters.",
                )

        # Validate uniqueness and build immutable BugCandidate items
        seen_ids: set[str] = set()
        eligible_candidates: list[BugCandidate] = []
        for item in payload.candidates:
            if item.bug_id in seen_ids:
                raise HTTPException(
                    status_code=400,
                    detail="Duplicate candidate bug_id values are not allowed.",
                )
            seen_ids.add(item.bug_id)
            if payload.exclude_bug_id is None or item.bug_id != payload.exclude_bug_id:
                eligible_candidates.append(
                    BugCandidate(bug_id=item.bug_id, description=item.description)
                )

        if not eligible_candidates:
            return SimilaritySearchResponse(
                matches=[],
                evaluated_candidates=0,
                total_matches=0,
            )

        # Request-scoped TF-IDF vectorizer: never shares corpus state across requests/projects
        tfidf_engine = BugTfidfEngine(TfidfConfig())
        try:
            candidate_matrix = tfidf_engine.fit_transform(
                [candidate.description for candidate in eligible_candidates]
            )
        except EmptyCorpusError:
            return SimilaritySearchResponse(
                matches=[],
                evaluated_candidates=len(eligible_candidates),
                total_matches=0,
            )

        similarity_engine = BugSimilarityEngine(
            tfidf_engine,
            default_config=SimilarityConfig(
                top_k=payload.top_k,
                min_similarity=payload.min_similarity,
            ),
        )
        ranked_matches = similarity_engine.find_similar_bugs(
            query_description=payload.query_description,
            candidates=eligible_candidates,
            exclude_bug_id=payload.exclude_bug_id,
            top_k=payload.top_k,
            min_similarity=payload.min_similarity,
            candidate_matrix=candidate_matrix,
        )

        items = [
            SimilarityMatchItem(bug_id=match.bug_id, score=match.score)
            for match in ranked_matches
        ]
        return SimilaritySearchResponse(
            matches=items,
            evaluated_candidates=len(eligible_candidates),
            total_matches=len(items),
        )

    @application.post(
        "/api/v1/classification/predict",
        response_model=BugClassificationResponse,
        dependencies=[Depends(require_internal_api_key)],
        summary="Predict bug category and uncertainty from bug text (synthetic baseline)",
        tags=["Classification"],
    )
    async def predict_bug_category(
        request: Request,
        payload: BugClassificationRequest,
    ) -> BugClassificationResponse:
        for field_name, field_value in (
            ("title", payload.title),
            ("description", payload.description),
            ("expected_result", payload.expected_result),
            ("actual_result", payload.actual_result),
        ):
            if field_value is not None and len(field_value) > settings.max_text_length:
                raise HTTPException(
                    status_code=422,
                    detail=f"{field_name} exceeds maximum length of {settings.max_text_length} characters.",
                )

        service: BugClassifierLifecycle = request.app.state.classifier_service
        try:
            result = service.predict(
                title=payload.title,
                description=payload.description,
                expected_result=payload.expected_result,
                actual_result=payload.actual_result,
                top_k=payload.top_k,
            )
        except ClassifierInitializationError as exc:
            raise HTTPException(
                status_code=503,
                detail="Bug classification service is currently unavailable.",
            ) from exc
        except ClassifierPredictionError as exc:
            raise HTTPException(
                status_code=500,
                detail="Unable to process bug classification request.",
            ) from exc

        return BugClassificationResponse(
            status=result.status,
            predicted_category=result.predicted_category,
            top_candidate_category=result.top_candidate_category,
            confidence=result.confidence,
            is_uncertain=result.is_uncertain,
            uncertainty_reason=result.uncertainty_reason,
            predictions=[
                CategoryPredictionItem(
                    category=item.category,
                    confidence=item.confidence,
                )
                for item in result.predictions
            ],
            trained_on_synthetic_data=service.trained_on_synthetic_data,
        )

    return application


app = create_app()


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(
        "app.main:app",
        host=settings.host,
        port=settings.port,
        reload=settings.environment == "development",
    )
