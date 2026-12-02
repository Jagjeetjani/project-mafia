# Project Mafia — Production Release & Rollback Checklist

**Current Release Decision:** **PHASE 7A–7F COMPLETE (`c7b413e`); PHASE 8C DOCS UPDATED — HOLD PUSH, MERGE, PAGES DEPLOY, RTDB RULES DEPLOY, BOOTSTRAP & CLEANUP PENDING EXPLICIT APPROVAL**  
**Current Active Branch:** `remediation/audit-fixes` (commit `c7b413e0ca07476e1543c3839c8ab7421b828cd8` on parent `2ec7a02`, plus local Phase 8C documentation updates)  
**Pre-Audit Checkpoint / Rollback Target:** `backup/pre-audit-fd52397` & `main` / `origin/main` (`fd52397`)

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
  - Disabled unconfigured username sign-in cleanly with clear email-login message (`"Username login is temporarily unavailable. Please sign in using your email address."`), added Google Sign-In (popup/redirect fallback + lost-redirect notice + onboarding DOM preservation) alongside Email/Password verification (`sendEmailVerification`, resend button, verified-email identity checks requiring `emailVerified === true` in Team & Access), constrained `authProvider` in `database.rules.json` against `auth.token.firebase.sign_in_provider` (`google.com` requiring `auth.token.email_verified === true`), added token refresh (`getIdToken(true)`), preserved auth metadata and cleaned up 5 legacy credential fields, guarded `FIREBASE_ADMIN_DIR` outside the repo in [`scripts/bootstrap-first-admin.mjs`](./scripts/bootstrap-first-admin.mjs), prepared optional unenforced reCAPTCHA v3 App Check (`VITE_RECAPTCHA_SITE_KEY`) & CSP, and added GitHub Pages SPA `public/404.html`.
- [ ] **Manual Cutover Gate (Pending Explicit User Approval):**
  - Fresh external RTDB (+ optional Auth) backup -> verify Firebase Console & GCP OAuth Consent Screen -> create & bootstrap first Owner Admin via [`FIRST_ADMIN_BOOTSTRAP.md`](./FIRST_ADMIN_BOOTSTRAP.md) & verify result -> deploy [`database.rules.json`](./database.rules.json) via Firebase Console Rules -> after separate explicit approval, merge `remediation/audit-fixes` -> `main` & deploy GitHub Pages -> run live smoke tests.

---

## 2. Local Verification Matrix vs. Live Cloud Verification

> **Verification Boundary:** Everything marked **GREEN** below ran **locally** (Vitest jsdom mocks, local Java RTDB Emulator, or pre-7A local Playwright harness). **Live Firebase Cloud & GitHub Pages checks** (`identitytoolkit.googleapis.com`, SMTP email verification/reset delivery, live Google OAuth popup/redirect + Consent Screen, live `project-mafia-d940c` RTDB rules, live `jagjeetjani.github.io/project-mafia/` SW & deep links) remain **UNTESTED until approved cutover**.

| Check | Scope | Command / Harness | Latest Verified Result | Status |
| :--- | :---: | :--- | :--- | :---: |
| Lint | Local | `npm run lint` | Verified `0` errors, `0` warnings (`eslint .`) | **GREEN (Local)** |
| Typecheck | Local | `npm run typecheck` | Verified `0` errors (`tsconfig.json` & `tsconfig.core.json`) | **GREEN (Local)** |
| Dependency Audit | Local | `npm run audit:ci` | Verified `0` critical, `0` unallowlisted high (`4` allowlisted unused Firestore/gRPC advisories) | **GREEN (Local)** |
| Production Build | Local | `npm run build` | Verified `46` modules cleanly bundled (`verify:build` passes `< 250 kB` entry budget) | **GREEN (Local)** |
| Build & SW Manifest | Local | `npm run verify:build` | Verified `20` assets precached in `dist/sw.js` | **GREEN (Local)** |
| Unit / Integration Tests | Local Mocked | `npm test` (`vitest run`) | Verified `14/14` test files, **`81 / 81`** tests passed | **GREEN (Local)** |
| RTDB Security Emulator | Local Emulator | `rtdb-rules-test.mjs` | Verified **`85 / 85`** Firebase RTDB Emulator rule assertions | **GREEN (Emulator)** |
| Real Chrome E2E (Pre-7A `dist/`) | Local Mocked | `phase6-chrome-audit.mjs` | Verified **`14 / 14`** Playwright-mocked checks against Phase 6.1 `dist/` | **GREEN (Mocked)** |
| Live Firebase + Pages Smoke Suite | Live Cloud | [`FIREBASE_MIGRATION_GUIDE.md`](./FIREBASE_MIGRATION_GUIDE.md) | Email/Pwd, Google OAuth, approval/revocation, offline sync, PWA refresh on live servers | **PENDING CUTOVER** |

---

## 3. Release & Rollback Sequence (Only After Explicit Approval)

1. **Fresh External Backups (Mandatory First Step):** Export full production RTDB JSON **and** (if Auth users exist) external Firebase Auth export (`firebase auth:export`) **outside** the Git repo; verify non-zero size, valid JSON, key/catalog counts (`518`), timestamp, project/database identity, and SHA-256 checksum (never print PII/secrets), and snapshot the prior live RTDB rules in Version History.
2. **Verify Firebase & GCP Console Settings:** Confirm **Spark** plan, **Email/Password** + **Google** providers enabled, **One account per email address** user linking policy, authorized domain `jagjeetjani.github.io`, email templates, and GCP OAuth Consent Screen (`In production`).
3. **Create & Bootstrap First Owner Admin:** Add `jagjeetsinghjani3@gmail.com` in Firebase Auth Console, run [`scripts/bootstrap-first-admin.mjs`](./scripts/bootstrap-first-admin.mjs) (`--link-legacy-team-id=1`) with temporary external credentials, verify `"status": "bootstrapped"`, then immediately delete the local key file and revoke the temporary GCP service-account key.
4. **Deploy RTDB Rules via Firebase Console:** Because this repository currently has **no `firebase.json` or `.firebaserc`**, deploy [`database.rules.json`](./database.rules.json) via **Firebase Console -> Realtime Database (`project-mafia-d940c-default-rtdb`) -> Rules -> Publish** and verify unauthenticated `GET /.json?shallow=true` returns HTTP `401 Permission denied`.
5. **Merge & Deploy GitHub Pages (Requires Separate Explicit Approval):** Commit approved documentation updates locally on `remediation/audit-fixes` -> retain `backup/pre-audit-fd52397` & `backup/pre-phase5` -> merge `remediation/audit-fixes` -> `main` and push. Note that [`.github/workflows/deploy.yml`](./.github/workflows/deploy.yml) currently builds cleanly using safe public `project-mafia-d940c` fallbacks without an `env:` block; wire `vars.VITE_RECAPTCHA_SITE_KEY` (and optional public `VITE_*` overrides) only if enabling App Check (which must stay **optional and unenforced** until Console metrics verify real traffic).
6. **Execute Live Smoke Tests & Optional Cleanup:** Run post-cutover live smoke checks across auth, verification, roles, revocation, offline sync, and PWA routes; follow [`FRESH_START_DATA_CLEANUP_PLAN.md`](./FRESH_START_DATA_CLEANUP_PLAN.md) later only if separately approved.
7. **Rollback:** Restore prior RTDB rules via **Rules -> Version History**. If data recovery is required, prefer **targeted subtree restoration** for only affected paths (`/users`, `/teamMembers`, `/catalog`, etc.) because a full RTDB JSON Import overwrites any writes committed after the backup. Revert `main` via `git revert` or re-run the prior passing GitHub Actions deploy for `fd52397` (never force-push `backup/*` branches).
