"""Deterministic text preprocessing utilities for bug report descriptions."""

import re
import unicodedata
from collections.abc import Iterable

# Strip formatting wrappers (code fences, brackets, quotes, list markers) while keeping
# underscores, dots, slashes, and internal hyphens that carry meaning in technical tokens.
_FORMATTING_NOISE_RE = re.compile(r"[`~^*|\"'()\[\]{}<>,;!?=+\\]+")
_ARROW_NOISE_RE = re.compile(r"(?:->|=>|::)")
_STANDALONE_PUNCT_RE = re.compile(r"(?<!\S)[./:-]+(?!\S)")
_LEADING_EDGE_PUNCT_RE = re.compile(r"(?:(?<=\s)|^)[:-]+")
_TRAILING_EDGE_PUNCT_RE = re.compile(r"[.:,-]+(?:(?=\s)|$)")
_WHITESPACE_RE = re.compile(r"\s+")


def preprocess_bug_text(text: str) -> str:
    """Normalizes a software bug description for TF-IDF vectorization.

    Preserves negation words ("not", "no", "never"), error codes (e.g., ERR_CONNECTION_REFUSED,
    HTTP 500), file names (e.g., auth.service.ts), and API paths conservatively without
    stemming, lemmatizing, or blindly stripping stop words.

    Raises:
        TypeError: If ``text`` is not a ``str``.
    """
    if not isinstance(text, str):
        raise TypeError(
            f"Bug description must be a string, got {type(text).__name__}."
        )

    normalized = unicodedata.normalize("NFKC", text).lower()
    if not normalized.strip():
        return ""

    # Preserve spacing around arrows/double-colons and strip formatting brackets/quotes
    cleaned = _ARROW_NOISE_RE.sub(" ", normalized)
    cleaned = _FORMATTING_NOISE_RE.sub(" ", cleaned)
    cleaned = _STANDALONE_PUNCT_RE.sub(" ", cleaned)
    cleaned = _LEADING_EDGE_PUNCT_RE.sub("", cleaned)
    cleaned = _TRAILING_EDGE_PUNCT_RE.sub("", cleaned)
    cleaned = _WHITESPACE_RE.sub(" ", cleaned).strip()
    return cleaned


def preprocess_bug_texts(descriptions: Iterable[str]) -> list[str]:
    """Validates and normalizes a collection of bug report descriptions.

    Rejects bare ``str`` or ``bytes`` passed accidentally instead of a collection.
    """
    if isinstance(descriptions, (str, bytes)):
        raise TypeError(
            "descriptions must be a collection of strings, not a single string or bytes object."
        )
    if descriptions is None:
        raise TypeError("descriptions cannot be None.")

    return [preprocess_bug_text(item) for item in descriptions]
