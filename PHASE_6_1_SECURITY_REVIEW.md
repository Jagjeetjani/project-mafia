# Project Mafia — Phase 6.1 Independent Authentication & Security Review

**Review Date:** 2026-12-02  
**Branch Reviewed:** `remediation/audit-fixes` (working tree preserving Phases 1–6; zero commits/pushes/deploys; zero production Firebase mutations)  
**Reviewer Scope:** Adversarial RTDB rules audit, `/usernames` inheritance & lookup privacy check, registration/approval race conditions, Firebase Auth session persistence & revocation, mock-vs-real test boundary review, staging plan, and Fresh-Start cleanup verification.

---

## 1. Security & Integration Findings (Ranked by Severity)

| ID | Severity | Status After Phase 6.1 | Summary | File(s) |
| :--- | :--- | :--- | :--- | :--- |
| **`SEC-61-HIGH-01`** | **HIGH** | **RESOLVED** (Client/Rules) + **`SEC-61-ARCH-01`** | `/usernames/$username` previously set `".read": true` under parent `".read": false"`. While listing `/usernames` failed, **any unauthenticated caller or pending/worker account could query single guessed keys (`GET /usernames/admin.json`) to harvest email addresses and Firebase UIDs**, and `".write"` allowed pending/disabled users to claim unlimited extra usernames. Fixed rules to restrict reads to `auth.uid === uid` or approved Admin, added 1-to-1 binding on `.write`, removed unauthenticated `/usernames` pre-reads in `registerAccount()`, and gated unauthenticated username login behind `VITE_USERNAME_LOOKUP_URL`. | [`database.rules.json`](./database.rules.json), [`src/auth.js`](./src/auth.js), [`src/firebase.js`](./src/firebase.js), [`src/pages/login.js`](./src/pages/login.js) |
| **`SEC-61-HIGH-02`** | **HIGH** | **RESOLVED** | `database.rules.json` previously included `auth.token.role === 'admin' || (...)` on every admin check, which would bypass `/users/{uid}/status === 'disabled'` if an admin JWT carried a custom `role: 'admin'` claim. Removed `auth.token.role` override completely across all RTDB paths so `/users/{uid}/status === 'approved'` is strictly mandatory even for admins. | [`database.rules.json`](./database.rules.json) |
| **`SEC-61-HIGH-03`** | **HIGH** | **RESOLVED** | **Silent Offline Persistence Bug:** [`src/db.js`](./src/db.js) defined `saveAuthMeta(uid, profile)`, while [`src/auth.js`](./src/auth.js) called `saveAuthMeta(profile)` with 1 argument (`profile` assigned to `uid`, `maybeProfile === undefined`), causing offline `_authMeta` writes to return early as a no-op. Returning offline approved users would be locked out if RTDB was unreachable at boot. Fixed signature handling in `db.js` and updated all `auth.js` call sites to `saveAuthMeta(profile.uid, profile)`. Verified in Vitest (`cachedOffline: true`) and live Chrome IDB (`_authMeta` count = `1`). | [`src/db.js`](./src/db.js), [`src/auth.js`](./src/auth.js) |
| **`SEC-61-MED-01`** | **MEDIUM** | **RESOLVED** | **Split-Brain & Concurrency Races in Admin Actions:** `approveAccount()`, `changeAccountRole()`, and `disableAccount()` mutated `/teamMembers` via `add()`/`update()` *before* `cloudUpdatePaths()` committed `/users`, `/registrationRequests`, `/teamProfiles`, and `/auditLogs`. Also lacked a double-link guard on `linkTeamMemberId`, last-admin protection on `disableAccount()`/`changeAccountRole()`, and `expectedStatus` concurrency guard. Refactored all approval/role/disable writes into a single atomic `cloudUpdatePaths(updates)` call, added `prepareLinkedTeamMemberMutation()`, `assertNotLastApprovedAdmin()`, and `expectedStatus` checks, and synced IDB only after cloud commit via `syncLocalRecordAfterAtomicCommit()`. | [`src/auth.js`](./src/auth.js), [`src/db.js`](./src/db.js), [`src/pages/team.js`](./src/pages/team.js) |
| **`SEC-61-MED-02`** | **MEDIUM** | **RESOLVED** | **Partial Registration Write Guard:** Prior rules allowed writing `/users/$uid` without atomically creating `/usernames/$username` and `/registrationRequests/$uid`. Tightened self-registration rules using RTDB-native `newData.parent().parent()` cross-path validation (caught `newRoot` invalid-syntax error cleanly in RTDB Emulator compiler). | [`database.rules.json`](./database.rules.json) |
| **`SEC-61-MED-03`** | **MEDIUM** | **RESOLVED** | **Sign-In / `onAuthStateChanged` Re-Login Concurrency Race:** During `registerAccount()` and `signInWithIdentifier()`, Firebase Auth's `onAuthStateChanged` fired concurrently with manual profile resolution, causing duplicate `'pm-auth-changed'` transitions and overlapping `initDB()` / `checkAndSeedDatabase()` runs. Added `manualAuthFlowCount` guard in [`src/auth.js`](./src/auth.js) and serialized `authTransitionChain` inside [`src/main.js`](./src/main.js). | [`src/auth.js`](./src/auth.js), [`src/main.js`](./src/main.js) |
| **`SEC-61-LOW-01`** | **LOW** | **RESOLVED** | Hardened `setTestSessionUser()` in [`src/auth.js`](./src/auth.js) with explicit `import.meta.env.VITEST` / `globalThis.process.env.VITEST` runtime check so it throws outside Vitest, and removed dead legacy `.staff-card*`/`.pin-*` CSS classes from [`src/styles/main.css`](./src/styles/main.css). | [`src/auth.js`](./src/auth.js), [`src/styles/main.css`](./src/styles/main.css) |
| **`SEC-61-ARCH-01`** | **MEDIUM** | **OPEN** (Architectural Constraint) | In a static client-only deployment with zero backend Cloud Function, **username-to-email sign-in is mutually exclusive with private `/usernames` rules**. Because we will not leak user emails publicly (`SEC-61-HIGH-01`), pure client-only mode requires **Email + Password** sign-in; full Username + Password login requires deploying the trusted Cloud Function (`VITE_USERNAME_LOOKUP_URL`) defined in Section 3. | [`src/pages/login.js`](./src/pages/login.js), [`FIREBASE_MIGRATION_GUIDE.md`](./FIREBASE_MIGRATION_GUIDE.md) |

---

## 2. Exact Firebase Rule Paths & Verified Emulator Test Results

Executed live against the compiled [`database.rules.json`](./database.rules.json) inside `firebase-tools` Database Emulator (OpenJDK `21.0.13.1`, script `rtdb-rules-test.mjs`): **`79 / 79` PASS (`exit 0`)**.

| RTDB Path | Effective Read Rule | Effective Write Rule | Observed Emulator Checks |
| :--- | :--- | :--- | :--- |
| `/` (root) | `false` | `false` | Unauth GET `-> 401/403` |
| `/users` | Approved Admin only | Root write denied; `$uid` allows Approved Admin OR self atomic pending signup | Unauth/Pending/Worker root GET `-> 401/403`; Rejected reads own `/users/$uid -> 200`; self-escalation to `admin`/`approved` `-> 401/403`; partial write without `/usernames` + `/registrationRequests` `-> 401/403` |
| `/usernames` | Root `false`; `$username` self (`data.child('uid').val() === auth.uid`) OR Approved Admin | Root `false`; `$username` Approved Admin OR atomic 1-to-1 self signup matching `!root.child('users').child(auth.uid).exists()` | Unauth `GET /usernames -> 401/403`; Unauth `GET /usernames/rahul -> 401/403`; Pending `GET /usernames/rahul -> 401/403`; Worker A `GET /usernames/priya -> 401/403`; Worker A reads own `/usernames/rahul -> 200`; duplicate claim/squat extra username `-> 401/403` |
| `/registrationRequests` | Root Approved Admin; `$uid` self OR Approved Admin | Approved Admin OR atomic self pending signup matching `/users` & `/usernames` | Pending/Worker root GET `-> 401/403`; pending self-approve `-> 401/403`; schema blocks `password`/`pinHash`/`internalNote`/`rejectionNote` |
| `/auditLogs` | Approved Admin only | `$logId` append-only (`!data.exists() && newData.exists() && actorUid === auth.uid`) by Approved Admin | Pending/Rejected/Worker GET `-> 401/403`; Worker write `-> 401/403`; Admin PATCH/DELETE existing log `-> 401/403`; secret field rejected |
| `/teamProfiles`, `/orderIndex` | Approved Admin OR Approved Worker (`status === 'approved'`) | Approved Admin only | Unauth/Pending/Rejected/Disabled/Disabled-Claim-Admin `-> 401/403`; Approved Worker `-> 200` |
| `/teamMembers`, `/catalog`, `/projectTemplates`, `/projectOrders`, `/assignmentOrders`, `/materialOrders`, `/porterBatches`, `/customers`, `/invoices`, `/system` | Approved Admin only (except `/teamMembers/$id` self-read for approved matching `authUid`) | Approved Admin only | Unauth/Pending/Rejected/Disabled/Worker `-> 401/403` (Admin `-> 200`); Disabled JWT with `role: 'admin'` claim `-> 401/403` |
| `/workTasks` | Approved Admin OR Approved Worker (`query.orderByChild === 'assignedAuthUid' && query.equalTo === auth.uid`) | Approved Admin OR assigned Approved Worker updating allowed fields only (status never `'completed'`, immutable metadata locked) | Unfiltered Worker root GET `-> 401/403`; cross-worker query `-> 401/403`; Worker A own query `-> 200`; Worker B write on Worker A `-> 401/403`; Worker status `'completed' -> 401/403` |
| `/staffExpenses` | Approved Admin OR Approved Worker (`query.orderByChild === 'authUid' && query.equalTo === auth.uid`) | Approved Admin OR owner Approved Worker creating/editing `status === 'pending'` only (`amount > 0 && <= 1000000`) | Unfiltered Worker GET `-> 401/403`; self-reimburse `-> 401/403`; Worker A creates valid pending claim `-> 200`; Admin settles/reimburses `-> 200` |

---

## 3. Username Lookup Security Assessment & Trusted Cloud Function Design

### Why Child `.read: true` Under Parent `.read: false` Failed Privacy Audit
In Firebase Realtime Database rules, shallower `".read": false` (or an omitted `.read` rule) evaluates as logical OR with deeper rules: **it prevents reading `/usernames.json` as a collection, but does NOT override a deeper `".read": true` at `/usernames/$username`**. Thus, before Phase 6.1 remediation, anyone could harvest emails & UIDs by probing `GET /usernames/admin.json`, `GET /usernames/owner.json`, etc.

### Post-Fix Client/Rules Design
- `/usernames/$username/.read` now enforces `auth != null && (data.child('uid').val() === auth.uid || approvedAdmin)`.
- All unauthenticated `/usernames/*` RTDB lookups are eliminated from [`src/auth.js`](./src/auth.js) (`unauthUsernameGets === 0` asserted in both Vitest and Chrome E2E).
- `registerAccount()` no longer reads `/usernames/*` pre-signup: atomic multi-path `cloudUpdatePaths()` fails server-side on `!data.exists()` if taken, deletes the transient Auth user cleanly, and prompts for another username.
- Static deployments without a server function sign in with **Email + Password** cleanly (`hasUsernameResolverEndpoint() === false`).

### Proposed Trusted Cloud Function (`resolveUsernameForAuth`)
When username-based sign-in is desired in production/staging without exposing RTDB `/usernames/*` or user emails to unauthenticated probes:
1. Deploy an HTTPS Firebase Function (Gen 2) protected by **Firebase App Check (`verifyToken`)** + **per-IP/per-username sliding-window rate limits** (e.g., max 10 requests/min/IP).
2. Read `/usernames/{normalizedUsername}` and `/users/{uid}/status` with `firebase-admin` (Admin SDK bypasses public client rules).
3. Better yet for zero-email-exposure security: have the Cloud Function accept `{ identifier, idToken }` OR verify App Check + return a generic failure payload on brute-force attempts, configured cleanly in [`index.html`](./index.html) (`https://*.cloudfunctions.net` permitted in CSP `connect-src`) via build secret `VITE_USERNAME_LOOKUP_URL`.

---

## 4. Registration & Approval Security Assessment

- **Escalation Defense:** Server-side `database.rules.json` strictly forbids client self-registration from writing `role`, `approvedBy`, `approvedAt`, `status !== 'pending'`, or internal remarks, and rejects partial node writes lacking matching `/usernames` + `/registrationRequests` entries via `newData.parent().parent()`.
- **Orphan Prevention:** Failed RTDB registration writes invoke `firebaseDeleteCurrentAuthUser()` immediately in [`src/auth.js`](./src/auth.js).
- **Concurrency & Double-Link Safety:** Admin approval/role/disable actions execute `/users`, `/registrationRequests`, `/teamProfiles`, `/teamMembers`, and `/auditLogs` in a **single atomic `cloudUpdatePaths()` multi-path write**, reject linking to an `authUid` already bound to another account, block stale concurrent modals via `expectedStatus`, and prevent disabling or demoting the last approved administrator (`assertNotLastApprovedAdmin`).
- **Audit Log Immutability:** `/auditLogs/$logId` rejects updates (`data.exists()`) and deletes even by admins (`401/403` verified on Emulator) and forbids secrets (`password`, `pinHash`, `resetToken`).

---

## 5. Session Persistence & Revocation Assessment

- **Auth Persistence:** `ensureAuthPersistence()` enforces `browserLocalPersistence` in Firebase Auth's IndexedDB store (`firebaseLocalStorageDb`). Verified surviving full page reload AND full Chrome browser close/relaunch in Chrome E2E (`14/14` passing).
- **Zero Legacy PIN / Storage Trust:** `rg` across `src/` confirms zero references to `verifyPin`, `hashPin`, `checkAndSeedTeam`, `'1234'`, `.staff-card`, or `.pin-pad`. `localStorage.pm_auth_user` is deleted on boot/session resolution and never trusted; [`src/sessionStore.js`](./src/sessionStore.js) holds validated sessions in module memory only.
- **Offline `_authMeta` Fix & Cache Isolation:** Fixed `saveAuthMeta(profile.uid, profile)` so returning approved accounts restore cleanly offline under `cloudOnline === false` without unlocking when `status !== 'approved'` or UID mismatches. Signing out or disabling wipes all operational stores (`ALL_SYNC_STORES`), `_trash`, `_authMeta`, and caches; `_syncQueue` items are stamped with and filtered strictly by `ownerUid`.
- **Live Revocation:** `subscribeToPath('auth_user_' + uid, 'users/' + uid)` triggers immediate `clearSensitiveSessionData()` + redirect to `Account Access Disabled` (verified live in Chrome E2E). Also re-checked on `'online'` event.

---

## 6. Mock-Versus-Real Integration Test Limitations

To remain strictly accurate about test scope:
1. **Unit / Integration Tests (`npm test` — `13` files, `72` tests):** Run inside `jsdom` with `vi.mock('../src/firebase.js')` and in-memory `idb` mocks. They prove client logic, validation, cache isolation, queue ownership, and UI rendering, **not** live Google servers.
2. **Chrome E2E Audit (`phase6-chrome-audit.mjs` — `14/14` tests against rebuilt `dist/`):** Runs real compiled Vite bundles and real Chromium IndexedDB/DOM/CSP, but intercepts `identitytoolkit.googleapis.com`, `securetoken.googleapis.com`, and RTDB WebSockets locally via Playwright mocks. It does **not** exercise real Firebase SMTP reset delivery, Firebase Auth rate quotas, or a deployed Cloud Function.
3. **Firebase RTDB Emulator (`rtdb-rules-test.mjs` — `79/79` tests):** Executes **Google's real RTDB Security Rules compiler & runtime** locally on OpenJDK 21 using signed-format emulator JWTs, proving rule semantics identically to Firebase servers — while Firebase Authentication Emulator / Auth quotas & live SSL hosting remain untested until Staging execution.

---

## 7. Required Fixes Summary

### Completed Locally in Phase 6.1 (Verified)
1. Locked `/usernames/$username/.read` away from unauthenticated and cross-user probes; enforced 1-to-1 self-claim binding on `.write`.
2. Removed `auth.token.role === 'admin'` bypass from `database.rules.json`.
3. Enforced cross-path self-registration atomicity using `newData.parent().parent()` in `database.rules.json`.
4. Fixed `saveAuthMeta(profile.uid, profile)` 1-arg vs 2-arg silent failure in `auth.js`/`db.js`.
5. Unified `approveAccount`, `disableAccount`, and `changeAccountRole` `teamMembers` mutations inside single atomic `cloudUpdatePaths()`, added double-link conflict guard, `expectedStatus` concurrency guard, and `assertNotLastApprovedAdmin`.
6. Removed unauthenticated `cloudGetPath('usernames/...')` probes from `registerAccount`, `signInWithIdentifier`, and `requestPasswordReset`, adding explicit `VITE_USERNAME_LOOKUP_URL` backend resolver integration and clear fallback UX.
7. Guarded `setTestSessionUser()` against running outside Vitest and removed dead `.staff-card`/`.pin-*` CSS classes while preserving responsive breakpoints.
8. Serialized `pm-auth-changed` handlers in `main.js` and suppressed duplicate `onAuthStateChanged` resolution inside `manualAuthFlowCount` in `auth.js`.

### Deferred Until Staging / Production Approval Gate
1. Create isolated Staging Firebase project + deploy `database.rules.json` + enable Email/Password Auth + bootstrap Owner Admin record.
2. Optionally deploy `resolveUsernameForAuth` Cloud Function (App Check + rate limits) if username-based login is desired on launch, or proceed cleanly with Email + Password login.
3. Rotate/HTTP-restrict `VITE_FIREBASE_API_KEY` via GitHub Secrets and enable Firebase App Check before public release.

---

## 8. Staging Migration & Real-Firebase Verification Plan

> Execute exclusively against an isolated **Staging Firebase project** (e.g., `project-mafia-staging`), **never against production `project-mafia-d940c`**.

1. **Provision Isolated Staging Project:**
   - Create Firebase project `project-mafia-staging`, enable Realtime Database, enable **Authentication -> Email/Password**, configure authorized staging domain, and deploy [`database.rules.json`](./database.rules.json).
   - Build locally against staging env vars (`VITE_FIREBASE_*` pointing to staging) and upload/serve HTTPS (for real SW/PWA testing).
2. **Bootstrap First Admin:** Create Owner Admin in Staging Auth Console, write matching `/users/{ownerUid}`, `/usernames/{ownerUsername}`, `/teamProfiles/{ownerUid}`, `/teamMembers/{ownerUid}` nodes manually via Staging RTDB Console.
3. **Real E2E Staging Test Matrix (Execute in Real Desktop & Mobile Browsers):**
   - **Registration & Approval:** Create two staff accounts (`worker1`, `worker2`) in browser -> confirm both land on **Pending Approval** and RTDB rejects `GET /projectOrders.json`; approve `worker1` (`worker`) and reject `worker2` with an internal remark from Admin `#team` -> verify audit log writes and `worker2` sees zero internal notes.
   - **Username Login (If Cloud Function Enabled) / Email Login:** Verify Email + Password sign-in works natively; verify `VITE_USERNAME_LOOKUP_URL` staging Cloud Function resolves username login cleanly with App Check enabled and rate-limits excessive probes.
   - **Password Reset:** Click **Forgot password?**, submit staging email, verify real Firebase email arrives cleanly in inbox, reset password, and sign in with the new password.
   - **Persistent Session & Browser Restart:** Reload page and close/reopen Chrome completely (`worker1` stays signed in without re-entering credentials, restoring `/users/{uid}` cleanly).
   - **Live Revocation & RTDB Permissions:** Keep `worker1` open on My Work Portal, click **Disable** in Owner Admin tab -> confirm `worker1` redirects immediately to **Account Access Disabled**, local IDB stores clear, and direct RTDB REST queries using `worker1`'s ID token return `401 Permission denied`.
   - **Mobile PWA Behavior:** Install/add to home screen on mobile Chrome/Safari, toggle airplane mode offline -> open app -> confirm cached tasks render without hanging, submit an offline pending expense (`ownerUid = worker1`), sign out, sign in online as another user -> confirm `worker1`'s queue item is isolated and never flushes under another UID.

---

## 9. Fresh-Start Cleanup Safety Assessment

Reviewed [`FRESH_START_DATA_CLEANUP_PLAN.md`](./FRESH_START_DATA_CLEANUP_PLAN.md) alongside [`src/data/catalog.json`](./src/data/catalog.json), [`src/data/projectRecipes.js`](./src/data/projectRecipes.js), [`src/main.js`](./src/main.js), and Git diff against `main` (`fd52397`):
- **Catalog Preservation Verified (`518 / 518`):** `git diff fd52397 -- src/data/catalog.json` is completely empty (0 modifications). Verified `518` items, `518` unique IDs (`1..519`), and `0` missing prices (`unit_price_excl_tax` intact on every item, wholesale costs kept Admin-only).
- **Templates Preservation Verified (`18 / 18`):** All `18` BOM recipes in [`src/data/projectRecipes.js`](./src/data/projectRecipes.js) remain preserved cleanly.
- **No Auto-Re-Seed Regression:** [`src/main.js`](./src/main.js) `checkAndSeedDatabase()` explicitly skips seeding `seedProjectOrders` (`37`), `seedMaterialOrders` (`40`), and `seedPorterBatches` (`7`) whenever `system/freshStart === true` OR `count('catalog') > 0`.
- **Backup & Rollback:** Mandatory pre-cleanup Firebase Console JSON Export + in-app Admin 11-store backup documented before deleting ONLY explicitly listed transactional collections (`projectOrders`, `materialOrders`, `porterBatches`, `assignmentOrders`, `workTasks`, `staffExpenses`, `customers`, `invoices`, `orderIndex`) and legacy PIN profiles. Zero deletion has been executed.

---

## 10. Final Verification Summary & Recommendation

**Post-Fix Verification Scope (Observed on Latest Files):**
- `npm run lint`: **PASS** (`0` errors, `0` warnings)
- `npm run typecheck`: **PASS** (`0` errors across `tsconfig.json` & `tsconfig.core.json`)
- `npm test`: **PASS** (`13/13` files, **`72/72`** tests)
- `npm run build`: **PASS** (`44` modules in `344 ms`, entry `110.25 kB` / `29.83 kB` gzip)
- `npm run verify:build`: **PASS** (`20` precached SW assets, entry `107.67 kB`)
- `npm run audit:ci`: **PASS** (`0` critical, `0` unallowlisted high runtime vulnerabilities)
- Firebase RTDB Emulator (`rtdb-rules-test.mjs` on OpenJDK 21): **PASS** (**`79/79`** rules checks)
- Real Chrome E2E (`phase6-chrome-audit.mjs` on `dist/`): **PASS** (**`14/14`** checks, `0` console/CSP/page errors)

**Recommendation:**
- **Local Git Commit (`remediation/audit-fixes`):** **GO** (all Phase 5, Phase 6, and Phase 6.1 code/rules/tests are clean, non-destructive, and verified locally).
- **Merge to `main` / Production Deploy / Live Firebase Cutover / Fresh-Start Data Wipe:** **HOLD** until you review this report, execute the isolated Staging verification plan in Section 8, and give explicit approval.
