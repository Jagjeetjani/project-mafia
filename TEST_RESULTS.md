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
