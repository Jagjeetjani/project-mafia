# Remaining Risks & Open Items Register

Updated after **Phase 2 Data Integrity & Business Logic Fixes** (2026-12-01).

---

## 1. Critical External Dependencies (Postponed / Blocked Pending User Approval)

| Risk ID | Current State | Why Still Open | Required Action |
| :--- | :--- | :--- | :--- |
| **`CRIT-01` (Server Side)** | **Partially Mitigated (Client Only — Postponed Server Cutover)** | Client `initDB()` pre-loads only `teamMembers` and enforces role allowlists locally, **but Firebase RTDB (`project-mafia-d940c`) still lacks server-side Firebase Auth & deployed `database.rules.json`**. | Approve Firebase Auth (`Email/Password`) + RTDB rules cutover in [`FIREBASE_MIGRATION_GUIDE.md`](./FIREBASE_MIGRATION_GUIDE.md) after exporting a production backup. |
| **`CRIT-02` (Auth Boundary)** | **Partially Mitigated (Client Only — Postponed Server Cutover)** | Client login uses salted SHA-256 PIN verification, brute-force lockout, and strips secrets from `localStorage`/DOM. Existing client PIN compatibility remains active per user instruction until Firebase Auth tokens replace PIN login. | Enable Firebase Auth users, backfill `/users/{uid}` and task `assignedAuthUid`, and deploy [`database.rules.json`](./database.rules.json). |
| **`MED-04` (Secrets / CSP Headers)** | **Partially Mitigated** | CSP (`script-src 'self'`) & `no-referrer` meta tags added; `.env*` ignored; `VITE_FIREBASE_*` supported. Fallback Firebase config remains in `src/firebase.js` for zero-config continuity until GitHub Secrets are configured; clickjacking HTTP headers require server/proxy layer; `firebase@13.1.0` keeps 4 transitive `npm audit` High advisories in `@grpc/grpc-js`. | Rotate & HTTP-referrer-restrict Google API key; enable Firebase App Check; add GitHub Secrets (`VITE_FIREBASE_*`) and remove inline fallback config. |
| **Live Production Seed Anomalies** | **Mitigated at Read-Time (Not Mutated in Prod DB)** | Historical records `#25`, `#26`, `#27`, `#28` are fixed in `src/seedData.js` and safely excluded from direct retail sales at read time in `getMaterialStats()`. Live records in production RTDB were intentionally left untouched. | Optional future cleanup script when production data maintenance is approved. |

---

## 2. Resolved in Phase 2 (`HIGH-01`, `HIGH-02`, `HIGH-03`, `HIGH-05`, `HIGH-06`, `HIGH-08`, `HIGH-09`)
- **`HIGH-01`:** Collision-resistant `pm` IDs + sequential `displayId`, `normalizeId`/`idsEqual` across DB & UI pages, strict RTDB key regex parsing, `_syncQueue` coalescing, single-flight flush, and removal of all 7 stale `isInitialized` crashes (`PASS`).
- **`HIGH-02`:** Clean foreign-key unlinking on `remove()` and original-ID + relationship restoration in `restoreFromTrash()` (`PASS`).
- **`HIGH-03`:** Safe `Add to Existing LOT` append numbering (`maxList + 1`), Porter/wholesaler/mode preservation, full-LOT recalculation, and clean modal picker (`PASS`).
- **`HIGH-05`:** Fixed `porterBatches.js` `await showConfirm(title, message)` + Undo support (`PASS`).
- **`HIGH-06`:** Per-item `line_gst` summation in `calculateInvoice()`, editable GST%, and focus-preserving in-place DOM updates in `invoices.js` (`PASS`).
- **`HIGH-08`:** Fixed `updateTaskStatus` `project.status` / `assignment.status` sync, `syncProjectTask` BOM fallback & reference clearing, idempotent `settleStaffExpense`, 3-stream Dashboard accounting + overhead deduction, and `seedData.js` `#25`/`#26`/`#27`/`#28` cleanup (`PASS`).
- **`HIGH-09`:** 11-store JSON export/import, IndexedDB `clearStore()`, `bulkAdd()` dedup/offline queue, and `isStoreCloudVerified()` unsafe seeding guard (`PASS`).

---

## 3. Remaining Scheduled Work (Phases 3–4 Not Started Yet)

| Tracking ID | Phase | Summary of Unresolved Bug / Issue |
| :--- | :---: | :--- |
| **`HIGH-04`** | Phase 3 | `@media print` sets `body * { visibility: hidden; }` blocking LOT packet multi-page printing; print popup `window.open` null handling. |
| **`HIGH-07`** | Phase 3 | `cloud-data-changed` re-calls `init*()`, stacking duplicate event listeners; modal openers leak global `document` click handlers. |
| **`MED-02`** | Phase 3 | Multiline `parseCSV` splits quoted lines; `sanitizePhoneForWhatsApp` preserves leading `0`; UTC date drift; `50 / 140` recipe misses. |
| **`MED-03`** | Phase 3 | Missing `in_progress`/`printing` status labels/CSS; Customer 360 omits Assignments & phone lookup; stale sidebar/bottom badges. |
| **`LOW-01`** | Phase 3 | Remaining blocking `prompt()` dialogs in iOS standalone PWA (`projects.js`, `materials.js`, `invoices.js`, `workPortal.js`) and `user-scalable=no` viewport restriction. |
| **`MED-01`** | Phase 4 | `sw.js` `Promise` offline fallback bug, precaches missing SVGs, `1.62 MB` JPEG-as-PNG icons, `592 kB` main bundle (`catalog.json` / route code-splitting), unused assets & inline base64 QR duplication. |
| **`LOW-02`** | Phase 4 | `1,572` `checkJs` diagnostics (`23` unused `TS6133` imports); no automated test/build gates in `.github/workflows/deploy.yml`. |
