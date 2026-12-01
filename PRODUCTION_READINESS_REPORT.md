# Project Mafia — Final Independent Production Readiness Report

**Audit Date:** 2026-12-01  
**Branch Audited:** `remediation/audit-fixes` (commits up to `0278b91` plus uncommitted Phase 4 working-tree changes; rollback checkpoint `backup/pre-audit-fd52397`; `main` & `origin/main` untouched at `fd52397`)  
**Audit Posture:** Strict read-only inspection & synthetic isolated verification (0 source edits, 0 Firebase production writes, 0 Auth/RTDB rule changes, 0 commits/pushes/deployments)

---

## 1. Executive Production Readiness Decision

### Overall Release Decision: **HOLD / NO-GO FOR PUBLIC PRODUCTION DEPLOYMENT**

While core automated test suites (`55/55` Vitest tests, ESLint, TypeScript `tsc`, build verification, `audit:ci`) pass and most online real-browser admin/worker UI workflows behave cleanly, **independent real-Chrome testing under synthetic Firebase RTDB isolation uncovered two `CRITICAL` blockers (including a previously hidden offline startup hang & offline sync queue freeze) and two `HIGH` runtime bugs (a `1,800%` GST calculation error on custom invoice items and CSP blocking Firebase long-polling `.lp` transport fallback)**, alongside the intentionally postponed Firebase Auth / RTDB Security Rules server cutover.

### Independent Domain-by-Domain Readiness Matrix

| Domain | Verdict | Key Rationale |
| :--- | :--- | :--- |
| **1. Application Functionality** | **BLOCKED (`HIGH`)** | Online CRUD, BOM recipes, Undo, Creative Orders, LOT appending, Multi-page LOT print, Invoice focus retention, Customer 360, RBAC, and CSV/JSON worked in real Chrome; however `+ Custom Item` applies **1,800% GST** (`gst_rate: 18` not normalized) and catalog autocomplete ignores `m.gst_rate` (`PRA-HIGH-01`). |
| **2. Application Security (Frontend)** | **CONDITIONALLY READY (`HIGH`)** | Post-logout IndexedDB wipe, XSS escaping, `sanitizeUrl()`, and Worker UI redaction verified in Chrome; blocked on `index.html:6` CSP `script-src 'self'` colliding with Firebase `.lp` JSONP fallback (`PRA-HIGH-02`). |
| **3. Firebase Backend Security** | **NOT READY (`CRITICAL`)** | Server-side `firebase/auth` & `database.rules.json` deployment postponed per release stage (`PRA-CRIT-01`); `database.rules.json` also has rule/schema gaps and could not run on local RTDB Emulator without Java >= 21 (`PRA-HIGH-03`). |
| **4. Database Integrity** | **CONDITIONALLY READY (`CRITICAL` Offline Gap)** | Collision-resistant IDs, Trash Undo original ID preservation, 11-store backup, and LOT List preservation verified online; **mid-session offline writes freeze in `cloudSave()` before reaching `_syncQueue`** (`PRA-CRIT-02`). |
| **5. Offline & PWA Reliability** | **BLOCKED (`CRITICAL`)** | `dist/sw.js` cached 20 build assets & cleanly evicted `V1 -> V2` caches online; however **offline reload renders a blank screen (`>6s` hang)** in `initDB() -> cloudGetAll()` (`PRA-CRIT-02`), and cold-install `controllerchange` reloads mid-boot (`PRA-MED-01`). |
| **6. Performance & Compatibility** | **READY** | Entry chunk `80.06 kB`, Dashboard `658 ms` / Projects `241 ms` with `500` synthetic orders at `15.96 MB` JS heap, `0` horizontal overflow at `1440x900`, `768x1024`, `390x844`; minor pagination button list bloat (`PRA-LOW-01`). |
| **7. Deployment & Git Readiness** | **HOLD (`MEDIUM`)** | `backup/pre-audit-fd52397` & `main` (`fd52397`) intact for rollback, but Phase 4 files sit uncommitted in working tree (`34 M`, `4 D`, `4 ??`), blocking clean PR/merge (`PRA-MED-02`). |
| **8. Backup & Disaster Recovery** | **CONDITIONALLY READY** | Full 11-store JSON export, RFC-4180 CSV preview, and Trash Undo verified in Chrome; offline save buffering & git history secret hygiene require follow-up (`PRA-CRIT-02`, `PRA-MED-02`). |

---

## 2. Scope & Evidence Classification

To prevent false confidence, every claim in this audit distinguishes strictly between verification methods:

| Verification Category | Scope Covered | Exact Evidence Observed |
| :--- | :--- | :--- |
| **Real Chrome E2E (Synthetic Sandbox)** | Headless Google Chrome (`chrome.exe`) via Playwright against unmodified `dist/`, intercepting Firebase via in-memory RTDB wire-protocol WebSocket responder + HTTP abort (0 prod network calls) | Online workflows (`projects`, `assignments`, `materials`, `batches`, `invoices`, `customers`, `notifications/search`, `import/export`, `team`, `workPortal`), offline disconnect/reconnect, offline reload, SW `V1->V2`, responsive (`1440`/`768`/`390`), 500-order heap & timing (`task-2552`, `task-2563`, `task-2572`) |
| **Automated CLI / Vitest Suite** | `npm run lint`, `typecheck`, `audit:ci`, `verify:build`, `vitest run` (`jsdom` + mocked Firebase) | `eslint` 0 errors, `tsc` (`tsconfig.json` & `tsconfig.core.json`) 0 errors, `audit:ci` PASS (`4` allowlisted unused `firestore`/`gRPC` advisories), `verify:build` PASS (`20` precached assets, entry `80.06 kB`), `55/55` Vitest tests across `10` files (`17.06s`, `task-2582`) |
| **Static Code & Config Inspection** | Source (`src/`, `index.html`, `public/`, `scripts/`, `package.json`, `.github/workflows/deploy.yml`, `vite.config.js`), `dist/assets/` byte sizes, PNG header dimensions | Exact line-level root cause of `PRA-CRIT-02`, `PRA-HIGH-01`, `PRA-HIGH-02`, `PRA-MED-01`; `favicon.png` `192x192` (`32,702 B`), `logo.png` `512x512` (`190,353 B`), `payment-qr.jpg` (`49,337 B`) |
| **Manual Security-Rule Review** | `database.rules.json`, `FIREBASE_MIGRATION_GUIDE.md`, `src/auth.js`, `src/firebase.js` | Identified `teamMembers`/`catalog` read exposure, `workTasks` field mutability, duplicate `staffExpenses` rule, missing `.validate` (`PRA-HIGH-03`) |
| **Not Executed (Environment / Scope Blockers)** | Live Firebase RTDB Emulator, live staging Firebase project, physical iOS Safari & Android Chrome touch testing | `firebase-tools@15.19.0` rejected OpenJDK `17.0.19` (requires Java >= 21); no staging Firebase credentials exist; audit restricted from editing prod Firebase |

---

## 3. Master Audit Findings (All 10 Fields Per Finding)

### `PRA-CRIT-01` — Deferred Production Firebase Authentication & RTDB Security Rules
- **Severity:** `CRITICAL` (Intentionally Postponed Server Cutover)
- **Affected File / Component:** Production Firebase project `project-mafia-d940c`, `src/auth.js`, `src/firebase.js`, `src/main.js`, `database.rules.json`
- **Description:** Production RTDB access still runs without enforced `firebase/auth` identity tokens or deployed server-side security rules; login validates PIN hashes client-side via `/teamMembers` and tracks sessions in `localStorage` (`pm_auth_user`), while `/users/$uid` and `/orderIndex` mapping writes are not yet implemented in `src/main.js`.
- **Technical Root Cause:** Server-side Firebase Auth migration and `database.rules.json` deployment were explicitly deferred pending production cutover planning (`FIREBASE_MIGRATION_GUIDE.md`). Additionally, `src/auth.js:22` retains `VITE_BOOTSTRAP_ADMIN_PIN || '1234'` when `/teamMembers` is empty, and `src/firebase.js:23-31` keeps fallback production Firebase config literals.
- **Real-World Impact:** Any external caller knowing the public RTDB endpoint (`https://project-mafia-d940c-default-rtdb.asia-southeast1.firebasedatabase.app`) or editing browser `localStorage` can bypass client RBAC controls and read/modify business, customer PII, financial, or team hash data until server rules + Firebase Auth cutover complete.
- **Evidence:** Inspected `src/auth.js:1-401`, `src/firebase.js:1-270`, `database.rules.json:1-64`, `FIREBASE_MIGRATION_GUIDE.md:1-77`. Zero `firebase/auth` imports exist in `src/`.
- **Reproduction Steps:** Open browser DevTools -> set `localStorage.pm_auth_user` to an admin object, or send unauthenticated HTTP REST requests to the RTDB URL while rules remain open.
- **Recommended Remediation:** Execute controlled cutover using `FIREBASE_MIGRATION_GUIDE.md` AFTER fixing `PRA-HIGH-03` gaps in `database.rules.json` and wiring `firebase/auth` sign-in + `/users/$uid` + `/orderIndex` population.
- **Verification Status:** `OPEN` (Deferred by release owner; verified still present by static inspection).

---

### `PRA-CRIT-02` — Real-Browser Offline Startup Hang & Frozen Offline Save / Dead `_syncQueue`
- **Severity:** `CRITICAL`
- **Affected File / Component:** `src/main.js:77`, `src/db.js:330,486,513`, `src/firebase.js:158` (`cloudGetAll`, `cloudSave`)
- **Description:** Offline resilience fails in two real-browser flows despite passing `jsdom` Vitest mocks:
  1. **Offline Reload Blank Screen:** Reloading the installed PWA while offline hangs indefinitely before rendering login or app shell (`>6s`), leaving the screen empty even though `dist/sw.js` serves all cached HTML/JS/CSS cleanly.
  2. **Mid-Session Offline Save Freeze:** Saving a record while offline writes to local IndexedDB `projectOrders`, then freezes the modal (`#modal-overlay` never closes) waiting on Firebase `set(ref(...))`, never entering the `catch` block (`queueOfflineAction`) and leaving `_syncQueue` empty (`0` queued items).
- **Technical Root Cause:**
  1. `src/main.js:77` awaits `initDB(...)` before `setupAppForRole(user)` (`src/main.js:154`), and `src/db.js:330` awaits `cloudGetAll(storeName)` -> Firebase SDK `get(ref(rtdb, storeName))`. Unlike Vitest mocks (`tests/phase2-db-integrity.test.js` which immediately reject), the real Firebase RTDB JS SDK (`@firebase/database`) stalls indefinitely retrying WebSocket / `.lp` when offline instead of rejecting!
  2. Similarly, `src/db.js:486,513` awaits `cloudSave()` -> `set(ref(...))`. Offline RTDB SDK buffers writes in memory waiting for reconnect rather than throwing, so `catch (err) { await queueOfflineAction(...) }` never triggers during active UI saves!
- **Real-World Impact:** Field workers or admins using the installed mobile PWA in low-signal areas see a blank startup screen offline, and saving orders/expenses mid-disconnect freezes the Save dialog open (`closeModalOverlay()` unreachable) and fails to populate `_syncQueue` across reloads.
- **Evidence:** Real Chrome test runs (`task-2182`, `task-2563`): `offlineModalClosedWithin5s: false`, `queuedItemsWhileOffline: 0`, `syncedToCloudAfterReconnectCount: 0`, `offlineReloadRenderedWithin6s: false` (`steps/2563/output.txt:265-272`), plus `onlineWithBlockedFirebaseRendered: false`.
- **Reproduction Steps:** Load `dist/` in Chrome (`127.0.0.1`), wait for SW activation, toggle `context.setOffline(true)` -> (a) click `New Order`, fill client/project, click Save -> modal stays stuck >5s while `_syncQueue` count stays `0`; (b) `page.reload()` -> login cards / dashboard never mount within 6s.
- **Recommended Remediation:**
  1. Guard `cloudGetAll` / `cloudSave` / `cloudDelete` with an explicit `navigator.onLine === false` fast-reject and bounded timeout (`Promise.race` with abortable offline timeout, e.g., 2.5s–4s for reads / 2s for UI writes when disconnected so `queueOfflineAction()` catches cleanly and closes modals instantly while background RTDB sync reconciles).
  2. Hydrate `memoryCache` from IndexedDB **before** cloud network sync in `initDB()`, and render UI (`setupAppForRole`) immediately from local cache while background cloud sync merges updates (`cloud-data-changed`).
- **Verification Status:** `OPEN` (Newly discovered & reproduced in real Chrome during this Production Readiness Audit).

---

### `PRA-HIGH-01` — Invoice `+ Custom Item` Applies `1,800%` GST & Catalog Autocomplete Drops `gst_rate`
- **Severity:** `HIGH`
- **Affected File / Component:** `src/pages/invoices.js:1232,1258-1263,1284-1291`, `src/invoiceCalculator.js:37-40`
- **Description:** Adding a custom invoice item via `+ Custom Item` (`gstPct: 18`) calculates **`1,800%` GST (`18 × unitPrice`)** instead of `18%` (`0.18 × unitPrice`). Additionally, selecting components from the Invoice catalog autocomplete ignores non-18% `m.gst_rate` values from `catalog.json`.
- **Technical Root Cause:**
  1. In `src/pages/invoices.js:1279-1289`, the modal asks for `GST %` (`defaultValue: '18'`), then pushes `{ gst_rate: Number.isFinite(customGst) ? customGst : 18 }` as integer `18` instead of decimal `0.18`. While HTML preview (`src/pages/invoices.js:1634`) handles both via `gstRate > 1 ? gstRate / 100 : gstRate`, `calculateInvoice()` (`src/invoiceCalculator.js:37-40`) consumes `item.gst_rate` directly without normalizing `> 1`!
  2. In `src/pages/invoices.js:1232,1258-1263`, catalog search dropdown `.bom-catalog-item` rows store `data-name` and `data-cost` only — omitting `data-gst` (`m.gst_rate`), so clicked catalog items fall back to `0.18` unless manually edited in the GST dropdown.
- **Real-World Impact:** Every custom invoice item billed to customers inflates GST 100× (`₹200` custom case -> `₹3,600.00` GST), producing grossly incorrect customer tax invoices (`#sum-subtotal: ₹2,200.00`, `#sum-gst: ₹3,960.00`, `#sum-grand-total: ₹6,160.00` vs expected `₹2,466.00`) and false margin metrics. Non-18% components (5%/12%/28%) added via search also compute wrong GST unless manually re-selected.
- **Evidence:** Directly observed in Chrome Invoice Studio (`task-2532`, `steps/2563/output.txt:218-222`) & source inspection (`src/pages/invoices.js:1289`, `src/invoiceCalculator.js:37-40`).
- **Reproduction Steps:** Open `Invoices` -> `Create Invoice` -> click `+ Custom Item` -> enter Name + Cost + leave GST `% = 18` -> set Pre-tax price `200` -> observe `#sum-gst` jumps by `₹3,600.00`.
- **Recommended Remediation:** Convert `customGst / 100` when creating custom items (`invoices.js:1289`), normalize `rawGst > 1 ? rawGst / 100 : rawGst` defensively inside `calculateInvoice()` (`invoiceCalculator.js:38-40`), and carry `data-gst-rate="${m.gst_rate ?? 0.18}"` through catalog autocomplete click (`invoices.js:1232,1258`).
- **Verification Status:** `OPEN` (Newly discovered & reproduced in real Chrome during this audit).

---

### `PRA-HIGH-02` — CSP `script-src 'self'` Blocks Firebase RTDB `.lp` Long-Polling & Bricked Reloads After WS Drop
- **Severity:** `HIGH`
- **Affected File / Component:** `index.html:6`, `@firebase/database` RTDB transport fallback
- **Description:** When WebSocket transport to `*.firebasedatabase.app` fails or drops, Firebase RTDB falls back to JSONP long-polling (`<script src="https://...firebasedatabase.app/.lp?...">`). Chrome CSP `script-src 'self'` in `index.html:6` blocks every `.lp` script load, flooding the console with CSP violations (`29` errors in `task-2563`, `17` in `task-2182`) and leaving subsequent reloads wedged once Firebase caches `firebase:previous_websocket_failure` in `localStorage`.
- **Technical Root Cause:** Firebase RTDB v13 uses JSONP `<script>` injection to `https://*.firebasedatabase.app/.lp` as its automatic fallback transport when WSS fails; `index.html:6` sets `script-src 'self'` without allowing the project's exact RTDB origin or disabling `.lp` long-polling / catching transport stalls.
- **Real-World Impact:** Corporate proxies, captive portals, or transient mobile WS drops permanently stall app boot on subsequent page refreshes (`DOM_AT_ERR: hash: '', badgeProjects: '0'` across reloads) until `localStorage` is cleared.
- **Evidence:** Chrome console error logs (`task-2182` and `steps/2563/output.txt:6-37,278-307`).
- **Reproduction Steps:** Open app -> disconnect WebSocket mid-session -> restore network -> reload page -> observe `script-src 'self'` CSP console blocks for `.lp?start=t...` and blank/unhydrated app shell.
- **Recommended Remediation:** Either allow `https://project-mafia-d940c-default-rtdb.asia-southeast1.firebasedatabase.app` in `script-src` (note: carefully assess JSONP CSP tradeoff vs enabling WebSockets-only / `initDB` timeout recovery per `PRA-CRIT-02`) AND clear/recover from stuck transport state cleanly on `online` / timeout.
- **Verification Status:** `OPEN` (Newly discovered & reproduced in real Chrome during this audit).

---

### `PRA-HIGH-03` — Security & Schema Gaps in Proposed `database.rules.json` + Unexecuted Java 21 Emulator
- **Severity:** `HIGH`
- **Affected File / Component:** `database.rules.json:12,16,20,54,60`, test/emulator tooling (`firebase-tools@15.19.0`)
- **Description:** Static review of the staged (not yet deployed) `database.rules.json` found remaining privilege-escalation and validation gaps, and the local Firebase RTDB Emulator could not execute to prove rules dynamically.
- **Technical Root Cause:**
  1. `teamMembers` (`line 12`): `.read: "auth != null"` exposes all member fields (including any legacy `pin` or salted `pinHash`) to signed-in workers.
  2. `catalog` (`line 16`) & `projectTemplates` (`line 20`): `.read: "auth != null"` lets workers read wholesale prices (`wholesale_unit_cost`, `margin_pct`, `unit_profit`, `defaultPayment`) despite UI restrictions.
  3. `workTasks/$taskId` (`line 54`): Worker `.write` only checks `assignedAuthUid` and `assignedToId` immutability — workers can overwrite `title`, `description`, `adminNotes`, `priority`, or `projectId`.
  4. `staffExpenses/$expenseId` (`line 60`): Duplicate expression (`newData.child('authUid').val() === auth.uid && newData.child('status').val() === 'pending'` twice) and no `.validate` constraints (`amount > 0`, valid `expenseType`, length bounds).
  5. Local environment runs Microsoft OpenJDK `17.0.19`; `firebase-tools@15.19.0` aborted emulator startup requiring Java >= 21 (`task-2160`, `task-2166`).
- **Real-World Impact:** Even after Phase 1 Firebase Auth cutover, authenticated workers could read wholesale costs/hashes or tamper with task descriptions/priorities unless rules are tightened and tested on Java 21 RTDB Emulator.
- **Evidence:** Direct file read `database.rules.json:1-64`; command output `Error: firebase-tools no longer supports Java version before 21` (`task-2166`).
- **Recommended Remediation:** Segregate public worker profiles from secrets, restrict `workTasks` writable keys for workers to status/deliverable/notes/comments, deduplicate `staffExpenses` rule, add `.validate` bounds across collections, install JDK 21 in CI/staging, and run `@firebase/rules-unit-testing` emulator tests before production cutover.
- **Verification Status:** `OPEN` (Static inspection complete; live emulator execution `BLOCKED_ENV`).

---

### `PRA-MED-01` — Cold-Install SW `controllerchange` Mid-Boot Reload & Dashboard Null-DOM `TypeError` on Login
- **Severity:** `MEDIUM`
- **Affected File / Component:** `src/main.js:38-43,122,361-366`, `public/sw.js`
- **Description:** On a first-ever cold browser visit (`controller === null`), Service Worker installation triggers `clients.claim()`, firing `controllerchange` and forcing `window.location.reload()` (`src/main.js:39-42`) while initial profile seeding/PIN entry may be underway. Additionally, when logging into an empty RTDB, `initDB()` triggers `cloud-data-changed` while `setupAppForRole(user)` has not yet mounted Dashboard HTML, causing `5` `TypeError: Cannot set properties of null (setting 'innerHTML')` console errors inside `dashboard-*.js`.
- **Technical Root Cause:** `src/main.js:38-42` checks `!swRefreshing` without checking whether a prior `navigator.serviceWorker.controller` existed at boot (`hadController`); `src/main.js:122` runs surgical refresh for `dashboard` before `#dashboard-stats` exists in the DOM.
- **Real-World Impact:** First-time users get an unexpected flash/reload right as staff cards render, and admin login against empty/updating collections logs uncaught async surgical-refresh errors.
- **Evidence:** Observed in real Chrome trace (`task-2272`, `task-2393`): cold-install double boot `[PAGE] log Firebase Cloud Engine active` x2 + `[PAGE] error Error surgically refreshing page dashboard: TypeError: Cannot set properties of null (setting 'innerHTML')`.
- **Recommended Remediation:** Guard `controllerchange` reload with `const hadController = !!navigator.serviceWorker.controller;` registered before `.register()`, and guard `initDashboard()` / `cloud-data-changed` against unmounted `#dashboard-stats` (`!document.getElementById('dashboard-stats')`).
- **Verification Status:** `OPEN` (Newly observed in real Chrome).

---

### `PRA-MED-02` — Uncommitted Phase 4 Changes & Historical PII / Firebase Config in Git History
- **Severity:** `MEDIUM`
- **Affected File / Component:** Working tree on `remediation/audit-fixes` (`34 M`, `4 D`, `4 ??`), `src/firebase.js:23`, commits `dc32f87`..`fd52397` / `e9af853` / `6e2b424`
- **Description:** All Phase 4 source/asset/CI changes exist only as uncommitted working-tree modifications; `main` / `origin/main` still sit at pre-audit `fd52397`. Historical commits contain customer PII inside `src/seedData.js` and Firebase public config literals (`apiKey: "AIzaSy..."`, `projectId: "project-mafia-d940c"`), and `git log` shows legacy plaintext PIN strings prior to `6e2b424`.
- **Technical Root Cause:** Phased remediation intentionally stopped before committing/pushing Phase 4; legacy commits remain in Git object history.
- **Real-World Impact:** Accidental clean checkouts or CI runs off `origin/main` omit Phases 1–4; historical clone access exposes legacy test/customer seed records. Note Firebase Web `apiKey` is an app identifier, not an admin secret, so rotating keys is unnecessary while RTDB rules (`PRA-CRIT-01`) protect data, though seed PII in history warrants awareness/scrubbing if repo ever becomes public.
- **Evidence:** `git status -s` & `git log --all -S` outputs (`task-2582` and secrets scan).
- **Recommended Remediation:** Stage & commit Phase 4 cleanly after resolving critical/high blockers, ensure `.env`-based Firebase config is populated in GitHub Secrets/Pages workflow, and keep repository private (or rewrite history only via coordinated `git filter-repo` if open-sourcing).
- **Verification Status:** `OPEN`.

---

### `PRA-MED-03` — Upstream Unused Firestore/gRPC Advisories & Missing Staging E2E in CI
- **Severity:** `MEDIUM`
- **Affected File / Component:** `package.json` (`firebase@13.1.0`), `scripts/audit-check.mjs`, `.github/workflows/deploy.yml`
- **Description:** `npm audit` reports `4` transitive high-severity advisories inside `@firebase/firestore` / `@grpc/grpc-js` (explicitly allowlisted by `scripts/audit-check.mjs` because this app only uses Realtime Database, not Firestore). Additionally, CI does not yet run headless browser E2E checks or Java 21 RTDB rules unit tests.
- **Technical Root Cause:** Meta-package `firebase@13.1.0` bundles `@firebase/firestore` -> `@grpc/grpc-js <=1.13.5` as transitive Node dependencies.
- **Real-World Impact:** Low direct runtime risk while Firestore is unimported, but allowlist exceptions must be periodically re-evaluated and Playwright E2E/rules checks are currently manual.
- **Evidence:** `npm run audit:ci` output (`task-2582`): `{ info: 0, low: 0, moderate: 0, high: 4, critical: 0, total: 4 }`.
- **Recommended Remediation:** Track upstream `firebase` SDK releases for patched `@grpc/grpc-js`, and add headless Playwright smoke + Java 21 Firebase Emulator rules steps to `.github/workflows/deploy.yml`.
- **Verification Status:** `OPEN` (Mitigated by CI allowlist guard; tracked).

---

### `PRA-LOW-01` — Unbounded Pagination Controls at Large Scale
- **Severity:** `LOW`
- **Affected File / Component:** `src/pages/projects.js:308-340` (and peer paginated tables)
- **Description:** With `500` synthetic orders (`15/page`), Chrome rendered `34` contiguous numeric page buttons in `#project-pagination`. At `2,000+` orders, `130+` page buttons will wrap excessively on mobile screens.
- **Technical Root Cause:** `renderPagination()` loops `1..totalPages` without sliding-window ellipsis (`1 ... 4 5 6 ... 34`).
- **Evidence:** Observed in 500-order Chrome test (`task-2572`: `"Showing 1–15 of 500 orders ... 1 2 ... 34"`).
- **Recommended Remediation:** Render sliding window +/-2 pages around `currentPage` with first/last links.
- **Verification Status:** `OPEN` (Low priority UX polish).

---

### `PRA-LOW-02` — Entry & Asset Bundle Composition Notes
- **Severity:** `LOW`
- **Affected File / Component:** `dist/assets/` (`index-CBr-MRIv.js`, `catalog-data-*.js`, `vendor-firebase-*.js`)
- **Description:** Initial bundle is `80.06 kB` binary KiB (`81,986 B` raw / `22.80 kB` gzip) with lazy `catalog-data` (`123,047 B`) and lazy `invoices`/`projects`/`dashboard`. Further optional vendor trimming could split `chart.js` cleanly (already split to `vendor-chart-*.js` `202,132 B` lazy-loaded on Dashboard only!).
- **Evidence:** `Get-ChildItem dist/assets` (`task-2582`) and `npm run verify:build`.
- **Verification Status:** `VERIFIED` / Informational.

---

## 4. Verified Production Capabilities Summary

| Area | Verification Method | Key Measured Result |
| :--- | :--- | :--- |
| **Auth, Logout & Sensitive Store Wipe** | Real Chrome (`task-2552`) | Boot `3,585 ms`, Admin 6 dashboard cards, Logout wiped all 7 sensitive IndexedDB stores (`0` rows remaining), QR image HTTP `200` |
| **Worker RBAC & End-to-End Task/Expense Flow** | Real Chrome (`task-2552`) | Topbar search/notifs/quick-add hidden, `#dashboard` -> `#tasks`, Worker expense dropdown omits client phones, Deliverable submitted -> Admin Approved -> Expense settled (`reimbursed`) |
| **Projects, BOM Search, Recipe Submodal, Undo Original ID** | Real Chrome (`task-2552`) | Lazy load `448 ms`, BOM count `1`, `#submodal-overlay` Recipe saved, Undo restored exact `createdProjId === restoredProjId` (`originalIdPreservedOnUndo: true`) |
| **Materials, Add to Existing LOT & Multi-Page Packet** | Real Chrome (`task-2552`) | `LOT-99` created with ₹250 Porter, `mat_synth_102` appended preserving `List 1`/`List 2` & ₹250 Porter, 3-page LOT packet printed via `window.print()`, `LOT-01` batch deleted cleanly |
| **Invoices Focus, Tabs & Preview Print** | Real Chrome (`task-2552`) | Input focus retained in `.item-input-pretax[data-idx="0"]`, QR loaded in preview, Profit & Wholesaler tabs visible, print triggered (`invMath` flagged `PRA-HIGH-01`) |
| **Customer 360, Notifications, Global Search, Import/Export** | Real Chrome (`task-2552`) | Customer 360 aggregated Project + Creative orders; Global search hit `1`; Export downloaded all `11` stores; RFC-4180 multiline CSV preview passed |
| **SW Cache Eviction (`V1 -> V2`) & PWA Manifest** | Real Chrome (`task-2572`) | `project-mafia-c85b2c7250` purged cleanly on V2 activation -> `project-mafia-v2update`; icons `192x192` (`favicon.png`) & `512x512` (`logo.png`) served HTTP `200` |
| **Responsive & 500-Order Dataset Perf** | Real Chrome (`task-2572`) | `0` horizontal overflow at `1440x900`, `768x1024`, `390x844`; `500` orders rendered Dashboard `658 ms` / Projects `241 ms` at `15.96 MB` Chrome JS heap |
| **CI Automated Checks** | CLI (`task-2582`) | `lint` 0 errors; `typecheck` 0 errors; `audit:ci` PASS; `verify:build` PASS; `vitest run` `10/10` files, `55/55` tests (`17.06s`) |

---

## 5. Recommended Release Action (Stop & Wait Gate)

1. **DO NOT merge `remediation/audit-fixes` to `main` or deploy to GitHub Pages yet.**
2. First approve and remediate:
   - **`PRA-HIGH-01`** (`+ Custom Item` `/ 100` + `calculateInvoice` normalization + catalog `gst_rate` passthrough),
   - **`PRA-CRIT-02` & `PRA-HIGH-02`** (Offline boot/save timeouts + IDB-first startup + Firebase `.lp` CSP recovery),
   - **`PRA-MED-01`** (Cold-install `controllerchange` guard + `dashboard` DOM readiness guard), and
   - **`PRA-HIGH-03` + `PRA-CRIT-01`** (Hardened `database.rules.json`, Java 21 RTDB Emulator test run, Firebase Auth server cutover when ready).
3. Commit Phase 4 + fixes cleanly, run full CI + Chrome audit + Emulator verification, and only then cut over to `main`.
