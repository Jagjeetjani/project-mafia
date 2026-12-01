# Project Mafia — Comprehensive End-to-End Software & Security Audit Report

> [!IMPORTANT]
> **Audit Scope & Safety Posture:** Initial audit baseline captured at commit `fd52397` (`backup/pre-audit-fd52397`). **Phases 1–5 are complete and locally verified (`66 / 66` Vitest tests across 12 suites, `43 / 43` live Firebase RTDB Emulator rule checks under OpenJDK 21.0.13.1, real Google Chrome E2E verification across offline restart sync, `.lp` CSP fallback, Invoice custom/mixed GST, SW cold boot, and 500-order windowed pagination, ESLint `0` errors, core TS checkJs `0` errors, `0` critical runtime advisories, and `86.48 kB` / `24.25 kB` gzip entry bundle).** Pre-Phase-5 checkpoint saved at commit `ac4c5f0` / branch `backup/pre-phase5`. Server-side Firebase Authentication & RTDB rules deployment (`database.rules.json`, [FIREBASE_MIGRATION_GUIDE.md](./FIREBASE_MIGRATION_GUIDE.md)) remain intentionally postponed per user instruction until final production cutover approval (`PRA-CRIT-01`). See [FIX_LOG.md](./FIX_LOG.md), [TEST_RESULTS.md](./TEST_RESULTS.md), [REMAINING_RISKS.md](./REMAINING_RISKS.md), and [PRODUCTION_READINESS_REPORT.md](./PRODUCTION_READINESS_REPORT.md).

---

## 1. Executive Summary

**Project Mafia** is an offline-capable Progressive Web App (PWA) for managing custom electronics project orders, creative/assignment orders, wholesaler component procurement, consolidated LOT deliveries, customer invoicing, worker task queues, and staff expenses. It is built as a client-only Vite + Vanilla ES2023 JavaScript SPA backed by browser **IndexedDB** and **Firebase Realtime Database (RTDB)**, deployed as a static site to GitHub Pages.

### Overall Health Assessment

| Audit Dimension | Rating | Summary |
| :--- | :---: | :--- |
| **Security & Access Control** | **Critical Risk** | Zero server-side authentication or RTDB enforcement (`src/firebase.js`), pre-login sync of all business financials and plaintext staff PINs (`src/db.js`, `src/auth.js`), trivial `localStorage` RBAC bypass, unguarded Worker header search/notifications/quick-add, and 80+ unescaped DOM XSS sinks. |
| **Business & Data Integrity** | **High Risk** | Sequential integer offline ID collisions overwrite cloud data; Soft-Delete Undo assigns new IDs breaking foreign keys; "Add to Existing LOT" overwrites existing `List 1..N` and resets Porter costs; GST calculations mismatch per-item rates; Dashboard ignores Creative Orders and Staff Expenses; worker task completion writes the wrong property (`orderStatus`). |
| **Frontend & UI/UX** | **Medium-High Risk** | `cloud-data-changed` re-binds duplicate event listeners across all pages; `@media print` hides the entire multi-page LOT packet (`visibility: hidden`); invoice numeric inputs wipe the DOM and lose focus on every keystroke; broken `showConfirm` object call blocks Batch deletion; missing status normalization/CSS badges for Creative Orders; mobile zoom disabled (`user-scalable=no`). |
| **Performance & PWA Reliability** | **Medium Risk** | `sw.js` navigation fallback fails (`Promise` truthiness bug) and precaches unused SVGs instead of PNG icons; 3 identical `541 KB` JPEG files misnamed `.png` bloat assets (`1.62 MB`); 181 KB `catalog.json` + all 11 views bloat main JS to `571 KB`; duplicate `71.9 KB` QR base64 string bundled inline alongside unused `public/payment-qr.jpg`. |
| **Maintainability & DevOps** | **Medium Risk** | No test suite, linter, or CI quality gate (GitHub Actions deploys raw `main` pushes); `tsc --noEmit --allowJs --checkJs` surfaces `1,572` diagnostics including 23 unused imports (`TS6133`). |

**Key Recommendation:** Freeze production rollouts on sensitive multi-user workflows until Phase 1 Critical & High security/data-integrity fixes are implemented—specifically Firebase Authentication + RTDB Security Rules, pre-auth sync removal, XSS escaping, UUID/push-key IDs, Undo ID preservation, LOT append logic, GST fix, and print stylesheet repair.

---

## 2. Architecture Overview

### Technology Stack
- **Runtime / UI:** Vanilla ES2023 Modules (`package.json`, `"type": "module"`), raw DOM templates (`innerHTML`), Custom CSS (`src/styles/main.css`, 3,368 lines).
- **Build & Tooling:** Vite `8.3.5` (Rolldown bundler, custom `manualChunks` in [vite.config.js](file:///c:/Project%20Mafia/vite.config.js#L1-L31)), TypeScript `6.0.3` devDependency (inactive on `.js` because `allowJs` is omitted from [tsconfig.json](file:///c:/Project%20Mafia/tsconfig.json#L1-L24)).
- **State & Persistence:** In-memory `Map` (`memoryCache`), IndexedDB (`idb ^8.0.4`, `DB_VERSION = 3`), Firebase Web SDK `13.1.0` (`firebase/app` and `firebase/database` only — no `firebase/auth`).
- **Visualization & Offline:** Chart.js `4.5.1`, custom Service Worker ([public/sw.js](file:///c:/Project%20Mafia/public/sw.js#L1-L78)), Web App Manifest ([public/manifest.json](file:///c:/Project%20Mafia/public/manifest.json#L1-L22)).
- **Hosting & Launchers:** GitHub Pages via [.github/workflows/deploy.yml](file:///c:/Project%20Mafia/.github/workflows/deploy.yml#L1-L49), local scripts [start-app.bat](file:///c:/Project%20Mafia/start-app.bat#L1-L8) and [start-background.vbs](file:///c:/Project%20Mafia/start-background.vbs#L1-L7).

### Architecture & Data Flow

```mermaid
flowchart TD
    Browser["Browser / Installed PWA (index.html + main.js)"] --> Auth["Client Auth & RBAC (auth.js + localStorage pm_auth_user)"]
    Browser --> Pages["11 Page Views (projects, materials, invoices, workPortal, assignments, batches, customers, dashboard, team, importExport, login)"]
    Pages --> Calc["Invoice & Cost Engine (invoiceCalculator.js + projectRecipes.js)"]
    Pages --> DB["Unified Data Layer (db.js: memoryCache + _syncQueue + _trash)"]
    DB <--> IDB["Local IndexedDB (idb, DB_VERSION 3)"]
    DB <--> FB["Firebase RTDB Adapter (firebase.js — No Firebase Auth)"]
    FB <--> RTDB["Cloud RTDB (project-mafia-d940c, 11 Root Stores)"]
    SW["Service Worker (public/sw.js)"] -.-> Browser
```

### User Roles & Access Model
- **Admin (`role: 'admin'`):** Full navigation (`dashboard`, `projects`, `assignments`, `materials`, `batches`, `invoices`, `customers`, `tasks` Dual-Mode Portal, `team`, `import-export`), financials, team PIN management, expense settlement.
- **Worker (`role: 'worker'`):** Intended access strictly to `tasks` (personal assigned work portal, status updates, comments, deliverables, and staff expense logging) with zero visibility into customer payments, profits, or admin pages.

---

## 3. Overall Audit Results Summary

| Severity | Confirmed Vulnerabilities | Confirmed Bugs | Hygiene / Best-Practice Risks | Total |
| :--- | :---: | :---: | :---: | :---: |
| **Critical** | 4 (`CRIT-01` – `CRIT-04`) | 0 | 0 | **4** |
| **High** | 0 | 9 (`HIGH-01` – `HIGH-09`) | 0 | **9** |
| **Medium** | 1 (`MED-04` deps/secrets/CSP) | 3 (`MED-01`, `MED-02`, `MED-03`) | 0 | **4** |
| **Low / Info** | 0 | 1 (`LOW-01` `prompt()` / zoom) | 1 (`LOW-02` TS/CI/test hygiene) | **2** |

---

## 4. Security Assessment (OWASP Top 10 & Penetration Perspective)

### `CRIT-01` — Unauthenticated Cloud Database Access & Pre-Login Data Sync
- **Classification:** Confirmed Vulnerability (OWASP A01 Broken Access Control / A07 Identification & Authentication Failures) | **CVSS v3.1:** `9.8` (`AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H`) | **CWE-306**
- **Location:** [src/firebase.js](file:///c:/Project%20Mafia/src/firebase.js#L17-L45), [src/db.js](file:///c:/Project%20Mafia/src/db.js#L155-L225), [src/main.js](file:///c:/Project%20Mafia/src/main.js#L119)
- **Root Cause & Evidence:** `firebaseConfig` (`src/firebase.js:17-26`, `projectId: "project-mafia-d940c"`, `databaseURL: "https://project-mafia-d940c-default-rtdb.asia-southeast1.firebasedatabase.app"`; `apiKey`, `appId`, `messagingSenderId`, `measurementId` redacted) initializes `getDatabase(app)` directly without `firebase/auth` or Firebase App Check anywhere in the project. On boot, `main.js` calls `initDB()` **before** `setupAppForRole()`. Inside `initDB()` (`src/db.js:155-225`), the app immediately loads, fetches via `cloudGetAll`, and opens real-time `subscribeToStore` listeners across all `11` `CLOUD_STORES` (`projectOrders`, `assignmentOrders`, `materialOrders`, `porterBatches`, `customers`, `invoices`, `catalog`, `projectTemplates`, `teamMembers`, `workTasks`, `staffExpenses`).
- **Impact:** Anyone loading the public GitHub Pages URL—even while sitting on the login screen or signed in as a low-privilege Worker—automatically receives all customer records, phone numbers, financial figures, invoices, and all `teamMembers` records (including PINs) into browser RAM and IndexedDB. *Potential Server Risk:* Because no Firebase Auth token is ever sent by the app, RTDB rules are likely public (`".read": true, ".write": true`) unless restricted externally (not probed over network during audit).
- **Recommended Fix:** Enable Firebase Authentication (Email/Password or Phone/Anonymous + Custom Claims `role: 'admin' | 'worker'`), deploy strict RTDB Security Rules scoped by `auth != null` and role path ownership (keep worker PIN hashes/auth private to Firebase Auth; never store auth secrets in a readable `teamMembers` node), enable Firebase App Check (reCAPTCHA v3), and gate `initDB()` cloud sync **after** authentication resolves.

### `CRIT-02` — Trivial Client-Side Authentication & Plaintext Default PIN Exposure
- **Classification:** Confirmed Vulnerability (OWASP A02 Cryptographic Failures / A07 Auth Failures) | **CVSS v3.1:** `9.1` (`AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:N`) | **CWE-256, CWE-287, CWE-798, CWE-602**
- **Location:** [src/auth.js](file:///c:/Project%20Mafia/src/auth.js#L7-L80), [src/pages/team.js](file:///c:/Project%20Mafia/src/pages/team.js), [src/pages/login.js](file:///c:/Project%20Mafia/src/pages/login.js)
- **Root Cause & Evidence:**
  1. `seedTeamMembers` (`src/auth.js:7-52`) ships four accounts (`admin`, `rahul`, `priya`, `aman`) all initialized with plaintext `pin: '1234'`.
  2. `getCurrentUser()` (`src/auth.js:59-80`) trusts `JSON.parse(localStorage.getItem('pm_auth_user'))`, and `isAdmin()` / `isWorker()` check only `user.role` in browser memory with no cryptographic token or backend check.
  3. `team.js` stores plaintext PINs inside rendered HTML `data-pin` attributes and allows no rate limiting or lockout on `login.js`.
- **Impact:** Setting `localStorage.setItem('pm_auth_user', JSON.stringify({ id: 1, role: 'admin', ... }))` in DevTools grants full Admin UI access instantaneously, while inspecting IndexedDB (`teamMembers`) reveals every user's plaintext PIN.
- **Recommended Fix:** Replace client-side `localStorage` PIN auth with Firebase Auth sessions (short-lived ID tokens + Custom Claims for `admin`/`worker`) and migrate Admin login away from default `'1234'` PINs immediately.

### `CRIT-03` — Broken RBAC UI Enforcement Exposing Financial Data & Admin Modals to Workers
- **Classification:** Confirmed Vulnerability (OWASP A01 Broken Access Control) | **CVSS v3.1:** `8.8` (`AV:N/AC:L/PR:L/UI:N/S:U/C:H/I:H/A:N`) | **CWE-862, CWE-639**
- **Location:** [src/main.js](file:///c:/Project%20Mafia/src/main.js#L324-L373), [src/main.js](file:///c:/Project%20Mafia/src/main.js#L485-L945), [src/pages/workPortal.js](file:///c:/Project%20Mafia/src/pages/workPortal.js)
- **Root Cause & Evidence:** Although `setupAppForRole()` (`src/main.js:324-373`) hides Admin sidebar navigation items and redirects unauthorized route switches to `'tasks'`, it leaves three topbar controls and keyboard shortcuts enabled for Worker accounts:
  1. `#global-search` & `Ctrl+K` (`src/main.js:652-749, 945`) remain functional, querying `projectOrders`, `materialOrders`, and `customers` and rendering `p.payment`, `m.totalPrice`, and customer `contactNo`/`phone`.
  2. `#btn-notifications` (`src/main.js:805-907`) renders financial notifications including `"Pending Payments: ₹..."` (`src/main.js:853`).
  3. `#btn-quick-add` (`src/main.js:494-586`) allows Workers to open `openProjectModal`, `openMaterialModal`, `openBatchModal`, `openCustomerModal`, and `openAssignmentModal` directly via `setTimeout(..., 100)` even after `navigate` redirects to `'tasks'`.
  4. `openLogExpenseModal` in `src/pages/workPortal.js` leaks customer/project names in the expense linking `<select>`.
- **Impact:** Any logged-in Worker can view customer payments, wholesaler pricing, and create/edit Admin entities directly from the topbar without using DevTools.
- **Recommended Fix:** Explicitly hide/disable `#global-search`, `#btn-notifications`, and `#btn-quick-add` when `!isAdmin()`, guard `Ctrl+K`, `performGlobalSearch`, `refreshNotifications`, and `openQuickAddMenu` with `if (!isAdmin()) return;`, and enforce server-side RTDB rules denying worker reads on financial/customer/admin stores.

### `CRIT-04` — Stored & Reflected DOM XSS and `javascript:` URI Injection Across All Views
- **Classification:** Confirmed Vulnerability (OWASP A03 Injection) | **CVSS v3.1:** `8.3` (`AV:N/AC:L/PR:L/UI:N/S:C/C:H/I:H/A:N`) | **CWE-79**
- **Location:** Across **all 13 DOM-rendering JS modules** (`80` `.innerHTML =`/`+=` sinks + `1` `document.write()` sink verified by static scan):
  - `src/pages/materials.js` (`12` `innerHTML`, `1` `document.write`), `src/pages/invoices.js` (`12`), `src/pages/projects.js` (`11`), `src/pages/workPortal.js` (`10`), `src/main.js` (`8`), `src/pages/assignments.js` (`6`), `src/pages/porterBatches.js` (`4`), `src/pages/customers.js` (`4`), `src/pages/dashboard.js` (`3`), `src/pages/login.js` (`3`), `src/pages/team.js` (`3`), `src/utils.js` (`3`), `src/pages/importExport.js` (`1`).
- **Root Cause & Evidence:** Zero HTML-sanitization utility (`escapeHtml`) exists anywhere in the project. User-controlled values—customer names, CSV imports, component items, task titles, task comments, invoice metadata, and global search queries—are interpolated directly into template literals assigned to `.innerHTML` or `printWindow.document.write(...)`. Additionally, `workPortal.js` renders `exp.billUrl`, `task.deliverableLink`, and `task.referenceLinks` inside `<a href="...">` without validating URL schemes (`http://` / `https://`), permitting `javascript:` URLs.
- **Impact:** Any malicious string imported via CSV, submitted by a worker (task comment, deliverable link, expense title/URL), or written to RTDB executes arbitrary JavaScript in the Admin's session whenever that row, modal, search result, or print sheet opens.
- **Recommended Fix:** Introduce `escapeHtml(str)` and `sanitizeUrl(url)` (`http:`/`https:` allowlist) in `src/utils.js` (or `DOMPurify` + `textContent`), apply across every HTML template and print popup, and enforce a strict Content Security Policy in `index.html`.

### `MED-04` — Dependency Vulnerabilities, Committed Config/PII in Git History & Missing Security Headers
- **Classification:** Confirmed Hygiene & Supply-Chain Risk (OWASP A05 Security Misconfiguration / A06 Vulnerable Components) | **CVSS v3.1:** `7.4` (transitive `@grpc/grpc-js`, unused at runtime) | **CWE-295, CWE-200, CWE-693**
- **Location:** [package-lock.json](file:///c:/Project%20Mafia/package-lock.json), [src/firebase.js](file:///c:/Project%20Mafia/src/firebase.js#L17-L26), [src/seedData.js](file:///c:/Project%20Mafia/src/seedData.js), [index.html](file:///c:/Project%20Mafia/index.html#L1-L25), [.gitignore](file:///c:/Project%20Mafia/.gitignore#L1-L24)
- **Evidence:**
  1. `npm audit --json` reports **4 High severity** advisories stemming from transitive `@grpc/grpc-js <=1.13.5` (`GHSA-m9gg-hp2v-232j` CVSS `7.4` CWE-295 improper cert validation; `GHSA-f596-whhp-79r4` CVSS `3.7` CWE-550) via `@firebase/firestore`, `@firebase/firestore-compat`, and `firebase@13.1.0` (`npm audit fix --force` recommends breaking downgrade to `firebase@9.14.0`; runtime only imports `firebase/app` and `firebase/database`, so risk is build/tree-level). Outdated deps: `chart.js` (`4.5.1 -> 4.6.2`), `firebase` (`13.1.0 -> 13.4.0`), `vite` (`8.3.5 -> 8.4.0`), `typescript` (`6.0.3 -> 7.0.2`).
  2. Commits `84d669e`–`fd52397` committed Firebase configuration (`src/firebase.js:17-26`, values redacted) and real-looking customer PII/order data (`src/seedData.js`, 37 orders / 40 materials / 7 batches) to Git history.
  3. `.gitignore` lacks `.env*` secret patterns (though no `.env` file exists yet), and `index.html` lacks `<meta http-equiv="Content-Security-Policy">` and strict `Referrer-Policy`.
- **Recommended Fix:** Move Firebase config to Vite `import.meta.env.VITE_*` env vars (adding `.env*` to `.gitignore`, knowing Firebase web API keys remain public client identifiers that rely on Auth + RTDB Rules + App Check), rotate/restrict API keys in Google Cloud Console (HTTP referrer restriction to GitHub Pages origin), remove hardcoded production customer PII from `src/seedData.js` (use anonymized demo fixtures), upgrade `firebase` to `13.4.0` (tracking upstream `@firebase/firestore`), and add CSP meta tags in `index.html`.

---

## 5. Comprehensive Bugs & Functional Issues

### `HIGH-01` — Offline / Concurrent Sequential ID Collisions Silently Overwrite Cloud Data
- **Category:** Data Integrity / Concurrency | **Location:** [src/db.js](file:///c:/Project%20Mafia/src/db.js#L252-L287)
- **Root Cause:** `add(storeName, data)` computes `newId = maxId + 1` from local `memoryCache` (`db.js:252-287`), then writes directly to `${storeName}/${item.id}` in Firebase via `set()`.
- **Impact:** If two devices work offline or submit concurrently, both generate identical sequential IDs (e.g., `38`). When `_syncQueue` flushes, the second client silently overwrites the first client's order, invoice, or expense.
- **Recommended Fix:** Use collision-resistant unique keys (`crypto.randomUUID()` or Firebase `push()` keys) for primary keys while keeping an optional display serial number (`orderNo`), or perform server-validated RTDB transactions (`runTransaction`).

### `HIGH-02` — Soft-Delete "Undo" Breaks Relational Links by Generating a New ID
- **Category:** Relational Integrity | **Location:** [src/db.js](file:///c:/Project%20Mafia/src/db.js#L135-L149), [src/db.js](file:///c:/Project%20Mafia/src/db.js#L316-L351), [src/pages/invoices.js](file:///c:/Project%20Mafia/src/pages/invoices.js)
- **Root Cause:** `restoreFromTrash(trashRecordId)` (`src/db.js:135-149`) calls `await add(storeName, item)`, which assigns a brand-new `id` and `uid` instead of preserving the deleted record's `item.id`. Additionally, `remove()` does not clean up reverse links (e.g., deleting a `materialOrder` leaves stale `mappedComponentOrderId` on `invoices`, whereas `invoices.js` only clears the reverse direction).
- **Impact:** Restoring a deleted Project Order (`#14`), Material Order, or Invoice via the Undo toast resurrects it under a new ID (`#38`), permanently severing `linkedProjectId`, `materialOrderId`, `workTasks.projectId`, and `invoiceId` links.
- **Recommended Fix:** Restore trashed items directly with their original `id` (`cloudSave` + `saveToLocalStore` + `memoryCache`), warn or cascade-nullify dependent references on permanent removal, and snapshot linked metadata in `_trash`.

### `HIGH-03` — "Add to Existing LOT" Corrupts List Numbers, Porter Costs, and Batch Order Counts
- **Category:** Business Workflow Bug | **Location:** [src/pages/materials.js](file:///c:/Project%20Mafia/src/pages/materials.js#L634), [src/db.js](file:///c:/Project%20Mafia/src/db.js#L952-L1039)
- **Root Cause:** Selecting "Add to Existing LOT" in `materials.js:634` passes only newly selected `[...selectedOrderIds]` to `batchOrdersIntoLot` with default `porterCharge = 0`. Inside `db.js:952-1039`, `listNum = i + 1` always restarts at `1` instead of `existingMaxListNum + 1`, overwrites `batch.totalPorterCharge` to `0`, and sets `batch.ordersCount` to only the added subset count.
- **Impact:** Colliding `List 1`, `List 2` labels inside the same LOT packet, erased Porter transport charges, and corrupted batch totals/metrics.
- **Recommended Fix:** Query existing orders in that `lotName`, compute `startListNum = maxExistingListNum + 1`, preserve existing `batch.totalPorterCharge` unless explicitly updated, and recompute `ordersCount` and `totalWholesaleCost` across **all** LOT members.

### `HIGH-04` — Multi-Page LOT Print Packet Renders Completely Blank in Print Preview
- **Category:** Printing / CSS Cascade Bug | **Location:** [src/styles/main.css](file:///c:/Project%20Mafia/src/styles/main.css#L2618-L2635), [src/styles/main.css](file:///c:/Project%20Mafia/src/styles/main.css#L2848-L2890), [src/pages/materials.js](file:///c:/Project%20Mafia/src/pages/materials.js#L1005)
- **Root Cause:** `src/styles/main.css` contains three conflicting `@media print` blocks (`lines 2116`, `2618`, `2848`). Block 2 (`line 2619`) sets `body * { visibility: hidden; }` and only restores `visibility: visible` for `#printable-procurement-sheet`, `#printable-customer-invoice`, and `#printable-profit-report` (`lines 2622-2625`). Block 3 (`lines 2856-2889`) sets `display: block !important` on `#modal-overlay` and `.lot-packet-content` without `visibility: visible !important`, so `.lot-print-page` inherits `visibility: hidden`. Additionally, `materials.js:1005` calls `window.open('', '_blank')` with no `null` popup-blocker check, throwing a `TypeError`.
- **Impact:** Printing the LOT packet directly via the modal (`window.print()`) produces blank white pages; blocked popups crash with an unhandled exception.
- **Recommended Fix:** Consolidate all print styles into one cohesive `@media print` section restoring `visibility: visible` on `#modal-overlay:has(.lot-packet-content)` / `.lot-packet-content, .lot-packet-content *`, switch invoice printing from `position: absolute` (which clips multi-page invoices in Chromium) to `display: none` on `.no-print` / shell elements, and null-check `window.open`.

### `HIGH-05` — Broken "Delete Delivery Batch" Confirmation Modal
- **Category:** Broken Control | **Location:** [src/pages/porterBatches.js](file:///c:/Project%20Mafia/src/pages/porterBatches.js#L250-L263), [src/utils.js](file:///c:/Project%20Mafia/src/utils.js#L302-L344)
- **Root Cause:** `porterBatches.js:250-263` calls `showConfirm({ title: 'Delete Delivery Batch', message: '...', onConfirm: async () => ... })`, passing an options object instead of two positional strings expected by `showConfirm(title, message)` (`src/utils.js:302-344`).
- **Impact:** Clicking delete on any Porter Batch renders `[object Object]` / `undefined` in the dialog and never triggers the `onConfirm` callback—batch deletion via UI is completely broken.
- **Recommended Fix:** Change call to `if (await showConfirm('Delete Delivery Batch', '...')) { ... }`.

### `HIGH-06` — Invoice GST Calculation Ignores Custom Item Rates & Re-Renders Blur Inputs Mid-Typing
- **Category:** Calculation & Form UX Bug | **Location:** [src/invoiceCalculator.js](file:///c:/Project%20Mafia/src/invoiceCalculator.js#L34-L88), [src/pages/invoices.js](file:///c:/Project%20Mafia/src/pages/invoices.js#L909-L947), [src/pages/invoices.js](file:///c:/Project%20Mafia/src/pages/invoices.js#L1285-L1304)
- **Root Cause & Verification Evidence:**
  1. `calculateInvoice` calculates each item's `unit_price_incl_gst` and `line_total` using `item.gst_rate` (`lines 34, 47`), yet hardcodes `const totalGst = parseFloat((subtotal * 0.18).toFixed(2))` (`line 81`). Offline Node test verification with two items (`₹1,000` at `0%` GST and `2 × ₹100` at `5%` GST) produced `subtotal: 1200`, `sum_item_line_totals: 1210` (expected GST: `₹10`), while `total_gst_returned` was **`216`** and `product_bill_returned` was **`1416`** (`₹206` overcharge).
  2. In `invoices.js`, typing in `.item-input-pretax` or `.item-input-wholesale` calls `recalculateAndRender()` on every `input` event, replacing `itemsContainer.innerHTML` and forcing focus out of the text field after every single character typed.
- **Recommended Fix:** Compute `totalGst = calculatedItems.reduce((sum, i) => sum + (i.line_total - i.line_total_excl_tax), 0)` (matching item GST rates), and update summary totals/derived row cells in-place on `input` without wiping the `<input>` DOM node.

### `HIGH-07` — Real-Time Sync Causes N× Event Listener Multiplication & Modal Document Leaks
- **Category:** State & Memory Leak | **Location:** [src/main.js](file:///c:/Project%20Mafia/src/main.js#L60-L115), [src/pages/projects.js](file:///c:/Project%20Mafia/src/pages/projects.js#L1074-L1078), [src/pages/materials.js](file:///c:/Project%20Mafia/src/pages/materials.js#L1325-L1329), [src/pages/invoices.js](file:///c:/Project%20Mafia/src/pages/invoices.js#L1243-L1247), [src/pages/workPortal.js](file:///c:/Project%20Mafia/src/pages/workPortal.js)
- **Root Cause:** The `cloud-data-changed` listener (`src/main.js:60-115`) calls page `init*()` functions (`initProjectOrders`, `initAssignments`, `initMaterialOrders`, `initWorkPortal`, etc.), all of which re-attach `addEventListener` calls onto persistent buttons, filters, and `<tbody>` containers that are never replaced across sync ticks. Similarly, modal openers attach anonymous `document.addEventListener('click', ...)` dropdown handlers without cleanup.
- **Impact:** After multiple background Firebase updates, clicking "Save", "Delete", or table actions executes handlers multiple times, causing duplicate records, confirmation dialogs, and memory leaks.
- **Recommended Fix:** Separate one-time `bindEvents()` (guarded by an `isBound` flag or using `AbortController`) from pure `refresh()` / `render()` functions called on `cloud-data-changed`, and clean up document dropdown listeners on modal close.

### `HIGH-08` — Broken Worker-to-Project Sync, Missing Task Descriptions & Skewed Dashboard/Seed Accounting
- **Category:** Business Logic & Accounting | **Location:** [src/db.js](file:///c:/Project%20Mafia/src/db.js#L512-L534), [src/db.js](file:///c:/Project%20Mafia/src/db.js#L1239-L1290), [src/db.js](file:///c:/Project%20Mafia/src/db.js#L1497-L1505), [src/pages/dashboard.js](file:///c:/Project%20Mafia/src/pages/dashboard.js#L270-L282), [src/seedData.js](file:///c:/Project%20Mafia/src/seedData.js#L1250-L1333)
- **Root Cause & Verification Evidence:**
  1. **Wrong property name on completion:** `updateTaskStatus()` (`src/db.js:1289-1290`) writes `project.orderStatus = 'completed'` when a worker marks a project task completed, whereas `projects.js` reads/filters `project.status` — so linked Project Orders never transition to `'completed'`.
  2. **Empty worker brief & sticky link:** `syncProjectTask()` (`src/db.js:1239, 1258`) builds `task.description` from `project.requirements || project.specs`, fields absent from `openProjectModal()` (which uses `materialItem` and `workerBrief`), leaving descriptions blank; clearing `workerReferenceLinks` preserves `existingTask.referenceLinks` (`db.js:1241`).
  3. **Omitted business streams:** `getDashboardStats()` (`src/db.js:512-534`) excludes `assignmentOrders` and `staffExpenses` entirely; `settleStaffExpense()` (`src/db.js:1497-1505`) marks expenses paid without adjusting project/assignment expense totals.
  4. **Double/Negative accounting anomalies:** `dashboard.js:270-282` sums `materialStats.orders` across **all** `materialOrders` without filtering out `Project Order`s. Additionally, verified `seedData.js` inspection shows Material `#25` (`orderType: 'Component Order'`, linked from Project `#9`, `netProfit: -605.5`) and `#28` (`orderType: 'Component Order'`, linked from Project `#13`, `netProfit: -1307.14`) lack `linkedProjectId`, while `#27` has `orderType: 'Original Order'`, `linkedProjectId: 12`, `netProfit: -1622.14` (with `""` numeric strings on `#25`, `#26`, `#27`, `#28`, and 22 overall `missing_mat`/link anomalies in `seedProjectOrders`). These inject **`-₹1,912.64` to `-₹3,534.78`** of phantom losses (`directMatsProfitSum: ₹749.35` vs `allMatsProfitSum: -₹872.79`).
- **Recommended Fix:** Fix `project.status`, map `project.workerBrief`/`materialItem` to `task.description`, incorporate `assignmentOrders` & `staffExpenses` in Dashboard totals/charts, sanitize historical seed links (#25/#27/#28), and exclude `Project Order`s cleanly in monthly chart aggregation.

### `HIGH-09` — Incomplete JSON Backup/Restore, Missing IndexedDB Clear & Offline Seed Re-Creation
- **Category:** Disaster Recovery & Sync | **Location:** [src/db.js](file:///c:/Project%20Mafia/src/db.js#L155-L225), [src/db.js](file:///c:/Project%20Mafia/src/db.js#L353-L391), [src/db.js](file:///c:/Project%20Mafia/src/db.js#L538-L572)
- **Root Cause:**
  1. `exportAllData()` and `importData()` (`db.js:538-572`) ignore 5 of the 11 stores (`assignmentOrders`, `workTasks`, `teamMembers`, `staffExpenses`, `projectTemplates`). Restoring JSON permanently drops creative orders, work tasks, expenses, and staff profiles.
  2. `clearStore()` (`db.js:353-359`) wipes `memoryCache` and Firebase RTDB but forgets `getLocalDB().clear(storeName)`, causing deleted IndexedDB records to reappear on offline/next load.
  3. `bulkAdd()` (`db.js:366-391`) skips ID deduplication, never writes to IndexedDB (`bulkSaveToLocalStore`), and does not enqueue offline failures.
  4. On a fresh offline device (`db.js:155-225`), failed cloud fetches leave empty caches, allowing `checkAndSeedDatabase` and `checkAndSeedTeam` to enqueue default seed records/PINs into `_syncQueue` that collide with live cloud data on reconnect.
- **Recommended Fix:** Export/import all 11 stores with schema version validation, add `getLocalDB().clear(storeName)` to `clearStore()`, make `bulkAdd` atomic across IndexedDB/`_syncQueue`, and prevent seeding when offline on initial boot.

---

## 6. Database & Persistence Audit

- **Schema & Type Consistency:** `seedData.js` mixes numbers and empty/numeric strings (`totalPrice: ""` on #25/#27/#28, `"805"` on #26), while `db.js` occasionally performs strict `===` comparisons between parsed integer IDs and string IDs (`recipe-${Date.now()}` vs numeric IDs in `db.js:761-763, 1181-1184`).
- **Missing Foreign Key Constraints / Cascade Cleanup:** Deletions in any parent table (`projectOrders`, `materialOrders`, `assignmentOrders`, `invoices`, `porterBatches`) leave dangling references in child/peer stores.
- **Unbound Sub-Documents:** Deleting a project or assignment never cleans up orphaned `workTasks`; `invoices.js` checks `if (invoice.mappedComponentOrderId)` cleanly only if the material order still exists.
- **Backup Strategy:** Currently manual browser JSON download (`importExport.js`), and incomplete (`HIGH-09`). No automated scheduled Firebase RTDB backups exist.

---

## 7. Frontend & UI/UX Audit

### `MED-02` & `MED-03` — Broken Status Badges, Creative Orders Excluded from Customers & Responsive Issues
- **Status Normalization & Styling Gaps:** [src/pages/assignments.js](file:///c:/Project%20Mafia/src/pages/assignments.js#L531-L539) assigns statuses `in_progress` and `printing`. Node verification confirmed `normalizeStatus()` and `getStatusLabel()` ([src/utils.js](file:///c:/Project%20Mafia/src/utils.js#L64-L121)) omit both, rendering raw `'in_progress'` / `'printing'` labels in the UI, and [src/styles/main.css](file:///c:/Project%20Mafia/src/styles/main.css#L1037-L1075) defines no `.status-badge.in_progress` or `.status-badge.printing` styles.
- **Customer 360 Blind Spots:** [src/pages/customers.js](file:///c:/Project%20Mafia/src/pages/customers.js#L69-L74) aggregates customers solely by exact `name.toLowerCase()`, completely omits `assignmentOrders`, and drops orders when customer names contain phone numbers (`"78589 97375"`) vs cleaned names (`cleanCustomerName`).
- **Sidebar / Mobile Badge Desyncs:** `projects.js:1199-1203` updates `#badge-projects` using filtered `currentOrders.length` instead of total count; `materials.js:1429` updates `#badge-materials` without updating `#bottom-badge-materials`; `assignments.js` does not call a badge updater after CRUD.
- **iOS PWA Input & Accessibility Issues:**
  - `index.html:5` sets `maximum-scale=1.0, user-scalable=no`, blocking pinch-to-zoom (WCAG 1.4.4 failure).
  - Five blocking `prompt()` calls (`invoices.js` ×2, `materials.js` ×1, `projects.js` ×1, `workPortal.js` ×1) cause poor UX or suppression inside iOS standalone home-screen web apps.
  - Project modal (`projects.js:840-850`) keeps `#check-auto-create-material` checked even when editing orders with empty BOMs, risking unintended blank material orders.

---

## 8. Backend & Business Logic Audit

### Verified Calculation & Utility Failures (Node Execution Results)
1. **CSV Multiline Quoting Bug (`src/utils.js:135`):** `parseCSV()` splits on `\n` before tracking quotes. Passing `"Rahul","Resistor\nCapacitor",500\n"Priya","LED",100` produced **3 corrupted rows** (`{ Customer: "Rahul", Item: "Resistor", Amount: "" }`, `{ Customer: "Capacitor,500", ... }`) instead of 2 rows. Exporting and re-importing any multiline `materialItem` silently corrupts orders.
2. **WhatsApp Phone Sanitizer & Malformed Dialog (`src/utils.js:88-94`, `src/pages/projects.js:480-537`):** `sanitizePhoneForWhatsApp('09888284126')` returns `'09888284126'` (11 digits with leading zero -> invalid `wa.me/09888...` link). Additionally, `projects.js:480-537` `openWhatsAppDialog` closes `.modal-body` at line `508` and repeats Options 1–3 (`lines 509-533`) with hardcoded `wa.me/91${cleanPhone}` on already-`91`-prefixed strings (`wa.me/9191...`).
3. **Recipe-to-Catalog Price Lookup Mismatch (`src/data/projectRecipes.js`, `src/pages/projects.js:926`, `src/db.js:872-876`):** Across **18 recipes (140 components)**, **50 components (35.7%)** fail strict `===` catalog name matching (`projects.js:926`) and **27 components (19.3%)** have no substring match at all in `catalog.json` (518 items), causing zeroed wholesale cost estimates when loading recipes. Conversely, `db.js:872-876` uses loose `.includes()` matching that can attach the wrong component price to short tokens (e.g., `"LED"`).
4. **Timezone Drift on `YYYY-MM-DD` Dates (`src/utils.js:43, 102`, `src/pages/workPortal.js:251`):** `new Date('YYYY-MM-DD')` parses as UTC midnight whereas `Date.now()` / `.getTime()` comparisons and `.toISOString().split('T')[0]` mix UTC and local time, causing "Due Today" / "Overdue" / date inputs to drift by 1 day near IST midnight or negative UTC offsets.

---

## 9. Performance Optimization Findings

### `MED-01` — Unoptimized Assets, Inline Base64 Bloat & Broken Service Worker Cache

| Asset / Chunk | Observed Size | Issue |
| :--- | :---: | :--- |
| `public/logo.png`, `favicon.png`, `apple-touch-icon.png` | `541,250 B` × 3 (**1.62 MB**) | All 3 are identical **JPEG (`FF D8 FF E0`)** images misnamed `.png`; [manifest.json](file:///c:/Project%20Mafia/public/manifest.json#L1-L22) wrongly declares `image/png`. |
| `dist/assets/index-DZJlNNF7.js` | **570.97 kB** (`143.07 kB` gzip) | All 11 page modules (`materials.js` 91 kB, `invoices.js` 90 kB, `projects.js` 55 kB, etc.) and 181.5 kB `catalog.json` load eagerly on initial visit/login. |
| `src/assets/paymentQr.js` + `public/payment-qr.jpg` | `71,931 B` + `53,902 B` | QR image is base64-encoded inside the main JS bundle (`paymentQr.js`), while `public/payment-qr.jpg` sits unused. |
| `src/assets/hero.png`, `vite.svg`, `typescript.svg` | `23,069 B` | Unused leftover Vite scaffold assets. |

- **Service Worker Defects ([public/sw.js](file:///c:/Project%20Mafia/public/sw.js#L1-L78)):**
  - `sw.js:54` writes `caches.match('./index.html') || caches.match('./')` — because `caches.match()` returns a `Promise` (always truthy), the fallback `'./'` is dead code and offline navigation returns `undefined`, throwing a `respondWith` TypeError.
  - `sw.js:8-9` precaches unused `./favicon.svg` and `./icons.svg` while omitting the active PWA icons (`logo.png`, `favicon.png`, `apple-touch-icon.png`).
  - `sw.js:2` uses a static `CACHE_NAME = 'project-mafia-cache-v1'` and stale-while-revalidate without Vite build integration, risking mismatched chunk hashes across deployments, and `sw.js:64` skips CORS caching so Google Fonts never work offline.
- **Recommended Optimizations:** Convert icons into properly sized PNGs (`512×512` and `192×192`, targeting ~15–40 KB total), lazy-load page chunks + `catalog.json` via dynamic `import()` on route change, move QR image out of JS (`./payment-qr.jpg`), remove unused scaffold files, and generate/version the Service Worker asset list via Vite (`vite-plugin-pwa`).

---

## 10. Dependency & Supply-Chain Findings

- **Runtime Dependencies (`package.json`):** `chart.js@^4.5.1` (latest `4.6.2`), `firebase@^13.1.0` (latest `13.4.0`), `idb@^8.0.4` (up to date).
- **Dev Dependencies:** `vite@^8.3.4` (installed `8.3.5`, latest `8.4.0`), `typescript@~6.0.3` (latest `7.0.2`).
- **Known Advisories (`npm audit --json`):** `4` High vulnerabilities (`@grpc/grpc-js <=1.13.5` -> `@firebase/firestore` -> `@firebase/firestore-compat` -> `firebase`). Since Firestore is unused in client code, risk in production bundle is mitigated once tree-shaken, though `npm audit` flags CI red until `firebase` / `@firebase/firestore` bumps `@grpc/grpc-js >=1.13.6`. Do **not** run `npm audit fix --force` (which downgrades `firebase` to `9.14.0`).

---

## 11. Infrastructure, Configuration & DevOps Findings

- **CI/CD Pipeline ([.github/workflows/deploy.yml](file:///c:/Project%20Mafia/.github/workflows/deploy.yml#L1-L49)):** Runs `npm ci` -> `npm run build` -> deploys `./dist` to GitHub Pages on every push to `main`. Zero automated unit/integration tests, zero security/dependency checks, and zero type/lint validation run before deployment.
- **Local Scripts (`start-app.bat`, `start-background.vbs`):** Unsecured dev server (`server: { host: true }` in `vite.config.js`) exposes LAN dev server on `0.0.0.0:5173`.
- **Static Working Tree State:** `src/pages/assignments.js` currently has uncommitted local edits (`M src/pages/assignments.js` in `git status --short`).

---

## 12. Edge-Case & Failure-Scenario Analysis

| Scenario | Verified / Observed System Behavior |
| :--- | :--- |
| **Multiline BOM in CSV Export -> Re-Import** | `parseCSV` splits inside quotes (`CSV_MULTILINE_CHECK`), corrupting customer/item/amount columns into extra fake rows. |
| **Worker logs in & hits `Ctrl+K` or Topbar `+`** | Opens full Global Search (with prices/phones) and Admin creation modals directly over the Worker screen. |
| **User hits "Undo" after deleting Project `#14`** | `restoreFromTrash` calls `add()` creating Project `#38`; linked `materialOrders` & `workTasks` remain orphaned at `#14`. |
| **Admin adds orders to an existing LOT** | `List 1..N` collides with existing list numbers, batch `totalPorterCharge` wipes to `0`, and `ordersCount` shrinks to only new additions. |
| **Invoice line uses `0%` or `5%` GST** | Line total reflects `0%`/`5%`, but Customer Subtotal tax adds `18%` (`total_gst`), producing a mismatched bill. |
| **Delete clicked on any Porter Batch** | `showConfirm({...})` renders `[object Object]` and confirms do nothing; batch stays undeleted. |
| **First-time offline boot** | Failed Firebase load leaves empty stores -> seeds duplicate IDs 1..37 + default PINs into `_syncQueue` -> collides on reconnect. |

---

## 13. Verification & Testing Results Summary

All non-destructive checks were executed locally against the repository on `2026-12-01` (offline only — zero live Firebase calls):

| Check | Outcome | Exact Output / Observations |
| :--- | :---: | :--- |
| `npm run build` (`vite build`) | **Pass** | `40 modules transformed`, `1.19s`; main chunk `dist/assets/index-DZJlNNF7.js` = `570.97 kB` (`143.07 kB` gzip). |
| `npx tsc --noEmit --allowJs --checkJs` | **Fail (`1,572` diags)** | Top findings: `TS7006` (`src/db.js`: 146, `invoices.js`: 49, `materials.js`: 35), `TS2339` (`invoices.js`: 88, `materials.js`: 85, `projects.js`: 69, `workPortal.js`: 69), and **23 unused declarations (`TS6133`)**. *(Note: default `npm run build` & `tsc --noEmit` ignore `.js` files.)* |
| Offline Logic Verification Script (`verify_audit.mjs`) | **Confirmed Bugs** | • `INV_GST_CHECK`: expected GST `10`, returned `216` (`sum_item_line_totals: 1210` vs `product_bill: 1416`).<br>• `CSV_MULTILINE_CHECK`: `2` quoted multiline rows parsed as `3` corrupted rows.<br>• `PHONE_CHECK`: `'09888284126'` returned `'09888284126'` unstripped.<br>• `STATUS_DATE_CHECK`: `normalizeStatus('in_progress')` & `getStatusLabel('printing')` returned unchanged raw keys.<br>• `RECIPE_CHECK`: `50 / 140` strict misses (`27 / 140` not found even via substring across `518` catalog items).<br>• `SEED_CHECK`: `5` neg/string material entries (`#9, #25, #26, #27, #28`), `22` `projMatLinkAnomalies`, `directMatsProfitSum: 749.35` vs `allMatsProfitSum: -872.79`. |
| `npm audit --json` | **4 High** | `@grpc/grpc-js` (`GHSA-m9gg-hp2v-232j` CVSS `7.4`, `GHSA-f596-whhp-79r4` CVSS `3.7`) via `firebase@13.1.0`. |
| Media Header Inspection | **Defect** | `public/logo.png`, `favicon.png`, `apple-touch-icon.png` all have JPEG signature `FF D8 FF E0` (`541,250 B` each). |

---

## 14. Master Issue Register (Critical & High First)

| ID | Sev | Area | Location | Issue Summary |
| :--- | :---: | :--- | :--- | :--- |
| **`CRIT-01`** | Crit | Security | `src/firebase.js:17-45`, `db.js:155-225` | Unauthenticated Firebase RTDB & pre-login sync of all 11 stores (incl. PINs/financials). |
| **`CRIT-02`** | Crit | Security | `src/auth.js:7-80`, `pages/team.js` | Client `localStorage` auth bypass, plaintext `1234` default PINs synced to all clients & DOM. |
| **`CRIT-03`** | Crit | Security | `src/main.js:324-945`, `workPortal.js` | Worker access to `#global-search` (`Ctrl+K`), financial notifications, & Admin `#btn-quick-add` modals. |
| **`CRIT-04`** | Crit | Security | All 13 JS UI files (`80` sinks + `document.write`) | Unescaped DOM `.innerHTML` Stored/Reflected XSS & `javascript:` link injection. |
| **`HIGH-01`** | High | DB/Sync | `src/db.js:252-287`, `firebase.js` | Offline sequential integer IDs collide and overwrite records on Firebase RTDB `set()`. |
| **`HIGH-02`** | High | DB/Sync | `src/db.js:135-149, 316-351`, `invoices.js` | Soft-Delete Undo assigns a new ID, breaking foreign links; `remove()` leaves orphan IDs. |
| **`HIGH-03`** | High | Logic | `materials.js:634`, `db.js:952-1039` | "Add to Existing LOT" collides `List 1..N`, zeroes `totalPorterCharge`, and miscounts batch. |
| **`HIGH-04`** | High | Print/UI | `main.css:2618-2625, 2848-2890`, `materials.js:1005` | `@media print` renders LOT multi-page packet invisible; missing `window.open` null check. |
| **`HIGH-05`** | High | UI/UX | `porterBatches.js:250-263`, `utils.js:302-344` | `showConfirm({...})` wrong argument signature completely disables Delete Batch action. |
| **`HIGH-06`** | High | Logic/UX | `invoiceCalculator.js:81`, `invoices.js:909-947, 1285-1304` | Invoice GST hardcoded to `18%` ignoring item `gst_rate`; numeric inputs drop focus on each keystroke. |
| **`HIGH-07`** | High | Frontend | `src/main.js:60-115`, `projects.js`, `materials.js`, `invoices.js`, `workPortal.js` | Sync ticks re-attach duplicate event listeners; modal openers leak global `document` click handlers. |
| **`HIGH-08`** | High | Logic/DB | `db.js:512-534, 1239-1505`, `dashboard.js:270-282`, `seedData.js` | Task completion sets wrong key (`orderStatus`), empty descriptions, missing Assignment/Expense stats & phantom negative seed profits. |
| **`HIGH-09`** | High | DR/Sync | `src/db.js:155-225, 353-391, 538-572` | JSON Export/Import drops 5 stores; `clearStore` forgets IndexedDB; `bulkAdd` skips IDB/dedup; offline seed loop duplicates data. |
| **`MED-01`** | Med | Perf/PWA | `public/sw.js`, `manifest.json`, `src/assets/` | Broken SW offline fallback (`Promise` truthy), `1.62 MB` JPEG-as-PNG icons, `571 kB` main bundle, unused assets & duplicate QR. |
| **`MED-02`** | Med | Logic | `utils.js:43, 88-135`, `projects.js:480-537, 926` | Multiline CSV parser corruption, WhatsApp leading-zero / `9191` & malformed dialog HTML, timezone date shift, `35.7%` recipe misses. |
| **`MED-03`** | Med | Frontend | `assignments.js`, `customers.js`, `materials.js`, `main.css` | Missing `in_progress`/`printing` status normalization & CSS; Customer 360 skips Assignments; stale sidebar/mobile badges. |
| **`MED-04`** | Med | Security | `package.json`, `git log`, `index.html`, `.gitignore` | `4` High npm audit advisories (`@grpc/grpc-js`), credentials/PII in Git history, missing CSP/Referrer headers & `.env` ignores. |
| **`LOW-01`** | Low | UI/UX | `index.html:5`, `projects.js`, `materials.js`, `invoices.js`, `workPortal.js` | `5` blocking `window.prompt()` calls in iOS standalone PWA and `user-scalable=no` zoom lock. |
| **`LOW-02`** | Low | Quality/CI | Project-wide, `deploy.yml`, `src/pages/assignments.js` | `1,572` `checkJs` diagnostics (`23` `TS6133` unused imports), no tests/CI gates, uncommitted local diff. |

---

## 15. Prioritized Remediation Roadmap (Pre-Approval Plan)

> [!NOTE]
> **Pending Approval:** Review this phased roadmap. Upon confirmation, fixes will be applied cleanly in order, starting with Phase 1 Critical security and data-integrity items, followed by automated Vitest verification tests.

### Phase 1 — Security & Access Control Containment (Immediate / Blocker)
1. **Enable Firebase Authentication + RTDB Security Rules:** Configure Firebase Email/Password auth (`admin` and `worker` accounts with Custom Claims or user-owned `/users/{uid}/role`), restrict RTDB rules so unauthenticated reads/writes are denied and workers can only access non-financial task/expense nodes, move config to `VITE_*` env vars, and restrict API key HTTP referrers + enable App Check.
2. **Gate Cloud Sync & Fix RBAC Leaks:** Defer `initDB()` cloud pulls until after auth succeeds; remove plaintext PINs from `teamMembers`/DOM; hide/block `#global-search` (`Ctrl+K`), `#btn-notifications`, and `#btn-quick-add` for workers; sanitize task/expense dropdown labels.
3. **Eliminate XSS & Injection Sinks:** Add shared `escapeHtml()` and safe `sanitizeUrl()` helpers in `src/utils.js`; sanitize every `.innerHTML` template and print popup (`document.write`), and add CSP `<meta>` rules to `index.html`.

### Phase 2 — Critical Data Integrity & Business Logic Fixes
1. **Collision-Safe IDs & Safe Trash Restore:** Switch new record keys to `crypto.randomUUID()` (keeping sequential numeric display code optional), preserve original `id`/`uid` inside `restoreFromTrash()`, add cascading cleanup on deletion, clear IndexedDB in `clearStore()`, fix `bulkAdd()` IDB sync, and expand JSON Backup/Restore to all 11 stores.
2. **Fix Multi-Page LOT Batching & Batch Delete:** Fix `batchOrdersIntoLot` append logic (`maxExistingListNum + 1`, preserve `totalPorterCharge`, recompute all-member totals), and update `porterBatches.js:250` to `await showConfirm(...)`.
3. **Fix Invoice GST & Keystroke Focus:** Sum per-item GST in `calculateInvoice()` instead of hardcoding `18%`, and patch invoice DOM cells cleanly without replacing `<input>` elements mid-typing.
4. **Fix Worker Sync, Statuses & Dashboard Accounting:** Change `updateTaskStatus` to update `project.status`, map `workerBrief`/`materialItem` to `task.description`, add Assignment & Staff Expense revenue/profit metrics to `dashboard.js` and `db.js`, fix seed links (`#25`, `#27`, `#28`), add `in_progress`/`printing` to `normalizeStatus`/`getStatusLabel`/CSS, and include Assignments + phone-based matching in `customers.js`.

### Phase 3 — Frontend Stability, Printing & Utility Repairs
1. **Eliminate Listener Multiplication:** Split one-time `bindEvents()` from data `render()` across all 11 pages so `cloud-data-changed` never duplicates handlers, and remove document click leaks on modal close.
2. **Fix Print CSS & WhatsApp Dialog:** Consolidate `@media print` in `src/styles/main.css` so LOT packets (`#modal-overlay` / `.lot-packet-content`) print cleanly across pages, null-guard `window.open`, rebuild `openWhatsAppDialog` cleanly (`projects.js:480-537`), and strip leading `0` in `sanitizePhoneForWhatsApp`.
3. **Fix Multiline CSV Parser, Timezones & Recipes:** Replace naive `split('\n')` CSV parser with a proper state-machine RFC-4180 parser, parse `YYYY-MM-DD` in local time without UTC shift, align the 50 mismatched recipe component names in `projectRecipes.js` to `catalog.json`, and swap 5 `prompt()` calls for clean in-app modals.

### Phase 4 — Performance, PWA Hardening & DevOps Automation
1. **Optimize Assets & Code-Split Routes:** Compress/convert `logo.png`, `favicon.png`, and `apple-touch-icon.png` to real optimized PNGs (~1.62 MB currently duplicated), externalize `paymentQr.js` to `/payment-qr.jpg`, remove unused `src/assets/*`, and dynamically import page modules & `catalog.json` on navigation to significantly shrink initial main JS bundle size.
2. **Fix Service Worker & Accessibility:** Fix `sw.js` offline fallback bug, add precaching for active PNG icons + font caching + build-hashed cache names, and remove `user-scalable=no` from `index.html`.
3. **Add Automated QA & CI Gates:** Set up `vitest` unit tests (covering `invoiceCalculator.js`, RFC-4180 `parseCSV`, `batchOrdersIntoLot`, `restoreFromTrash`, RBAC guards), remove unused `TS6133` code, upgrade `firebase@13.4.0` / `chart.js@4.6.2` / `vite@8.4.0`, and gate GitHub Pages deploys in `deploy.yml` on tests + build passing.

---

**Ready to proceed when you are.** Please confirm which phases you would like implemented (recommended: **Phase 1 & Phase 2 first**, or **Full Phases 1–4**) and whether you want us to guide/preserve your Firebase RTDB production structure cleanly during Auth migration.

---

## 16. Phase 5 — Final Production Blocker Remediation & Closure Summary (2026-12-02)

Following the independent Chrome-based Production Readiness Audit (which identified 1 critical runtime blocker `PRA-CRIT-02` and 5 local code/config blockers `PRA-HIGH-01`, `PRA-HIGH-02`, `PRA-HIGH-03`, `PRA-MED-01`, `PRA-LOW-01`), **Phase 5** resolved every locally reproducible defect without altering production Firebase data, Auth, or `main`:

- **`PRA-CRIT-02` Fixed:** Added `withCloudTimeout()`, `navigator.onLine` + `.info/connected` fast-reject guards, `clearStaleWebsocketFailureFlag()`, and `goOffline`/`goOnline` reconnect recovery in [src/firebase.js](file:///c:/Project%20Mafia/src/firebase.js); implemented IDB-first startup hydration, `_syncQueue` pre-flush & mutation-version race guards, restart overlay replay, and automatic reconnect flushing in [src/db.js](file:///c:/Project%20Mafia/src/db.js); added offline login empty-state & live refresh support in [src/pages/login.js](file:///c:/Project%20Mafia/src/pages/login.js). Verified offline save (`538 ms`), offline restart on Dashboard (`649 ms`) & `#projects` (`364 ms`), and zero-duplicate reconnect queue drain (`7 -> 0`) in real Chrome.
- **`PRA-HIGH-01` Fixed:** Implemented `normalizeGstRate()` (`> 1` normalized `/ 100`), decimal pre-tax preservation, tax-inclusive back-calc, and order-level discounts in [src/invoiceCalculator.js](file:///c:/Project%20Mafia/src/invoiceCalculator.js); fixed `+ Custom Item` GST% conversion, catalog `data-gst` propagation, and `#inv-discount` input in [src/pages/invoices.js](file:///c:/Project%20Mafia/src/pages/invoices.js). Verified in Chrome Invoice Studio (`₹200 @ 18%` custom + mixed `5%`/`18%` catalog items -> `₹266.00` GST & `₹2,446.00` total after `₹20` discount).
- **`PRA-HIGH-02` Fixed:** Scoped [index.html](file:///c:/Project%20Mafia/index.html) CSP `script-src` strictly to `'self' https://*.firebasedatabase.app https://*.firebaseio.com` (zero `'unsafe-inline'` or `'unsafe-eval'`) and cleared sticky `firebase:previous_websocket_failure` on online boot/reconnect. Verified `2` `.lp` script requests with `0` CSP violations under forced WebSocket failure in Chrome.
- **`PRA-HIGH-03` Fixed:** Hardened [database.rules.json](file:///c:/Project%20Mafia/database.rules.json) and updated [FIREBASE_MIGRATION_GUIDE.md](./FIREBASE_MIGRATION_GUIDE.md) (`/teamMembers` admin/owner read only, PII-free `/teamProfiles`, admin-only `/catalog` & `/projectTemplates`, immutable admin task fields + non-completed worker status check on `/workTasks/$taskId`, deduplicated & `.validate`-bounded `/staffExpenses/$expenseId`, financial-PII-free `/orderIndex`). Verified `43 / 43` rule assertions against live Firebase RTDB Emulator `v4.11.2` using portable OpenJDK `21.0.13.1`.
- **`PRA-MED-01` & `PRA-LOW-01` Fixed:** Guarded cold-install SW `controllerchange` reloads (`expectSwUpdateReload`), `#storage-status` sync indicator, and unmounted DOM surgical refresh in [src/main.js](file:///c:/Project%20Mafia/src/main.js) & [src/pages/dashboard.js](file:///c:/Project%20Mafia/src/pages/dashboard.js) (`1` main-frame navigation on cold boot, `0` logged-out `TypeError`s), and extracted shared `renderWindowedPagination()` (`src/utils.js`) capping pagination at `6`–`11` buttons with ellipsis at 500–1,000 orders across Projects, Materials, and Assignments.
- **Dependency CVE Closure:** Resolved newly published critical `websocket-driver <=0.7.5` advisory (`GHSA-c4gv-fww2-jp3r`, `GHSA-v36f-rjg3-3v46`, `GHSA-9g4r-f5gq-qjrr`) via non-breaking `npm audit fix` (`firebase 13.4.0`, `websocket-driver 0.8.3`).

See [PRODUCTION_READINESS_REPORT.md](./PRODUCTION_READINESS_REPORT.md) for current **Staging/Client Ready — Hold Only at Manual Firebase Cutover (`PRA-CRIT-01`)** status.
