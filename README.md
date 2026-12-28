# DebugBridge

DebugBridge is a full-stack developer issue and bug-tracking SaaS application designed for engineering teams to monitor incoming bug reports, track resolution progress across services, and inspect system health from a unified dashboard.

> **Current Stage — Step 1 (Project Foundation & Initial UI Setup):**
> This release establishes the frontend/backend architecture, initial Linear/GitHub-inspired dashboard UI with sample workspace data, Express + TypeScript API server, `GET /api/health` endpoint, and PostgreSQL connection configuration. Authentication, live bug creation, and database tables will be introduced in subsequent steps.

---

## Technology Stack

### Frontend
- **React 18** + **TypeScript** — Component-based UI with strict static typing
- **Vite** — Fast development server and production bundler
- **Tailwind CSS** — Utility-first styling with custom navy/indigo palette and Inter typography
- **React Router** — Client-side navigation across workspace views
- **Lucide React** — Crisp developer-focused iconography

### Backend
- **Node.js** + **Express.js** — Lightweight, modular REST API server
- **TypeScript** — Type-safe backend controllers, services, and configuration
- **PostgreSQL** + **pg** — Connection-pooled relational database driver
- **dotenv** — Environment-based configuration without hardcoded secrets

---

## Folder Structure

```text
DebugBridge/
├── frontend/
│   ├── src/
│   │   ├── assets/          # Static brand SVG assets
│   │   ├── components/      # Reusable UI components (Sidebar, TopNavbar, StatCard, tables)
│   │   ├── hooks/           # Custom React hooks (useHealthStatus, useSidebar)
│   │   ├── layouts/         # Responsive dashboard shell layout
│   │   ├── pages/           # Route views (Dashboard, Projects, Bug Reports, Team, Settings)
│   │   ├── services/        # API client & clearly marked Step 1 sample data
│   │   ├── styles/          # Global Tailwind CSS and Inter font setup
│   │   ├── types/           # Shared TypeScript interfaces
│   │   ├── App.tsx          # Router configuration
│   │   └── main.tsx         # Application entry point
│   ├── .env.example
│   ├── index.html
│   ├── package.json
│   ├── tailwind.config.js
│   ├── tsconfig.json
│   └── vite.config.ts
├── backend/
│   ├── src/
│   │   ├── config/          # Environment loader (dotenv) and PostgreSQL Pool setup
│   │   ├── controllers/     # HTTP route controllers
│   │   ├── database/        # Versioned SQL migration runner (using shared pg.Pool)
│   │   ├── middleware/      # CORS and centralized error handling
│   │   ├── routes/          # Express route definitions (/api/health)
│   │   ├── scripts/         # CLI scripts for migrations & database verification
│   │   ├── services/        # Business logic & health checks
│   │   ├── utils/           # Shared utilities (AppError)
│   │   ├── app.ts           # Express app configuration
│   │   └── server.ts        # Server startup and graceful shutdown
│   ├── .env.example
│   ├── package.json
│   └── tsconfig.json
├── database/
│   ├── migrations/          # Ordered PostgreSQL SQL migrations (001_initial_schema.sql)
│   └── README.md            # PostgreSQL setup, migration, and verification instructions
├── .gitignore
└── README.md
```

---

## Prerequisites

- **Node.js** v20+ (tested on Node v24.14.1)
- **npm** v10+
- **PostgreSQL** 15+ (tested on PostgreSQL 17)

---

## Installation Instructions

1. **Install Backend Dependencies**
   ```bash
   cd backend
   npm install
   ```

2. **Install Frontend Dependencies**
   ```bash
   cd ../frontend
   npm install
   ```

---

## Database Configuration

1. Create a PostgreSQL database (for example, `debugbridge`):
   ```sql
   CREATE DATABASE debugbridge;
   ```
2. Copy `backend/.env.example` to `backend/.env`:
   ```bash
   cp backend/.env.example backend/.env
   ```
3. Fill in your PostgreSQL credentials in `backend/.env` using either `DATABASE_URL` or the individual `PG*` variables:
   ```env
   NODE_ENV=development
   PORT=5000
   CORS_ORIGIN=http://localhost:5173

   PGHOST=localhost
   PGPORT=5432
   PGDATABASE=debugbridge
   PGUSER=your_postgres_user
   PGPASSWORD=your_postgres_password
   PGSSL=false
   ```
   > Never commit `.env` files or real credentials to version control.

---

## Startup Instructions

### Database Migrations & Verification

From the `backend/` directory (after configuring `backend/.env` and creating the `debugbridge` database):

```bash
# Check migration status
npm run db:status

# Apply pending SQL migrations (verifies PostgreSQL 15+ first)
npm run db:migrate

# Verify tables, foreign keys, indexes, triggers, and integrity constraints
npm run db:verify
```

### Backend Startup

From the `backend/` directory:

```bash
# Start in development mode with live reload
npm run dev

# Or run TypeScript typecheck & production build
npm run typecheck
npm run build
npm start
```

The API server runs by default on `http://localhost:5000`.

Verify the health endpoint:
```bash
curl http://localhost:5000/api/health
```
Example response:
```json
{
  "server": {
    "status": "up",
    "environment": "development",
    "uptimeSeconds": 4,
    "timestamp": "2026-12-09T17:00:00.000Z"
  },
  "database": {
    "status": "unconfigured",
    "connected": false,
    "message": "PostgreSQL credentials are not configured in environment variables."
  }
}
```
When PostgreSQL credentials are configured and reachable, `database.status` reports `"connected"` with `connected: true` and query latency.

### Frontend Startup

From the `frontend/` directory:

```bash
# Start Vite dev server (proxies /api requests to http://localhost:5000)
npm run dev

# Or run TypeScript typecheck & production build
npm run typecheck
npm run build
```

The frontend runs by default on `http://localhost:5173`.

---

## Python ML Service Integration (Phase 7.1.4)

DebugBridge delegates project-scoped bug similarity ranking to an independent Python FastAPI service under `ml-service/` (`POST /api/v1/similarity/search`):

- **Communication Flow**:
  - **Duplicate Detection**: Authenticated project members call `POST /api/projects/:projectId/bugs/similarity` on the Express backend (`backend/src/routes/projectBug.routes.ts`). Express verifies workspace/project RBAC, queries PostgreSQL strictly for active, non-deleted bugs within that project (`deleted_at IS NULL`, max 500 candidates), and forwards `{ bug_id, description }` payloads to Python (`POST /api/v1/similarity/search`) via `backend/src/services/mlClient.service.ts` with header `X-ML-API-Key`.
  - **Bug Category Classification (Phase 7.2.4)**: Authenticated project members call `POST /api/projects/:projectId/bugs/classification` with `{ title, description, expected_result?, actual_result?, top_k? }` (strict Zod validation, `top_k` `1..9`, default `3`). Express enforces authentication + active workspace/project RBAC, forwards the bug details to Python (`POST /api/v1/classification/predict`) with `X-ML-API-Key` and bounded timeout (`ML_SERVICE_TIMEOUT_MS`), validates the response (including uncertainty fields) with Zod, and returns `{ status: "success", classification: { ... } }` as an advisory response without creating/mutating database records. Upstream ML `503`, timeouts (`504`), or malformed JSON/schemas (`502`) are mapped cleanly to safe JSON errors.
- **Shared Environment Variables**:
  - In `ml-service/.env`: `ML_SERVICE_PORT=8000`, `ML_INTERNAL_API_KEY=<shared-secret>`
  - In `backend/.env`: `ML_SERVICE_URL=http://127.0.0.1:8000`, `ML_SERVICE_API_KEY=<same-shared-secret>`, `ML_SERVICE_TIMEOUT_MS=5000`
- **Local PowerShell Startup (Dual Services)**:
  ```powershell
  # Terminal 1 — Python ML Service
  cd ml-service
  .\.venv\Scripts\Activate.ps1
  $env:ML_INTERNAL_API_KEY = "replace-with-matching-32-plus-char-secret"
  uvicorn app.main:app --host 127.0.0.1 --port 8000

  # Terminal 2 — Node.js Backend (in backend/.env set ML_SERVICE_API_KEY to the same key)
  cd backend
  npm run dev
  ```
- **Running Tests**:
  - Python ML suite (`67` tests): `cd ml-service; .\.venv\Scripts\python.exe -m pytest -v`
  - Classification evaluation script: `cd ml-service; .\.venv\Scripts\python.exe -m evaluation.evaluate_classification`
  - Duplicate similarity evaluation script: `cd ml-service; .\.venv\Scripts\python.exe -m evaluation.evaluate_similarity`
  - Node.js similarity integration suite (with ephemeral local mock ML server): `cd backend; npm run test:bug-similarity`
  - Node.js classification integration suite (mocked ML error/contract/CSRF tests + live FastAPI integration check): `cd backend; npm run test:bug-classification`
  - React classification Playwright E2E suite (Desktop + 390px mobile + live FastAPI): `cd frontend; npm run test:e2e:bug-classification`
  - Complete 13-suite Playwright E2E regression: `cd frontend; npm run test:e2e`

### Phase 7.2 Bug Classification End-to-End Architecture & Evaluation

1. **Frontend Interaction (`BugReportsPage.tsx` & `BugDetailPage.tsx`)**: Developers enter bug `title` and `description` and explicitly click **"Suggest Bug Category"** (`Suggest Bug Category` calls `POST /api/projects/:projectId/bugs/classification` via `classifyProjectBugRequest` using Bearer JWT + CSRF protection; never on keystrokes, never calls FastAPI directly, and never mutates `moduleName`, `severity`, `priority`, or auto-submits bugs).
2. **Backend Validation & Security (`projectBug.routes.ts` -> `bugClassification.service.ts` -> `mlClient.service.ts`)**: Express enforces auth, CSRF/Origin, active project/workspace RBAC, and strict Zod validation before forwarding the payload to FastAPI with the server-side `X-ML-API-Key` header and configured timeout (`ML_SERVICE_TIMEOUT_MS`).
3. **Python ML Inference (`classification_service.py` -> `classification_engine.py`)**: FastAPI initializes a thread-safe `BugClassificationEngine` once per app lifecycle (TF-IDF unigram+bigram vectorizer + balanced multinomial `LogisticRegression`, `alpha=1.0`, `confidence_threshold=0.15`, `min_margin=0.015`) on `ml-service/evaluation/synthetic_classification_dataset.json` (`144` synthetic examples across `9` categories).
4. **Measured Synthetic Evaluation (`108` train / `36` held-out test, seed `42`)**:
   - **Training-Only 5-Fold CV Macro F1**: `0.5540`
   - **Held-Out Synthetic Test Metrics**: Top-1 Accuracy = `0.7778` (`28/36`), Top-3 Accuracy = `0.9167` (`33/36`), Macro Precision = `0.7093`, Macro Recall = `0.7556`, Macro F1 = `0.7205`, Weighted F1 = `0.7452`.
   - **Uncertainty Calibration**: `14/36` confident predictions (`>= 0.15`) achieved `0.9286` accuracy (`13/14`); uncertainty gating (`22/36`) safely caught `7` of `8` misclassifications (including all `3/3` `other_unclassified` cases) by returning `status: "uncertain"` and `predictedCategory: null`.
5. **Known Limitations & Failure Modes**:
   - **Synthetic baseline data only**: Trained on `144` clean synthetic engineering examples (`trainedOnSyntheticData: true`), so metrics do not represent real-world accuracy; human-labeled real project bug reports will be required before relying on suggestions for production triage.
   - **Lexical overlap confusions**: Bag-of-ngrams TF-IDF occasionally confuses `security_issues` referencing auth terms (`login returnUrl`, `workspace member`) with `authentication_authorization`, cross-domain phrases (`room chat` / `chat pagination`) with `realtime_communication`, and heterogeneous tooling/vague tickets (`other_unclassified`, held-out F1 `0.0000`) — which the `0.15` uncertainty threshold surfaces safely as `"uncertain"`.

Example `POST /api/projects/:projectId/bugs/classification` request and response:

```json
// Request
{
  "title": "PostgreSQL 23505 unique constraint on concurrent issue_number",
  "description": "Two concurrent POST bug requests collide on bug_reports_proj_num_uq",
  "top_k": 3
}

// Response (200 OK)
{
  "status": "success",
  "classification": {
    "status": "classified",
    "predictedCategory": "database_issues",
    "topCandidateCategory": "database_issues",
    "confidence": 0.19,
    "isUncertain": false,
    "uncertaintyReason": null,
    "predictions": [
      { "category": "database_issues", "confidence": 0.19 },
      { "category": "api_backend_errors", "confidence": 0.13 },
      { "category": "performance_issues", "confidence": 0.11 }
    ],
    "trainedOnSyntheticData": true
  }
}
```

## Automated Bug Reproduction Engine Foundation (Phase 8.1)

Phase 8.1 establishes an isolated backend browser execution foundation (`backend/src/automation/`) powered by `playwright-core` (Chromium headless). Backend HTTP endpoints, async job queues, and frontend UI controls belong to subsequent Phase 8 steps.

### Architecture (`backend/src/automation/`)

- `types.ts` — Safe action schemas (`navigate`, `click`, `fill`, `select_option`, `press_key`, `wait_for_visible`, `capture_screenshot`, `assert_visible`, `assert_text`), diagnostic records, artifact metadata, and alignment hooks (`stepOrder`, `sourceStepId`, `instruction`, `expectedResult`, `actualResult`) matching `bug_reproduction_steps`.
- `stepValidator.ts` — Strict Zod validation rejecting unsupported actions, extra fields (`headers`, `cookies`, `script`), control characters, empty lists, and step counts above `maxSteps`.
- `config.ts` — Production-safe defaults (`getProductionAutomationConfig()`, failing closed with empty `allowedHosts` and `allowLoopbackTestHost: false`) plus explicit non-production `createTestFixtureAutomationConfig()` for local test fixtures.
- `security.ts` — Enforces HTTP/HTTPS only, blocks embedded credentials, requires explicit host allowlist matching (no wildcards), checks raw IPs and DNS lookups to block private, loopback, link-local, and cloud metadata (`169.254.169.254`, `metadata.google.internal`) destinations, restricts HTTP methods, and redacts Bearer/JWT/API-key/password/query secrets in diagnostics.
- `browserLifecycle.ts` — Launches headless Chromium per run with an isolated `BrowserContext` (zero persisted `storageState`, `acceptDownloads: false`, blocked service workers), installs `context.route('**/*')` + HTTP `3xx` redirect location checks, captures redacted `pageerror`, `console`, `requestfailed`, and `>=400` responses, and guarantees resource cleanup in `finally`.
- `evidenceStorage.ts` — Defines `AutomationEvidenceProvider` and `TemporaryAutomationEvidenceProvider` (scoped under isolated temp storage with path-traversal guards) for screenshots, `browser-diagnostics.json`, `execution-log.json`, and optional `.zip` traces; designed so later phases can adapt `LocalAttachmentStorageProvider` without changing the execution runner.
- `reproductionRunner.ts` — `AutomatedBugReproductionEngine` orchestrating step timeouts, overall execution deadline, optional per-step/failure/final screenshots, and cleanup.

### Configuration & Running Tests

Configure optional overrides in `backend/.env` (`AUTOMATION_ALLOWED_HOSTS`, `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`, `AUTOMATION_MAX_STEPS`, `AUTOMATION_STEP_TIMEOUT_MS`, `AUTOMATION_MAX_EXECUTION_MS`). Run the unit + live Chromium test suite (using test-only `backend/src/scripts/fixtures/automationTestFixture.ts`):

```powershell
cd backend
npm run test:automation
npm run test:bug-reproduction
```

### Current Limitations (Phase 8.1)

- Requires an explicit Chromium/Chrome/Edge executable or Playwright browser install on the host.
- Locators operate strictly within a safe single-frame Playwright subset (no user-supplied JS evaluation or unrestricted file downloads).

## Backend Reproduction Run API (Phase 8.2)

Phase 8.2 exposes the automation engine through a bounded, synchronous Express endpoint (`POST /api/bugs/:bugId/reproduction-runs`) without mutating `bug_reports`:

- **Endpoint**: `POST /api/bugs/:bugId/reproduction-runs` (`backend/src/routes/bug.routes.ts`)
- **Authentication & Authorization**: Requires Bearer JWT, CSRF (`X-CSRF-Token` cookie/header), Origin check, active bug/project/workspace (`deleted_at IS NULL` & unarchived), active workspace membership (`owner | admin | member`), and bug write role (`lead | contributor | triager`). Viewers (`403`), outsiders (`403`/`404`), and deleted bugs (`404`) are rejected cleanly.
- **Structured Actions vs Natural-Language Steps**: Existing `bug_reproduction_steps` rows remain human-readable text; DebugBridge does **not** automatically interpret arbitrary prose into browser code. Callers supply an explicit approved `targetUrl` plus a bounded array (`1..25`) of validated actions (`bugReproductionRunSchema`).
- **Allowlist & DNS/Network Security**: Uses `getProductionAutomationConfig()` (`AUTOMATION_ALLOWED_HOSTS`, loopback/private/link-local/metadata IPs blocked, HTTP/HTTPS only, client allowlists rejected cleanly). Production deployments must pair application-level DNS verification with network-layer egress firewalling (isolated subnet blocking `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `169.254.0.0/16`, and loopback) to eliminate DNS-rebinding TOCTOU windows between Node DNS lookup and Chromium socket connection.
- **Synchronous Concurrency & Disconnect Safety**: Limits concurrent runs via `AutomationConcurrencyGate` (`1` active run per user, `2` global; excess returns `429`), clamps client timeout options to server ceilings (`defaultPerStepTimeoutMs=5000`, `defaultMaxExecutionMs=30000`), aborts Playwright sessions cleanly on premature client socket close, and executes synchronously within the HTTP request (background job queues belong to future phases).

Example `POST /api/bugs/:bugId/reproduction-runs` payload and response:

```json
// Request
{
  "targetUrl": "https://staging.example.com/login",
  "steps": [
    { "action": "fill", "selector": "#email", "value": "qa@example.com" },
    { "action": "click", "selector": "#submit-btn" },
    { "action": "assert_text", "selector": "#status", "expectedText": "Welcome" }
  ]
}

// Response (200 OK)
{
  "status": "success",
  "run": {
    "runId": "3f9a...",
    "bugId": "...",
    "projectId": "...",
    "status": "passed",
    "outcome": "completed",
    "evidencePersistenceStatus": "persisted",
    "advisoryNotice": "Automated steps completed without runtime failure; developer review is still required before confirming defect behavior.",
    "durationMs": 480,
    "stepsTotal": 4,
    "stepsCompleted": 4,
    "failedStep": null,
    "diagnostics": [],
    "artifacts": [
      {
        "attachmentId": "9a1c...",
        "artifactType": "screenshot",
        "fileName": "repro-3f9a1234-final.png",
        "contentType": "image/png",
        "sizeBytes": 18240,
        "checksumSha256": "e3b0c442...",
        "label": "final",
        "storageStatus": "persisted",
        "downloadPath": "/api/bugs/.../attachments/9a1c..."
      }
    ],
    "failureSummary": null
  }
}
```

## Automated Evidence Storage & Persistence (Phase 8.3)

Phase 8.3 connects `POST /api/bugs/:bugId/reproduction-runs` to DebugBridge's existing PostgreSQL `bug_attachments` table, `bug_activity_events` audit stream, and `LocalAttachmentStorageProvider` (`backend/src/storage/attachmentStorage.ts`, `backend/src/services/bugReproductionEvidence.service.ts`) without requiring schema migrations or duplicate download endpoints:

- **Persisted Artifacts & Lifecycle**: Finalized runs (including `completed`, `assertion_failed`, `execution_failed`, and `timed_out`) persist captured screenshots (`.png`, `image/png`), sanitized Playwright diagnostics (`repro-<runId>-diagnostics.json`, `application/json`), and the sanitized reproduction summary (`repro-<runId>-summary.json`, `application/json`) under `UPLOAD_LOCAL_DIR` using SHA-256 checksum verification (`checksum_sha256`) and existing `attachment_added` timeline logging.
- **Validation, Redaction & Ephemeral Traces**: `inspectAndValidateEvidenceBuffer()` enforces allowed extensions/MIME magic-bytes, strict UTF-8 JSON parsing for `.json`, and `UPLOAD_MAX_BYTES` size limits (`413`), while Playwright `.zip` traces remain `ephemeral_only` and temporary directories (`AUTOMATION_EVIDENCE_DIR`) are wiped unconditionally in `finally`. Blocked security runs (`403`) and aborted/disconnected requests never persist evidence.
- **API Workflow & Authorization**: `POST /api/bugs/:bugId/reproduction-runs` returns `evidencePersistenceStatus` (`persisted | partial_failure | failed | skipped`) and safe artifact metadata (`attachmentId`, `artifactType`, `fileName`, `contentType`, `sizeBytes`, `checksumSha256`, `storageStatus`, `downloadPath`). Download and deletion reuse existing project-scoped endpoints (`GET /api/bugs/:bugId/attachments`, `GET /api/bugs/:bugId/attachments/:attachmentId` with `X-Content-Type-Options: nosniff`, and `DELETE /api/bugs/:bugId/attachments/:attachmentId`), returning `401`/`403`/`404` for unauthorized or cross-project requests.
- **Storage Configuration & Production Caveats**: Local disk storage defaults to `UPLOAD_LOCAL_DIR` (`./uploads`) capped at `UPLOAD_MAX_BYTES` (`10MB` default), with transactional rollback deleting orphaned disk blobs on PostgreSQL insert failures. Production multi-instance deployments should swap `LocalAttachmentStorageProvider` for an object-storage `AttachmentStorageProvider` (`s3`, `r2`, or `gcs`) and apply automated retention/lifecycle policies.

## React Frontend Automated Reproduction (Phase 8.4)

Phase 8.4 integrates automated bug reproduction into `BugDetailPage.tsx` via `BugReproductionPanel.tsx`, `BugReproductionResultPanel.tsx`, and `frontend/src/utils/bugReproduction.ts`:

- **Starting Automated Reproduction**: Authorized project contributors, triagers, and leads open any bug report (`BugDetailPage.tsx`), enter an `http://` or `https://` target URL inside **Automated Bug Reproduction**, compose up to 25 ordered structured browser actions, configure optional bounded timeouts/capture toggles, and click **Run Automated Reproduction**. Project viewers see a read-only permissions notice instead of the submission form.
- **Supported Browser Actions**: Developers explicitly choose from the nine backend-supported Playwright actions: `navigate` (same host), `click`, `fill` (with optional `sensitive` masking/redaction), `select_option`, `press_key`, `wait_for_visible`, `capture_screenshot` (optional alphanumeric label), `assert_visible`, and `assert_text`. Plain-text human reproduction steps are never auto-translated into executable code.
- **API Integration & Request Controls**: Submissions route through `runBugReproductionRequest` in `frontend/src/services/api.ts`, attaching the in-memory Bearer access token, `X-CSRF-Token`, `X-Workspace-Id`, `X-Project-Id`, and an `AbortController` signal. An in-flight lock disables duplicate submissions while running, editing form inputs clears stale results, and a `Cancel Request` control aborts the browser request without assuming instantaneous backend termination.
- **Execution Outcomes & Metrics**: `BugReproductionResultPanel.tsx` displays the outcome badge (`Completed`, `Assertion Failed`, `Execution Failed`, `Timed Out`, `Blocked`), duration in milliseconds, total/passed/failed/timed-out step counts, step-by-step execution timings/errors, redacted browser diagnostics, and an advisory reminder that a completed run confirms scripted execution rather than proving defect resolution.
- **Evidence Viewing & Downloading**: Persisted artifacts (`.png` screenshots, diagnostics JSON, summary JSON) display their filename/label, artifact type, size, optional step order, and `persisted` / `failed` / `ephemeral_only` storage status. Preview and download buttons call the existing authenticated attachment endpoint (`GET /api/bugs/:bugId/attachments/:attachmentId`), and `BugEvidenceSection.tsx` + the bug activity timeline automatically sync newly saved attachments.
- **Known Limitations**: Execution is synchronous without streaming percentage progress; Playwright `.zip` trace archives remain `ephemeral_only`; local targets outside `AUTOMATION_ALLOWED_HOSTS` are rejected by the backend; and cross-origin iframe/popup targets are restricted.
- **Security Considerations**: Client-side URL/action validation is strictly for usability—the backend enforces the authoritative server allowlist, DNS/private-IP blocking, workspace/project RBAC, and secret redaction. No raw storage keys, filesystem paths, ML API keys, or credentials are exposed in the browser UI.

Run the frontend automated reproduction E2E suite (in addition to `npm run typecheck` and `npm run build` in `frontend/`):

```powershell
cd frontend
npm run test:e2e:bug-reproduction
```

## Automated Bug Reproduction Security & Verification Summary (Phase 8.5)

Phase 8.5 completed a full-stack security audit, reliability hardening, and regression verification across Phases 8.1–8.4. **Note: Local verification alone does not make this feature production-ready; infrastructure-level network egress isolation and object storage remain deployment prerequisites.**

### Implemented & Tested Protections

- **Action Allowlist & Strict Schemas**: `backend/src/automation/stepValidator.ts` (`z.strict()`) restricts execution to the nine safe actions (`navigate`, `click`, `fill`, `select_option`, `press_key`, `wait_for_visible`, `capture_screenshot`, `assert_visible`, `assert_text`), rejects control characters (including in `fill.value`), unknown fields (`headers`, `cookies`, `script`, `storageState`), and client-supplied allowlists.
- **SSRF & Scheme Controls (Application Level)**: `backend/src/automation/security.ts` enforces `http:`/`https:` only, blocks embedded URL credentials, enforces `AUTOMATION_ALLOWED_HOSTS` (failing closed when empty), blocks cloud metadata hostnames, and rejects loopback/private/link-local/reserved IPv4 (`127.0.0.0/8`, `10.0.0.0/8`, `100.64.0.0/10`, `169.254.0.0/16`, `172.16.0.0/12`, `192.168.0.0/16`, etc.), IPv6 (`::1`, `fe80::/10`, `fec0::/10`, `fc00::/7`), IPv4-mapped/compatible IPv6 (`::ffff:...`, `::127.0.0.1`), and transition addresses (`64:ff9b::`, `2002::/16`, `2001::/32`).
- **Context Isolation & Diagnostics Redaction**: Isolated Playwright `BrowserContext` per run (`acceptDownloads: false`, blocked service workers, unexpected popups auto-closed, HTTPS errors not ignored). `sanitizeUrlForDiagnostics` and `redactSensitiveDiagnosticsText` redact query params, OAuth `#` fragment tokens, Bearer/Basic auth, JWTs, cookies, API keys, passwords, JSON key/value secret strings, and `sensitive: true` fill values.
- **Auth, RBAC, Payload & Error Bounds**: Protected by Bearer JWT + session validation, CSRF double-submit check, Origin verification, deleted/archived exclusion, workspace membership, and project write roles (`lead | contributor | triager`). Body parser malformed JSON (`400`) and >100kb (`413`) errors are mapped safely cleanly without leaking stack traces in production.
- **Evidence Consistency & Concurrency**: Captured PNG/JSON artifacts persist through `uploadBugAttachment` with SHA-256 verification and atomic disk-blob rollback on DB errors; failed/timed-out runs keep evidence while blocked/aborted runs clean up all temporary files. `AutomationConcurrencyGate` caps active Chromium sessions (`1` per user, `2` global; `429` above cap) and clamps client timeouts (`defaultPerStepTimeoutMs=5000`, `defaultMaxExecutionMs=30000`).

### Environment Variables

- `AUTOMATION_ALLOWED_HOSTS` — Comma-separated explicit allowed hostnames (`PORT`-aware). Empty by default (fail-closed).
- `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` — Optional explicit Chrome/Chromium/Edge binary path.
- `AUTOMATION_MAX_STEPS` (`25`), `AUTOMATION_STEP_TIMEOUT_MS` (`5000`), `AUTOMATION_MAX_EXECUTION_MS` (`30000`), `AUTOMATION_EVIDENCE_DIR`.
- `UPLOAD_LOCAL_DIR` (`./uploads`), `UPLOAD_MAX_BYTES` (`10485760` bytes / 10 MB).

### Implemented Controls Not Yet Production-Infrastructure Verified

- **DNS Rebinding / Egress Firewall Isolation**: Application-level `dns.lookup` verification **does not prevent TOCTOU DNS rebinding** between lookup time and Chromium's socket connection. Production deployments **must** run the Chromium runner inside an isolated VPC/network egress policy or forward proxy blocking RFC1918 (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`), loopback, CGNAT (`100.64.0.0/10`), link-local/metadata (`169.254.0.0/16`, `fd00:ec2::254`), and internal IPv6 ranges at the network/kernel level.
- **Dedicated Durable Object Storage & Retention**: Local `LocalAttachmentStorageProvider` and host-local `AutomationConcurrencyGate` have not been verified in multi-instance production; deploy behind `AttachmentStorageProvider` (`s3`/`r2`/`gcs`), virus scanning if required, and scheduled object/row lifecycle retention.

### Remaining Architectural Limitations

- Synchronous HTTP execution (`POST /api/bugs/:bugId/reproduction-runs`) holds the request open without background queueing or streaming step percentages.
- In-memory `AutomationConcurrencyGate` is per Node process (not distributed across horizontally scaled containers).
- Playwright `.zip` trace archives remain `ephemeral_only` and are not persisted in `bug_attachments`.
- Aborting/cancelling an HTTP request in React aborts the browser fetch and signals backend teardown (`AbortController`), but active Chromium steps may take a short moment to unwind.

### Complete Phase 8 Verification Commands

```powershell
# Backend build, unit, security, persistence & regression suites
cd backend
npm run typecheck
npm run build
npm run test:automation
npm run test:bug-reproduction
npm run test:bug-collaboration
npm run test:bugs
npm run test:auth
npm run test:bug-similarity
npm run test:bug-classification

# Python ML regression suite
cd ..\ml-service
.\.venv\Scripts\python.exe -m pytest

# Frontend build & E2E verification suites
cd ..\frontend
npm run typecheck
npm run build
npm run test:e2e:bug-reproduction
npm run test:e2e:bugs
npm run test:e2e:bug-collaboration
npm run test:e2e:bug-similarity
npm run test:e2e:bug-classification
```

## Real-Time Stream Processing Analytics (Phase 9)

Phase 9 implements **Real-Time Stream Processing Using One-Minute Tumbling Window Aggregation** over PostgreSQL `bug_activity_events`, without introducing Kafka, Spark, or a separate message broker:

- **Database Schema (`database/migrations/009_stream_analytics.sql` & `010_severity_wise_analytics.sql`)**:
  - `analytics_worker_checkpoints` — Persists `last_processed_created_at`, `last_processed_event_id`, `total_processed_events`, `last_successful_run_at`, and sanitized `last_error` for restart recovery.
  - `analytics_processed_events` — PK (`event_id`) referencing `bug_activity_events(id)` (`ON DELETE CASCADE`) guaranteeing idempotent exact-once counting via `ON CONFLICT DO NOTHING`.
  - `analytics_tumbling_windows_1m` — Stores UTC 1-minute tumbling window rollups (`bugs_created`, creation-time severity breakdowns `bugs_created_critical`, `bugs_created_high`, `bugs_created_medium`, `bugs_created_low`, `bugs_resolved`, `bugs_reopened`, `status_changes`, `severity_changes`, `severity_escalations`, `priority_changes`, `assignee_changes`, `comments_added`, `attachments_added`, `reproduction_updates`, `checklist_updates`, `reproduction_executions`, `reproduction_passed`, `reproduction_failed`) keyed on `(workspace_id, project_id, window_start)` with composite FK isolation to `projects(workspace_id, id)`.
  - Extends `bug_activity_events.event_type` cleanly to include `priority_changed` and `reproduction_executed` alongside all existing event types. (Note: historical events created before migration `009` do not contain legacy `priority_changed` or `reproduction_executed` source records because those transitions were only logged starting in migration `009`; `bug_created` historical rows include initial severity in `new_value`.)
- **Node.js Stream Analytics Worker & Historical Backfill (`backend/src/workers/analyticsWorker.ts`, `backend/src/scripts/backfillAnalytics.ts`, `backend/src/services/streamAnalyticsWorker.service.ts`)**:
  - Polls every `2s` (`ANALYTICS_POLL_INTERVAL_MS`), reading ascending `(created_at ASC, id ASC)` batches of `250` (`ANALYTICS_BATCH_SIZE`) with a `300s` (`ANALYTICS_LOOKBACK_SECONDS`) overlapping lookback window to safely catch late-committing MVCC transactions while preventing double-counting via `analytics_processed_events`.
  - `backfillHistoricalAnalytics` (`npm run worker:analytics:backfill`) safely drains all pre-checkpoint historical `bug_activity_events` from epoch using the exact same advisory lock and idempotency ledger without double-counting or mutating source records.
  - Runs each batch in a single ACID transaction with `pg_try_advisory_xact_lock` + `FOR UPDATE` checkpoint locking and shuts down cleanly on `SIGINT`/`SIGTERM`.
- **Backend APIs & Dashboard UI**:
  - `GET /api/workspaces/:workspaceId/analytics?range=15m|1h|24h&projectId=...` and `GET /api/projects/:projectId/analytics?range=15m|1h|24h` enforce workspace/project RBAC and expose `summary`, 1-minute UTC `series` (including creation-time severity breakdowns), and `freshness` (`healthy`, `lagging`, `stale`, `not_started`, `error`).
  - `DashboardPage.tsx` integrates `StreamAnalyticsSection.tsx` (Recharts `AreaChart` & `BarChart`, severity breakdown pills, automatic `30s` non-overlapping background refresh with last-refreshed timestamp and unmount cleanup, time-range pills, project filter dropdown, worker freshness badge, empty/loading/error states) alongside real database-backed workspace KPI counts, active projects, and recent bug reports.

### Running & Testing Phase 9 Analytics

```powershell
# Start dedicated analytics worker loop
cd backend
npm run worker:analytics

# Safely backfill historical unprocessed events
npm run worker:analytics:backfill

# Run worker, tumbling-window, backfill, concurrency & SQL reconciliation tests
npm run test:analytics

# Run Playwright full-stack analytics E2E test
cd ..\frontend
npm run test:e2e:analytics
```

## Render Free Native Node.js Deployment Notes (Phase 10.3.4)

DebugBridge's Express + Socket.IO backend supports Render's native Node.js Web Service (`Node >= 22.0.0`):

- **Root Directory**: `backend`
- **Build Command**: `npm ci --include=dev && npm run build` (ensures TypeScript compiles `dist/` even when `NODE_ENV=production` is set)
- **Start Command**: `npm run start` (`node dist/server.js`)
- **Health Check Path**: `/api/health` (returns HTTP `200` JSON with separate `server` and `database` readiness checks)
- **PostgreSQL Migrations**: Run `node dist/scripts/migrate.js up` cleanly against the target PostgreSQL 15+ `DATABASE_URL` before traffic cutover (with `PGSSL=true`).
- **Ephemeral Uploads Limitation**: `LocalAttachmentStorageProvider` stores uploaded files in `UPLOAD_LOCAL_DIR` (`./uploads`), which is **ephemeral** on Render Free Web Services and resets on restarts/redeploys. When routing through Vercel free-tier `/api` rewrites, set `UPLOAD_MAX_BYTES=4194304` (`4 MB`).
- **Playwright Fail-Closed Behavior**: Native Render does not install Chromium. Keep `AUTOMATION_ALLOWED_HOSTS` unset (`fail-closed`, rejecting reproduction runs safely with `403` / `503`) on Render Free native Node deployments while keeping local Playwright testing unchanged.
- **Trusted Proxy (`TRUST_PROXY`)**:
  - Use `TRUST_PROXY=1` when traffic hits Render directly (and for direct protection against forged `X-Forwarded-For` headers).
  - Understand the Vercel rewrite trade-off: `/api` traffic proxied from `*.vercel.app` -> `*.onrender.com` traverses 2 hops (`Vercel` + `Render`); setting `TRUST_PROXY=2` reads browser IPs from Vercel rewrites cleanly but would let direct `*.onrender.com` callers spoof 1 `X-Forwarded-For` entry, whereas `TRUST_PROXY=1` locks direct callers to their real IP while pooling Vercel-proxied users under Vercel's edge POP IPs.

## Supabase Free PostgreSQL Connection Guide (Phase 10.3.6)

DebugBridge uses **Supabase solely as managed PostgreSQL** (preserving custom Argon2id passwords, JWT access tokens, rotating sessions, CSRF protection, and RBAC—never Supabase Auth). No schema or migration edits are required.

- **Two Connection URLs (IPv4-compatible via Supavisor)**:
  - `DATABASE_URL` (Render Web Service + Analytics Worker): Use **Supabase Transaction Pooler (port `6543`)**:
    `postgresql://postgres.<project-ref>:<password>@aws-0-<region>.pooler.supabase.com:6543/postgres?sslmode=require`
  - `MIGRATION_DATABASE_URL` (`npm run db:migrate` / `npm run db:status`): Use **Supabase Session Pooler (port `5432`)**:
    `postgresql://postgres.<project-ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres?sslmode=require`
    Why: `migrator.ts` acquires session-scoped `pg_advisory_lock`, which requires Session Mode (`5432`), while Express API row locks and worker `pg_try_advisory_xact_lock` are transaction-scoped and work cleanly on Transaction Mode (`6543`).
- **Connection Pool Limits**:
  - `DB_POOL_MAX` defaults to `5` (valid range `1..50`) for the Express API.
  - `ANALYTICS_DB_POOL_MAX` defaults to `2` for `worker:analytics` via singleton pool defaults.
  - `DB_CONNECT_TIMEOUT_MS` defaults to `10000` (`10s`, valid range `1000..60000`) to accommodate cross-region TLS handshakes.
  - Set `PGSSL=true` explicitly in hosted environments (`?sslmode=require` also auto-enables TLS when `PGSSL` is unset).
- **Security Note**: Disable Supabase's public PostgREST Data API in the Supabase dashboard (`Settings -> API`) so `public` tables (`users`, `user_sessions`, `bug_reports`) are accessible only to your backend over Postgres.
