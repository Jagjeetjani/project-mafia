# Automated Test & Build Results Log

## Baseline (Pre-Remediation Snapshot at `fd52397`)
- `npm run build` (`vite build`): **PASS** (40 modules, `1.19s`, `dist/assets/index-DZJlNNF7.js` = `570.97 kB` / `143.07 kB` gzip).
- `npx tsc --noEmit --allowJs --checkJs`: **FAIL** (`1,572` diagnostics including `23` `TS6133` unused imports).
- `npm audit --json`: **4 High** transitive advisories (`@grpc/grpc-js <=1.13.5` via `@firebase/firestore` <- `firebase@13.1.0`).
- Offline Node verification script:
  - `calculateInvoice` custom GST test: **FAIL** (`total_gst: 216` vs expected `10`, `product_bill: 1416` vs `sum_item_line_totals: 1210`) -> Scheduled Phase 2.
  - `parseCSV` multiline test: **FAIL** (`2` quoted rows split into `3` corrupted rows) -> Scheduled Phase 3.
  - `sanitizePhoneForWhatsApp('09888284126')`: **FAIL** (returned `'09888284126'`) -> Scheduled Phase 3.
  - `normalizeStatus('in_progress')` / `'printing'`: **FAIL** (unmapped) -> Scheduled Phase 2/3.
  - `projectRecipes` vs `catalog.json`: `50 / 140` strict misses (`27 / 140` substring misses) -> Scheduled Phase 3.

---

## Phase 1 Verification Run (2026-12-01)

### 1. Automated Unit & Security Regression Suite (`npm test` -> `vitest run`)
- **Command:** `npm test`
- **Status:** **PASS — 14 / 14 tests passed** (`tests/phase1-security.test.js`, 552ms test duration)
- **Covered Cases:**
  1. `escapeHtml` neutralizes `<script>`, `<img>`, attributes (`"`, `'`), and `&` (`PASS`).
  2. `sanitizeUrl` rejects `javascript:`, mixed-case, control-char `java\tscript:`, `vbscript:`, `data:text/html`, protocol-relative `//`, and blocks `data:image/*` unless explicitly permitted (`PASS`).
  3. `sanitizeCssColor` permits only hex colors and rejects CSS injection strings (`PASS`).
  4. `showToast`, `showUndoToast`, and `showConfirm` escape untrusted payloads without creating injected DOM nodes (`PASS`).
  5. `hashPin` + `verifyPin` generate unique salted `sha256$` digests, verify valid/invalid PINs, and preserve read-only legacy PIN compatibility (`PASS`).
  6. `getCurrentUser` rejects forged roles/incomplete JSON; `setCurrentUser` strips `pin`/`pinHash` from `localStorage` (`PASS`).
  7. `authenticate` locks out accounts after 5 invalid PIN attempts for 60s (`PASS`).
  8. Unauthenticated session (`getAllowedStoresForSession`) restricts access to `['teamMembers']`, returns `[]` on `invoices`, and throws `Unauthorized` on writes (`PASS`).
  9. Worker session restricts store access away from `invoices`, `customers`, `materialOrders`, `porterBatches`, `catalog`, `projectTemplates` (`PASS`).
  10. Admin session unlocks all 11 `CLOUD_STORES` (`PASS`).
  11. `team.js` DOM renders escaped names/usernames with zero `data-pin` attributes and zero exposed legacy PINs (`PASS`).
  12. Static HTML/JS check confirms `CSP` `script-src 'self'`, single module script in `index.html`, zero `onsubmit=`, and zero `'1234'` banner in `login.js` (`PASS`).
  13. `setupAppForRole` hides `.topbar-search`, `#btn-notifications`, and `#btn-quick-add` for Workers and restores them for Admins cleanly (`PASS`).
  14. `workPortal.js` neutralizes `<script>`, `<svg>`, `<img>` XSS, downgrades `javascript:` deliverables/receipts cleanly, and hides customer personal names from Worker expense dropdown (`PASS`).

### 2. Production Bundle Check (`npm run build` -> `vite build`)
- **Command:** `npm run build`
- **Status:** **PASS** (exit code 0, `40 modules transformed`, `678ms`)
- **Bundle Output:**
  - `dist/index.html`: `10.25 kB` (`gzip: 2.55 kB`)
  - `dist/assets/index-BDjDLW90.css`: `53.21 kB` (`gzip: 9.62 kB`)
  - `dist/assets/vendor-idb-upVQYa_o.js`: `3.27 kB` (`gzip: 1.32 kB`)
  - `dist/assets/seed-data-CHY_Ok4h.js`: `40.56 kB` (`gzip: 7.29 kB`)
  - `dist/assets/vendor-firebase-Dn2kaJP6.js`: `159.01 kB` (`gzip: 48.18 kB`)
  - `dist/assets/vendor-chart-C-VDHXXq.js`: `202.13 kB` (`gzip: 69.27 kB`)
  - `dist/assets/index-BzvahjZl.js`: `580.45 kB` (`gzip: 146.79 kB`)

### 3. Static Regression Pattern Scan
- Verified `0` matches for `data-pin`, `0` matches for inline `on*=` attributes across `index.html`/`src`, and `encodeURIComponent` wrapping on all `wa.me/` links.

---

## Phase 2 Verification Run (2026-12-01)

### 1. Full Automated Regression Suite (`npm test` -> `vitest run`)
- **Command:** `npm test`
- **Status:** **PASS — 31 / 31 tests passed across 6 test files**
- **Breakdown:**
  - `tests/phase1-security.test.js`: **14 / 14 passed** (all Phase 1 security, XSS, RBAC, hashing & CSP checks still green).
  - `tests/phase2-firebase-keys.test.js`: **1 / 1 passed** (`cloudGetAll`, `cloudGetById`, and `subscribeToStore` preserve `14`, `'123abc'`, and `'prj_m1abc_09ff'` without `parseInt` truncation).
  - `tests/phase2-db-integrity.test.js`: **7 / 7 passed**:
    1. Multi-device offline creation generates non-colliding `prj_*` IDs + sequential `displayId`, preserves legacy integer lookup `14`/`'14'`, and merges cleanly on `flushOfflineQueue()` (`PASS`).
    2. `_syncQueue` coalesces duplicate edits for the same record and single-flight `flushOfflineQueue()` prevents parallel replay (`PASS`).
    3. `normalizeId()` & `idsEqual()` distinguish integer and string keys safely (`PASS`).
    4. Deleting a project unlinks `materialOrders.linkedProjectId` & cleans orphaned `workTasks`; `restoreFromTrash()` restores original ID `7` (no renumbering) plus foreign links (`PASS`).
    5. `exportAllData()` exports all 11 stores (`version: 3`), `clearStore()` clears IndexedDB & pending sync queue, and `importData()` upserts without duplicates (`PASS`).
    6. Failed offline cloud boot keeps `isStoreCloudVerified() === false`, blocking unsafe seeding of `catalog`, `projectTemplates`, and `teamMembers` (`PASS`).
    7. Offline `bulkAdd()` persists all records locally in IndexedDB and queues cloud writes in `_syncQueue` (`PASS`).
  - `tests/phase2-lot-and-batches.test.js`: **2 / 2 passed**:
    1. `batchOrdersIntoLot(..., { appendMode: true })` preserves existing `List 1..N`, assigns `List K+1..`, preserves Rs.150 Porter charge & wholesaler, and recalculates split/profit across all LOT orders and linked projects (`PASS`).
    2. `porterBatches.js` Delete action opens `showConfirm` modal cleanly and removes batch on confirm (`PASS`).
  - `tests/phase2-invoices.test.js`: **3 / 3 passed**:
    1. `calculateInvoice()` reconciles 0%, 5%, 12%, and 18% GST items (`total_gst: 260`, exact `subtotal + total_gst === sum(line_total)`) (`PASS`).
    2. 25% target margin pre-tax reverse calculation uses per-item `gst_rate` cleanly (`PASS`).
    3. `openInvoiceStudioModal()` preserves `document.activeElement` DOM identity while updating subtotals, GST, and margins in-place on `input` (`PASS`).
  - `tests/phase2-workflow-accounting.test.js`: **4 / 4 passed**:
    1. `updateTaskStatus('completed')` updates `project.status` & `assignment.status`, `syncProjectTask` includes BOM fallback and clears emptied reference links (`PASS`).
    2. `settleStaffExpense()` idempotently updates linked project `miscExpenses`/`profit` and assignment `outOfPocketCost`/`netProfit` without double-counting (`PASS`).
    3. `seedData.js` anomalies (`#25`, `#26`, `#27`, `#28`) cleaned while preserving legitimate direct orders & project foreign keys (`PASS`).
    4. `getMaterialStats()` / `getDashboardStats()` / `initDashboard()` exclude unlinked legacy procurement tickets at read time, include Creative Orders & settled `general_overhead` deductions, and populate 3-stream Dashboard charts (`PASS`).

### 2. Production Bundle Check (`npm run build` -> `vite build`)
- **Command:** `npm run build`
- **Status:** **PASS** (exit code 0, `40 modules transformed`, `921ms`)
- **Bundle Output:**
  - `dist/index.html`: `10.25 kB` (`gzip: 2.55 kB`)
  - `dist/assets/index-BDjDLW90.css`: `53.21 kB` (`gzip: 9.62 kB`)
  - `dist/assets/vendor-idb-upVQYa_o.js`: `3.27 kB` (`gzip: 1.32 kB`)
  - `dist/assets/seed-data-DPmF5FBp.js`: `40.65 kB` (`gzip: 7.27 kB`)
  - `dist/assets/vendor-firebase-21rVxgaG.js`: `159.03 kB` (`gzip: 48.19 kB`)
  - `dist/assets/vendor-chart-C-VDHXXq.js`: `202.13 kB` (`gzip: 69.27 kB`)
  - `dist/assets/index-vvlQTqx-.js`: `592.46 kB` (`gzip: 150.24 kB`)

---

## Phase 3 Verification Run (2026-12-01)

### 1. Full Automated Regression Suite (`npm test` -> `vitest run`)
- **Command:** `npm test`
- **Status:** **PASS — 51 / 51 tests passed across 9 test files** (`0` failed, `0` skipped, `21.35s`)
- **Breakdown:**
  - **Phase 1 & Phase 2 Suites (6 files, 31 / 31 passed):** `tests/phase1-security.test.js` (`14/14`), `tests/phase2-firebase-keys.test.js` (`1/1`), `tests/phase2-db-integrity.test.js` (`7/7`), `tests/phase2-lot-and-batches.test.js` (`2/2`), `tests/phase2-invoices.test.js` (`3/3`), `tests/phase2-workflow-accounting.test.js` (`4/4`) — all green with zero regressions.
  - `tests/phase3-print-and-listeners.test.js`: **6 / 6 passed**:
    1. `@media print` in `src/styles/main.css` contains zero `body * { visibility: hidden; }`, configures `body.printing-modal`, `.lot-modal-scroll` height/overflow reset, `.lot-print-page` page breaks, and invoice/procurement print targets (`PASS`).
    2. Multi-page LOT packet (`LOT-12` with 3 orders) renders 4 `.lot-print-page` sheets (`Page 1` Master + `List 1..3`), toggles `printing-modal` on print, and cleans up on `afterprint` (`PASS`).
    3. Consolidated Procurement print falls back cleanly to `triggerSafePrint('modal')` when `window.open` returns `null` under a popup blocker (`PASS`).
    4. Hardware Box Slip prints in modal mode (`#btn-print-box-slip`) and Invoice Preview tabs (`#printable-customer-invoice`, `#printable-profit-report`, `#printable-procurement-sheet`) render without undefined `.toFixed()` crashes and print in page mode (`PASS`).
    5. Calling `init*()` 5× in sequence across all 10 interactive page views executes single clicks (delete, dashboard refresh chart rebuild, CSV file picker trigger) exactly once per click (`PASS`).
    6. Opening and closing `openProjectModal`, `openMaterialModal`, and `openInvoiceStudioModal` 10× each aborts all `30 / 30` `document` click `AbortSignal` listeners cleanly (`PASS`).
  - `tests/phase3-parsing-dates-catalog.test.js`: **7 / 7 passed**:
    1. RFC-4180 `parseCSV` preserves commas in quotes, `""` escapes, LF/CRLF multiline cells, UTF-8 BOM, Unicode (`₹`, Hindi, emojis), and empty fields (`PASS`).
    2. `sanitizePhoneForWhatsApp` normalizes `09888284126`, `+91 098882 84126`, `0091-...`, `9888284126`, preserves valid non-IN E.164 numbers, and rejects empty/invalid values (`PASS`).
    3. WhatsApp dialogs in `projects.js`, `materials.js`, and `assignments.js` generate `wa.me/919888284126` links cleanly, never render broken `wa.me/?text=` links for invalid phones, and close cleanly via `#modal-cancel` (`PASS`).
    4. Zero raw `toISOString().split(` calls exist in `src/` (`PASS`).
    5. Midnight local time (`00:15` local) produces local `YYYY-MM-DD` dates in `getLocalDateString()`, `calculateInvoice()`, `formatDate()`, `formatDateForInput()`, and `getPaymentAging()` (`PASS`).
    6. `findCatalogMatch()` accurately matches `>= 136 / 140` curated `defaultProjectRecipes` items against real `src/data/catalog.json` `wholesale_unit_cost` without false substring matches (`12V Solenoid Lock`, `LM7805 Voltage Regulator`, `IR LED 5mm`, `NPN Phototransistor 5mm (L14G2)` return `null`) (`PASS`).
    7. `parseComponentsFromText()` populates exact catalog `wholesale_unit_cost` and `gst_rate`, keeping non-catalog parts at `0` (`PASS`).
  - `tests/phase3-ui-workflows.test.js`: **7 / 7 passed**:
    1. `normalizeStatus` & `getStatusLabel` handle `in_progress`, `printing`, and `review` (`Writing / Designing`, `Printing / Binding`, `Ready for Review`), matching `.status-badge` CSS and Assignment Order table rendering (`PASS`).
    2. Customer 360 aggregates `projectOrders`, `materialOrders`, and `assignmentOrders` by normalized phone OR name matching (`totalSpent: ₹4,900.00`, `totalReceived: ₹2,900.00`, `totalPending: ₹2,000.00`), renders all 3 sections in `openCustomerHistoryModal()`, and deduplicates/syncs Creative-only customers in `autoSyncCustomers()` (`PASS`).
    3. `index.html` initializes bottom nav badges to `0`, and `updateSidebarBadges()` + page modules keep desktop `#badge-*` and mobile `#bottom-badge-*` synchronized across mutations (`PASS`).
    4. Zero `prompt(` calls in `src/`, viewport pinch-to-zoom enabled in `index.html`, and responsive breakpoints present (`1024px`, `768px`, `480px`, `420px`) (`PASS`).
    5. Stacked `showPrompt` on `#submodal-overlay` (`z-index: 10050`) saves a custom recipe from `openProjectModal` without clearing unsaved project fields or BOM items (`PASS`).
    6. Stacked `showMultiInputModal` on `#submodal-overlay` adds a custom item with GST% inside `openInvoiceStudioModal` without closing or resetting studio state (`PASS`).
    7. `workPortal.js` Request Revision workflow uses non-blocking `showPrompt` modal and updates status & comments cleanly (`PASS`).

### 2. Production Bundle Check (`npm run build` -> `vite build`)
- **Command:** `npm run build`
- **Status:** **PASS** (exit code 0, `40 modules transformed`, `768ms`)
- **Bundle Output:**
  - `dist/index.html`: `10.21 kB` (`gzip: 2.53 kB`)
  - `dist/assets/index-ByYzEcS9.css`: `55.00 kB` (`gzip: 9.88 kB`)
  - `dist/assets/vendor-idb-upVQYa_o.js`: `3.27 kB` (`gzip: 1.32 kB`)
  - `dist/assets/seed-data-DPmF5FBp.js`: `40.65 kB` (`gzip: 7.27 kB`)
  - `dist/assets/vendor-firebase-21rVxgaG.js`: `159.03 kB` (`gzip: 48.19 kB`)
  - `dist/assets/vendor-chart-C-VDHXXq.js`: `202.13 kB` (`gzip: 69.27 kB`)
  - `dist/assets/index-Dkm3UZaX.js`: `606.16 kB` (`gzip: 154.09 kB`)

### 3. Static Regression Pattern Scan
- Verified `0` matches for `\bprompt\(` and `toISOString\(\)\.split\(` across `src/`.
- Verified `0` matches for `maximum-scale` and `user-scalable` restrictions in `index.html`.

---

## Phase 4 Verification Run & Before/After Benchmarks (2026-12-01)

### 1. Performance & Asset Metrics (Before Phase 4 vs After Phase 4)
*(Baseline Before = verified Phase 3 checkpoint build; After = verified Phase 4 `npm run build` + `vite preview` + image measurements.)*

| Metric | Before (Phase 3 Checkpoint) | After (Phase 4) | Measured Delta |
| :--- | :---: | :---: | :---: |
| **Entry JS Chunk (`index-*.js`)** | `606.16 kB` (`154.09 kB` gzip) | **`81.98 kB` (`22.80 kB` gzip)** | **`-86.5%` raw / `-85.2%` gzip** |
| **Startup JS Downloaded on Boot (`index` + preloads)** | `1,011.24 kB` (`280.14 kB` gzip) (`5` chunks incl. Chart.js, Catalog, SeedData) | **`244.43 kB` (`72.46 kB` gzip)** (`index`, `vendor-firebase`, `vendor-idb`, `rolldown-runtime`) | **`-75.8%` raw / `-74.1%` gzip** |
| **Largest JS Chunk Overall** | `606.16 kB` (`index-*.js`, eager) | **`202.13 kB` (`vendor-chart`, `69.27 kB` gzip, lazy on Dashboard)** | **`-66.7%` max chunk; deferred off startup** |
| **Lazy Domain Data Chunks** | Bundled synchronously into startup | `catalog-data` (`123.04 kB` / `17.70 kB` gzip), `seed-data` (`40.77 kB` / `7.35 kB` gzip), `recipe-data` (`7.48 kB` / `1.69 kB` gzip) | **Loaded only when triggered** |
| **Icons, QR & Static Scaffold Assets** | `1,787,205 B` (`~1.79 MB`, incl. `3×541 KB` JPEG-as-PNG & `71.9 KB` `paymentQr.js`) | **`301,600 B` (`~301.6 KB`, genuine optimized PNGs `512/192/180` + `./payment-qr.jpg`)** | **`-1,485,605 B` (`-83.1%`)** |
| **SW Precache Manifest Coverage** | `5` entries (included 2 missing SVGs, broken `Promise` offline nav) | **`27` built entries** (`BUILD_VERSION = 'c85b2c7250'`, awaited offline fallback) | **All shell, icons & lazy chunks offline-ready** |
| **Production Build Time (`vite build`)** | `768ms` (`40` modules, `>600 kB` warning) | `1.84s` (warm cache `354ms`, `40` modules, **0 chunk warnings**) | **Chunk size warning eliminated** |

### 2. Full CI Quality & Test Pipeline Verification
- **`npm run lint` (`eslint .`):** **PASS** (`0` errors, `0` warnings across `src/`, `public/sw.js`, `tests/`, `scripts/`, `vite.config.js`).
- **`npm run typecheck` (`tsc -p tsconfig.json --noEmit && tsc -p tsconfig.core.json --noEmit`):** **PASS** (`0` errors across all 10 `@ts-check` core/leaf modules + `src/types.d.ts`).
- **Full-repo diagnostic delta (`tsc --noEmit --allowJs --checkJs`):** Reduced from **`1,744`** lines at audit baseline to **`321`** lines (remaining DOM casts in un-annotated UI pages); unused symbols **`TS6133: 16 -> 0`**.
- **`npm run audit:ci` (`node scripts/audit-check.mjs`):** **PASS** (`0` critical, `0` unallowlisted high runtime vulnerabilities; logs `4` tracked upstream transitive advisories in unused `@firebase/firestore` -> `@grpc/grpc-js <=1.13.5`).
- **`npm run build` (`vite build`) + `npm run verify:build` (`node scripts/verify-build.mjs`):** **PASS** (`exit 0`; verifies `index.html`, `sw.js` hash injection, `manifest.json`, PNG/QR assets, `<250 kB` entry budget, and all `20` `dist/assets/` included in `PRECACHE_ASSETS`).
- **`npm test` (`vitest run`):** **PASS — 55 / 55 tests passed across 10 test files** (`0` failed, `0` skipped, `18.32s`):
  - Phases 1–3 suites: `51 / 51` passed (`tests/phase1-security.test.js` `14/14`, `phase2-*` `17/17`, `phase3-*` `20/20`).
  - `tests/phase4-pwa-performance-ci.test.js`: **4 / 4 passed**:
    1. Manifest + genuine PNG signatures (`512x512`, `192x192`, `180x180`) + JPEG QR + dead scaffold deletion + zero inline base64 QR (`PASS`).
    2. Service Worker full lifecycle VM simulation: `{ cache: 'reload' }` install precaching, `activate` purge of legacy cache `'project-mafia-cache-v1'`, offline navigation `/?source=pwa#projects` returning `200 OK` HTML, offline lazy chunk `projects-*.js` & QR `200 OK`, Firebase RTDB bypass, and online reconnect refresh to `v2-html` (`PASS`).
    3. Dynamic imports in `main.js` / lazy `catalog.json` & `projectRecipes.js` in `db.js` / built `dist/index.html` preloading only core startup bundles (`PASS`).
    4. `.github/workflows/deploy.yml` CI gates, non-PR deploy guard, concurrency setting, and zero `@ts-nocheck` across `src/` (`PASS`).
- **Live Vite Preview Verification (`vite preview` HTTP checks on `dist/`):** **PASS** — `/index.html` (`200 text/html`), `/manifest.json` (`200 application/json`), `/sw.js` (`200 text/javascript`), `/logo.png` (`200 image/png`), `/favicon.png` (`200 image/png`), `/apple-touch-icon.png` (`200 image/png`), `/payment-qr.jpg` (`200 image/jpeg`), `/assets/index-CBr-MRIv.js` (`200 text/javascript`), `/assets/projects-BZo7891i.js` (`200 text/javascript`).

### 3. Independent 4-Phase Static Re-Audit Scan
- Verified `0` occurrences of `eval(`, `new Function(`, `data-pin`, `\bprompt\(`, `toISOString\(\)\.split\(`, `@ts-nocheck`, `user-scalable`, and `maximum-scale` across `index.html`, `src/`, and `public/`.
- Verified only 1 `document.write` exists (`src/pages/materials.js:1030`), sanitized via `escapeHtml()` with null-guarded `window.open` + `triggerSafePrint('modal')` fallback.

---

## Phase 5 Verification Run & Multi-Runtime Evidence (2026-12-02)

*(Strict separation preserved between mocked `jsdom` Vitest tests, real live Firebase RTDB Emulator checks, static CI checks, and real headless Google Chrome E2E execution against the final `dist/` build.)*

### 1. Static Checks, Build & Dependency Security Audit
- **`npm run lint` (`eslint .`):** **PASS** (`0` errors, `0` warnings).
- **`npm run typecheck` (`tsc -p tsconfig.json --noEmit && tsc -p tsconfig.core.json --noEmit`):** **PASS** (`0` errors).
- **`npm run audit:ci` (`node scripts/audit-check.mjs`):** **PASS** — `0` critical, `0` unallowlisted high runtime vulnerabilities (`websocket-driver <=0.7.5` resolved to `0.8.3` via `firebase 13.4.0`; `4` allowlisted unused Firestore transitive advisories logged).
- **`npm run build` (`vite build`):** **PASS** (`40` modules transformed in `553ms`):
  - `dist/index.html`: `10.11 kB` (`2.50 kB` gzip)
  - `dist/assets/index-IQg2Nr9X.js`: `86,486 B` (`86.48 kB` / `24.25 kB` gzip)
  - `dist/assets/index-ByYzEcS9.css`: `55,001 B` (`55.00 kB` / `9.88 kB` gzip)
  - Lazy route/data chunks: `catalog-data` (`123,047 B`), `seed-data` (`40,776 B`), `projects` (`42,828 B`), `invoices` (`77,099 B`), `materials` (`77,156 B`), `vendor-firebase` (`160,610 B`), `vendor-chart` (`202,132 B`).
- **`npm run verify:build` (`node scripts/verify-build.mjs`):** **PASS** — `20` assets precached in `dist/sw.js` (`BUILD_VERSION = '6e30e6947c'`), entry chunk `84.46 KiB`.

### 2. Automated Unit & Integration Suite (`npm test` -> `vitest run`)
- **Environment:** `jsdom` + mocked Firebase (`tests/phase1–5`), mocked/in-memory `idb`.
- **Result:** **PASS — 66 / 66 tests passed across 12 test files** (`0` failed, `0` skipped, `10.00s`):
  - Phases 1–4 suites (`10` files, `55 / 55` passed): `phase1-security.test.js` (`14/14`), `phase2-firebase-keys.test.js` (`1/1`), `phase2-db-integrity.test.js` (`7/7`), `phase2-lot-and-batches.test.js` (`2/2`), `phase2-invoices.test.js` (`3/3`), `phase2-workflow-accounting.test.js` (`4/4`), `phase3-print-and-listeners.test.js` (`6/6`), `phase3-parsing-dates-catalog.test.js` (`7/7`), `phase3-ui-workflows.test.js` (`7/7`), `phase4-pwa-performance-ci.test.js` (`4/4`).
  - `tests/phase5-firebase-timeout.test.js`: **4 / 4 passed** (`navigator.onLine` fast-reject, `.info/connected` disconnect/recovery, `withCloudTimeout`, stale `previous_websocket_failure` cleanup + `goOffline`/`goOnline` cycle).
  - `tests/phase5-blockers.test.js`: **7 / 7 passed** (`PRA-CRIT-02` warm Lie-Fi boot + offline restart overlay + reconnect queue drain; `PRA-HIGH-01` `normalizeGstRate` + mixed/decimal/discount math + `+ Custom Item` 18% modal GST; `PRA-HIGH-02` CSP `.lp` check; `PRA-HIGH-03` rules structure; `PRA-MED-01` `initDashboard` unmounted guard; `PRA-LOW-01` `1,000`-row windowed pagination).

### 3. Live Firebase RTDB Security Rules Emulator Run (`PRA-HIGH-03`)
- **Environment:** Live `firebase-tools@15.19.0` RTDB Emulator (`firebase-database-emulator-v4.11.2.jar`) running on portable Microsoft OpenJDK `21.0.13.1` (`project-mafia-test-default-rtdb`, Rules loaded directly from [database.rules.json](file:///c:/Project%20Mafia/database.rules.json) via `.settings/rules`).
- **Result:** **PASS — 43 / 43 adversarial & functional rule assertions passed (`exit code 0`)**:
  - Unauthenticated reads denied (`401`) on `/`, `/teamMembers`, `/teamProfiles`, `/catalog`, `/projectTemplates`, `/orderIndex`, `/projectOrders`, `/invoices`, `/workTasks/t1`, `/staffExpenses/e1`; unauthenticated write denied (`401`).
  - Worker read denied (`401`) on `/teamMembers`, `/teamMembers/1`, `/catalog`, `/projectTemplates`, all 6 Admin business collections; Worker read allowed (`200`) on own `/teamMembers/2`, sanitized `/teamProfiles`, and `/orderIndex`.
  - Privilege/schema blocks enforced (`401`): Worker `/users/$uid` self-escalation denied, plaintext `pin` in `/teamMembers` denied, `role`/`pinHash` in `/teamProfiles` denied, financial/phone PII in `/orderIndex` denied.
  - Cross-worker & task integrity enforced: Worker B denied on Worker A's task/expense; Worker A denied setting `status: "completed"`, mutating any of 9 admin-controlled fields (`title`, `adminNotes`, `priority`, `dueDate`, `assignedBy`, `createdAt`, `assignedToId`, `assignedAuthUid`, `referenceLinks`), or deleting tasks; Worker A allowed `status: "review"` + `workerNotes` + `deliverableLink` (`200`).
  - Expense integrity enforced: Worker A allowed valid `pending` expense (`200`); denied `status: "reimbursed"`, `amount <= 0` or `> 1000000`, editing already-reimbursed expenses, spoofing `workerId`, or deleting expenses. Admin allowed full completion, reimbursement, and admin reads (`200`).

### 4. Real Google Chrome E2E Verification (`chrome.exe` + Synthetic Isolated RTDB Responder)
- **Script 1 (`phase5-chrome-audit.mjs` on final rebuilt `dist/` — exit code `0`, `0` consoleErrors, `0` pageErrors, `0` cspViolations):**
  - **Cold Boot & SW:** `mainFrameNavCountOnColdBoot: 1` (zero surprise reload), `swControlledOnColdBoot: true`, `staffCardsRendered: 3`.
  - **`.lp` Long-Polling Under CSP:** Forced WS failure + `firebase:previous_websocket_failure = 'true'` -> `lpScriptRequestedCount: 2` (`https://...firebasedatabase.app/.lp?...`), `cspViolationsCount: 0`, `staffCardsStillRenderedAfterWsFailure: true`.
  - **Dashboard Unmount Guard:** Rapid logout from Dashboard followed by `cloud-data-changed` -> `newPageErrorsAfterLoggedOutCloudEvent: 0`.
  - **Invoice Custom + Mixed GST + Discount:** ESP32 (`1000 @ 18%`) + Arduino (`1000 @ 5%`) + `+ Custom Item` (`200 @ 18%`, dropdown `'0.18'`) + ₹20 discount -> `subtotal: "₹2,200.00"`, `gst: "₹266.00"`, `discount: "- ₹20.00"`, `grandTotal: "₹2,446.00"`, focus preserved in `.item-input-pretax`, preview contains `18%`, `5%`, `Discount 20.00`.
  - **SW `V1 -> V2` Cache Eviction:** Updated server SW to `p5v2update` -> auto-reload activated V2, purged old `project-mafia-6e30e6947c` cache (`oldCacheEvicted: true`, `v2CacheActive: true`).
  - **500-Order Windowed Pagination & Viewports:** `renderedRowsPerPage: 15`, `paginationButtonsCount: 6` (`<= 11`), `hasEllipsis: true`, page `2` click -> `Showing 16–30`, `hasPageHorizontalOverflow: false` on `1440x900` and `390x844`.
  - **Offline Lifecycle Across Real Browser Process Restart (`launchPersistentContext`):**
    - Offline save modal closed in **`538 ms`**; offline create, edit, and create+delete persisted cleanly (`queueBeforeBrowserClose: 7`).
    - Killed Chrome context & relaunched fresh persistent Chrome **with `offline: true`**: Dashboard boot rendered in **`649 ms`**; direct reload on `#projects` rendered in **`364 ms`**; offline created & edited items visible, deleted temp item hidden (`queueAfterOfflineRelaunch: 7`).
    - Reconnected online -> cleared `previous_websocket_failure`, established WS (`activeSockets: 1`, `syncLabel: 'Cloud Active'`), flushed queue (`remainingQueuePostReconnect: 0`, `syncedRestartOrderCount: 1`, `deletedOrderStillGone: true`, `editedOrderSynced: true`), repeated offline/online toggle produced zero duplicates.
- **Script 2 (`full-chrome-audit.mjs` on final `dist/` — online/offline workflows checked before legacy hardcoded V1-SW assertion):**
  - Confirmed online auth & Logout 7-store IDB wipe (`0` remaining), Projects + BOM Recipe submodal + Undo original ID preservation (`originalIdPreservedOnUndo: true`), Creative Order creation, `LOT-99` + Add-to-Existing preserving `List 1`/`List 2` & ₹250 Porter + 3-page LOT print, Batches confirm delete, Invoices (`₹266.00` GST / `₹2,466.00` total) + QR loaded, Customer 360 aggregation, 11-store backup JSON + RFC-4180 CSV preview, Worker RBAC + expense redaction + review submission + Admin approval/settlement, and mid-session offline save modal closing (`offlineModalClosedWithin5s: true`, `queuedItemsWhileOffline: 2`, `remainingQueueAfterReconnect: 0`). *(Legacy `offlineReloadRenderedWithin6s` selector expected `#dashboard-stats` while page was on `#projects`, now explicitly verified in `phase5-chrome-audit.mjs` at `364 ms`, and pre-Phase-5 `swUpdate` line expected removed `c85b2c7250` cache hash.)*
