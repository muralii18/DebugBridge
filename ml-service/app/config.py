import os
from dataclasses import dataclass


def _parse_bounded_int(
    raw_value: str | None,
    default: int,
    *,
    name: str,
    minimum: int,
    maximum: int,
) -> int:
    if raw_value is None or raw_value.strip() == "":
        return default
    try:
        parsed = int(raw_value.strip())
    except ValueError as exc:
        raise ValueError(f"{name} must be a valid integer.") from exc
    if parsed < minimum or parsed > maximum:
        raise ValueError(f"{name} must be between {minimum} and {maximum}.")
    return parsed


def _parse_port(raw_value: str | None, default: int = 8000) -> int:
    return _parse_bounded_int(
        raw_value,
        default,
        name="ML_SERVICE_PORT",
        minimum=1,
        maximum=65535,
    )


@dataclass(frozen=True)
class Settings:
    """Validated service configuration loaded cleanly from environment variables."""

    service_name: str
    service_version: str
    environment: str
    host: str
    port: int
    max_candidates: int
    max_text_length: int


def get_configured_internal_api_key() -> str | None:
    """Reads the configured shared internal API key from environment dynamically."""
    raw = os.getenv("ML_INTERNAL_API_KEY")
    if raw is None:
        return None
    stripped = raw.strip()
    return stripped if stripped else None


def load_settings() -> Settings:
    """Loads ML service runtime settings without exposing sensitive environment details."""
    environment = (os.getenv("ML_SERVICE_ENV") or "development").strip() or "development"
    host = (os.getenv("ML_SERVICE_HOST") or "127.0.0.1").strip() or "127.0.0.1"
    port = _parse_port(os.getenv("ML_SERVICE_PORT"), 8000)
    max_candidates = _parse_bounded_int(
        os.getenv("ML_MAX_CANDIDATES"),
        500,
        name="ML_MAX_CANDIDATES",
        minimum=1,
        maximum=5000,
    )
    max_text_length = _parse_bounded_int(
        os.getenv("ML_MAX_TEXT_LENGTH"),
        10_000,
        name="ML_MAX_TEXT_LENGTH",
        minimum=100,
        maximum=50_000,
    )

    return Settings(
        service_name="DebugBridge ML Service",
        service_version="0.1.0",
        environment=environment,
        host=host,
        port=port,
        max_candidates=max_candidates,
        max_text_length=max_text_length,
    )


settings = load_settings()
