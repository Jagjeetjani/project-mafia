# Project Mafia — Phase 7 Spark-Plan Deployment Preparation Guide

**Target Firebase Project:** `project-mafia-d940c` (Spark **FREE** Plan)  
**Target GitHub Pages URL:** `https://jagjeetjani.github.io/project-mafia/`  
**Target Owner Admin Email:** `jagjeetsinghjani3@gmail.com`  
**Local Preparation Baseline:** Branch `remediation/audit-fixes` after commit `2ec7a025e26fd1c2cbb300c3d85b80299ea2d71e` (Phase 7A, 7B, and 7D local changes uncommitted pending explicit deploy approval)

> **CRITICAL STOP GATE:** Per Phase 7A authorization rules, **no changes have been pushed to GitHub, merged to `main`, deployed to GitHub Pages, written to production Firebase Auth/RTDB/App Check, or deleted from `project-mafia-d940c`.**

---

## 1. Architecture Matrix: Spark (FREE) vs Blaze / Backend Requirements

| Capability / Control | Spark (FREE) Status | Notes & Security Behavior |
| :--- | :---: | :--- |
| **Email + Password Registration (`Create Account`)** | **Supported** | Collects Full Name, normalized unique `@username`, Email, Password, Confirm Password. Writes pending `/users/{uid}`, `/usernames/{username}`, and `/registrationRequests/{uid}` atomically, dispatches Firebase `sendEmailVerification()`, and rolls back Firebase Auth user on duplicate username/error. |
| **Google Sign-In (`Continue with Google`)** | **Supported** | Uses `GoogleAuthProvider` (popup with automatic redirect fallback + startup `getRedirectResult()` consumption + lost-redirect notice). Routes new Google users through `#auth-google-onboarding` to claim a unique `@username` into `pending` state (never auto-approved). Preserves existing accounts via `auth/account-exists-with-different-credential`. |
| **Email + Password Sign-In & Persistent Session** | **Supported** | Uses native Firebase Auth `signInWithEmailAndPassword` with `browserLocalPersistence` across page reloads and browser restarts. |
| **Unique Username Registration & Lock** | **Supported** | Enforced server-side inside [`database.rules.json`](./database.rules.json) (`/usernames/$username` atomic 1-to-1 self-claim lock under `.read: false` root, requiring non-null `auth.token.email` and `.toLowerCase()` match). |
| **Username-Based Sign-In & Username Reset Lookup** | **Disabled Safely** | Requires deploying the trusted Gen-2 `resolveUsernameForAuth` Cloud Function (**Blaze plan + App Check + rate limit**). While `VITE_USERNAME_LOOKUP_URL` is absent, [`src/auth.js`](./src/auth.js) and [`src/pages/login.js`](./src/pages/login.js) do zero unauthenticated `/usernames/*` RTDB lookups and display: *"Username login is temporarily unavailable. Please sign in using your email address."* |
| **Pending / Rejected / Disabled Status Gate** | **Supported** | Server-side RTDB rules and client session resolution block operational access until `/users/{uid}/status === 'approved'`. Displays Email Verification status (`Google Verified` / `Verified` / `Unverified`) + **Resend Verification Email**, and syncs `emailVerified: true` strictly when `auth.token.email_verified === true`. Live `/users/{uid}` listener triggers immediate revocation when disabled by Admin. |
| **Admin Approval, Role Assignment & Immutable Audit Logs** | **Supported** | Approved Admins review requests in **Team & Access** (`#team`) with email verification badges (`Google Verified`, `Email Verified`, `Unverified Email`) and mandatory confirmation for unverified emails, assign `worker` or `admin`, optionally link legacy `teamMembers` (scrubbing `pin`/`pinHash`/`pinSalt`/`password`/`passwordHash`), and write immutable append-only entries to `/auditLogs`. |
| **Forgot Password Reset Emails** | **Supported** | Dispatches Firebase Auth `sendPasswordResetEmail` natively using the user's registered email address without enumerating nonexistent accounts. |
| **Firebase App Check (`ReCaptchaV3Provider`)** | **Client-Ready** | [`src/firebase.js`](./src/firebase.js) activates `initializeAppCheck` ONLY when a genuine public `VITE_RECAPTCHA_SITE_KEY` is provided and never fails locally when absent. See [`FIREBASE_APP_CHECK_SETUP.md`](./FIREBASE_APP_CHECK_SETUP.md). |
| **First Owner Admin Bootstrap (`jagjeetsinghjani3@gmail.com`)** | **Prepared Only** | Trusted CLI [`scripts/bootstrap-first-admin.mjs`](./scripts/bootstrap-first-admin.mjs) + Console procedure in [`FIRST_ADMIN_BOOTSTRAP.md`](./FIRST_ADMIN_BOOTSTRAP.md). Zero default passwords, zero auto-first-admin public endpoints. |
| **GitHub Pages Static PWA Hosting** | **Ready** | Relative Vite `base: './'`, build-stamped service worker [`public/sw.js`](./public/sw.js), [`public/manifest.json`](./public/manifest.json), and [`public/404.html`](./public/404.html) SPA subpath fallback. |

---

## 2. Firebase Email/Password Authentication Readiness (Manual Console Steps When Approved)

`firebase auth:export` previously confirmed `CONFIGURATION_NOT_FOUND` (Authentication is not yet initialized on `project-mafia-d940c`). When approved to migrate live Firebase:

1. **Initialize Authentication Provider:**
   - Open **Firebase Console -> `project-mafia-d940c` -> Build -> Authentication -> Get started**.
   - Under **Sign-in method**, click **Email/Password -> Enable -> Save** (leave Email link / passwordless disabled unless separately requested).
2. **Configure Authorized Domains:**
   - Open **Authentication -> Settings -> Authorized domains**.
   - Ensure **`jagjeetjani.github.io`** is added alongside default domains (`project-mafia-d940c.firebaseapp.com`, `localhost`).
3. **Password Reset Email & Templates Verification:**
   - Open **Authentication -> Templates -> Password reset**.
   - Verify Sender Name (`Project Mafia`), Subject (`Reset your password for Project Mafia`), and Action URL (`https://project-mafia-d940c.firebaseapp.com/__/auth/action` or authorized custom domain).
   - Ensure the account's registered email works reliably in spam/inbox tests (real SMTP delivery is **untested locally** until live Firebase Auth is enabled).
4. **Account Status Verification & Persistence Model:**
   - Firebase Auth validates passwords on Google's servers (`browserLocalPersistence` survives full Chrome restart).
   - Every sign-in and boot calls `resolveAuthoritativeProfile()` against RTDB `/users/{uid}` and subscribes cleanly via `subscribeToPath('auth_user_' + uid, 'users/' + uid)` so disabled/rejected users lose access immediately.

---

## 3. RTDB Security Rules Verification (`database.rules.json`)

Reviewed [`database.rules.json`](./database.rules.json) against all Spark security requirements (verified against `82 / 82` live Firebase RTDB Emulator checks):
- **Pending-only self-registration & verified identity:** `/users/$uid` and `/registrationRequests/$uid` allow `!data.exists()` self-writes strictly when `status === 'pending'`, `auth.token.email != null` (case-insensitive `.toLowerCase()` match), blocking client-forged `emailVerified: true` unless `auth.token.email_verified === true`, and blocking `role`, `approvedBy`, `approvedAt`, `rejectionNote`, `pin`, `pinHash`, `pinSalt`, `password`, and `passwordHash`. Dedicated `/users/$uid/emailVerified` and `/registrationRequests/$uid/emailVerified` child rules permit syncing `true` only when `auth.token.email_verified === true`.
- **Admin-only approval & role assignment:** Writes to existing `/users/$uid`, `/registrationRequests/$uid`, `/teamProfiles`, and `/teamMembers` require `status === 'approved' && role === 'admin'`.
- **Approved-user operational isolation:** Pending, rejected, disabled, and unauthenticated users receive `Permission denied` on all operational stores, `/teamProfiles`, `/orderIndex`, `/workTasks`, and `/staffExpenses`.
- **Worker query-scoped access:** `/workTasks` (`orderByChild === 'assignedAuthUid'`) and `/staffExpenses` (`orderByChild === 'authUid'`) restrict workers strictly to their own UID, forbidding worker completion (`'completed'`) or expense self-reimbursement.
- **Protected `/usernames`:** Root `/usernames` `.read: false`; child `/usernames/$username` readable ONLY by self (`uid === auth.uid`) or Approved Admin; atomic 1-to-1 self-claim prevents username squatting.
- **Append-only `/auditLogs`:** Admin read-only; `!data.exists() && newData.exists()` write rule prevents edits or deletes even by admins.
- **Disabled-account revocation:** Every rule explicitly verifies `/users/{uid}/status === 'approved'`; `auth.token.role` override was removed so disabled claims cannot bypass revocation.

---

## 4. GitHub Pages Readiness Verification (`https://jagjeetjani.github.io/project-mafia/`)

- **Vite Base Path ([`vite.config.js`](./vite.config.js)):** `base: './'` generates portable relative URLs (`./assets/index-*.js`, `./manifest.json`, `./sw.js`), functioning identically under `https://jagjeetjani.github.io/project-mafia/` and local preview servers.
- **SPA Navigation & Direct Refresh:** Primary navigation uses client-side hash routes (`#dashboard`, `#projects`, `#team`, `#tasks`), refreshing cleanly at `/project-mafia/#...`; [`public/404.html`](./public/404.html) provides a zero-inline-script CSP-safe redirect back to `/project-mafia/` if an unexpected path under `/project-mafia/` is refreshed.
- **PWA Manifest ([`public/manifest.json`](./public/manifest.json)) & Service Worker ([`public/sw.js`](./public/sw.js)):** `"start_url": "./"` keeps PWA launch scoped to `/project-mafia/`; icons (`./favicon.png` `192x192`, `./logo.png` `512x512`) resolve inside `/project-mafia/`; `./sw.js` registers at `/project-mafia/` scope, precaches all hashed Vite bundles, and bypasses Firebase/App Check network endpoints.
- **Zero Bundled Secrets:** `dist/assets/*` contains only public `firebaseConfig` client identifiers (`apiKey` is public Firebase Web SDK identifier; optional `VITE_RECAPTCHA_SITE_KEY` is a public reCAPTCHA site key). Service-account JSON patterns and `.env*` files are excluded by [`.gitignore`](./.gitignore).

---

## 5. Pre-Live Summary: Untested Against Live Cloud Services

Until live Firebase setup and Pages deployment are approved and executed, the following remain **unverified against Google / GitHub live servers**:
1. Live Firebase Auth sign-up, login, and password-reset email delivery via `identitytoolkit.googleapis.com` (`project-mafia-d940c`).
2. Live production RTDB rules deployment + live verification of `project-mafia-d940c` pre-existing rules before replacement (Firebase Console access required).
3. Live reCAPTCHA v3 token issuance & Firebase App Check metrics collection when `VITE_RECAPTCHA_SITE_KEY` is supplied.
4. Live end-to-end verification on `https://jagjeetjani.github.io/project-mafia/` across desktop & mobile browsers.
5. Future `resolveUsernameForAuth` Gen-2 Cloud Function (deferred until Blaze upgrade decision).
