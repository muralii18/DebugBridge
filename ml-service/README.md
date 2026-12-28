# DebugBridge ML Service

Independent Python FastAPI microservice foundation for future DebugBridge intelligent bug analysis (planned duplicate detection using `scikit-learn` TF-IDF and cosine similarity in subsequent steps).

## Architecture & Structure

```text
ml-service/
  app/
    __init__.py
    config.py                  # Environment variable loading & validation
    schemas.py                 # Pydantic response & error models
    main.py                    # FastAPI application, / and /health endpoints
    ml/
      __init__.py
      text_preprocessing.py    # Deterministic bug description normalization
      tfidf_engine.py          # Isolated scikit-learn TfidfVectorizer engine
      similarity_engine.py     # Sparse cosine similarity scoring & ranking
  tests/
    __init__.py
    test_health.py             # FastAPI TestClient & configuration tests
    test_tfidf.py              # Preprocessing & TF-IDF vectorization tests
    test_similarity.py         # Cosine similarity & ranking tests
    test_similarity_api.py     # FastAPI /api/v1/similarity/search HTTP & auth tests
  .env.example
  requirements.txt
  README.md
```

## Prerequisites

- Python 3.12+ (tested on Python 3.14.7)
- PowerShell 5.1+ (Windows)

## Setup & Virtual Environment (PowerShell)

Navigate to `ml-service`:

```powershell
cd ml-service
```

Create and activate an isolated virtual environment inside `ml-service\.venv`:

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
```

Install dependencies:

```powershell
python -m pip install --upgrade pip
pip install -r requirements.txt
```

## Configuration

Copy `.env.example` to `.env` if you want custom local overrides (do not commit `.env` or secrets):

```powershell
Copy-Item .env.example .env
```

Supported environment variables:

- `ML_SERVICE_ENV` (default: `development`)
- `ML_SERVICE_HOST` (default: `127.0.0.1`)
- `ML_SERVICE_PORT` (default: `8000`)
- `ML_INTERNAL_API_KEY` (required shared secret matching `ML_SERVICE_API_KEY` in `backend/.env`; requests to similarity endpoints without a matching `X-ML-API-Key` header are rejected with `401`, and unset server keys fail closed with `503`)
- `ML_MAX_CANDIDATES` (default: `500`)
- `ML_MAX_TEXT_LENGTH` (default: `10000`)

Example configuring environment variables cleanly in PowerShell for the current session:

```powershell
$env:ML_SERVICE_PORT = "8000"
$env:ML_INTERNAL_API_KEY = "replace-with-a-strong-shared-secret-32-plus-chars"
```

## Running the FastAPI Service (PowerShell)

With the virtual environment active inside `ml-service`:

```powershell
uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload
```

Or run the module directly (respects `ML_SERVICE_HOST` and `ML_SERVICE_PORT`):

```powershell
python -m app.main
```

OpenAPI interactive docs are available once running at `http://127.0.0.1:8000/docs`.

## Testing `/health` and Service Endpoints (PowerShell)

```powershell
Invoke-RestMethod -Uri "http://127.0.0.1:8000/health" -Method Get
Invoke-RestMethod -Uri "http://127.0.0.1:8000/" -Method Get
```

## Text Preprocessing & TF-IDF Vectorization

`app/ml/text_preprocessing.py` performs deterministic normalization tailored to technical bug descriptions:

- Converts text to lowercase and normalizes repeated whitespace cleanly.
- Strips decorative markdown/bracket formatting noise conservatively while preserving file names (`auth.service.ts`), API paths (`/api/auth/refresh`), HTTP codes, and error identifiers (`ERR_CONNECTION_REFUSED`).
- Keeps negation terms (`not`, `no`, `never`) intact and avoids blind stop-word deletion or destructive stemming.

### How TF-IDF Works Here

`BugTfidfEngine` in `app/ml/tfidf_engine.py` wraps scikit-learn's `TfidfVectorizer` to turn text into numerical term-frequency inverse-document-frequency vectors over word unigrams and bigrams (capturing meaningful phrases like `"login error"`).

- **Collection Fitting**: The vectorizer is fitted on a complete collection of bug reports from a single project so every vector shares the same learned vocabulary and IDF weights without leaking data across unrelated projects or workspaces.
- **Sparse Representation**: Outputs remain SciPy CSR sparse matrices (`csr_matrix`) rather than dense arrays to keep memory footprint low.

## Cosine Similarity & Ranking

`BugSimilarityEngine` in `app/ml/similarity_engine.py` compares a target bug report's L2-normalized TF-IDF vector against a collection of candidate bug vectors using `sklearn.metrics.pairwise.cosine_similarity(..., dense_output=False)`:

- **Cosine Similarity**: Measures the cosine of the angle between two sparse TF-IDF vectors, yielding scores in `[0.0, 1.0]` (closer to `1.0` means higher lexical/phrase overlap).
- **Ranking & Deterministic Tie-Breaking**: Matches are sorted in descending order of score, breaking equal scores deterministically by candidate `bug_id`.
- **`top_k`**: Caps the maximum number of top-ranked matches returned.
- **`min_similarity`**: Excludes candidates below a caller-configured score floor (`0.0`–`1.0`); no production duplicate threshold is hardcoded yet, because **a high similarity score alone does not prove two bug reports are duplicates** (different root causes can share wording, and vice versa).
- **Project-Scoped Isolation**: Each `BugTfidfEngine` and `BugSimilarityEngine` holds no global corpus state. Future Node.js backend integration must supply only authorized candidates belonging to the same project/workspace so unrelated projects never mix or leak.

### Quick Example

```python
from app.ml import (
    BugCandidate,
    BugSimilarityEngine,
    BugTfidfEngine,
    TfidfConfig,
)

candidates = [
    BugCandidate("bug-101", "Login error HTTP 500 during password check"),
    BugCandidate("bug-102", "WebSocket room chat disconnects after token refresh"),
]

tfidf = BugTfidfEngine(TfidfConfig(ngram_range=(1, 2), max_features=5000))
candidate_matrix = tfidf.fit_transform([c.description for c in candidates])

similarity = BugSimilarityEngine(tfidf)
matches = similarity.find_similar_bugs(
    "Another login error returned HTTP 500",
    candidates,
    top_k=3,
    min_similarity=0.1,
    candidate_matrix=candidate_matrix,
)
print(matches)
```

## Node.js Backend Integration (`POST /api/v1/similarity/search`)

The Node.js Express backend (`POST /api/projects/:projectId/bugs/similarity`) is the sole authenticated client allowed to call Python:

1. Express authenticates the user JWT, validates CSRF/Origin, checks workspace & project access, and queries **PostgreSQL** strictly for active, non-deleted bugs within the target project (capped to 500 candidates, excluding `excludeBugId`).
2. `backend/src/services/mlClient.service.ts` posts only `{ query_description, candidates: [{ bug_id, description }], ... }` to FastAPI `POST /api/v1/similarity/search` with header `X-ML-API-Key` and bounded timeout (`ML_SERVICE_TIMEOUT_MS`).
3. FastAPI fits a fresh request-scoped `BugTfidfEngine` on the submitted candidates (zero global corpus state across requests/projects), scores with sparse CSR `cosine_similarity`, and returns ranked `{ bug_id, score }` items.
4. Node.js hydrates matching IDs strictly from its DB result map and returns `502`/`503`/`504` safely without leaking secrets on ML timeouts, auth mismatches, or malformed responses.

### FastAPI Similarity Request & Response Example

```json
POST /api/v1/similarity/search
Headers: { "Content-Type": "application/json", "X-ML-API-Key": "<shared-secret>" }

{
  "query_description": "Token refresh fails with HTTP 401",
  "candidates": [
    { "bug_id": "11111111-1111-4111-8111-111111111111", "description": "Token refresh fails with HTTP 401" },
    { "bug_id": "22222222-2222-4222-8222-222222222222", "description": "Sidebar CSS alignment issue" }
  ],
  "top_k": 5,
  "min_similarity": 0.0
}
```

```json
{
  "status": "success",
  "matches": [
    { "bug_id": "11111111-1111-4111-8111-111111111111", "score": 1.0 },
    { "bug_id": "22222222-2222-4222-8222-222222222222", "score": 0.0 }
  ],
  "evaluated_candidates": 2,
  "total_matches": 2
}
```

## Running Automated Tests (`pytest`)

From `ml-service`:

```powershell
# Run all ML service tests
pytest -v

# Run only FastAPI endpoint and auth tests
pytest tests/test_similarity_api.py -v

# Run only preprocessing and TF-IDF tests
pytest tests/test_tfidf.py -v

# Run only cosine similarity and ranking tests
pytest tests/test_similarity.py -v

# Run evaluation sanity & edge-case tests
pytest tests/test_evaluation_and_edge_cases.py -v
```

## Similarity Threshold & Ranking Evaluation (Phase 7.1.6)

> [!NOTE]
> The evaluation dataset in `evaluation/synthetic_bug_dataset.json` is **explicitly synthetic** (28 candidate bug reports and 12 labeled queries = 336 query-candidate pairs: 14 positive duplicates, 322 negative pairs). Results measure behavior on controlled synthetic data — **not** real-world production accuracy.

### Synthetic Dataset Structure (`evaluation/synthetic_bug_dataset.json`)

- **Candidates (`BUG-C01`..`BUG-C28`)**: Deterministic software bug reports spanning authentication/OAuth, PostgreSQL pooling/constraints, Socket.IO reconnect/presence, file uploads/magic bytes, CSRF/CORS cookies, and hard negatives sharing technical terms (`HTTP 401`, `HTTP 500`, `PostgreSQL`, `Socket.IO`, `refresh`) across distinct defects.
- **Queries (`Q01`..`Q12`)**: Labeled test cases covering `near_identical`, `paraphrase`, `same_error_different_wording`, `technical_identifiers`, `hard_negative_disambiguation`, and `short_description`, each mapped to ground-truth `positive_bug_ids`.

### Running the Evaluation Script

From `ml-service`:

```powershell
.\.venv\Scripts\python.exe -m evaluation.evaluate_similarity
```

### Measured Metrics Across Thresholds

Executed against `BugTfidfEngine(TfidfConfig())` and `BugSimilarityEngine`:

| Threshold | TP | FP | TN | FN | Precision | Recall | F1 | FPR | FNR |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **0.15** (current default) | 10 | 7 | 315 | 4 | 0.5882 | 0.7143 | 0.6452 | 0.0217 | 0.2857 |
| **0.25** | 8 | 1 | 321 | 6 | 0.8889 | 0.5714 | 0.6957 | 0.0031 | 0.4286 |
| **0.35** | 6 | 0 | 322 | 8 | 1.0000 | 0.4286 | 0.6000 | 0.0000 | 0.5714 |
| **0.45** | 4 | 0 | 322 | 10 | 1.0000 | 0.2857 | 0.4444 | 0.0000 | 0.7143 |
| **0.55** | 2 | 0 | 322 | 12 | 1.0000 | 0.1429 | 0.2500 | 0.0000 | 0.8571 |
| **0.65** | 1 | 0 | 322 | 13 | 1.0000 | 0.0714 | 0.1333 | 0.0000 | 0.9286 |
| **0.75** | 1 | 0 | 322 | 13 | 1.0000 | 0.0714 | 0.1333 | 0.0000 | 0.9286 |

Un-thresholded Top-K ranking metrics (`MRR = 0.8750`):

| K | Recall@K | Precision@K | Hit@K |
| ---: | ---: | ---: | ---: |
| 1 | 0.7500 | 0.8333 | 0.8333 |
| 3 | 0.8750 | 0.3333 | 0.9167 |
| 5 | 0.9167 | 0.2167 | 0.9167 |

### Threshold Recommendation & Limitations

- **Current recommendation: Retain `minSimilarity = 0.15` in the frontend (`topK = 5`)**.
  - Raising the threshold to `0.25` improves synthetic F1 (`0.6452 -> 0.6957`) and reduces false positives (`7 -> 1`), **but** reduces synthetic recall from `71.43%` (`FNR = 28.57%`) to `57.14%` (`FNR = 42.86%`).
  - Because DebugBridge shows duplicate matches as **advisory suggestions** (`topK = 5`) for a human developer to inspect rather than auto-closing issues, missing valid duplicates (`FN`) is costlier than displaying a low-false-positive-rate (`2.17%`) candidate in the top-5 panel.
  - Furthermore, the synthetic sample (`12` queries / `14` positives) is too small to justify changing the production threshold without human-labeled real bug reports.
- **Known TF-IDF / Cosine Limitations**:
  - Lexical TF-IDF cannot resolve pure synonyms/paraphrases that share zero overlapping tokens or character 1–2-grams without semantic embeddings (explaining the 4 false negatives at `0.15`).
  - Conversely, shared framework terms or HTTP status codes can push distinct defects slightly above `0.15`, which developers filter visually in the UI.

## Bug Classification Taxonomy & Dataset Preparation (Phase 7.2.1)

Phase 7.2.1 establishes the supervised classification taxonomy, severity/priority feasibility analysis, and a deterministic **synthetic** classification dataset ahead of classifier training/serving. See [evaluation/CLASSIFICATION_TAXONOMY.md](evaluation/CLASSIFICATION_TAXONOMY.md) for complete label definitions, ambiguity rules, and dataset limitations.

- **Categories (`ALLOWED_CATEGORIES`, 9 total)**: `authentication_authorization`, `api_backend_errors`, `database_issues`, `ui_frontend_issues`, `performance_issues`, `security_issues`, `file_upload_storage`, `realtime_communication`, and fallback `other_unclassified`.
- **Dataset (`evaluation/synthetic_classification_dataset.json`)**: `144` synthetic examples (`CLF-001`..`CLF-144`, `synthetic=true`), covering varied phrasings, stack traces, HTTP/SQL codes, short/incomplete tickets, cross-category overlaps, and ambiguous `other_unclassified` reports. Completely disjoint from `evaluation/synthetic_bug_dataset.json`.
- **Severity & Priority Decision**: `bug_reports.severity` (`critical|high|medium|low`) and `bug_reports.priority` (`urgent|high|medium|low`) are distinct concepts and separate future targets, but are intentionally **omitted** from supervised labels in Phase 7.2.1 because real human-triaged production bug data is required before training non-trivial severity/priority predictors.

```powershell
# Run classification dataset validation tests
pytest tests/test_classification_dataset.py -v

# Print dataset distribution summary
.\.venv\Scripts\python.exe -c "import json; from evaluation.classification_dataset import load_classification_dataset, summarize_dataset; print(json.dumps(summarize_dataset(load_classification_dataset()), indent=2))"
```

## Bug Classification Model & Evaluation (Phase 7.2.2)

Phase 7.2.2 implements `app/ml/classification_engine.py` (`BugClassificationConfig`, `BugClassificationEngine`, `BugClassificationResult`, `CategoryPrediction`, `compose_bug_classification_text`) to predict the 9 bug categories without adding FastAPI endpoints or database changes yet.

### Architecture & Design Rationale

- **Preprocessing + TF-IDF (`BugTfidfEngine`)**: Reuses existing deterministic bug-text normalization (`preprocess_bug_text`, preserving negations, HTTP codes, stack trace identifiers, and file paths) and sparse unigram+bigram TF-IDF features (`sublinear_tf=True`, L2 normalization). Technical keywords, endpoints, and SQLSTATE error codes carry strong lexical signal across bug categories.
- **Classifier (`LogisticRegression`)**: Multinomial `LogisticRegression(alpha=1.0, class_weight="balanced", solver="lbfgs", random_state=42)` pairs efficiently with high-dimensional sparse TF-IDF matrices, supports calibrated multi-class probability outputs (`predict_proba`) for ranked Top-K recommendations, and avoids unnecessary deep-learning overhead for small corpora.
- **No Global State & No Leakage**: Every `BugClassificationEngine` owns an isolated `BugTfidfEngine` and fits its vocabulary **strictly on the training split** inside `fit()`.
- **Explicit Uncertainty Handling**: Rather than forcing low-confidence guesses into a definitive category, `predict()` sets `status="uncertain"`, `is_uncertain=True`, and `predicted_category=None` when input is empty (`empty_input`), contains zero known vocabulary tokens (`no_known_tokens`), falls below `confidence_threshold=0.15` (`below_confidence_threshold`), or has top-2 margin `< 0.015` (`low_margin`).

### Split Methodology & Measured Synthetic Evaluation

> [!NOTE]
> Metrics below come strictly from the **144 synthetic examples** split 75%/25% stratified (`random_state=42`, `108` train / `36` held-out test, `5,274` train-only TF-IDF features). All regularization (`alpha=1.0`, best training 5-fold CV macro F1 = `0.5540`) and threshold calibration (`confidence_threshold=0.15`) were selected solely on training folds; test examples were never used during fitting or tuning. Synthetic performance does **not** represent real-world triage accuracy.

- **Held-Out Test Metrics (`n=36`)**:
  - Top-1 Accuracy: `0.7778` (`28/36`)
  - Top-3 Accuracy: `0.9167` (`33/36`)
  - Macro Precision: `0.7093` | Macro Recall: `0.7556` | Macro F1-Score: `0.7205` | Weighted F1-Score: `0.7452`
  - Confident Predictions (`>= 0.15` & margin `>= 0.015`): `14/36` (`38.9%` coverage) at **`0.9286` accuracy** (`13/14`); Uncertainty gating flagged `7` of the `8` incorrect predictions as `uncertain` (`22/36` total uncertain), including all `3/3` heterogeneous `other_unclassified` cases (`0.1204–0.1305` confidence).

| Category | Train | Test | Precision | Recall | F1 |
| --- | ---: | ---: | ---: | ---: | ---: |
| `authentication_authorization` | 14 | 4 | 0.6667 | 1.0000 | 0.8000 |
| `api_backend_errors` | 14 | 4 | 0.8000 | 1.0000 | 0.8889 |
| `database_issues` | 13 | 5 | 1.0000 | 0.8000 | 0.8889 |
| `ui_frontend_issues` | 14 | 4 | 1.0000 | 0.7500 | 0.8571 |
| `performance_issues` | 12 | 4 | 0.7500 | 0.7500 | 0.7500 |
| `security_issues` | 12 | 4 | 0.5000 | 0.5000 | 0.5000 |
| `file_upload_storage` | 10 | 4 | 1.0000 | 1.0000 | 1.0000 |
| `realtime_communication` | 12 | 4 | 0.6667 | 1.0000 | 0.8000 |
| `other_unclassified` | 7 | 3 | 0.0000 | 0.0000 | 0.0000 |

### Confidence Interpretation & Synthetic Limitations

- With 9 balanced classes (`1/9 = 0.1111` baseline) and L2-normalized TF-IDF inputs under `alpha=1.0`, valid single-category probabilities typically range from `0.15` to `0.24`, while ambiguous or cross-domain tickets cluster between `0.11` and `0.15`.
- Main observed confusions: `security_issues` vs `authentication_authorization` (`CLF-097` open redirect citing `login returnUrl`, `CLF-100` role escalation citing `workspace member`/`admin`), cross-domain keyword overlaps (`CLF-045` chat pagination timestamp -> `realtime_communication`, `CLF-077` room chat memory leak -> `realtime_communication`), and `other_unclassified` lacking coherent lexical cues across only `7` training tickets.

### Running Classification Evaluation & Tests

From `ml-service`:

```powershell
# Run held-out train/test classification evaluation & error analysis
.\.venv\Scripts\python.exe -m evaluation.evaluate_classification

# Run classification engine unit & isolation tests
.\.venv\Scripts\python.exe -m pytest tests/test_classification.py -v

# Run complete ML service test suite
.\.venv\Scripts\python.exe -m pytest -v
```

## FastAPI Bug Classification Endpoint (Phase 7.2.3)

`POST /api/v1/classification/predict` exposes `BugClassificationEngine` over HTTP for internal service callers.

> [!NOTE]
> At startup (`lifespan`), `BugClassifierLifecycle` initializes one thread-safe `BugClassificationEngine` per FastAPI app instance using `evaluation/synthetic_classification_dataset.json` (`144` synthetic examples). **This is a synthetic-data baseline classifier, not a production-trained triage model.** Predictions with low confidence (`< 0.15`), low margin (`< 0.015`), zero known vocabulary tokens, or blank symbols return `status="uncertain"` (`predicted_category=null`) rather than forcing a guess.

### Authentication & Request / Response Contract

- **Authentication**: Requires the `X-ML-API-Key` header matching `ML_INTERNAL_API_KEY` (`401` on missing/invalid header, `503` if `ML_INTERNAL_API_KEY` is unconfigured).
- **Request fields** (`BugClassificationRequest`, `extra="forbid"`):
  - `title` (required string, non-blank, max `500` chars)
  - `description` (required string, non-blank, max `ML_MAX_TEXT_LENGTH`)
  - `expected_result` (optional string, max `ML_MAX_TEXT_LENGTH`)
  - `actual_result` (optional string, max `ML_MAX_TEXT_LENGTH`)
  - `top_k` (optional int, default `3`, bounds `1..9`)
- **Response fields** (`BugClassificationResponse`):
  - `status`: `"classified"` or `"uncertain"`
  - `predicted_category`: top category string when confident, or `null` when uncertain
  - `top_candidate_category`: top-ranked category (or `null` when empty/no known tokens)
  - `confidence`: predicted top probability score in `[0.0, 1.0]`
  - `is_uncertain`: boolean
  - `uncertainty_reason`: `"below_confidence_threshold"`, `"low_margin"`, `"empty_input"`, `"no_known_tokens"`, or `null`
  - `predictions`: ranked list of `{ "category", "confidence" }`
  - `trained_on_synthetic_data`: boolean (`true`)

### Example PowerShell Call

```powershell
$headers = @{
  "X-ML-API-Key" = $env:ML_INTERNAL_API_KEY
  "Content-Type" = "application/json"
}
$body = @{
  title = "PostgreSQL 23505 duplicate key error on bug creation"
  description = "Concurrent bug creation fails on bug_reports_proj_num_uq"
  top_k = 3
} | ConvertTo-Json

Invoke-RestMethod -Uri "http://127.0.0.1:8000/api/v1/classification/predict" -Method Post -Headers $headers -Body $body
```

Example response shape:

```json
{
  "status": "classified",
  "predicted_category": "database_issues",
  "top_candidate_category": "database_issues",
  "confidence": 0.19,
  "is_uncertain": false,
  "uncertainty_reason": null,
  "predictions": [
    { "category": "database_issues", "confidence": 0.19 },
    { "category": "api_backend_errors", "confidence": 0.13 },
    { "category": "performance_issues", "confidence": 0.11 }
  ],
  "trained_on_synthetic_data": true
}
```

### Running Classification Endpoint Tests

```powershell
.\.venv\Scripts\python.exe -m pytest tests/test_classification_api.py -v
```

