# Project Mafia — Production Release & Rollback Checklist

**Current Release Decision:** **DO NOT MERGE OR DEPLOY** (Blocked by `PRA-CRIT-01`, `PRA-CRIT-02`, `PRA-HIGH-01`, `PRA-HIGH-02`, `PRA-HIGH-03`)  
**Current Active Branch:** `remediation/audit-fixes` (commits `e9af853` -> `6e2b424` -> `0278b91` + uncommitted Phase 4 working tree)  
**Pre-Audit Checkpoint / Rollback Target:** `backup/pre-audit-fd52397` & `main` (`fd52397`)

---

## 1. Pre-Merge Mandatory Code & Verification Gates (MUST ALL PASS)

- [ ] **Fix `PRA-CRIT-02` (Offline Boot & Mid-Session Sync Queue):**
  - Hydrate IndexedDB cache before waiting on Firebase network fetches so offline cold/reload boot renders `< 1s` (`offlineReloadRenderedWithin6s === true`).
  - Fail fast on `!navigator.onLine` / short UI write timeout in `cloudSave` / `cloudDelete` so offline saves queue cleanly into `_syncQueue`, close modals, and flush automatically upon `online` reconnect (`syncedToCloudAfterReconnectCount === 1`, `remainingQueueAfterReconnect === 0`).
- [ ] **Fix `PRA-HIGH-01` (Invoice Custom GST & Catalog Tax Slab):**
  - Normalize `gst_rate` (`/ 100`) in `src/pages/invoices.js` `+ Custom Item` and defensively inside `src/invoiceCalculator.js` (`rawGst > 1 ? rawGst / 100 : rawGst`).
  - Propagate `m.gst_rate` on catalog autocomplete click (`src/pages/invoices.js`).
  - Add regression unit tests + real Chrome verification asserting mixed `5%`, `18%`, and custom `18%` items compute exact GST.
- [ ] **Fix `PRA-HIGH-02` (Firebase `.lp` CSP Collision & Recovery):**
  - Ensure Chrome produces **0** `script-src` CSP errors during WebSocket drop & reconnect recovery and clear/avoid permanent `firebase:previous_websocket_failure` lock on subsequent online reloads.
- [ ] **Fix `PRA-MED-01` (Cold-Install SW Reload Race & Login Dashboard Guard):**
  - Guard `controllerchange` auto-reload (`hadController`) in `src/main.js` so initial cold install does not reload the login page mid-seed/PIN entry.
  - Guard surgical refresh on `dashboard` until `#dashboard-stats` is mounted in `#page-container`.
- [ ] **Hardened `database.rules.json` + Java 21 Emulator Proof (`PRA-HIGH-03`):**
  - Protect `/teamMembers` (`pinHash`) and `/catalog`/`projectTemplates` wholesale margins from worker reads.
  - Restrict `workTasks/$taskId` worker-writable fields & deduplicate/validate `staffExpenses/$expenseId`.
  - Install JDK 21 in local/CI test environment and execute `@firebase/rules-unit-testing` suite against `database.rules.json` with `0` failures.
- [ ] **Server Auth Cutover Decision (`PRA-CRIT-01`):**
  - Wire `firebase/auth`, populate `/users/$uid` & `/orderIndex`, remove default `'1234'` bootstrap fallback, export clean backup of production RTDB JSON **before** deploying `database.rules.json`.

---

## 2. Automated Verification Gate (Latest Observed Snapshot on Unmodified Working Tree)

| Check | Command | Latest Result | Gate Requirement |
| :--- | :--- | :--- | :--- |
| Lint | `npm run lint` | **PASS** (`0` errors, `0` warnings) | Must remain `0` errors |
| Typecheck | `npm run typecheck` | **PASS** (`0` errors across `tsconfig.json` & `tsconfig.core.json`) | Must remain `0` errors |
| Dependency Audit | `npm run audit:ci` | **PASS** (`0` critical, `0` unallowlisted high; `4` unused `firestore`/`gRPC` advisories) | Must remain PASS |
| Production Build | `npm run build` | **PASS** (`630 ms`, `40` modules, entry `81.98 kB` / `22.80 kB` gzip) | Clean zero-error build |
| Build & SW Manifest | `npm run verify:build` | **PASS** (`20` precached assets in `dist/sw.js`, `80.06 kB` entry) | Must remain PASS |
| Unit / Integration Suite | `npm test` | **PASS** (`10/10` files, `55/55` tests in `17.06 s`) | Must add tests for `PRA-CRIT-02`, `PRA-HIGH-01`, `PRA-HIGH-02`, `PRA-MED-01` |
| Real Chrome E2E Audit | Playwright against `dist/` | **PARTIAL FAIL** (`PRA-CRIT-02`, `PRA-HIGH-01`, `PRA-HIGH-02` failed; online workflows/RBAC/SW `V1->V2`/500-order perf passed) | **Must achieve `0` FAIL & `0` CSP/console errors before deploy** |
| RTDB Security Emulator | `firebase emulators:exec` | **NOT RUN** (Host OpenJDK `17.0.19` < required Java `21`) | **Required before Firebase Auth/Rules cutover** |

---

## 3. Safe Git Release Sequence (Only After Explicit User Approval & Fixes Verified)

1. Verify working tree state (`git status -s`) and stage/commit Phase 4 + post-audit fixes cleanly on `remediation/audit-fixes`.
2. Capture a fresh pre-deploy production RTDB full JSON backup from Admin Import/Export (`11` stores) + Firebase Console export.
3. Merge `remediation/audit-fixes` into `main` using a fast-forward or non-destructive merge commit **only after user approval**.
4. Configure GitHub Repository Secrets / Environments (`VITE_FIREBASE_*`, `VITE_BOOTSTRAP_ADMIN_PIN`) if moving away from fallback config literals.
5. Push `main` -> monitor `.github/workflows/deploy.yml` CI (`lint`, `typecheck`, `audit:ci`, `build`, `verify:build`, `test`) and GitHub Pages artifact deployment.
6. Perform post-deploy smoke test on live Pages URL (`200 OK` on `manifest.json`, `favicon.png`, `logo.png`, `payment-qr.jpg`, `sw.js`, admin + worker sign-in, and zero console errors).

---

## 4. Instant Rollback Strategy

### Option A — Instant GitHub Pages / Git Branch Rollback (App Code Only)
1. Re-deploy the last known good pre-audit commit `fd52397` (`backup/pre-audit-fd52397` / current `main`):
   - Via GitHub Actions UI: re-run the green workflow artifact from commit `fd52397`, OR
   - Via Git CLI (`main` revert rather than destructive force-push):
     ```bash
     git checkout main
     git revert --no-commit <merge_commit_sha>^..HEAD
     git commit -m "revert: rollback Project Mafia release to pre-audit fd52397"
     git push origin main
     ```
2. Verify Service Worker eviction: increment `BUILD_VERSION` in `public/sw.js` if reverting from a broken `V(N)` SW so clients cleanly drop the broken cache on next visit.

### Option B — Firebase Data & Rules Rollback
1. Keep pre-cutover RTDB JSON export handy; restore individual corrupted nodes cleanly without wiping unrelated collections.
2. Never overwrite `database.rules.json` blindly without retaining a snapshot of the immediately preceding working rules JSON in Firebase Console -> Realtime Database -> Rules -> Version History.
