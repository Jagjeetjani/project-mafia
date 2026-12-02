# Firebase App Check & reCAPTCHA v3 Setup Guide (`project-mafia-d940c`)

This document explains how Project Mafia prepares **Firebase App Check** using **reCAPTCHA v3** without weakening CSP security, leaking secret keys, or breaking local development on the Spark plan.

---

## 1. Key Distinction: Public Site Key vs. Private Secret Key

| Credential | Where It Lives | Allowed in Frontend / GitHub Vars? |
| :--- | :--- | :---: |
| **reCAPTCHA v3 Site Key** (`VITE_RECAPTCHA_SITE_KEY`) | Google Cloud / reCAPTCHA Admin Console -> public web config & Vite `VITE_RECAPTCHA_SITE_KEY` build environment variable | **Yes (Public)** — safe to bake into client bundles via Vite env |
| **reCAPTCHA v3 Secret Key** | Firebase Console -> **App Check -> Apps -> Web app (reCAPTCHA v3)** configuration ONLY | **NO (Strictly Private)** — NEVER place in `.env*`, frontend code, `index.html`, or GitHub repo |

- [`src/firebase.js`](./src/firebase.js) explicitly ignores empty values and common placeholder patterns (`your_...`, `placeholder`, `test_key`, etc.) via `hasAppCheckSiteKey()` and `initFirebaseAppCheck()`.
- When `VITE_RECAPTCHA_SITE_KEY` is unset (e.g., local Vite dev, Vitest, or pre-registration builds), App Check skips cleanly (`{ configured: false, initialized: false }`) and **never blocks** Firebase Auth or RTDB startup.

---

## 2. Client Integration & Content Security Policy

1. **SDK Initialization ([`src/firebase.js`](./src/firebase.js)):**
   - Calls `initializeAppCheck(app, { provider: new ReCaptchaV3Provider(siteKey), isTokenAutoRefreshEnabled: true })` automatically during `initFirebase()` when `VITE_RECAPTCHA_SITE_KEY` is set.
   - Provides `getAppCheckTokenHeader()`, which attaches `{ "X-Firebase-AppCheck": token }` automatically to `resolveUsernameEmailViaBackend()` requests once a backend Cloud Function is enabled in future Blaze phases.
2. **CSP Directives ([`index.html`](./index.html)):**
   - Narrowly permits Google reCAPTCHA v3 scripts (`https://www.google.com/recaptcha/`, `https://www.gstatic.com/recaptcha/`), challenge frames (`frame-src 'self' https://www.google.com/recaptcha/ https://recaptcha.google.com/recaptcha/`), and App Check token exchange (`connect-src ... https://firebaseappcheck.googleapis.com https://www.google.com/recaptcha/`) without introducing `'unsafe-inline'` or `'unsafe-eval'`.

---

## 3. Protected Services & Rollout: Monitoring vs. Enforcement

### Protected Firebase Services
- **Firebase Realtime Database (`project-mafia-d940c-default-rtdb`):** Verifies App Check tokens alongside [`database.rules.json`](./database.rules.json) user auth/role rules to block automated REST scrapers or cloned scripts from flooding the database.
- **Firebase Authentication (`project-mafia-d940c`):** Optional App Check protection against scripted sign-up/reset abuse when enforced in Firebase Console.
- **Future `resolveUsernameForAuth` Gen-2 Cloud Function (Blaze):** Requires verifying `X-Firebase-AppCheck` server-side via `getAppCheck().verifyToken(...)`.

### Monitoring First — Optional & Unenforced Until Verified
1. **Step 1 — Register Provider:** When approved, create a reCAPTCHA v3 key pair for domains `jagjeetjani.github.io`, `project-mafia-d940c.firebaseapp.com` (and optionally `localhost` for local testing) in Google reCAPTCHA / Cloud Console. Store the **Secret Key** strictly inside **Firebase Console -> App Check -> Apps -> Project Mafia -> reCAPTCHA v3** (never expose the private secret key in client builds or GitHub build env vars).
2. **Step 2 — Wire & Deploy Public Site Key (`VITE_RECAPTCHA_SITE_KEY`):** Configure the public Site Key as a GitHub Actions Variable (`vars.VITE_RECAPTCHA_SITE_KEY`) and wire it into [`.github/workflows/deploy.yml`](./.github/workflows/deploy.yml) (`env:` on the `npm run build` step — note `deploy.yml` currently builds without an `env:` block, so App Check stays safely off on initial Spark deployment until wired).
3. **Step 3 — Observe Metrics (Stay Unenforced):** Open **Firebase Console -> App Check -> Realtime Database / Auth Metrics**. Keep App Check **unenforced** until requests from real browsers appear consistently under **Verified requests**.
4. **Step 4 — Manual Verification & Enforcement Gate:**
   - Open `https://jagjeetjani.github.io/project-mafia/` in Chrome DevTools -> **Network** -> filter `firebaseappcheck` -> verify HTTP `200` `exchangeRecaptchaV3Token` responses and zero CSP errors in Console.
   - Verify legacy/stale offline service-worker tabs have updated (`dist/sw.js` build hash refreshed) so legitimate staff devices carry the App Check build **before** clicking **Enforce** on Realtime Database.
5. **Local Development Debug Tokens:** If testing against an enforced App Check project locally without a valid domain score, generate a temporary Web Debug Token via `self.FIREBASE_APPCHECK_DEBUG_TOKEN = true` manually in DevTools Console on localhost and register that temporary debug token in **Firebase Console -> App Check -> Apps -> Manage debug tokens** (delete it after testing; never ship debug flags in production code).
