# Project Mafia — Phase 7 Spark-Plan Deployment Preparation Guide

**Target Firebase Project:** `project-mafia-d940c` (Spark **FREE** Plan)  
**Target RTDB Instance:** `https://project-mafia-d940c-default-rtdb.asia-southeast1.firebasedatabase.app`  
**Target GitHub Pages URL:** `https://jagjeetjani.github.io/project-mafia/`  
**Target Owner Admin Email:** `jagjeetsinghjani3@gmail.com`  
**Committed Baseline:** Branch `remediation/audit-fixes` at commit `c7b413e0ca07476e1543c3839c8ab7421b828cd8` (parent `2ec7a025e26fd1c2cbb300c3d85b80299ea2d71e`; `main` and `origin/main` preserved untouched at `fd52397`)

> **CRITICAL STOP GATE:** Local security remediation, Google Sign-In, Phase 7F hardening, and automated regression tests are committed locally on `remediation/audit-fixes` (`c7b413e`) plus local Phase 8C documentation updates. **No commits or tags have been pushed to GitHub, merged to `main`, deployed to GitHub Pages, written/deployed to production Firebase Auth/RTDB/App Check, or deleted from `project-mafia-d940c`.**

---

## 1. Architecture Matrix: Spark (FREE) vs Blaze / Backend Requirements

| Capability / Control | Spark (FREE) Status | Notes & Security Behavior |
| :--- | :---: | :--- |
| **Email + Password Registration (`Create Account`)** | **Supported** | Collects Full Name, normalized unique `@username`, Email, Password, Confirm Password. Writes pending `/users/{uid}`, `/usernames/{username}`, and `/registrationRequests/{uid}` atomically (`authProvider: 'password'`), dispatches Firebase `sendEmailVerification()`, and rolls back Firebase Auth user on duplicate username/error. |
| **Google Sign-In (`Continue with Google`)** | **Supported** | Uses `GoogleAuthProvider` (popup with automatic redirect fallback + startup `getRedirectResult()` consumption + lost-redirect notice). Requires verified Google email, routes new Google users through `#auth-google-onboarding` to claim a unique `@username` into `pending` state (never auto-approved), and preserves existing accounts via `auth/account-exists-with-different-credential`. |
| **Email + Password Sign-In & Persistent Session** | **Supported** | Uses native Firebase Auth `signInWithEmailAndPassword` with `browserLocalPersistence` across page reloads and browser restarts. |
| **Unique Username Registration & Lock** | **Supported** | Enforced server-side inside [`database.rules.json`](./database.rules.json) (`/usernames/$username` atomic 1-to-1 self-claim lock under `.read: false` root, requiring non-null `auth.token.email` and `.toLowerCase()` match). |
| **Username-Based Sign-In & Username Reset Lookup** | **Disabled Safely** | Requires deploying the trusted Gen-2 `resolveUsernameForAuth` Cloud Function (**Blaze plan + App Check + rate limit**). While `VITE_USERNAME_LOOKUP_URL` is absent, [`src/auth.js`](./src/auth.js) and [`src/pages/login.js`](./src/pages/login.js) do zero unauthenticated `/usernames/*` RTDB lookups and display: *"Username login is temporarily unavailable. Please sign in using your email address."* |
| **Phase 7F Identity, Provider Binding & Token Refresh** | **Supported** | `database.rules.json` binds self-registration `authProvider` strictly to `auth.token.firebase.sign_in_provider` (`'password'` or `'google.com'`), requires `auth.token.email_verified === true` for `'google.com'`, and permits `emailVerified: true` strictly when `auth.token.email_verified === true`. [`src/auth.js`](./src/auth.js) runs `fbUser.reload()` + `getIdToken(true)` on verification transition, `resolvePreservedAuthMeta()` across admin actions, and `src/pages/team.js` requires authoritative `emailVerified === true` for verified badges and unverified-email identity confirmation. |
| **Pending / Rejected / Disabled Status Gate** | **Supported** | Server-side RTDB rules and client session resolution block operational access until `/users/{uid}/status === 'approved'`. Displays verification status (`Google Verified` / `Verified` / `Unverified (Check Inbox)` / `Verified Locally (Server Sync Needed)`) + **Resend Verification Email** + **Refresh Status**. Live `/users/{uid}` watcher immediately revokes disabled sessions and wipes sensitive IDB caches. |
| **Admin Approval, Role Assignment & Immutable Audit Logs** | **Supported** | Approved Admins review requests in **Team & Access** (`#team`), assign `worker` or `admin`, optionally link legacy `teamMembers` (scrubbing `pin`, `pinHash`, `pinSalt`, `password`, and `passwordHash`), and write immutable append-only entries to `/auditLogs`. |
| **Forgot Password Reset Emails** | **Supported** | Dispatches Firebase Auth `sendPasswordResetEmail` natively using the user's registered email address without enumerating nonexistent accounts. |
| **Firebase App Check (`ReCaptchaV3Provider`)** | **Optional / Off by Default** | [`src/firebase.js`](./src/firebase.js) initializes App Check **only** when a genuine public `VITE_RECAPTCHA_SITE_KEY` is provided and stays safely skipped when absent. Must remain **optional and unenforced** until configured, wired into CI, and verified in Console metrics. See [`FIREBASE_APP_CHECK_SETUP.md`](./FIREBASE_APP_CHECK_SETUP.md). |
| **First Owner Admin Bootstrap (`jagjeetsinghjani3@gmail.com`)** | **Prepared Only** | Trusted CLI [`scripts/bootstrap-first-admin.mjs`](./scripts/bootstrap-first-admin.mjs) + Console fallback procedure in [`FIRST_ADMIN_BOOTSTRAP.md`](./FIRST_ADMIN_BOOTSTRAP.md). Zero default passwords, zero auto-first-admin public endpoints. |
| **GitHub Pages Static PWA Hosting** | **Ready** | Relative Vite `base: './'`, build-stamped service worker [`public/sw.js`](./public/sw.js), [`public/manifest.json`](./public/manifest.json), and [`public/404.html`](./public/404.html) SPA subpath fallback. |

---

## 2. Firebase & Google Cloud Console Readiness Checklist (Verify Live Before Cutover)

Local pre-Phase-7 checks recorded `CONFIGURATION_NOT_FOUND` on Firebase Auth before Console providers were configured. During Phase 7C, Email/Password, Google, and domain `jagjeetjani.github.io` were reported configured, **but live Console and GCP settings remain unverified from this local repo and must be confirmed directly before deployment:**

1. **Billing Plan Status (`Spark`):**
   - Confirm Firebase Console (`project-mafia-d940c`) remains on the **Spark (FREE)** plan with no Blaze upgrade.
2. **Sign-In Providers (`Authentication -> Sign-in method`):**
   - Confirm **Email/Password** is **Enabled** (leave Email link / passwordless disabled).
   - Confirm **Google** provider is **Enabled**, Web SDK configuration is populated, and Project support email is set (`jagjeetsinghjani3@gmail.com`).
3. **Authorized Domains & Account Linking (`Authentication -> Settings`):**
   - **Authorized domains:** Confirm **`jagjeetjani.github.io`**, `project-mafia-d940c.firebaseapp.com`, and `localhost` (for local testing) are listed.
   - **User account linking:** Confirm **One account per email address** (*Link accounts that use the same email*) is enabled so Google + Email/Password cannot spawn duplicate UID profiles for the same email (`auth/account-exists-with-different-credential` flow).
4. **Email Templates (`Authentication -> Templates`):**
   - Verify **Email address verification** and **Password reset** Sender Name, Subject, and Action URL (`https://project-mafia-d940c.firebaseapp.com/__/auth/action`). Live inbox vs. spam delivery requires live verification during post-cutover smoke tests.
5. **Google OAuth Consent Screen (`Google Cloud Console -> APIs & Services -> OAuth consent screen`):**
   - Confirm App Name (`Project Mafia`), User support email, authorized domains, and **Publishing status = In production** (if left in *Testing*, Google OAuth rejects un-allowlisted staff Google accounts).
6. **Realtime Database Target (`project-mafia-d940c-default-rtdb`):**
   - Confirm RTDB URL matches `https://project-mafia-d940c-default-rtdb.asia-southeast1.firebasedatabase.app`, capture a full external JSON backup before any changes, and retain the prior Rules snapshot in **Rules -> Version History**.

---

## 3. RTDB Security Rules Verification & Deployment Procedure (`database.rules.json`)

Reviewed [`database.rules.json`](./database.rules.json) against all Phase 5–7F requirements (**`85 / 85` live Firebase RTDB Emulator assertions**):
- **Pending-only self-registration, provider binding & verified identity:** Root-only self-writes to `/users/$uid` and `/registrationRequests/$uid` (`!data.exists()`) strictly require `status === 'pending'`, non-null case-insensitive `auth.token.email`, `auth.token.firebase.sign_in_provider` in `['password', 'google.com']` matching `authProvider`, `auth.token.email_verified === true` when signing in via `google.com`, and forbid client-spoofed `emailVerified: true` unless `auth.token.email_verified === true` (while blocking `role`, `approvedBy`, `approvedAt`, `assignedRole`, `reviewedBy`, `rejectionNote`, `internalNote`, `pin`, `pinHash`, `pinSalt`, `password`, `passwordHash`, `resetToken`). Child rules `/users/$uid/emailVerified` and `/registrationRequests/$uid/emailVerified` allow self-syncing `true` strictly when `auth.token.email_verified === true`.
- **Admin-only approval, role assignment & legacy credential hygiene:** Writes to existing `/users/$uid`, `/registrationRequests/$uid`, `/teamProfiles`, and `/teamMembers` require `status === 'approved' && role === 'admin'`. `/teamMembers/$memberId` `.validate` rejects `pin`, `pinHash`, `pinSalt`, `password`, and `passwordHash`.
- **Approved-user isolation & worker scoping:** Unauthenticated, `pending`, `rejected`, and `disabled` users receive `Permission denied` on all operational stores, `/teamProfiles`, `/orderIndex`, `/workTasks`, `/staffExpenses`, `/auditLogs`, and root `/users` / `/usernames` listings. Workers read sanitized `/teamProfiles`, PII-free `/orderIndex`, query-scoped `/workTasks` (`orderByChild === 'assignedAuthUid'`) and `/staffExpenses` (`orderByChild === 'authUid'`).
- **Append-only `/auditLogs`:** Admin read-only; `!data.exists() && newData.exists() && actorUid === auth.uid` blocks edits or deletes even by admins.
- **Deployment Note (`firebase.json` / `.firebaserc` absent):** This repository currently has **no `firebase.json` or `.firebaserc`**, so **Firebase Console -> Realtime Database (`project-mafia-d940c-default-rtdb`) -> Rules -> Publish** is the supported current deployment procedure (see [`FIREBASE_MIGRATION_GUIDE.md`](./FIREBASE_MIGRATION_GUIDE.md) for verification and Version History rollback).

---

## 4. GitHub Pages, PWA & GitHub Actions Environment Variables

- **Vite Base Path ([`vite.config.js`](./vite.config.js)):** `base: './'` generates portable relative links (`./assets/*`, `./manifest.json`, `./sw.js`), verified in `dist/index.html` and `npm run verify:build`.
- **SPA Navigation & 404 Fallback:** App navigation uses client-side hash routes (`#dashboard`..`#import`); [`public/404.html`](./public/404.html) redirects unexpected subpath requests back to `/project-mafia/` with zero inline `<script>` (`CSP`-safe).
- **PWA Manifest & Service Worker:** [`public/manifest.json`](./public/manifest.json) sets `"start_url": "./"` inside `/project-mafia/`; [`public/sw.js`](./public/sw.js) precaches all `20` build assets with a release `BUILD_VERSION` hash and bypasses Firebase/Google Auth/App Check network endpoints.
- **Public Client Config vs. Private Credentials ([`src/firebase.js`](./src/firebase.js), [`.github/workflows/deploy.yml`](./.github/workflows/deploy.yml)):**
  - **Safe Public Fallbacks Built In:** All 8 Firebase Web SDK config keys (`VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_DATABASE_URL`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_STORAGE_BUCKET`, `VITE_FIREBASE_MESSAGING_SENDER_ID`, `VITE_FIREBASE_APP_ID`, `VITE_FIREBASE_MEASUREMENT_ID`) have safe public fallback values in `src/firebase.js` targeting `project-mafia-d940c`. A Firebase Web API key is a **public client identifier** (never a private service-account secret); backend protection comes from RTDB rules, Google Cloud HTTP referrer restrictions, and optional App Check.
  - **GitHub Actions Build Env Status:** [`.github/workflows/deploy.yml`](./.github/workflows/deploy.yml) currently executes `npm run build` with **no `env:` block**. Therefore, default Spark deployments work automatically using the public `project-mafia-d940c` fallback config, **while optional overrides** — specifically `VITE_RECAPTCHA_SITE_KEY` (optional public App Check reCAPTCHA v3 site key), future Blaze `VITE_USERNAME_LOOKUP_URL`, or custom `VITE_FIREBASE_*` overrides — will **not** enter the GitHub Pages bundle unless mapped explicitly into `deploy.yml` via GitHub Actions `vars.*` (or `secrets.*`).
  - **Never Bundle Private Secrets:** Never place service-account JSON credentials (`GOOGLE_APPLICATION_CREDENTIALS`), reCAPTCHA v3 **Secret** keys, or Admin SDK keys in `VITE_*` variables, `.env*` files tracked by Git, or client builds. App Check remains **optional and unenforced** until configured, wired into CI, and verified against live Console metrics.

---

## 5. Untested Against Live Cloud Services Until Approved Cutover

1. Live Firebase Auth sign-up, verification email delivery, and password-reset email delivery (`identitytoolkit.googleapis.com` on `project-mafia-d940c`).
2. Live Google OAuth popup & redirect sign-in on `https://jagjeetjani.github.io/project-mafia/`, live Consent Screen status, and `0` CSP console errors.
3. Live production RTDB rules deployment, prior live rules snapshot, and pre-deployment full RTDB JSON backup.
4. Optional reCAPTCHA v3 token issuance & App Check verified-request metrics (when/if `VITE_RECAPTCHA_SITE_KEY` is configured).
5. End-to-end live verification on `https://jagjeetjani.github.io/project-mafia/` across desktop & mobile browsers.
6. Future `resolveUsernameForAuth` Gen-2 Cloud Function (deferred until explicit Blaze upgrade decision).
