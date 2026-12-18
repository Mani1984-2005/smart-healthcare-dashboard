# Module 1 — Architecture Exception Review

**Date:** 2026-12-19  
**Repository:** `E:\MediCare-Pro\smart-healthcare-dashboard`  
**Scope:** Synchronous OCR/AI request-path execution (finding **M5**), plus any related architecture decisions surfaced during remediation.  
**Status:** Decision record for **owner acceptance**. No worker/queue or other architecture change has been introduced.

---

## 1. Exception: Synchronous OCR / AI Processing in the HTTP Request Path (M5)

### 1.1 What remains synchronous

- `POST /api/prescription-uploads` (and related upload/extraction paths) performs file storage, image preprocessing, OCR (`PaddleOCR` or `Tesseract`), text parsing/medicine matching, and database/audit persistence **within the HTTP request** before responding.
- Clinical-assistant/MedGemma endpoints call the configured local AI endpoint synchronously within the request.
- No background job queue, worker pool, outbox, or asynchronous `202 Accepted` workflow is implemented. Legacy `backend/routes/queue.js` / `queueService.js` (Firebase-backed) is **not mounted** by the live app and is not used.

### 1.2 Why synchronous processing remains

1. **Original remediation scope**: M5 was classified in the audit as a scalability/operational risk needing an architecture decision, not a correctness/security defect. Rewriting to asynchronous processing would change API contracts (status polling/webhooks), frontend upload UX, persistence schema (`status` state machine), and cleanup semantics — an architecture change beyond Module 1 remediation without explicit approval.
2. **Existing clients expect immediate OCR results**: The frontend upload flow and the live integration test assert `201` with `status: 'ocr_complete'` and extracted OCR text in the response. Changing to async would break frontend/backend contract compatibility unless a coordinated migration is approved.
3. **Local/offline deployment model**: OCR (PaddleOCR/Tesseract) and AI (MedGemma/local) are local services; there is no managed queue infrastructure provisioned in the environment. Introducing a broker/worker requires deployment, monitoring, and failure-recovery design.
4. **Human-review gate preserved**: OCR output is explicitly treated as unverified; pharmacist confirmation remains required. Synchronous execution does not bypass that gate.

### 1.3 Current request timeout behavior

- Default request timeout: **30,000 ms** (`REQUEST_TIMEOUT_MS` override).
- Upload/prescription OCR routes use a minimum of **90,000 ms** (configurable; below 90 s is clamped for OCR routes).
- On timeout the middleware responds once with `504 GATEWAY_TIMEOUT` (structured error envelope) and **ignores any later handler writes** (fixed in M6; regression-tested).
- The OCR client call to PaddleOCR uses `AbortSignal.timeout(120000)` (120 s) inside `runPaddleOcr`.
- **Important limitation:** Timeout ends the HTTP response only; it **does not cancel** in-flight DB queries, OCR subprocess/HTTP work, or AI inference. Work may finish in the background after the client has received `504`. There is no durable retry/status record for timed-out work unless the handler completes its own persistence path.

### 1.4 Resource and concurrency limitations

- Each upload holds a Node.js request handler plus DB connection(s) for the duration of OCR/preprocessing; long OCR jobs increase pool pressure and can delay unrelated requests that need DB connections.
- PaddleOCR/MedGemma local services may have limited GPU/CPU concurrency (single GPU, model memory footprint). Concurrent uploads queue at the external service or compete for VRAM; Node does not enforce a global OCR concurrency limit.
- Large uploads and OCR worker memory can spike; `sharp` preprocessing and PDF rendering add memory/CPU load.
- Node event loop impact is limited for network I/O waits, but JSON parsing/DB work and synchronous CPU tasks can add latency under load.
- Rate limiting exists for auth identity routes; upload endpoints rely on auth/OCR access gates and standard API rate limiters where configured, not a dedicated OCR job budget.

### 1.5 Failure and retry behavior

- **OCR provider failure:** If `OCR_FALLBACK_TO_TESSERACT=false` (current `.env` value), OCR failure returns an error (no silent fake output). If enabled, the system may fall back to Tesseract when available.
- **Client retry:** A client retrying after a `504` or transient `502`/`503` may create a **duplicate upload/job** (no idempotency key on prescription upload). Duplicate cleanup is not automatic for timed-out work.
- **DB failure mid-pipeline:** Existing transactional persistence/audit paths roll back where wrapped in transactions; otherwise partial state is surfaced via error responses/audit warnings (per pipeline tests). No automatic retry scheduler exists.
- **Timeout after DB commit:** The client may receive `504` even though the upload row was actually persisted; the response body is lost. A subsequent list/query can reveal the row.
- **Observability:** Structured logging with `request-id`, timeout logs, and audit tables exist; there is no dead-letter queue or job dashboard.

### 1.6 Operational risks

| Risk | Likelihood under pilot load | Impact | Current mitigation |
|---|---|---|---|
| DB connection pool exhaustion from slow OCR requests | Medium | High (API latency/timeouts across modules) | Pool limits/timeouts; 90 s route timeout; monitoring via request metrics/logs. |
| GPU/VRAM contention or OCR service saturation | Medium | High (OCR failures/timeouts) | Single local service; fallback option (Tesseract); pharmacist review gate. |
| Duplicate uploads after client retry | Medium | Medium (storage/PHI duplication) | No upload idempotency key; operational procedure required; audit trail exists. |
| Lost response after timeout despite persisted row | Low–Medium | Medium (confusing UX, duplicate retry) | Timeout logged; client should reconcile via listing; document operational guidance. |
| Process restart during in-flight OCR | Low | Medium (orphaned files/rows) | Storage cleanup paths; startup does not auto-resume jobs. |
| Resource amplification / denial of service by authenticated heavy users | Low–Medium | Medium | Auth/ownership gates now enforced; rate limiting is partial (upload routes not queued). |

### 1.7 Conditions that would justify a background worker / queue

Adopt an asynchronous architecture only if one or more becomes true:

1. Pilot or production concurrency approaches OCR latency × request rate such that DB pool or GPU saturation causes unrelated API degradation.
2. OCR/AI latency regularly approaches the 90 s route timeout (for example, multi-page PDFs, large images, or CPU-only fallback).
3. Product requirements need durable retries, progress UI, cancellation, or batch uploads.
4. Multiple API instances need shared work distribution or scaling OCR workers independently from web nodes.
5. Compliance/audit requires guaranteed processing of accepted uploads even if the HTTP client disconnects.
6. Operational monitoring shows meaningful rates of timeout-with-lost-response or duplicate uploads.

If adopted, the design should include: `202 Accepted` + job status endpoint/polling (or webhook), durable job table/outbox with idempotency key, configurable worker concurrency and retry with backoff/dead-letter handling, deterministic cancellation, and migration of the live integration contract with frontend updates. This would be a separate approved work package (new dependencies/infrastructure require budget/architecture approval; no paid inference APIs).

### 1.8 Acceptance impact

**This exception does not block Module 1 acceptance if the owner formally accepts it as a documented operational limitation** with compensating controls: route-specific timeout, single-response enforcement (M6), auth/tenant/patient gates, pharmacist human-review gate, and operational monitoring/runbook notes (`docs/API.md` documents the behavior). It remains an **architecture exception requiring explicit owner acceptance**; it is not silently waived. Until owner acceptance is recorded, Module 1 is not eligible for unqualified 100%.

---

## 2. Other Architecture / Environment Exceptions and Constraints

| Item | Classification | Current state | Acceptance condition |
|---|---|---|---|
| Legacy queue/Firebase stack and deprecated directories (H5) | Owner cleanup decision | Retained unmounted; documented deprecated; see `MODULE_1_CLEANUP_APPROVAL_REQUEST.md`. | Owner approves retention or atomic removal. |
| Duplicate `backend/schema_enterprise.sql` (L6) | Owner cleanup decision | Byte-identical duplicate; canonical used by migrator/PGlite. | Owner approves removal or retention. |
| Stray root artifacts (L7) | Owner cleanup decision | Retained untouched; `firebase-applet-config.json` identified as active and must stay. | Owner approves cleanup set. |
| External PaddleOCR service unavailable | Environment blocker | No PaddleOCR service source/startup command exists in repository; Python package not installed; port 8001 closed; `PADDLEOCR_API_TOKEN` empty in `.env`. Per instructions no new OCR implementation was introduced. 4 live tests remain skipped. | Provision/authorize canonical PaddleOCR service and token, then run `prescriptionUploads.live.test.js` against disposable PG. |
| Keycloak live realm | Environment/verification gap | No live Keycloak realm provisioned; verification is via unit/dev-token/RS256-JWKS tests. | Staging Keycloak realm validation before production activation. |
| Shared external PostgreSQL test concurrency | Operational constraint | Migration files run on first test file; parallel test files against the same fresh DB race on `CREATE TABLE custom_sql_migrations`. Sequential `--test-concurrency=1` required for shared external DB; default PGlite is isolated per worker. | Use sequential execution for shared disposable PG in CI. |

**No worker, queue, or paid inference service was introduced. No irreversible architecture decision has been made in this review.**
