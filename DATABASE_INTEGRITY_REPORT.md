# Project Mafia — Database & Data Integrity Report

**Audit Date:** 2026-12-02 (Post-Phase 5 Re-Verification)  
**Stores Audited:** All 11 business/catalog stores (`projectOrders`, `materialOrders`, `assignmentOrders`, `porterBatches`, `customers`, `invoices`, `projectTemplates`, `catalog`, `teamMembers`, `workTasks`, `staffExpenses`) + internal IndexedDB `_syncQueue` & `_trash`.

---

## 1. Data Integrity Assessment Matrix

| Integrity Control | Verification Basis | Outcome | Notes / Finding ID |
| :--- | :--- | :---: | :--- |
| **Collision-Resistant ID Generation (`prj_*`, `mat_*`) + Legacy Numeric Compatibility** | Real Chrome (`task-3039`) + Vitest (`phase2-db-integrity.test.js`) | **VERIFIED** | Legacy ID `14` & `101` coexisted cleanly with `prj_*` / `mat_*`; `getDisplayId()` & `idsEqual()` preserved links |
| **Soft-Delete Trash & Undo Restores Exact Original ID & Foreign Keys** | Real Chrome (`task-3039`) + Vitest | **VERIFIED** | `createdProjId === restoredProjId` (`prj_mx55tjjg_af3250de`), `originalIdPreservedOnUndo: true` |
| **LOT Creation + Add to Existing LOT (`List` Numbers & Porter Preservation)** | Real Chrome (`task-3039`) + Vitest | **VERIFIED** | `LOT-99` (`₹250` Porter) preserved `List 1` & `₹250` total after appending `mat_synth_102` (`List 2`); `ordersCount: 2` |
| **Delete Delivery Batch Confirmation & Unlink** | Real Chrome (`task-3039`) + Vitest (`phase2-lot-and-batches.test.js`) | **VERIFIED** | `LOT-01` deleted only after confirm modal (`lot01DeletedViaConfirm: true`) |
| **11-Store JSON Backup & ClearStore IDB Sync** | Real Chrome (`task-3039`) + Vitest | **VERIFIED** | Exported JSON contained exact 11 stores (`exportedStoreCount: 11`) |
| **RFC-4180 Multiline CSV Parsing & Date/Phone Normalization** | Real Chrome (`task-3039`) + Vitest (`phase3-parsing-dates-catalog.test.js`) | **VERIFIED** | Quoted `"Sharma, Priya"` and `"Line1\nLine2 Sensor"` parsed cleanly |
| **Customer 360 Aggregation (Projects + Materials + Creative + Invoices)** | Real Chrome (`task-3039`) + Vitest (`phase3-ui-workflows.test.js`) | **VERIFIED** | Customer modal aggregated both Project and Creative orders cleanly |
| **Worker Task Approval & Expense Reimbursement Lifecycle** | Real Chrome (`task-3039`) + Vitest (`phase2-workflow-accounting.test.js`) | **VERIFIED** | Worker submitted `review` & `pending` claim -> Admin approved `completed` & `reimbursed` |
| **Invoice GST Calculation (`+ Custom Item`, Mixed Slabs, Decimals & Discounts)** | **Real Chrome (`task-3047`, `task-3039`) + Vitest (`phase5-blockers.test.js`)** | **VERIFIED (`PRA-HIGH-01` Fixed)** | `+ Custom Item` `₹200 @ 18%` + ESP32 (`18%`) + Arduino (`5%`) - `₹20` discount -> exact `₹266.00` GST / `₹2,446.00` total; dropdown `0.18` |
| **Real-Browser Offline Boot, Save Modal, Browser Restart & `_syncQueue` Flush** | **Real Chrome Persistent Profile (`task-3047`) + Vitest (`phase5-*`)** | **VERIFIED (`PRA-CRIT-02` Fixed)** | Offline Save closed modal (`538 ms`); full Chrome kill + offline relaunch rendered Dashboard (`649 ms`) & `#projects` (`364 ms`) with offline edits/creates/deletes intact; reconnect flushed `7 -> 0` cleanly (`syncedRestartOrderCount: 1`) |

---

## 2. Phase 5 Resolved Data & Calculation Findings

### `PRA-CRIT-02` — Real-Browser Offline Boot Hang, Sticky `.lp` Lock & Dead `_syncQueue` (`RESOLVED`)
- **Prior Failure:** Firebase `get()`/`set()` hung indefinitely offline instead of rejecting, blocking `initDB()` startup and freezing `#modal-overlay` during saves without writing `_syncQueue`; after offline browser restarts, sticky `localStorage['firebase:previous_websocket_failure']` kept RTDB trapped off WebSockets upon reconnecting (`activeSockets = 0`).
- **Implemented Fix ([src/firebase.js](file:///c:/Project%20Mafia/src/firebase.js), [src/db.js](file:///c:/Project%20Mafia/src/db.js), [src/pages/login.js](file:///c:/Project%20Mafia/src/pages/login.js)):**
  - Bounded `withCloudTimeout()` (`3500ms` reads / `2500ms` writes) plus `navigator.onLine === false` and `.info/connected` drop fast-reject.
  - Added `clearStaleWebsocketFailureFlag()` on online boots and `goOffline`/`goOnline` reconnect recovery on `online` browser events.
  - Changed `initDB()` to hydrate IDB + chronological `_syncQueue` overlay (`overlayPendingSyncQueue`) first, flush pending queue entries prior to `cloudGetAll()`, guard async cloud hydration against concurrent local writes via `storeMutationVersion` & session checks, and drain `syncOnReconnect()` reliably across `online` and `cloud-sync-status` transitions.
- **Verification:** Verified in real Chromium persistent profile restart test (`task-3047`: `offlineSaveMs: 538`, `offlineRelaunchMs: 649`, `offlineProjectHashReloadMs: 364`, `queueAfterOfflineRelaunch: 7`, `remainingQueuePostReconnect: 0`, `syncedRestartOrderCount: 1`, `editedOrderSynced: true`, `deletedOrderStillGone: true`) plus 11 Vitest tests (`phase5-firebase-timeout.test.js`, `phase5-blockers.test.js`).

### `PRA-HIGH-01` — Invoice GST Over-Calculation & Missing Catalog `gst_rate` (`RESOLVED`)
- **Prior Failure:** `+ Custom Item` wrote integer `18` -> `1,800%` GST; `calculateInvoice()` rounded pre-tax prices and lacked `> 1` normalization; catalog dropdown lacked `data-gst`.
- **Implemented Fix ([src/invoiceCalculator.js](file:///c:/Project%20Mafia/src/invoiceCalculator.js), [src/pages/invoices.js](file:///c:/Project%20Mafia/src/pages/invoices.js)):** Added `normalizeGstRate()`, decimal pre-tax precision, tax-inclusive back-calc, `#inv-discount` field & print line, `customGstPct / 100`, `data-gst` on `.bom-catalog-item`, and normalized hydration across `parseComponentsFromText()` and `renderInvoiceHtml()`.
- **Verification:** Verified in Chrome (`task-3047`: `customGstDropdownVal: "0.18"`, `subtotal: "₹2,200.00"`, `gst: "₹266.00"`, `discount: "- ₹20.00"`, `grandTotal: "₹2,446.00"`) and Vitest (`phase5-blockers.test.js`).

### `PRA-MED-01` — Cold-Install SW Reload & Unmounted Dashboard Null DOM (`RESOLVED`)
- **Implemented Fix ([src/main.js](file:///c:/Project%20Mafia/src/main.js), [src/pages/dashboard.js](file:///c:/Project%20Mafia/src/pages/dashboard.js)):** Guarded `controllerchange` reloads with `expectSwUpdateReload`, guarded `cloud-data-changed` & `initDashboard()` when `#dashboard-stats` or `#app` is unmounted, and synced `#storage-status` with live connection status (`0` Chrome `pageErrors`).

---

## 3. Data Schema, Scale & Pagination Metrics (Post-Phase 5)

- **Seed & Legacy Compatibility:** Numeric `id` (`14`, `101`) and string UID (`prj_*`, `mat_*`, `asg_*`, `lot_*`, `tsk_*`, `exp_*`) records coexist cleanly via `idsEqual()`.
- **Backup Completeness:** Full backup JSON contains all **11** stores under `.data`.
- **500-Order Chrome Verification (`task-3047`):**
  - `15` rows rendered per page; `renderWindowedPagination()` capped controls at **`6` buttons** with `...` ellipsis (`<= 11` even at `1,000` records).
  - **`0` horizontal overflow** on both `1440x900` desktop and `390x844` mobile, **`0` console errors**, **`0` page errors**.
