# PRD: Phase 5 — Cloud Auth, Cross-Device Sync & Android Offline-First PWA

| Field | Value |
| --- | --- |
| **Phase** | Phase 5 — Deployment, Auth, Drive Backup & Android Offline PWA |
| **Status** | **Part A & Part B Implemented** (SRS `v2.0`) |
| **Version** | `1.1` |
| **Date** | 2026-12-30 |
| **Reference Specs** | [SRS.md](../SRS.md) · [DESIGN.md](../DESIGN.md) |

---

## 1. Introduction / Overview

DeuxCer began as a single-tenant local desktop app. Deploying it publicly on **Railway** and using it reliably from an **Android phone** introduces two complementary requirements:

- **Part A — Railway Deployment, Google OAuth 2.0, Per-User Isolation & Google Drive App Backup *(Implemented)*:** Users sign in with any Google account, receive a completely isolated workspace (`journal_entries`, `entities`, `life_events`, `wiki_pages`, `settings`, `rag_embeddings`), and back up/sync their database via Google Drive's hidden `appDataFolder` — while keeping Daylio CSV folder sync separate and removing Local Folder sync entirely.
- **Part B — Android Offline-First Installable PWA & Local-First SQLite-WASM *(Implemented)*:** Makes DeuxCer an installable Android standalone app powered by browser **SQLite-WASM (`@sqlite.org/sqlite-wasm` + `opfs-sahpool`)** inside a dedicated Web Worker as the primary Live engine across browsers. Journals, FTS5 search, charts, entities, wikis, manual CSV import, and RAG prompt generation work 100% offline at `0 ms` latency, syncing cleanly via **Last-Write-Wins (LWW)** with a 1-copy rolling previous-snapshot safety net once back online.

---

## 2. Goals

- **Part A (Implemented):**
  - Deploy safely on Railway with HTTPS reverse-proxy support, persistent `/data` volume, and zero cross-user data leakage.
  - Gate Live mode behind open Google Sign-In (`openid email profile drive.appdata` — non-sensitive scopes only) while keeping Demo mode publicly viewable.
  - Back up and restore complete per-user SQLite snapshots in Google Drive `appDataFolder` with auto-pull on sign-in, ~15s debounced auto-backup, conflict handling, and manual `.db`/`.db.gz` + local legacy DB migration tools.
  - Remove Local Folder sync completely and store each user's separate Daylio Drive folder URL inside SQLite `app_settings`.
- **Part B (Implemented):**
  - Install DeuxCer as a standalone Android PWA with offline app shell, cached IBM Plex fonts, cached SQLite-WASM binary, and mobile bottom tab bar (`<= 768px`).
  - Run existing TypeScript `analytics`, `repositories`, `wiki`, `rag`, and `ingestion` modules identically on Node `DatabaseSync` and browser SQLite-WASM (`opfs-sahpool`) without `SharedArrayBuffer` / COOP-COEP headers.
  - Boot straight into Live Mode in Airplane Mode using cached offline profile metadata, keeping offline edits safe in OPFS.
  - Sync seamlessly across PC and Android using automatic Last-Write-Wins (LWW) with a quiet 1-copy rolling safety snapshot (`prev.db` / `deuxcer-backup-prev.db.gz`).

---

## 3. User Stories

### Part A — Railway Deployment, Google OAuth, Per-User Isolation & Drive App Backup *(Implemented)*

### US-P5-01: Open Google Sign-In & Auto-Demo Landing
**Description:** As a visitor or returning user, I want to land immediately in Demo Mode when signed out and sign in with any Google account to access my private Live workspace.

**Acceptance Criteria:**
- [x] Signed-out visitors automatically load public, read-only Demo Mode (`mode=demo`).
- [x] Clicking **Live** or **Sign in with Google** opens `SignInModal` and initiates Google OAuth 2.0 Authorization Code + PKCE S256 (`openid email profile https://www.googleapis.com/auth/drive.appdata`, no email allowlist).
- [x] Unauthenticated calls to Live API routes return `401 AUTH_REQUIRED`; Demo SSRF/mutation probes (`POST /config/sources/test`, `POST /rag/ollama-config/test`) are rejected.
- [x] Header displays a compact **Account & Cloud Sync** popover (avatar, sync dot, last backup time, **Back up Now**, **Restore from Cloud**, Settings shortcut, **Sign Out**).
- [x] Localhost-only single-use Browser Handoff Link (`/api/auth/local-handoff`, 2-minute TTL, hashed token) transfers an external browser session to Antigravity's internal browser for debugging; strictly disabled (`404`) in production.
- [x] Typecheck and tests pass.
- [x] Verify in browser: Auto-Demo landing, `SignInModal`, and header controls work cleanly at `1280×900` and `768×1024`.

### US-P5-02: Strict Per-User SQLite Tenant Isolation & Encrypted Tokens
**Description:** As a user, I want complete isolation between my journals, entities, wikis, settings, and OAuth tokens and every other user's data.

**Acceptance Criteria:**
- [x] Central `<dataDir>/auth.db` stores `users`, SHA-256 hashed HTTP-only `deuxcer_session` cookies (`SameSite=Lax`, `Secure` over HTTPS), `oauth_states`, `local_handoff_tokens`, and `user_sync_state`.
- [x] Google access/refresh tokens are encrypted at rest with **AES-256-GCM** using `TOKEN_ENCRYPTION_KEY` / `SESSION_SECRET`.
- [x] Each Google `sub` maps to an isolated `<dataDir>/users/<sha256(sub).slice(0,32)>/deuxcer.db` managed by LRU `UserDbManager` with per-user `AsyncJobRunner` and exclusive async mutex for backup/restore swaps.
- [x] `/api/health` exposes `authMode` and `googleOAuthConfigured` without leaking any user's entry count.
- [x] Typecheck and tests pass (`authAndCloudSync.test.ts` verifies strict User A vs User B isolation).

### US-P5-03: Google Drive `appDataFolder` Cross-Device Sync & Conflict Protection
**Description:** As a user, I want my entire private database backed up automatically to my hidden Google Drive `appDataFolder` so my data persists across Railway restarts and syncs across devices.

**Acceptance Criteria:**
- [x] Creates atomic gzipped snapshots (`deuxcer-backup.db.gz` via `VACUUM INTO` after clearing transient `background_jobs`) and uploads `deuxcer-manifest.json` (`revision`, `sha256`, `sizeBytes`, `entryCount`, `updatedAt`, `schemaVersion`) strictly after the backup upload completes.
- [x] Auto-pulls newer cloud backups on sign-in (skipping redundant pulls when revision + SHA-256 already match).
- [x] Schedules a ~15s debounced auto-backup after every Live mutation and completed background job, preserving `dirty = true` if concurrent edits land mid-flight.
- [x] Detects concurrent divergence via optimistic revision checks (and guards dirty `pull` even at equal revisions), surfacing `SyncConflictBanner` with **Use Cloud Backup**, **Overwrite Cloud with Local**, and **Download Local Copy**.
- [x] Detects missing `drive.appdata` scope (HTTP `403` insufficient permissions) or revoked refresh tokens (`invalid_grant`) and surfaces `reauth_required` with **Reconnect Google**.
- [x] Typecheck and tests pass (`driveAppData.test.ts`, `dbSnapshot.test.ts`, `authAndCloudSync.test.ts`).

### US-P5-04: Manual Backup/Restore, Legacy DB Claim & Local Folder Removal
**Description:** As a user migrating from local DeuxCer to Railway, I want manual `.db`/`.db.gz` backup tools, one-click legacy DB claiming, and no obsolete Local Folder sync controls.

**Acceptance Criteria:**
- [x] Settings → **Sync & Account** separates **Google Account & Cross-Device App Backup** from **Daylio Journal CSV Sync (Separate)**.
- [x] Provides **Download Backup (.db.gz)** and **Restore from File (.db / .db.gz)** (validating SQLite header, flushing WAL mode, checking `PRAGMA quick_check` and core tables, auto-migrating older schemas forward, rejecting JSON/text payloads immediately).
- [x] Provides one-click **Import existing local DB** when running locally with legacy `data/deuxcer.db` (read-only copy preserving historical `'local_folder'` `import_runs` rows and migrating `gdriveFolderUrl` from `.deuxcer.local.json`).
- [x] Completely removes Local Folder sync UI, `localFolder.ts`, `DEUXCER_LOCAL_FOLDER`, and `local_folder` sync source from Settings, Import Modal, and backend.
- [x] Stores each user's Daylio link-shared Google Drive folder URL inside SQLite `app_settings` (`sync.gdrive_folder_url`) so it travels with the backup.
- [x] Typecheck and tests pass.
- [x] Verify in browser: Settings → Sync & Account and Import Modal show zero Local Folder controls.

### US-P5-05: Railway Reverse-Proxy Deployment Readiness
**Description:** As a deployer, I want DeuxCer to bind cleanly on Railway behind HTTPS with persistent Volume storage and clear environment configuration.

**Acceptance Criteria:**
- [x] Enables `app.set("trust proxy", 1)` and binds `0.0.0.0` automatically in production/Railway environments.
- [x] Documents `DEUXCER_DATA_DIR`, `PUBLIC_BASE_URL`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`, `SESSION_SECRET`, `TOKEN_ENCRYPTION_KEY`, and `RAILPACK_NODE_VERSION=24` in `.env.example`.
- [x] Warns on startup if production runs without `SESSION_SECRET` / `TOKEN_ENCRYPTION_KEY`.
- [x] Typecheck and build pass.

---

### Part B — Android Offline-First Installable PWA & SQLite-WASM Engine *(Implemented)*

### US-P5-06: Universal SQLite Core Adapter (Stage A)
**Description:** As a developer, I want a thin synchronous `SqlDb` adapter interface and universal SHA-256/UUID helpers so existing backend TypeScript logic runs identically in Node and in the browser.

**Acceptance Criteria:**
- [x] Introduce a ~30-line `SqlDb` interface wrapping `exec`, `prepare().get/all/run`, and transaction helpers without `node:fs`, `node:path`, or Express imports in core domain modules.
- [x] Extract universal SHA-256 / UUID helpers replacing the 3 Node-only `node:crypto` calls in shared analytics/repository/wiki/rag/ingestion modules.
- [x] All existing Vitest unit & integration tests continue passing against the Node `DatabaseSync` adapter with zero regressions.
- [x] Typecheck passes.

### US-P5-07: Local-First SQLite-WASM Web Worker & OPFS Storage (Stage B)
**Description:** As an Android or desktop user, I want my Live database stored locally in fast browser storage (`opfs-sahpool`) so queries and edits run at `0 ms` latency even without internet access.

**Acceptance Criteria:**
- [x] Runs `@sqlite.org/sqlite-wasm` with FTS5 inside a dedicated Web Worker persisted via `opfs-sahpool` (no `SharedArrayBuffer` / COOP-COEP headers required, keeping Google OAuth & external avatars working).
- [x] Calls `navigator.storage.persist()` on first Live boot to protect the OPFS database from Android storage eviction.
- [x] Routes `src/api/client.ts` Live operations (Overview, Explorer FTS5, Day Reader, manual Daylio `.csv` import, Entities CRUD/`Scan Journals`/Cleanup Relay, Life Events, Wiki read/edit/revisions/Relay, Glass-Box RAG over synced vectors, Settings, manual `.db`/`.db.gz` export/restore) directly through the local SQLite-WASM worker.
- [x] Keeps online-only actions (Google Sign-In/Reconnect, Drive App Backup sync, Daylio Drive folder URL fetch, Neural NER ONNX, Semantic Embedding Re-Indexing ONNX, remote Ollama) gracefully disabled with a clear offline indicator when disconnected.
- [x] Typecheck and unit tests pass.

### US-P5-08: Offline Cold Launch & Last-Write-Wins Sync with Rolling Safety Net (Stage B)
**Description:** As an Android user opening DeuxCer in Airplane Mode, I want it to boot straight into my Live data and sync smoothly via Last-Write-Wins when I reconnect — with a hidden recovery snapshot just in case.

**Acceptance Criteria:**
- [x] Caches a lightweight auth profile (`userId`, `name`, `email`, `avatarUrl`, `baseRemoteRevision`, `localUpdatedAt`, `dirty`) alongside the OPFS DB so cold launch offline opens Live Mode directly instead of Demo Mode.
- [x] On reconnect, quietly re-validates `/api/auth/me`; if the session expired, preserves all offline edits safely in OPFS until the user signs back in.
- [x] Triggers automatic sync on browser `online` event, `visibilitychange` (app foreground), and ~15s idle after local writes.
- [x] When only one device edited, fast-forwards cleanly (push or pull `.db.gz`).
- [x] When both Android (offline) and PC edited before syncing, compares `localUpdatedAt` vs. `remoteUpdatedAt` and applies **Last-Write-Wins** automatically with zero blocking conflict modals.
- [x] Before overwriting either side, quietly saves a 1-copy rolling previous snapshot (`prev.db` locally in OPFS and `deuxcer-backup-prev.db.gz` in Drive), displays a brief non-blocking toast (`"Synced — newer copy applied"`), and exposes **Recover Previous Snapshot** inside Settings → **Sync & Account**.
- [x] Online-only heavy actions (`Run NER`, `Re-index Embeddings`, `Sync Daylio Drive Folder`) flush pending OPFS changes to Railway → Railway executes job/fetch → client pulls the updated `.db.gz` back into OPFS.
- [x] Typecheck and unit/integration tests pass.

### US-P5-09: Installable Android PWA Shell & Mobile Bottom Navigation (Stage C)
**Description:** As an Android user, I want to install DeuxCer to my home screen as a full-screen dark-emerald app with thumb-friendly mobile navigation and clear offline/sync feedback.

**Acceptance Criteria:**
- [x] Adds `manifest.webmanifest` (`display: "standalone"`, `theme_color: "#0b120e"`, `background_color: "#0b120e"`, maskable dark-emerald icons).
- [x] Service Worker precaches the full app shell, IBM Plex fonts, and SQLite-WASM binary so cold launch works with zero network.
- [x] Renders a compact bottom tab bar at `<= 768px` (`Overview | Explorer | Entities | Events | Wiki`) with safe-area inset padding and adjusted floating `Ask` FAB clearance.
- [x] Displays a subtle header status pill when offline or syncing (`Offline · N unsynced edits` → `Syncing…` → `Cloud Synced`).
- [x] Typecheck passes.
- [x] Verify in browser: Mobile viewport (`390×844` / `768×1024`) renders bottom tab bar, FAB clearance, and offline pill cleanly with zero horizontal overflow.

### US-P5-10: Offline Emulation & Mobile Verification (Stage D)
**Description:** As a developer, I want automated tests proving offline edits, FTS5 search, CSV import, and reconnect LWW sync work end-to-end before shipping.

**Acceptance Criteria:**
- [x] Unit tests cover `SqlDb` adapter parity, LWW timestamp arbitration, and 1-copy `prev.db` rollback recovery.
- [x] Playwright offline emulation tests (`context.setOffline(true)` → search / edit / manual CSV import → reload offline → `setOffline(false)` → auto-sync) pass.
- [x] Verified in mobile viewport (`390×844` and `768×1024`) in browser with `0` console errors.

---

## 4. Functional Requirements

### Part A — Implemented (`SRS v1.9`)
- **FR-AUTH-01:** Open Google OAuth 2.0 + PKCE S256 (`openid email profile drive.appdata`), public Demo Mode, `401 AUTH_REQUIRED` Live gate.
- **FR-AUTH-02:** Per-user SQLite isolation (`<dataDir>/users/<subHash>/deuxcer.db`), LRU `UserDbManager`, central `auth.db` with AES-256-GCM encrypted tokens & SHA-256 hashed HTTP-only cookies.
- **FR-AUTH-03:** Google Drive `appDataFolder` sync (`deuxcer-backup.db.gz` + `deuxcer-manifest.json`), sign-in auto-pull, ~15s debounced auto-backup, optimistic conflict banner, and `reauth_required` scope/revocation detection.
- **FR-AUTH-04:** Manual backup/restore (`.db` / `.db.gz`), local-only one-click legacy DB claim (`data/deuxcer.db` + `.deuxcer.local.json` `gdriveFolderUrl`), and removal of Local Folder sync.
- **FR-AUTH-05:** Auto-Demo signed-out landing, `SignInModal`, header Account & Cloud Sync popover, and localhost-only single-use Browser Handoff Link (`/api/auth/local-handoff`).
- **FR-AUTH-06:** Railway reverse-proxy readiness (`trust proxy`, `0.0.0.0` bind, `DEUXCER_DATA_DIR`, `PUBLIC_BASE_URL`, `/api/health`).

### Part B — Implemented (`SRS v2.0`, Android Offline-First PWA)
- **FR-PWA-01 (Universal SQLite Core):** Abstract `SqlDb` interface + universal SHA-256/UUID helpers shared between Node `DatabaseSync` and browser `@sqlite.org/sqlite-wasm`.
- **FR-PWA-02 (Primary Local-First OPFS Engine):** Dedicated Web Worker using `@sqlite.org/sqlite-wasm` with `opfs-sahpool` (FTS5 enabled, no COOP/COEP headers) + `navigator.storage.persist()` as the primary Live engine across desktop and Android browsers.
- **FR-PWA-03 (Offline vs. Online-Only Feature Gate):** Full offline operation for Overview, Explorer FTS5, Day Reader, manual Daylio `.csv` import, Entities CRUD/`Scan Journals`/Cleanup Relay, Life Events, Wiki read/edit/revisions/Relay, Glass-Box RAG over synced vectors, Settings, and manual `.db`/`.db.gz` export/restore; online-only features disabled cleanly with offline indicator (Google Sign-In/Reconnect, Drive App Backup sync, Daylio Drive folder URL fetch, Neural NER ONNX, Semantic Embedding Re-Indexing ONNX, remote Ollama).
- **FR-PWA-04 (Offline Cold Launch Auth Cache):** Persist lightweight auth profile + sync revision metadata locally alongside OPFS DB so Airplane Mode launches boot directly into Live Mode, re-validating `/api/auth/me` on reconnect without losing offline edits.
- **FR-PWA-05 (Last-Write-Wins Sync & 1-Copy Safety Net):** Auto-sync on `online`, `visibilitychange`, and ~15s idle; resolve diverged edits automatically via `localUpdatedAt` vs. `remoteUpdatedAt` (LWW), saving a quiet rolling previous snapshot (`prev.db` locally / `deuxcer-backup-prev.db.gz` in Drive) with a non-blocking toast and **Recover Previous Snapshot** action in Settings → **Sync & Account**.
- **FR-PWA-06 (Online Heavy-Action Bridge):** Clicking `Run NER`, `Re-index Embeddings`, or `Sync Daylio Drive Folder` online flushes pending OPFS changes to Railway, runs the job/fetch server-side, and pulls the updated `.db.gz` back into OPFS.
- **FR-PWA-07 (Android PWA Shell & Mobile UX):** Installable `manifest.webmanifest`, Service Worker precaching app shell/fonts/WASM, ultra-compact 1-row mobile top bar (`<= 768px`, keeping brand/status dot left ↔ `Demo|Live` + icon-only `Settings` + `Sign in`/Account chip right; hiding `Import`/`Sync` into Account Menu popover and Settings → Sync & Account quick actions; placing offline/unmapped badges in a conditional sub-row), responsive vertical stacking for `.dc-alert` boxes with `.dc-alert-actions` at `<= 640px`, mobile bottom tab bar (`<= 768px`) with safe-area padding & `Ask` FAB clearance, and header offline/pending-sync pill.

---

## 5. Non-Goals (Out of Scope)

- Native Kotlin/Java/React Native Android APK wrapper (uses installable standalone Web PWA).
- Running heavy ONNX Neural NER or Semantic Embedding re-indexing models directly inside the Android browser.
- Cell-by-cell CRDT/OT real-time collaborative editing (single-user cross-device snapshot sync only).
- Multi-user shared workspaces or email allowlists.
- Local filesystem folder sync (removed in `v1.9`).

---

## 6. Design Considerations

### Core Architecture: Unified Local-First PWA + SQLite-WASM (OPFS)

```mermaid
flowchart LR
  subgraph Device["Android PWA / Desktop Browser"]
    UI["DeuxCer React App\n(Standalone PWA + Mobile Bottom Nav)"]
    SW["Service Worker\n(Offline App Shell, Fonts, WASM)"]
    Worker["SQLite-WASM Web Worker\n(FTS5 + Existing TS Repositories)"]
    OPFS[("OPFS Local Storage\ndeuxcer.db + 1-copy safety prev.db\n+ cached auth profile")]
  end

  subgraph Cloud["Railway Server + Google Drive (Online Only)"]
    API["Thin Railway Server\nAuth, Drive Relay,\nDaylio URL Fetch, Heavy NER/ONNX"]
    Drive[("Google Drive appDataFolder\ndeuxcer-backup.db.gz\n+ deuxcer-backup-prev.db.gz")]
  end

  UI <--> SW
  UI <-->|"0ms local queries & edits"| Worker
  Worker <--> OPFS
  Worker <-- "LWW .db.gz sync on online / focus / 15s idle" --> API
  API <--> Drive
```

### Offline vs. Online-Only Feature Matrix

| Works 100% Offline (0ms Local SQLite-WASM) | Exempted — Online-Only (Disabled with Offline Indicator) |
| --- | --- |
| **Overview** (all charts, date presets, mood/activity/scale cross-filters, arc chart) | **Google Sign-In & Reconnect OAuth** |
| **Explorer** (full dynamic FTS5 search + filters) & **Day Reader** | **Google Drive App Backup Sync** (auto-resumes on reconnect) |
| **Manual Daylio `.csv` file import** (export in Daylio → upload offline) | **Daylio Link-Shared Google Drive Folder Fetch** |
| **Entities** (CRUD, aliases, merges, blocklist, Cleanup Prompt Relay, **Scan Journals**) | **Neural NER (`Run NER`)** (heavy ONNX model) |
| **Life Events** & **Personal Wiki** (read, edit, revisions, Prompt Relay) | **Semantic Embedding Re-Indexing** (heavy ONNX model) |
| **Glass-Box RAG Prompt Builder** (keyword + cosine similarity over synced vectors) | **Optional Remote Ollama Query Expansion** |
| **Settings** & **Manual `.db`/`.db.gz` Export/Restore** | |

### Mobile UX Details (`<= 768px`)
- Compact mobile top bar (`<= 768px`) hides the verbose subtitle (showing a status dot beside the brand title) and tightens padding/controls; `<= 480px` collapses secondary text (`" with Google"`, account sync label) so the header stays single-purpose and uncluttered.
- Bottom tab bar replaces crowded horizontal header tab strip on phones with `env(safe-area-inset-bottom)` padding.
- Floating `Ask` button rises cleanly above the bottom tab bar.
- Subtle header status pill reflects offline/pending state (`Offline · 2 unsynced edits` → `Syncing…` → `Cloud Synced`).
- Conflict UX transition note: Part A currently ships an explicit `SyncConflictBanner` for server-backed sessions; Part B transitions device-to-device divergence to frictionless LWW with the quiet 1-copy safety snapshot (`prev.db` / `deuxcer-backup-prev.db.gz`) and **Recover Previous Snapshot** control in Settings.

---

## 7. Technical Considerations

- **Why `opfs-sahpool`:** Provides fast synchronous SQLite persistence with FTS5 built in **without** requiring `SharedArrayBuffer` / COOP-COEP headers (which can break Google OAuth popups/redirects and external profile avatar images).
- **Minimal Refactor:** Inspection confirmed core backend modules (`analytics`, `repositories`, `wiki`, `rag`, `ingestion`) have zero `node:fs`, `node:path`, or Express dependencies — only `DatabaseSync` and 3 small `sha256`/`UUID` calls.
- **Railway 1 GB Trial Headroom:** Running queries and normal edits locally in SQLite-WASM makes Railway a thin auth/relay/ML server, slashing CPU and RAM usage during Railway's 1 GB free trial.
- **Part A Known Follow-Ups:** Two fresh devices performing their very first upload simultaneously can create duplicate `appDataFolder` files (newest wins on read); container restart mid-debounce flushes on next sign-in or manual backup (data remains safe on `/data` Volume).
- **Suggested Part B Delivery Stages:**
  - **Stage A:** Shared Universal SQLite Core (`SqlDb` adapter + SHA-256/UUID helper).
  - **Stage B:** Browser SQLite-WASM Worker, OPFS, offline auth cache, LWW sync + 1-copy safety snapshot, and online heavy-action bridge.
  - **Stage C:** Android PWA shell (`manifest.webmanifest`, Service Worker, maskable icons), offline status pill, online-only gating, and mobile bottom tab bar (`<= 768px`).
  - **Stage D:** Unit tests, Playwright offline emulation (`setOffline(true/false)`), and mobile viewport verification.

---

## 8. Success Metrics

- **Part A:** `107/107` Vitest tests & `11/11` Playwright E2E tests pass; `0` cross-user leakage across isolated tenants; `0` Local Folder UI/config remnants.
- **Part B:**
  - Cold launch in Airplane Mode opens Live Mode with full Overview/Explorer/Wiki data in `< 2 s`.
  - Local FTS5 search & dashboard filter updates resolve in `< 50 ms` with zero network traffic.
  - Offline edit → reconnect automatically syncs to Google Drive `appDataFolder` with zero lost data and recoverable 1-copy `prev.db` safety net.
  - Lighthouse PWA installability check passes on Android Chrome.

---

## 9. Open Questions

1. **Clock Skew on LWW:** When comparing `localUpdatedAt` vs. `remoteUpdatedAt` across PC and Android, should we rely on device wall-clock timestamps or normalize via a server `Date` response header offset?
2. **Conflict Banner vs. LWW for Server-Only Fallback:** If a browser lacks OPFS support (e.g., private browsing or older WebView), should it fall back to Part A's server-backed mode (retaining `SyncConflictBanner`) or show a read-only warning?
3. **Rolling Snapshot Quota:** Should `deuxcer-backup-prev.db.gz` be capped strictly at `1` rolling copy per user to minimize Drive `appDataFolder` storage, or keep a small configurable history?
4. **Live Google Cloud Smoke Test (Part A):** Perform end-to-end two-browser verification on Railway (sign-in → edit → auto-backup → second-browser auto-pull → conflict resolution) once `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and `/data` Volume are configured on Railway.
