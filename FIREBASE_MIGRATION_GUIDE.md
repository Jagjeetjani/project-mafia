# Firebase Authentication & RTDB Rules Migration Guide (`project-mafia-d940c`)

> **CRITICAL STOP GATE:** Per engineering policy, **no live Firebase Authentication changes, production RTDB records, first-admin bootstrap execution, or RTDB Security Rules deployments have occurred**. All Phase 6 / 6.1 / 7A / 7B / 7D / 7F client Auth, Google Sign-In, Email Verification, Account Approval workflows, and `database.rules.json` checks were verified strictly locally (`81 / 81` Vitest tests, `85 / 85` RTDB Emulator assertions). See [`PHASE_7_SPARK_DEPLOYMENT_GUIDE.md`](./PHASE_7_SPARK_DEPLOYMENT_GUIDE.md), [`FIREBASE_APP_CHECK_SETUP.md`](./FIREBASE_APP_CHECK_SETUP.md), and [`FIRST_ADMIN_BOOTSTRAP.md`](./FIRST_ADMIN_BOOTSTRAP.md). Execute the ordered sequence below only after explicit approval.

---

## 1. Security Architecture Summary (`database.rules.json`)

[`database.rules.json`](./database.rules.json) enforces server-side identity, provider binding, approval status, role separation, schema validation, and immutability:

- **Default Deny:** Root `".read": false` and `".write": false`.
- **Approval Gate Everywhere:** Operational & business paths explicitly check `root.child('users').child(auth.uid).child('status').val() === 'approved'` and role (`'admin'` or `'worker'`). Unauthenticated, `pending`, `rejected`, and `disabled` users are denied across all business stores, `/teamProfiles`, `/orderIndex`, `/workTasks`, and `/staffExpenses`.
- **`/users/{uid}` & `/registrationRequests/{uid}` (Phase 7F Hardened):**
  - Read: Self (`auth.uid === $uid`) OR Approved Admin (root `/users` and `/registrationRequests` listings denied to non-admins).
  - Self-registration create (`!data.exists()`): Strictly requires `status === 'pending'`, non-null case-insensitive `auth.token.email`, `auth.token.firebase.sign_in_provider` in `['password', 'google.com']` matching `authProvider` across both nodes, `auth.token.email_verified === true` when `sign_in_provider === 'google.com'`, blocks client-spoofed `emailVerified: true` unless `auth.token.email_verified === true`, and forbids client-supplied `role`, `approvedBy`, `approvedAt`, `assignedRole`, `reviewedBy`, `rejectionNote`, `internalNote`, `password`, `passwordHash`, `resetToken`, `pin`, `pinHash`, `pinSalt`.
  - Email verification child sync (`/users/{uid}/emailVerified` & `/registrationRequests/{uid}/emailVerified`): Users may update `emailVerified: true` strictly when `auth.uid === $uid && root.child('users').child(auth.uid).exists() && auth.token.email_verified === true`.
  - Updates/Approvals/Role changes/Disable: Approved Admin ONLY (`jwt` `auth.token.role` override intentionally excluded).
- **`/usernames/{normalizedUsername}`:**
  - Root `.read`: `false` and `.write`: `false`. Child `.read` strictly `auth != null && (data.child('uid').val() === auth.uid || approvedAdmin)`. Child `.write` enforces atomic 1-to-1 binding with `/users/{auth.uid}` (`^[a-z0-9][a-z0-9_-]{2,29}$`, `{ uid, email }` only).
- **`/auditLogs/{logId}`:** Approved Admin read ONLY; append-only create (`!data.exists() && newData.exists() && actorUid === auth.uid`) blocks edits/deletes even by admins.
- **`/workTasks` & `/staffExpenses`:** `.indexOn` enabled for `assignedAuthUid` and `authUid`; Workers query strictly their own UID and cannot set task status `'completed'` or expense status `'reimbursed'`.
- **`/teamProfiles` & `/teamMembers`:** `/teamProfiles` gives approved workers PII-free display summaries; `/teamMembers` is Admin CRUD (plus own linked record read for workers) and rejects writes containing `pin`, `pinHash`, `pinSalt`, `password`, or `passwordHash`.
- **`/catalog` (518 items incl. wholesale/margin), `/projectTemplates`, `/projectOrders`, `/assignmentOrders`, `/materialOrders`, `/porterBatches`, `/customers`, `/invoices`, `/system`:** Approved Admin ONLY.

---

## 2. Exact Ordered Production Deployment & Cutover Sequence (Only After Approval)

### Step 1: Fresh External Production Backups (RTDB & Firebase Auth Separately)

> **CRITICAL:** RTDB JSON exports and Firebase Auth exports are **separate** backups stored **outside `c:\Project Mafia`** (never committed, uploaded, or printed with customer data/secrets).
> - **RTDB Backup:** Contains business data (`catalog`, `projectTemplates`, `projectOrders`, `materialOrders`, `porterBatches`, `assignmentOrders`, `customers`, `invoices`, `teamMembers`, `workTasks`, `staffExpenses`, etc.) — does **NOT** back up Firebase Auth password hashes, UIDs, or linked OAuth providers.
> - **Firebase Auth Backup:** Contains Firebase Auth accounts, UIDs, email verification flags, and linked providers — does **NOT** back up RTDB records.

1. Create an external directory outside the Git repo (e.g., `C:\Users\Acer\Backups\project-mafia\`).
2. **Export full RTDB JSON:** Open **Firebase Console -> `project-mafia-d940c` -> Realtime Database (`project-mafia-d940c-default-rtdb`) -> `⋮` -> Export JSON** and save as `C:\Users\Acer\Backups\project-mafia\project-mafia-rtdb-YYYYMMDD-HHMMSS.json`.
3. **Export Firebase Auth accounts (if any Auth users already exist):**
   `firebase auth:export C:\Users\Acer\Backups\project-mafia\project-mafia-auth-YYYYMMDD-HHMMSS.json --project project-mafia-d940c`
4. **Verify Backup Integrity, Metadata & Checksum (Without Printing Customer Records):**
   - Record UTC/IST export timestamp, Firebase project ID (`project-mafia-d940c`), and RTDB URL (`https://project-mafia-d940c-default-rtdb.asia-southeast1.firebasedatabase.app`).
   - Verify file size (`> 0` bytes), valid JSON parsing, top-level keys (confirm `catalog` preserves `518` items), and SHA-256 checksum locally without outputting customer PII or credentials:
     ```powershell
     $backup = "C:\Users\Acer\Backups\project-mafia\project-mafia-rtdb-YYYYMMDD-HHMMSS.json"
     (Get-Item $backup).Length
     (Get-FileHash $backup -Algorithm SHA256).Hash
     $parsed = Get-Content $backup -Raw | ConvertFrom-Json
     "TopKeys: $($parsed.PSObject.Properties.Name.Count); CatalogCount: $(@($parsed.catalog).Count)"
     ```
5. **Snapshot Prior Live RTDB Rules:** Copy or record the active pre-cutover rules revision in **Realtime Database -> Rules -> Version History** before publishing any changes.
6. **Recovery Policy (Full Restore Warning vs. Targeted Subtree Recovery):**
   - **Warning:** Using Firebase Console **Import JSON** at the RTDB root **overwrites the entire database and erases any writes made after the backup timestamp**.
   - **Preferred Recovery:** Whenever only specific paths are corrupted or mis-migrated (for example `/users`, `/teamMembers`, `/teamProfiles`, or `/catalog`), open the specific node in Firebase Console or perform a **targeted subtree import/patch** rather than overwriting the root. Reserve root-level Import JSON solely for full point-in-time rollback during maintenance before live traffic.

---

### Step 2: Verify Firebase & Google Cloud Console Settings

Verify directly in Console before creating users or publishing rules:
1. **Billing Plan:** Project `project-mafia-d940c` is on the **Spark (FREE)** plan.
2. **Authentication -> Sign-in method:** **Email/Password** enabled (Email link disabled); **Google** provider enabled with Web SDK config & support email set (`jagjeetsinghjani3@gmail.com`).
3. **Authentication -> Settings -> Authorized domains:** Includes `jagjeetjani.github.io`, `project-mafia-d940c.firebaseapp.com`, and `localhost`.
4. **Authentication -> Settings -> User account linking:** Set to **Link accounts that use the same email** (*One account per email address*) so duplicate profiles cannot be created across Email/Password and Google.
5. **Authentication -> Templates:** Email verification & password reset templates configured (`project-mafia-d940c.firebaseapp.com/__/auth/action`).
6. **Google Cloud Console -> APIs & Services -> OAuth consent screen:** App name, User support email, authorized domains configured, and **Publishing status = In production** (prevents Google OAuth from blocking un-listed workshop staff).

---

### Step 3: Create & Bootstrap First Owner Admin (`jagjeetsinghjani3@gmail.com`)

> **ORDERING REQUIREMENT:** Bootstrap the Owner Admin **before** expecting web login once hardened RTDB rules are live. Self-registration cannot create `role: 'admin'` or `status: 'approved'`.

1. **Create Auth User:** Open **Authentication -> Users -> Add user**, enter `jagjeetsinghjani3@gmail.com` with your own strong private password, and copy `<OWNER_UID>`.
2. **Recommended — Validated Bootstrap CLI ([`FIRST_ADMIN_BOOTSTRAP.md`](./FIRST_ADMIN_BOOTSTRAP.md)):**
   - Generate a temporary Service Account JSON saved **outside** `c:\Project Mafia` (`C:\secure-temp\project-mafia-sa.json`), install `firebase-admin` in `C:\secure-temp\admin-tools`, and run:
     ```powershell
     $env:GOOGLE_APPLICATION_CREDENTIALS="C:\secure-temp\project-mafia-sa.json"
     $env:FIREBASE_ADMIN_DIR="C:\secure-temp\admin-tools"
     node scripts/bootstrap-first-admin.mjs --confirm-first-admin --uid=<OWNER_UID> --username=jaggix --full-name="Jagjeet Singh" --link-legacy-team-id=1
     ```
   - This links the actual intended legacy record (`teamMembers/1` — `Jagjeet Singh`), scrubs all 5 legacy credential fields (`pin`, `pinHash`, `pinSalt`, `password`, `passwordHash`), automatically reads Firebase Auth's real `authProvider` (`'password'` or `'google.com'`) and `emailVerified` state, and writes all 6 paths (`/users`, `/usernames`, `/registrationRequests`, `/teamProfiles`, `/teamMembers`, `/auditLogs`) atomically.
   - Verify `"status": "bootstrapped"` JSON output (zero secrets printed), inspect RTDB nodes in Console, then **immediately delete** `C:\secure-temp\project-mafia-sa.json` AND **revoke the temporary key** in **Google Cloud Console -> IAM & Admin -> Service Accounts -> Keys**.
3. **Fallback Manual Console Example (Use Only If CLI Unavailable):**
   - See [`FIRST_ADMIN_BOOTSTRAP.md`](./FIRST_ADMIN_BOOTSTRAP.md#2-fallback-procedure--manual-console-data-entry-use-only-if-cli-cannot-be-used) for the complete schema covering `/users/<OWNER_UID>` (including `"authProvider": "password"` and `"emailVerified": false` — or `"google.com"` / `true` only matching real Auth state), `/usernames/jaggix`, `/registrationRequests/<OWNER_UID>`, `/teamProfiles/1`, `/teamMembers/1` (all 5 legacy credential fields deleted), and `/auditLogs/log_bootstrap_<OWNER_UID>`. Never use an incomplete JSON snippet missing `authProvider`, `emailVerified`, `/teamMembers/1` linking, or credential cleanup.

---

### Step 4: Deploy Hardened RTDB Security Rules (`database.rules.json`)

> **REPOSITORY CONFIG NOTE:** This repository currently **lacks `firebase.json` and `.firebaserc`**, so `firebase deploy --only database` is **not** configured out of the box. Do not add CLI config files without local testing; use **Firebase Console deployment** as the supported current procedure.

1. Confirm Step 1 external RTDB backup and Step 3 Owner Admin bootstrap succeeded cleanly.
2. Open **Firebase Console -> `project-mafia-d940c` -> Realtime Database (`project-mafia-d940c-default-rtdb`) -> Rules**.
3. Verify the previous revision is visible in **Version History**, paste the exact contents of [`database.rules.json`](./database.rules.json), and click **Publish**.
4. **Verify Deployed Rules:**
   - Run unauthenticated probes against `https://project-mafia-d940c-default-rtdb.asia-southeast1.firebasedatabase.app` (`/.json?shallow=true`, `/users.json`, `/usernames.json`, `/catalog.json`, `/customers.json`) and confirm each returns **`HTTP 401 Permission denied`**.
   - Test in **Firebase Console Rules Playground** (or live smoke login) that unauthenticated/pending callers are denied on business stores while `<OWNER_UID>` reads `/users/<OWNER_UID>` and `/catalog`.
5. **Rules Rollback:** Open **Realtime Database -> Rules -> Version History**, pick the pre-cutover snapshot, and click **Restore / Publish**.

---

### Step 5: Merge & Deploy GitHub Pages (Requires Separate Explicit Approval)

1. Confirm branch state (`backup/pre-audit-fd52397` and `backup/pre-phase5` preserved; no untracked secrets/backups).
2. **GitHub Actions Environment Variables & Key Classification ([`.github/workflows/deploy.yml`](./.github/workflows/deploy.yml)):**
   - **Safe Public Fallbacks Built In ([`src/firebase.js`](./src/firebase.js#L48-L57)):** All 8 `VITE_FIREBASE_*` keys (including `VITE_FIREBASE_API_KEY`) already default safely to the public `project-mafia-d940c` client SDK configuration. A Firebase Web API key is a **public client identifier** (not a private service-account secret); protect backend quotas using GCP **HTTP referrer restrictions** (`https://jagjeetjani.github.io/*`), hardened RTDB rules, and optional App Check.
   - **Current Workflow Build Behavior:** `.github/workflows/deploy.yml` currently runs `npm run build` with **no `env:` block**. Default Spark deployments succeed using the built-in `project-mafia-d940c` fallback config with App Check disabled and Username lookup disabled.
   - **When Custom `VITE_*` Overrides Are Configured:** Any configured `VITE_RECAPTCHA_SITE_KEY` (public App Check site key), future Blaze `VITE_USERNAME_LOOKUP_URL`, or custom public `VITE_FIREBASE_*` overrides **must be explicitly wired into `.github/workflows/deploy.yml`** via GitHub Actions `vars.*` (or `secrets.*`) before rebuilding Pages.
   - **Private Credentials Never Belong in Client Builds:** Service-account JSON keys, reCAPTCHA v3 **Secret** keys, and Admin tokens must **never** use `VITE_*` prefixes or enter `.github/workflows/deploy.yml` / Git.
   - **App Check Policy:** Keep App Check **optional and unenforced** until `VITE_RECAPTCHA_SITE_KEY` is configured, deployed, and verified showing real `200` requests under **Firebase Console -> App Check Metrics**.
3. Push `remediation/audit-fixes` -> merge to `main` (via approved PR or merge) -> push `main` to `origin/main` so `.github/workflows/deploy.yml` builds and deploys to `https://jagjeetjani.github.io/project-mafia/`.
4. **Pages Rollback:** Re-run the previous passing workflow run (`fd52397`) in GitHub Actions, or `git revert <merge-sha>` on `main` and push.

---

### Step 6: Post-Cutover Live Verification & Optional Cleanup

1. Sign in at `https://jagjeetjani.github.io/project-mafia/` as `jagjeetsinghjani3@gmail.com` -> verify Dashboard, `#team`, `catalog` (`518`), and execute the full **Live Smoke-Test Checklist** (`RELEASE_CHECKLIST.md` / Phase 8B checklist: Email/Pwd signup + verification email + `Refresh Status`, Google Popup/Redirect + duplicate-email conflict, Pending/Rejected/Disabled gates, Worker isolation, Password Reset, Offline queue isolation, Live Revocation, PWA refresh & `404.html`).
2. Staff create their own accounts via **Create Account** or **Continue with Google** -> Admin approves in **Team & Access** (`#team`), verifying email badges and linking any retained legacy `teamMembers` IDs (automatically scrubbing legacy credentials) and migrating any retained `workTasks`/`staffExpenses` (`assignedAuthUid`/`authUid`).
3. Legacy sample data cleanup ([`FRESH_START_DATA_CLEANUP_PLAN.md`](./FRESH_START_DATA_CLEANUP_PLAN.md)) runs later **only** if explicitly authorized.

---

## 3. Optional Trusted Cloud Function for Server-Side Username Login (Blaze Only)

While `project-mafia-d940c` remains on **Spark (FREE)**, `VITE_USERNAME_LOOKUP_URL` stays unset and username-based sign-in is disabled safely (`"Username login is temporarily unavailable. Please sign in using your email address."`). When upgraded to **Blaze** later:
1. Deploy Gen-2 Cloud Function `resolveUsernameForAuth` requiring valid `X-Firebase-AppCheck` (`getAppCheck().verifyToken(...)`), per-IP/per-username rate limiting, normalized handle validation (`^[a-z0-9][a-z0-9_-]{2,29}$`), Admin SDK lookup under `/usernames/{normalizedUsername}`, and non-enumerating response semantics.
2. Wire `VITE_USERNAME_LOOKUP_URL` into `.github/workflows/deploy.yml` as a public build env var so [`resolveUsernameEmailViaBackend()`](./src/firebase.js#L795) activates cleanly.
