# Project Mafia — Production Release & Rollback Checklist

**Current Release Decision:** **PHASE 6 CODE & EMULATOR/CHROME VERIFIED — HOLD COMMIT, MERGE, DEPLOY & PRODUCTION FIREBASE CUTOVER PENDING USER APPROVAL**  
**Current Active Branch:** `remediation/audit-fixes` (with Phases 1–6 verified locally; Git history preserved untouched)  
**Pre-Audit Checkpoint / Rollback Target:** `backup/pre-audit-fd52397` & `main` (`fd52397`)

---

## 1. Phase 6 Auth, Approval & Role Security Gates

- [x] **Legacy Profile Selection & Default PIN Removal:**
  - Removed staff profile cards, PIN pad, `'1234'` bootstrap fallback, `checkAndSeedTeam()`, `pinHash`, and `localStorage.pm_auth_user` trust (`src/auth.js`, `src/pages/login.js`, `src/pages/team.js`).
- [x] **Firebase Auth Email/Username Entry Portal (`src/pages/login.js`, `src/auth.js`):**
  - Sign In supports email OR normalized username + password (`signInWithIdentifier`) + Show/Hide eye toggles + lockout throttling.
  - Create Account (`registerAccount`) enforces username regex (`/^[a-z0-9][a-z0-9_-]{2,29}$/`), password strength checks + confirmation, atomic multi-path write (`/users/{uid}`, `/usernames/{normalized}`, `/registrationRequests/{uid}`) with `deleteUser` rollback on conflict.
  - Forgot Password (`requestPasswordReset`) calls `sendPasswordResetEmail` safely without account enumeration.
  - Account Status portal handles `pending`, `rejected` (internal admin notes strictly hidden), and `disabled` cleanly with **Refresh Status** & **Sign Out**.
- [x] **Persistence, Authoritative Recheck & Live Revocation (`src/firebase.js`, `src/sessionStore.js`, `src/main.js`):**
  - Enabled `browserLocalPersistence` via `ensureAuthPersistence()`, surviving page reload and full Chrome close/reopen.
  - Live `subscribeToPath` on `/users/{uid}` and `'online'` reconnect check (`recheckCurrentAccountStatus`) immediately revoke disabled accounts and update role state cleanly.
- [x] **Admin Approval Workflow & Immutable Audit Log (`src/pages/team.js`, `src/auth.js`):**
  - Admin filters Pending / Approved / Rejected / Disabled requests, approves + explicitly assigns `worker` or `admin` role (+ optional legacy roster link), rejects, disables (with self-disable guard), reactivates, changes roles (with self-demotion guard), and logs tamper-evident entries to `/auditLogs`.
- [x] **Cross-User IndexedDB Isolation & Worker Scoping (`src/db.js`, `src/pages/workPortal.js`):**
  - Signing out / switching users wipes all `ALL_SYNC_STORES`, `_trash`, `_authMeta`, and caches; `_syncQueue` items are strictly scoped to `ownerUid`.
  - Worker reads use query-scoped `orderByChild('assignedAuthUid')` / `orderByChild('authUid')`, sanitized `/teamProfiles`, and PII-free `/orderIndex` (`catalog` `518` wholesale catalog stays Admin-only).
- [x] **Fresh-Start Dry-Run Cleanup Plan ([`FRESH_START_DATA_CLEANUP_PLAN.md`](./FRESH_START_DATA_CLEANUP_PLAN.md)):**
  - Documented exact RTDB & IDB cleanup inventory preserving `518` catalog items & `18` project recipes + guarded `checkAndSeedDatabase()` via `system/freshStart` / existing catalog check. Zero production records deleted.
- [ ] **Manual Cutover Gate (Pending Explicit User Approval):**
  - Enable Email/Password Auth in Firebase Console, export full RTDB JSON backup, create/bootstrap first Owner Admin in `/users/{uid}`, deploy [`database.rules.json`](./database.rules.json), optionally execute [`FRESH_START_DATA_CLEANUP_PLAN.md`](./FRESH_START_DATA_CLEANUP_PLAN.md), commit/merge `remediation/audit-fixes` -> `main`, and deploy.

---

## 2. Automated & Real-Chrome Verification Matrix

| Check | Command / Harness | Latest Verified Result | Status |
| :--- | :--- | :--- | :---: |
| Lint | `npm run lint` | Verified `0` errors, `0` warnings (`eslint .`) | **GREEN** |
| Typecheck | `npm run typecheck` | Verified `0` errors (`tsconfig.json` & `tsconfig.core.json`) | **GREEN** |
| Dependency Audit | `npm run audit:ci` | Verified `0` critical, `0` unallowlisted high (`4` allowlisted unused Firestore/gRPC advisories) | **GREEN** |
| Production Build | `npm run build` | Verified `44` modules in `344 ms`; entry `index-J0NL0v4m.js = 110.25 kB` (`29.83 kB` gzip) | **GREEN** |
| Build & SW Manifest | `npm run verify:build` | Verified `20` assets precached in `dist/sw.js`; entry `107.67 kB` | **GREEN** |
| Unit / Integration Tests | `npm test` (`vitest run`) | Verified `13/13` test files, **`72 / 72`** tests passed | **GREEN** |
| RTDB Security Emulator | `rtdb-rules-test.mjs` (OpenJDK `21.0.13.1`) | Verified **`79 / 79`** live Firebase RTDB Emulator rule checks | **GREEN** |
| Real Chrome Phase 6 E2E | `phase6-chrome-audit.mjs` against `dist/` | Verified **`14 / 14`** end-to-end checks (`0` console/page/CSP errors, persistence across reopen, live disable, IDB cache clear, `0` unauth username probes) | **GREEN** |

---

## 3. Release & Rollback Sequence (Only After Approval)

1. Review `git status -s` & `git diff`, remove any temporary local emulator debug log (`database-debug.log` if untracked), and commit Phase 5 + Phase 6 cleanly on `remediation/audit-fixes`.
2. Export full production RTDB JSON backup prior to any auth/rules/cleanup actions.
3. Follow [`FIREBASE_MIGRATION_GUIDE.md`](./FIREBASE_MIGRATION_GUIDE.md) and (if requested) [`FRESH_START_DATA_CLEANUP_PLAN.md`](./FRESH_START_DATA_CLEANUP_PLAN.md).
4. Merge `remediation/audit-fixes` -> `main` (retaining `backup/pre-audit-fd52397` and `backup/pre-phase5`), configure `VITE_FIREBASE_*` GitHub Secrets, and deploy.
5. **Rollback:** Restore Firebase Console JSON backup / RTDB Rules Version History, and revert `main` via `git revert` cleanly (never force-push `backup/*` branches).
