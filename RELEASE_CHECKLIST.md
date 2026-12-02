# Project Mafia — Production Release & Rollback Checklist

**Current Release Decision:** **PHASE 7A / 7B / 7D / 7F SECURITY HARDENING COMPLETE — PHASE 7G GO FOR LOCAL COMMIT; HOLD PUSH, MERGE, PAGES DEPLOY, FIREBASE CONSOLE MUTATIONS & CLEANUP PENDING EXPLICIT APPROVAL**  
**Current Active Branch:** `remediation/audit-fixes` (base commit `2ec7a02` + Phase 7A, 7B, 7D & 7F remediation)  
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
- [x] **Cross-User IndexedDB Isolation, Poison-Pill Quarantine & Worker Scoping (`src/db.js`, `src/pages/workPortal.js`):**
  - Signing out / switching users wipes all `ALL_SYNC_STORES`, `_trash`, `_authMeta`, and caches; `_syncQueue` items require valid `ownerUid` matching `activeUid`, and legacy unowned or permanently rejected (`PERMISSION_DENIED`) entries are moved cleanly to `_syncQueueQuarantine` (`DB_VERSION = 5`) without blocking subsequent queued writes. Offline access policy (`AUD-7C-LOW-05`) is documented in [`AUTHENTICATION_SYSTEM.md`](./AUTHENTICATION_SYSTEM.md).
  - Worker reads use query-scoped `orderByChild('assignedAuthUid')` / `orderByChild('authUid')`, sanitized `/teamProfiles`, and PII-free `/orderIndex` (`catalog` `518` wholesale catalog stays Admin-only).
- [x] **Fresh-Start Dry-Run Cleanup Plan ([`FRESH_START_DATA_CLEANUP_PLAN.md`](./FRESH_START_DATA_CLEANUP_PLAN.md)):**
  - Verified live RTDB JSON backup (`525,229` bytes) preserves `518` catalog items (`0` diffs vs `catalog.json`) & `23` templates (`18` core recipes + `5` custom templates), while staging operational counts (`82` projects, `104` materials, `8` porter batches, `55` customers, `51` invoices, `3` legacy PIN `teamMembers`) for preview. Zero production records deleted.
- [x] **Phase 7A / 7B / 7D / 7F Spark-Plan, Google Sign-In & Audit Hardening (`PHASE_7_SPARK_DEPLOYMENT_GUIDE.md`, `FIREBASE_APP_CHECK_SETUP.md`, `FIRST_ADMIN_BOOTSTRAP.md`):**
  - Disabled unconfigured username sign-in cleanly with clear email-login message (`"Username login is temporarily unavailable. Please sign in using your email address."`), added Google Sign-In (popup/redirect fallback + lost-redirect notice + onboarding DOM preservation) alongside Email/Password verification (`sendEmailVerification`, resend button, verified-email identity checks requiring `emailVerified === true` in Team & Access), constrained `authProvider` in `database.rules.json` against `auth.token.firebase.sign_in_provider`, added token refresh (`getIdToken(true)`), preserved auth metadata and cleaned up legacy credential fields, guarded `FIREBASE_ADMIN_DIR` outside the repo in [`scripts/bootstrap-first-admin.mjs`](./scripts/bootstrap-first-admin.mjs), prepared non-breaking reCAPTCHA v3 App Check integration (`VITE_RECAPTCHA_SITE_KEY`) & CSP, and added GitHub Pages SPA `public/404.html`.
- [ ] **Manual Cutover Gate (Pending Explicit User Approval):**
  - Confirm Email/Password + Google Auth & `jagjeetjani.github.io` in Firebase Console -> execute [`FIRST_ADMIN_BOOTSTRAP.md`](./FIRST_ADMIN_BOOTSTRAP.md) -> deploy [`database.rules.json`](./database.rules.json) -> optionally register reCAPTCHA v3 App Check -> merge `remediation/audit-fixes` -> `main`, deploy GitHub Pages, and verify live website end-to-end.

---

## 2. Automated & Real-Chrome Verification Matrix

| Check | Command / Harness | Latest Verified Result | Status |
| :--- | :--- | :--- | :---: |
| Lint | `npm run lint` | Verified `0` errors, `0` warnings (`eslint .`) | **GREEN** |
| Typecheck | `npm run typecheck` | Verified `0` errors (`tsconfig.json` & `tsconfig.core.json`) | **GREEN** |
| Dependency Audit | `npm run audit:ci` | Verified `0` critical, `0` unallowlisted high (`4` allowlisted unused Firestore/gRPC advisories) | **GREEN** |
| Production Build | `npm run build` | Verified `46` modules cleanly bundled (`verify:build` passes `< 250 kB` entry budget) | **GREEN** |
| Build & SW Manifest | `npm run verify:build` | Verified `20` assets precached in `dist/sw.js` | **GREEN** |
| Unit / Integration Tests | `npm test` (`vitest run`) | Verified `14/14` test files, **`81 / 81`** tests passed | **GREEN** |
| RTDB Security Emulator | `rtdb-rules-test.mjs` (OpenJDK `21.0.13.1`) | Verified **`85 / 85`** live Firebase RTDB Emulator rule checks | **GREEN** |
| Real Chrome Local E2E (Pre-7A `dist/`) | `phase6-chrome-audit.mjs` against Phase 6.1 `dist/` | Verified **`14 / 14`** Playwright-mocked E2E checks (live Firebase & Google OAuth remain untested until live cutover) | **GREEN (Mocked)** |

---

## 3. Release & Rollback Sequence (Only After Approval)

1. Review `git status -s` & `git diff`, remove any temporary local emulator debug log (`database-debug.log` if untracked), and commit Phase 5 + Phase 6 cleanly on `remediation/audit-fixes`.
2. Export full production RTDB JSON backup prior to any auth/rules/cleanup actions.
3. Follow [`FIREBASE_MIGRATION_GUIDE.md`](./FIREBASE_MIGRATION_GUIDE.md) and (if requested) [`FRESH_START_DATA_CLEANUP_PLAN.md`](./FRESH_START_DATA_CLEANUP_PLAN.md).
4. Merge `remediation/audit-fixes` -> `main` (retaining `backup/pre-audit-fd52397` and `backup/pre-phase5`), configure `VITE_FIREBASE_*` GitHub Secrets, and deploy.
5. **Rollback:** Restore Firebase Console JSON backup / RTDB Rules Version History, and revert `main` via `git revert` cleanly (never force-push `backup/*` branches).
