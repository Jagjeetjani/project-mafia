# Firebase Authentication & RTDB Rules Migration Guide (`project-mafia-d940c`)

> **CRITICAL STOP GATE:** Per engineering policy, **no live Firebase Authentication configuration changes, production RTDB records, or RTDB Security Rules deployments have been modified in this phase**. All Phase 6 / 6.1 / 7A / 7B / 7D client Auth, Google Sign-In, Email Verification, Account Approval workflows, and `database.rules.json` checks were verified strictly locally and on a local Firebase Database Emulator. For Spark-plan deployment specifics, see [`PHASE_7_SPARK_DEPLOYMENT_GUIDE.md`](./PHASE_7_SPARK_DEPLOYMENT_GUIDE.md), [`FIREBASE_APP_CHECK_SETUP.md`](./FIREBASE_APP_CHECK_SETUP.md), and [`FIRST_ADMIN_BOOTSTRAP.md`](./FIRST_ADMIN_BOOTSTRAP.md). Execute the manual/CLI steps below only after your explicit approval.

---

## 1. Security Architecture Summary (`database.rules.json`)

[`database.rules.json`](./database.rules.json) enforces server-side identity, approval status, role separation, schema validation, and immutability:

- **Default Deny:** Root `".read": false` and `".write": false`.
- **Approval Gate Everywhere:** Operational & business paths explicitly check `root.child('users').child(auth.uid).child('status').val() === 'approved'` and role (`'admin'` or `'worker'`). Authenticated Firebase users whose status is `'pending'`, `'rejected'`, or `'disabled'` are blocked by RTDB rules from all business nodes, `/teamProfiles`, `/orderIndex`, `/workTasks`, and `/staffExpenses`.
- **`/users/{uid}`:**
  - Read: Self (`auth.uid === $uid`) OR Approved Admin (root listing `/users` denied to non-admins).
  - Self-registration create (`!data.exists()`): Strictly requires `status === 'pending'`, `auth.token.email != null` with case-insensitive normalized email match (`.toLowerCase()`), forbids client-supplied `role`, `approvedBy`, `approvedAt`, `password`, `pinHash`, `pinSalt`, or `internalNote`, and blocks setting `emailVerified: true` unless `auth.token.email_verified === true`.
  - Email verification sync child rule (`/users/{uid}/emailVerified` & `/registrationRequests/{uid}/emailVerified`): Users can sync `emailVerified: true` ONLY when `auth.uid === $uid && auth.token.email_verified === true`.
  - Updates/Approvals/Role changes/Disable: Approved Admin ONLY.
- **`/usernames/{normalizedUsername}`:**
  - Root `.read`: `false` and `.write`: `false`.
  - Child `.read`: Strictly `auth != null && (data.child('uid').val() === auth.uid || approvedAdmin)` — blocks unauthenticated probes, pending users, and cross-user email harvesting completely.
  - Child `.write`: Atomic 1-to-1 binding (`!data.exists() && !root.child('users').child(auth.uid).exists() && newData.parent().parent().child('users').child(auth.uid).child('username').val() === $username`), preventing duplicate claims or username squatting.
  - Child `.validate`: Strictly `{ uid, email }` (`^[a-z0-9][a-z0-9_-]{2,29}$`).
- **`/users/{uid}` & `/registrationRequests/{uid}`:** Cross-path `newData.parent().parent()` enforcement guarantees pending self-registration writes `/users/$uid`, `/usernames/$username`, and `/registrationRequests/$uid` atomically together; `auth.token.role` JWT claims cannot bypass `/users/{uid}/status === 'approved'`; internal rejection remarks are schema-blocked here.
- **`/auditLogs/{logId}`:** Approved Admin read ONLY; append-only write (`!data.exists() && newData.exists() && actorUid === auth.uid`) so neither admins nor workers can edit or delete existing audit events, and secrets/passwords/tokens are schema-rejected.
- **`/workTasks` & `/staffExpenses`:** `.indexOn` enabled for `assignedAuthUid` and `authUid`; Workers can query strictly their own records (`query.orderByChild === 'assignedAuthUid' && query.equalTo === auth.uid`), update allowed worker progress fields (never `completed`, never reassigning), or log pending expenses (never self-reimbursing).
- **`/catalog` (518 items w/ wholesale costs & margins), `/projectTemplates`, `/projectOrders`, `/assignmentOrders`, `/materialOrders`, `/porterBatches`, `/customers`, `/invoices`, `/teamMembers`, `/system`:** Approved Admin ONLY.

---

## 2. Step-by-Step Production Cutover Sequence (Only When Approved)

### Step 1: Mandatory Full Backup First
1. Open Firebase Console -> **Realtime Database** (`project-mafia-d940c`) -> `⋮` -> **Export JSON** and save securely offline.
2. Take a secondary Admin **Import / Export -> Full Backup (JSON)** from the live application.

### Step 2: Enable Firebase Email/Password Authentication & Bootstrap First Admin
1. Firebase Console -> **Authentication -> Sign-in method -> Email/Password -> Enable -> Save**.
2. Go to **Authentication -> Users -> Add user** and create the primary **Owner Admin** account with your private email & strong password. Copy its generated **UID** (`<OWNER_UID>`).
3. In **Realtime Database -> Data**, create these exact records for the bootstrap Owner Admin (substituting `<OWNER_UID>`, `<owner_email>`, `<owner_username>`, `<Owner Full Name>`):
   - `/users/<OWNER_UID>`:
     ```json
     {
       "uid": "<OWNER_UID>",
       "email": "<owner_email>",
       "username": "<owner_username>",
       "fullName": "<Owner Full Name>",
       "name": "<Owner Full Name>",
       "role": "admin",
       "status": "approved",
       "teamMemberId": "<OWNER_UID>",
       "createdAt": "2026-12-02T00:00:00.000Z",
       "updatedAt": "2026-12-02T00:00:00.000Z"
     }
     ```
   - `/usernames/<owner_username>`:
     ```json
     {
       "uid": "<OWNER_UID>",
       "email": "<owner_email>"
     }
     ```
   - `/teamProfiles/<OWNER_UID>` & `/teamMembers/<OWNER_UID>`: non-secret display metadata (`id`, `authUid`, `name`, `role`, `active: true`).

### Step 3: Team Onboarding & Legacy Record Linking
1. Have workshop staff open the deployed portal and click **Create Account** (never share passwords or PINs).
2. Sign in with your Owner Admin account, open **Team & Access** (`#team`), approve each staff member, assign `worker` (or `admin`), and link any existing legacy `teamMembers` IDs if migrating historical tasks.
3. For any pre-cutover `workTasks` / `staffExpenses` you choose to keep (if not executing [`FRESH_START_DATA_CLEANUP_PLAN.md`](./FRESH_START_DATA_CLEANUP_PLAN.md)), add `assignedAuthUid` / `authUid` matching each linked worker UID.

### Step 4: Deploy Hardened RTDB Security Rules & Harden API Key / App Check
1. Retain a copy of the prior RTDB rules snapshot in Firebase Console -> Realtime Database -> Rules -> Version History.
2. Deploy [`database.rules.json`](./database.rules.json) via Firebase Console **Rules** editor or approved CLI `firebase deploy --only database`.
3. In Google Cloud Console -> Credentials: add strict **HTTP referrer restrictions** (`https://<your-domain>/*`, `https://<user>.github.io/*`) and rotate `VITE_FIREBASE_API_KEY` into GitHub Secrets + enable **Firebase App Check (reCAPTCHA v3)**.

---

## 3. Optional Trusted Cloud Function for Server-Side Username Login (Blaze Only)

While `project-mafia-d940c` remains on the **Spark (FREE)** plan, `VITE_USERNAME_LOOKUP_URL` stays unset and **username-based sign-in is disabled safely** (users sign in using their registered email address without exposing `/usernames/*` publicly). When upgraded to **Blaze** in the future, resolve usernames strictly inside a trusted Gen-2 Cloud Function backed by **Firebase App Check** and **IP rate limiting**:

1. Deploy a Cloud Function (`resolveUsernameForAuth`) via Firebase Functions (Gen 2) with Firebase Admin SDK:
   - Require valid `X-Firebase-AppCheck` token (`getAppCheck().verifyToken(...)`) and per-IP/per-username rate limiting.
   - Normalize input (`^[a-z0-9][a-z0-9_-]{2,29}$`), look up `/usernames/{normalizedUsername}` using Admin SDK privileges (plus check `/users/{uid}/status`), and return `{ email }` ONLY for active/valid login attempts (or verify credentials/mint custom token cleanly on the server without returning emails at all if upgrading to full server sign-in proxy).
   - Return identical HTTP 200 timing / generic failure semantics to prevent enumeration when coupled with client generic login errors.
2. Configure build secret `VITE_USERNAME_LOOKUP_URL=https://<region>-project-mafia-d940c.cloudfunctions.net/resolveUsernameForAuth`.
3. Without `VITE_USERNAME_LOOKUP_URL`, [`src/auth.js`](./src/auth.js) and [`src/pages/login.js`](./src/pages/login.js) safely guide users to sign in with their registered email address without touching `/usernames/*` unauthenticated.
