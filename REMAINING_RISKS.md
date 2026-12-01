# Remaining Risks & Open Items Register

Updated after **Phase 4 Performance, PWA Hardening, Code Quality & CI/CD** and **Independent 4-Phase Re-Audit** (2026-12-01).

---

## 1. Critical External Dependencies (Deferred Pending Explicit User Cutover Approval)

| Risk ID | Current State | Why Still Open | Required Action |
| :--- | :--- | :--- | :--- |
| **`CRIT-01` (Server Side)** | **Partially Mitigated (Client Only — Deferred Cutover)** | Client `initDB()` loads only `teamMembers` pre-login and enforces role-scoped store allowlists locally, **but Firebase RTDB (`project-mafia-d940c`) still lacks live Firebase Authentication & deployed `database.rules.json`**. | Export full production backup, enable Firebase Auth (`Email/Password`), backfill `/users/{uid}` and worker UIDs, and deploy [`database.rules.json`](./database.rules.json) per [`FIREBASE_MIGRATION_GUIDE.md`](./FIREBASE_MIGRATION_GUIDE.md). |
| **`CRIT-02` (Auth Boundary)** | **Partially Mitigated (Client Only — Deferred Cutover)** | Client login uses salted SHA-256 PIN verification (`pinHash`), brute-force lockout, and strips secrets from `localStorage`/DOM. Client PIN login compatibility remains active per user instruction until Firebase Auth replaces PIN sessions. | Complete Firebase Auth migration and retire client-only PIN authentication and legacy read-only `pin` compatibility. |
| **`MED-04` (API Keys, Secrets & Server Headers)** | **Partially Mitigated** | Strict CSP (`script-src 'self'`) and `no-referrer` meta tags added; `.env*` ignored; `VITE_FIREBASE_*` env var loading active. Inline Firebase config fallback remains in `src/firebase.js` until GitHub Secrets are configured; HTTP `X-Frame-Options` / proxy security headers cannot be set on static GitHub Pages. | Configure GitHub Repository Secrets (`VITE_FIREBASE_*`), remove inline fallback config in `src/firebase.js`, restrict Google API key HTTP referrers, and enable Firebase App Check. |
| **`MED-04` (`npm audit` Upstream Dependency)** | **Mitigated / Monitored** | `npm audit --omit=dev` still reports `4` upstream `high` advisories (`@grpc/grpc-js <=1.13.5` via `@firebase/firestore` <- `firebase@13.1.0`, identical upstream pin in `13.4.0`). Runtime imports use only `firebase/app` & `firebase/database`; CI (`npm run audit:ci`) blocks on any `critical` or new unallowlisted `high` vulnerability. | Upgrade `firebase` once upstream `@firebase/firestore` updates `@grpc/grpc-js` beyond `1.13.5`. Never run `npm audit fix --force` (downgrades `firebase` to `9.14.0`). |
| **Live Production Seed Anomalies** | **Mitigated at Read-Time (Prod DB Untouched)** | Seed anomalies `#25`, `#26`, `#27`, `#28` are fixed in `src/seedData.js` and excluded at read time in `getMaterialStats()`. Production Firebase records were left untouched as instructed. | Optional future cleanup script once production data maintenance is scheduled. |

---

## 2. Gradual Typing Backlog (Non-Blocking UI Pages)

| Risk ID | Current State | Remaining Scope | Recommended Follow-Up |
| :--- | :--- | :--- | :--- |
| **`LOW-02` (Remaining Un-Annotated Page DOM Casts)** | **Gradually Enforced (`PASS` on Core + 4 Leaf Pages)** | ESLint enforces `0` warnings/errors repo-wide and `tsc -p tsconfig.core.json` enforces `checkJs: true` (`0` errors) across all 6 core modules (`utils.js`, `auth.js`, `firebase.js`, `invoiceCalculator.js`, `db.js`, `projectRecipes.js`) + 4 leaf pages (`customers.js`, `dashboard.js`, `importExport.js`, `team.js`). Remaining 8 un-annotated UI entry/page files (`main.js`, `login.js`, `assignments.js`, `invoices.js`, `materials.js`, `porterBatches.js`, `projects.js`, `workPortal.js`) account for `321` DOM `Element`/`EventTarget`/`FormDataEntryValue` diagnostics under global `--checkJs` (down from `1,744`). | Add `// @ts-check` + JSDoc DOM element casts incrementally to remaining UI page files and promote `"checkJs": true` globally in `tsconfig.json`. |

---

## 3. Completed Remediation Ledger Across Phases 1–4

- **Phase 1 (Client Security):** `CRIT-04` (`escapeHtml`/`sanitizeUrl`/`sanitizeCssColor` across all 13 UI modules), `CRIT-03` (topbar/modal Worker RBAC hiding & redaction), `CRIT-02` (client salted SHA-256 PINs + lockout + secret stripping), `CRIT-01` (role store allowlists & pre-login sync gate), `MED-04` (CSP & `.env` prep).
- **Phase 2 (Data Integrity & Business Logic):** `HIGH-01` (collision-proof IDs + sequential `displayId`, RTDB key safety, queue coalescing), `HIGH-02` (cascading unlink & original-ID Trash restore), `HIGH-03` (safe Add-to-Existing LOT append), `HIGH-05` (`showConfirm` fix), `HIGH-06` (per-item GST% calculation & focus preservation), `HIGH-08` (task status sync, idempotent expense settlement, 3-stream Dashboard accounting), `HIGH-09` (11-store backup/restore, IDB `clearStore`, `bulkAdd` sync, offline seed guard).
- **Phase 3 (Frontend Stability & Parsing):** `HIGH-04` (`@media print` & multi-page LOT / Invoice / Box Slip fix + popup-blocker fallback), `HIGH-07` (`cloud-data-changed` listener deduplication + `AbortController` modal cleanup), `MED-02` (RFC-4180 CSV parser, E.164 WhatsApp phone normalization & safe dialogs, local midnight dates, safe `catalog.json` recipe alignment), `MED-03` (Creative statuses, Customer 360 aggregation, desktop/mobile badge sync), `LOW-01` (stacked `#submodal-overlay` modals replacing `prompt()`, pinch-to-zoom viewport).
- **Phase 4 (Performance, PWA, Code Quality & CI/CD):** `MED-01` (awaited Service Worker offline fallback, build-stamped `PRECACHE_ASSETS`, `-83.1%` real PNG/QR optimization & dead scaffold cleanup, dynamic route chunks & lazy `catalog.json` cutting entry JS `-86.5%` / startup JS `-75.8%`), `LOW-02` (ESLint 10, `tsconfig.core.json` `checkJs`, `0` `TS6133`, CI quality/security gates & artifact verification in `deploy.yml`).
