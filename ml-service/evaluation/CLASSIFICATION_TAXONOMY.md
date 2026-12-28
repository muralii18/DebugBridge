# DebugBridge Bug Classification Taxonomy & Feasibility Notes (Phase 7.2.1)

> [!NOTE]
> Everything in [`synthetic_classification_dataset.json`](./synthetic_classification_dataset.json) is **explicitly synthetic** for dataset validation and future baseline modeling experiments. These labels do **not** represent real-world production triage distributions or human developer decisions.

## 1. Classification Taxonomy (9 Mutually Understandable Categories)

The 8 proposed domain categories map cleanly to DebugBridge's full-stack architecture, refined with an explicit 9th fallback class (`other_unclassified`) and crisp boundary rules to minimize ambiguity:

| Key | Display Name | Scope & Clear Definition | Concrete DebugBridge Examples |
| --- | --- | --- | --- |
| `authentication_authorization` | Authentication & Authorization | Registration, sign-in, Argon2id password checks, JWT access tokens, HTTP-only refresh rotation/revocation, CSRF token checks, origin checks, session listing, and workspace/project RBAC enforcement (`owner`/`admin`/`member`/`viewer`, `lead`/`contributor`/`triager`/`viewer`). | Rotated refresh JWT returns `401`; invite redirect drops `returnUrl`; workspace admin blocked from inviting members. |
| `api_backend_errors` | API & Backend Errors | Express route matching, Zod validation transforms, HTTP 4xx/5xx controller defects, status transition rules, non-database business logic bugs, and malformed HTTP error wrappers not specific to Auth, DB, Security, Uploads, Performance, or Socket.IO. | `PATCH /api/bugs/:bugId` clears `moduleName`; duplicate archive throws `500` instead of `409`; static route shadowed by `:projectId`. |
| `database_issues` | Database Issues | PostgreSQL 17 connectivity, `pg.Pool` connection handling, SQL queries, transaction rollbacks, unique/FK/CHECK constraint violations (`23505`, `23503`, `23514`, `40P01`), microsecond keyset pagination, triggers (`set_updated_at`, `issue_prefix`), soft-delete `deleted_at` filtering, and migrations. | Concurrent `issue_number` collision (`23505`); `bug_reports_closed_ts_chk` failure; `pg.Pool` client leak; `LOWER(email)` uniqueness gap. |
| `ui_frontend_issues` | UI & Frontend Issues | React component rendering, React Router URL sync, client state management, Tailwind CSS responsive layout/overflow, modal keyboard UX, stale filters, contrast/visual rendering, and UI validation banners. | Bug severity filter resets on inline assign; horizontal overflow at `360px` mobile; `BugSeverityBadge` crash on unknown enum; Enter doesn't clear composer. |
| `performance_issues` | Performance Issues | High latency, timeouts (`504`), slow SQL scans / N+1 queries, missing indexes, Vite bundle bloat, backdrop-blur GPU frame drops, V8 heap leaks, keystroke re-render lag, event-loop blocking, and reconnect storms. | `ILIKE` scan takes 4.5s on 50k bugs; N+1 user queries in activity timeline; similarity request hits `ML_SERVICE_TIMEOUT_MS=3000`; `.toarray()` memory spike. |
| `security_issues` | Security Issues | Exploit vectors and policy breaches: cross-workspace/cross-project tenant data leaks, stored/DOM XSS, secret/token/hash leakage in logs or JSON, path traversal, open redirects, rate-limit spoofing bypass, privilege escalation, and missing `HttpOnly`. | Cross-workspace attachment download; stored XSS in attachment preview; `X-ML-API-Key` logged on error; `password_hash` exposed; member self-promotion. |
| `file_upload_storage` | File Upload & Storage | Multipart attachment ingestion (`multer`), MIME/magic-byte verification, upload limits (`413`), storage path resolution (`ENOENT`/`EACCES`), truncated download streams, UTF-8 filename handling, and orphan blob cleanup on attachment delete. | `.webp` magic-byte mismatch; `413` HTML error on 25MB upload; orphaned disk blob after `DELETE` attachment; truncated MP4 stream. |
| `realtime_communication` | Real-Time Communication | Socket.IO transport/reconnects, debugging room join/leave/close lifecycle, multi-tab participant presence (`RoomPresenceManager`), live chat delivery, typing indicators (`typing:start`/`typing:stop`/`typing:update`), and room session history sync. | Ghost typing banner stays after disconnect; multi-tab disconnect drops active user; reconnect duplicates boundary chat message; `room:leave` skipped on unmount. |
| `other_unclassified` | Other / Unclassified | Fallback for reports lacking technical signal (`"Something seems wrong"`), build/CI/linter/tsconfig issues, packaging warnings, and documentation typos outside application runtime domains. | Empty `"Help troubleshooting"` ticket; `README.md` command typo; Windows CRLF Prettier diff; Ubuntu CI Chromium binary lookup. |

## 2. Disambiguation & Ambiguity Guidance

When a bug report mentions keywords spanning multiple categories, labeling follows a **root-cause priority rule**:

1. **Security impact overrides component domain**: A stored XSS triggered inside an uploaded file preview (`CLF-090`) or path traversal in upload filename sanitization (`CLF-093`) is labeled `security_issues`, not `file_upload_storage`. Similarly, horizontal privilege escalation (`CLF-100`) or cross-workspace data access (`CLF-089`) is labeled `security_issues`, whereas ordinary login/token/CSRF bugs without cross-tenant exploit behavior (`CLF-005`, `CLF-008`) stay `authentication_authorization`.
2. **Latency/resource exhaustion root cause -> `performance_issues`**: A 4.5-second `ILIKE` query (`CLF-073`) or N+1 user query loop (`CLF-074`) is labeled `performance_issues` even though SQL is involved, whereas SQL correctness errors, deadlocks (`40P01`), missing `deleted_at` filters, or `23505` constraint failures are `database_issues`.
3. **Fallback strictly when signal is absent or out-of-domain**: Use `other_unclassified` only when no domain subsystem can be inferred without guessing, or when the defect concerns repository docs/CI/build tooling.

## 3. Category vs Module (`module_name`) vs Severity vs Priority

These four concepts in DebugBridge serve independent purposes and must not be conflated:

| Attribute | Storage / Constraint in DebugBridge | Meaning |
| --- | --- | --- |
| **Classification Category** *(proposed ML target)* | 9-class controlled taxonomy above *(not persisted to Postgres yet)* | Engineering failure domain (e.g., `database_issues`, `security_issues`) for triage routing and trend analytics. |
| **`module_name`** | `bug_reports.module_name` (`TEXT`, nullable, max `120` chars in Zod) | Free-form application feature/component name supplied by the reporter (e.g., `AuthContext.tsx`, `billing-export`, `DebuggingRoomPage`). Project-specific, not normalized. |
| **`severity`** | `bug_reports.severity` (`TEXT NOT NULL DEFAULT 'medium'`, `CHECK` in `'critical'`, `'high'`, `'medium'`, `'low'`) | Technical & user-facing blast radius (crash/data loss/workaround availability). |
| **`priority`** | `bug_reports.priority` (`TEXT NOT NULL DEFAULT 'medium'`, `CHECK` in `'urgent'`, `'high'`, `'medium'`, `'low'`) | Business & scheduling urgency (release blocker, customer SLA, sprint commitment). Note: `'critical'` (severity) intentionally differs from `'urgent'` (priority). |

## 4. Severity & Priority Feasibility Assessment (Part B)

Inspection of `database/migrations/001_initial_schema.sql`, `database/migrations/003_bug_report_fields.sql`, `backend/src/validators/bug.validator.ts`, and `frontend/src/types/bug.ts` confirms:

1. **Both `severity` and `priority` use well-defined 4-level schemas**, defaulting to `'medium'`.
2. **Separate targets are mandatory**: Severity measures technical impact (`critical`), whereas priority measures scheduling urgency (`urgent`). A security regression or crash on an unused admin tool can be `high` severity / `low` priority, while a visual branding typo before a launch demo can be `low` severity / `urgent` priority.
3. **Why severity & priority models are deferred in Phase 7.2**:
   - **No real labeled production triage corpus exists yet**: Most seeded/test bugs default to `'medium'`.
   - **Priority requires non-textual context**: SLA tiers, active sprint scope, release freezes, customer impact count, and team capacity live outside bug descriptions.
   - **Synthetic severity/priority labels would encode arbitrary author bias**: Training a classifier on synthetic severity rules would only memorize artificial templates rather than real triage policy.
   - Therefore, Phase 7.2 focuses strictly on **9-category supervised classification** (`severity_priority_included: false`). Both `severity` and `priority` must remain manually controlled by developers unless sufficient human-triaged historical data becomes available later.

## 5. Synthetic Dataset Summary & Limitations

- **File**: `ml-service/evaluation/synthetic_classification_dataset.json` (**144 examples**, IDs `CLF-001`..`CLF-144`, completely disjoint from duplicate-detection `synthetic_bug_dataset.json`).
- **Distribution**:
  - `authentication_authorization`: 18
  - `api_backend_errors`: 18
  - `database_issues`: 18
  - `ui_frontend_issues`: 18
  - `performance_issues`: 16
  - `security_issues`: 16
  - `realtime_communication`: 16
  - `file_upload_storage`: 14
  - `other_unclassified`: 10
- **Limitations & Path to Production**:
  - Synthetic wording reflects clean engineering prose rather than noisy user screenshots, fragmented customer tickets, or multi-language workspace conventions.
  - Before trusting automated triage suggestions in production, DebugBridge will need **human-labeled real bug reports** audited across multiple engineering teams with measured inter-annotator agreement (Cohen's kappa) and stratified train/validation/test splits.
