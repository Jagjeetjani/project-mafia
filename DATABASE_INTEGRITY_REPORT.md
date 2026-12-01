# Project Mafia — Database & Data Integrity Report

**Audit Date:** 2026-12-01  
**Stores Audited:** All 11 business/catalog stores (`projectOrders`, `materialOrders`, `assignmentOrders`, `porterBatches`, `customers`, `invoices`, `projectTemplates`, `catalog`, `teamMembers`, `workTasks`, `staffExpenses`) + internal IndexedDB `_syncQueue` & `_trash`.

---

## 1. Data Integrity Assessment Matrix

| Integrity Control | Verification Basis | Outcome | Notes / Finding ID |
| :--- | :--- | :--- | :--- |
| **Collision-Resistant ID Generation (`prj_*`, `mat_*`) + Legacy Numeric Compatibility** | Real Chrome (`task-2552`) + Vitest (`phase2-db-integrity.test.js`) | **VERIFIED** | Legacy ID `14` & `101` coexisted cleanly with `prj_*` / `mat_*`; `getDisplayId()` & `idsEqual()` preserved links |
| **Soft-Delete Trash & Undo Restores Exact Original ID & Foreign Keys** | Real Chrome (`task-2552`) + Vitest | **VERIFIED** | `createdProjId === restoredProjId` (`prj_mx4vkymu_5b8bb8d2`), linked `materialOrderId` preserved |
| **LOT Creation + Add to Existing LOT (`List` Numbers & Porter Preservation)** | Real Chrome (`task-2552`) + Vitest | **VERIFIED** | `LOT-99` (`₹250` Porter) preserved `List 1` & `₹250` total after appending `mat_synth_102` (`List 2`); `ordersCount: 2` |
| **Delete Delivery Batch Confirmation & Unlink** | Real Chrome (`task-2552`) + Vitest (`phase2-lot-and-batches.test.js`) | **VERIFIED** | `LOT-01` deleted only after confirm modal (`lot01DeletedViaConfirm: true`) |
| **11-Store JSON Backup & ClearStore IDB Sync** | Real Chrome (`task-2552`) + Vitest | **VERIFIED** | Exported JSON (`download`) contained exact 11 stores (`exportedStoreCount: 11`) |
| **RFC-4180 Multiline CSV Parsing & Date/Phone Normalization** | Real Chrome (`task-2552`) + Vitest (`phase3-parsing-dates-catalog.test.js`) | **VERIFIED** | Quoted `"Sharma, Priya"` and `"Line1\nLine2 Sensor"` parsed cleanly into import preview table |
| **Customer 360 Aggregation (Projects + Materials + Creative + Invoices)** | Real Chrome (`task-2552`) + Vitest (`phase3-ui-workflows.test.js`) | **VERIFIED** | Customer modal displayed both `Synthetic Legacy Sensor` and `Synthetic Report & Poster` |
| **Worker Task Approval & Expense Reimbursement Lifecycle** | Real Chrome (`task-2552`) + Vitest (`phase2-workflow-accounting.test.js`) | **VERIFIED** | Worker logged `pending` claim & `review` deliverable; Admin approved -> `completed` & settled -> `reimbursed` |
| **Invoice GST Calculation (`+ Custom Item` & Catalog `gst_rate`)** | Real Chrome (`task-2532`, `task-2552`) | **FAILED (`HIGH`)** | `+ Custom Item` applies **1,800% GST**; catalog autocomplete omits `gst_rate` (`PRA-HIGH-01`) |
| **Real-Browser Offline Boot, Save Modal & `_syncQueue` Flush** | Real Chrome (`task-2182`, `task-2563`) vs Mocked Vitest | **FAILED (`CRITICAL`)** | Vitest mocks reject immediately, whereas real Firebase SDK hangs indefinitely in `cloudGetAll()` / `cloudSave()` offline (`PRA-CRIT-02`) |

---

## 2. Detailed Database & Calculation Findings

### `PRA-CRIT-02` — Real-Browser Offline Boot Hang & Dead Mid-Session `_syncQueue` Path
- **Severity:** `CRITICAL`
- **Affected File / Component:** `src/db.js:330,486,513`, `src/firebase.js:158`, `src/main.js:77`
- **Description:** Offline-queue fallback tests pass under mocked Vitest (`tests/phase2-db-integrity.test.js`) only because the mock throws immediately (`Promise.reject(new Error('Network offline'))`). In a real Chrome browser backed by `@firebase/database` v13, neither `get(ref(...))` (`cloudGetAll`) nor `set(ref(...))` (`cloudSave`) rejects when Chrome goes offline (`setOffline(true)` + WS closed). Consequently:
  1. `await initDB(...)` stalls indefinitely during offline reload -> `setupAppForRole()` never mounts -> blank screen (`offlineReloadRenderedWithin6s: false`).
  2. `await cloudSave(storeName, data)` inside `add()` (`src/db.js:486`) stalls indefinitely instead of throwing -> `queueOfflineAction()` (`src/db.js:489`) is **never executed** (`queuedItemsWhileOffline: 0`), `closeModalOverlay()` never fires (`offlineModalClosedWithin5s: false`), and even after reconnect `.lp` CSP lock (`PRA-HIGH-02`) prevents flushing (`syncedToCloudAfterReconnectCount: 0`).
- **Technical Root Cause:** Asynchronous Firebase RTDB SDK calls treat disconnect as transient retry rather than synchronous failure; `src/db.js` lacks `navigator.onLine === false` short-circuit and bounded write/read timeouts before invoking IndexedDB offline queue & local cache hydration.
- **Real-World Impact:** Mid-disconnect saves leave local IndexedDB updated locally without an `_syncQueue` entry (or closed modal), risking orphaned un-synced local records if the tab is closed before Firebase reconnects — and offline cold reload bricks UI startup.
- **Evidence:** Chrome audit output `steps/2563/output.txt:117-140,265-272`; contrast with Vitest `tests/phase2-db-integrity.test.js` lines 26, 48.
- **Reproduction Steps:** Disconnect network in Chrome -> create a Project Order -> observe `idbProjs` gets the record (`Offline Queued Sensor`), `#modal-overlay` never hides within 5s, `_syncQueue` count remains `0`, and `page.reload()` hangs >6s.
- **Recommended Remediation:**
  1. Immediately hydrate `memoryCache` from IndexedDB before cloud network requests; make `cloudGetAll` race against a clean timeout/offline check so UI always renders offline within <1s.
  2. In `add()`, `update()`, and `remove()` (`src/db.js`), fail fast to `queueOfflineAction()` whenever `!navigator.onLine` or when `cloudSave()` exceeds a short UI timeout (e.g., 2s), and close modals cleanly with `"Saved offline — queued for cloud sync"` toast.
  3. On `online` event / subsequent login after `initDB()` stabilizes, flush `_syncQueue` cleanly with coalescing verified.
- **Verification Status:** `OPEN` (Newly caught in real Chrome).

---

### `PRA-HIGH-01` — Invoice GST Over-Calculation (`1,800%` on Custom Items) & Missing Catalog `gst_rate`
- **Severity:** `HIGH`
- **Affected File / Component:** `src/pages/invoices.js:1232,1258-1263,1284-1291`, `src/invoiceCalculator.js:37-40`
- **Description:** In Invoice Studio:
  1. `+ Custom Item` writes percentage `18` directly into `item.gst_rate` (`src/pages/invoices.js:1289`), whereas `calculateInvoice()` (`src/invoiceCalculator.js:37-40`) interprets `item.gst_rate` as a fractional ratio (`0.18` = 18%, `18` = 1,800%). Adding a `₹200` custom item generated `₹3,600.00` GST (`200 × 18`) instead of `₹36.00`, causing total GST on a `₹2,200.00` invoice to display `₹3,960.00` (`grand_total: ₹6,160.00` vs expected `₹2,466.00`). Note that HTML tax-invoice preview (`src/pages/invoices.js:1634`) separately contains `gstRate > 1 ? gstRate / 100 : gstRate`, creating an inconsistency between saved `invoice.customer.total_gst` and preview item rate interpretation!
  2. Catalog search rows in Invoice Studio (`src/pages/invoices.js:1232,1258-1263`) do not attach `m.gst_rate` (`5%`, `12%`, `28%`) when clicked, forcing every catalog-searched component to `18%` (`0.18`) unless the user manually changes the row dropdown.
- **Technical Root Cause:** Mismatch between percent input (`18`) and decimal `gst_rate` (`0.18`) in custom item creation & calculator math, plus omitted `data-gst` attribute in catalog autocomplete markup.
- **Real-World Impact:** Severe overbilling on generated invoices whenever `+ Custom Item` is used, corrupted persisted `invoices` totals in Firebase/IndexedDB, and wrong tax slab calculation for `5%`/`12%`/`28%` catalog components added via autocomplete.
- **Evidence:** Chrome run `task-2532` & `steps/2563/output.txt:218-222`; direct source reads of `src/invoiceCalculator.js:37-40` and `src/pages/invoices.js:1232,1258-1291,1634`.
- **Reproduction Steps:** Open `Invoices` -> `Create Invoice` -> search catalog `Arduino` -> click `+ Custom Item` -> leave `GST % = 18`, set pre-tax `200` -> inspect `#sum-subtotal` (`₹2,200.00`) vs `#sum-gst` (`₹3,960.00`).
- **Recommended Remediation:** Normalize `customGst / 100` in `src/pages/invoices.js:1289`, normalize `(rawGst > 1 ? rawGst / 100 : rawGst)` inside `src/invoiceCalculator.js:38-40`, pass `data-gst="${m.gst_rate ?? 0.18}"` from `.bom-catalog-item` rows, and add dedicated unit + Chrome E2E tests for `+ Custom Item` and mixed catalog GST slabs (`5%` + `18%` + custom `12%`).
- **Verification Status:** `OPEN` (Newly caught in real Chrome).

---

### `PRA-MED-01` (Data Sync / Dashboard Aspect) — Unmounted Dashboard `cloud-data-changed` Surgical Refresh Error
- **Severity:** `MEDIUM`
- **Affected File / Component:** `src/main.js:122,361-366`
- **Description:** During admin login against empty/syncing collections (`task-2393`), `initDB()` triggers `cloud-data-changed` events before `setupAppForRole(user)` navigates and mounts `#dashboard-stats` into `#page-container`. `src/main.js:122` triggers `initDashboard()` while `currentPage === 'dashboard'` is unmounted, throwing `TypeError: Cannot set properties of null (setting 'innerHTML')` `5` times in Chrome console.
- **Technical Root Cause:** Surgical refresh checks route string `currentPage` without verifying `#dashboard-stats` or active page DOM mount readiness.
- **Recommended Remediation:** Check `document.getElementById('dashboard-stats')` / active page container presence before running surgical refresh, and defer `cloud-data-changed` UI refresh until `setupAppForRole` finishes initial route mount.
- **Verification Status:** `OPEN`.

---

## 3. Data Schema, Scale & Memory Metrics (Chrome 500-Order Benchmark)

- **Seed & Legacy Compatibility:** Numeric `id` (`14`, `101`) and string UID (`prj_*`, `mat_*`, `asg_*`, `lot_*`, `tsk_*`, `exp_*`) records normalize cleanly via `idsEqual()` and preserve `displayId`.
- **Backup Completeness:** Full backup JSON downloaded in Chrome (`task-2552`) contains all **11** top-level stores under `.data`.
- **Large Dataset Chrome Test (`task-2572`, `500` Synthetic `projectOrders`):**
  - Admin login -> Dashboard stats render: **`658 ms`**
  - Navigate -> Projects table (`15` rows rendered / page, `34` pages): **`241 ms`**
  - Chrome JS Heap Used (`performance.memory.usedJSHeapSize`): **`15.96 MB`** (`0` console errors, `0` pageerrors).
  - Note (`PRA-LOW-01`): Pagination bar rendered all 34 page buttons simultaneously without windowing ellipsis.
