# Firebase Authentication & RTDB Rules Migration Guide (`project-mafia-d940c`)

> **CRITICAL STOP GATE:** Per engineering policy, **no live Firebase Authentication provider changes, Firebase Console data mutations, or RTDB Security Rules deployments have been performed**. Client-side protections (XSS escaping, CSP, UI RBAC gating, salted PIN hashes + rate-limiting, pre-auth sync gating) are active locally, while server-side enforcement requires your approval and the manual/console steps below.

---

## Why This Migration Is Mandatory
Even with UI hiding and `db.js` session checks (`CRIT-01`/`CRIT-02`), anyone can query your RTDB REST endpoint directly (`https://project-mafia-d940c-default-rtdb.asia-southeast1.firebasedatabase.app/*.json`) unless Firebase RTDB Security Rules verify a cryptographic **Firebase Auth ID Token** on Google's servers.

---

## Pre-Cutover Backup Requirement (Non-Destructive)
1. Open Firebase Console -> **Realtime Database** (`project-mafia-d940c`) -> `⋮` Menu -> **Export JSON**, OR open **Project Mafia -> Import / Export -> Full Backup (JSON)** (Wait until Phase 2 backup fix or export directly from Firebase Console!).
2. Store that timestamped RTDB JSON snapshot safely offline before touching Auth or Rules.

---

## Exact Target Architecture & Rules

### 1. Prepared Rule File
See [`database.rules.json`](./database.rules.json) in the repository root. Key protections:
- Default root deny (`".read": false, ".write": false`).
- `invoices`, `customers`, `materialOrders`, `porterBatches`, `projectOrders`, `assignmentOrders`: **Admin-only read & write**.
- `workTasks/$taskId`: Workers can read/update **only** tasks matching their `assignedAuthUid === auth.uid`, and cannot reassign tasks to another worker.
- `staffExpenses/$expenseId`: Workers can read/create/edit **only** their own claims (`authUid === auth.uid`) and cannot self-mark `status: "reimbursed"`.
- `orderIndex`: Non-financial lookup (`{ id, kind, title }`) synced by Admin so Workers can attach project expenses without ever having RTDB read permission on customer payments or phone numbers.
- `users/$uid`: Role mapping (`{ role: "admin" | "worker", teamMemberId, username }`) writable **only by Admin** (bootstrapped once in Firebase Console).

### 2. Firebase Console Setup Checklist
1. **Enable Firebase Authentication:**
   - Firebase Console -> **Authentication** -> **Sign-in method** -> Enable **Email/Password**.
   - Create one Firebase Auth user per real team member (e.g., `admin@projectmafia.local` and worker emails). Copy each created **User UID**.
2. **Map Auth UIDs in RTDB (`/users` & Existing Records):**
   - In RTDB Data Console, create node `/users/{adminUid}`:
     ```json
     {
       "role": "admin",
       "teamMemberId": 1,
       "username": "admin",
       "active": true
     }
     ```
   - For each worker `{workerUid}`:
     ```json
     {
       "role": "worker",
       "teamMemberId": 2,
       "username": "rahul",
       "active": true
     }
     ```
   - Backfill existing `/workTasks/{id}/assignedAuthUid` and `/staffExpenses/{id}/authUid` with each worker's Firebase Auth UID (can be done via a safe one-time Admin migration script once approved).
3. **Update Secrets & API Key Restrictions:**
   - Google Cloud Console -> Credentials -> Browser Key (`AIzaSy...` used in `src/firebase.js`):
     - **Rotate** the key (since it is in Git history) and add **HTTP referrer restrictions**:
       - `https://<your-github-username>.github.io/*`
       - `http://localhost:5173/*`
   - Configure GitHub Repository Secrets (for `.github/workflows/deploy.yml`):
     - `VITE_FIREBASE_API_KEY`
     - `VITE_FIREBASE_AUTH_DOMAIN`
     - `VITE_FIREBASE_DATABASE_URL`
     - `VITE_FIREBASE_PROJECT_ID`
     - `VITE_FIREBASE_STORAGE_BUCKET`
     - `VITE_FIREBASE_MESSAGING_SENDER_ID`
     - `VITE_FIREBASE_APP_ID`
     - `VITE_FIREBASE_MEASUREMENT_ID`
   - Enable **Firebase App Check** with **reCAPTCHA v3** for Web.
4. **Deploy RTDB Rules & Cut Over `auth.js`:**
   - Upload `database.rules.json` via Firebase Console Rules tab (or `firebase deploy --only database`).
   - Switch client login (`src/auth.js` + `src/pages/login.js`) from local PIN verification to `signInWithEmailAndPassword(auth, email, password)` (or Firebase Auth-backed worker accounts) and populate `/orderIndex`.

---

## Required User Decision
Please let me know:
1. Do you want me to write the client-side `firebase/auth` + `/orderIndex` integration code next, OR keep local PIN compatibility while moving directly to Phase 2–4 fixes first and perform Firebase Console Auth cutover at the end?
2. Confirm once you have exported a manual Firebase Console JSON backup before any RTDB rules deployment.
