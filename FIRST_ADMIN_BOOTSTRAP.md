# First Owner Administrator Bootstrap Procedure (`jagjeetsinghjani3@gmail.com`)

> **SECURITY POSTURE:** Project Mafia intentionally has **no** "first signed-up user becomes admin" endpoint, **no** default password (`'1234'` removed permanently), **no** plaintext password storage, and **no** permanent bootstrap backdoor. Every self-registered account starts in `pending` state unless provisioned offline/out-of-band by an authorized project owner.

---

## Target Account Constraints

- **Firebase Project:** `project-mafia-d940c`
- **Owner Email (Allowlisted):** `jagjeetsinghjani3@gmail.com`
- **Role / Status Assigned:** `role: 'admin'`, `status: 'approved'`
- **Legacy Roster Handling:** In `project-mafia-d940c` RTDB backup, `teamMembers/1` exists for `Jagjeet Singh` (`username: 'jaggix'`, legacy plaintext `pin` present, `authUid` absent). Linking `teamMembers/1` cleanly strips `pin`/`pinHash` and attaches `authUid` without breaking foreign keys on historical project/material orders (or starts cleanly when clean-up is executed later).

---

## Option A — Recommended on Spark Plan (Zero Service Account JSON Required)

1. Enable **Firebase Authentication -> Email/Password** in Firebase Console (`project-mafia-d940c`).
2. Create the Auth user safely without sharing credentials in code:
   - Open **Authentication -> Users -> Add user**, enter email `jagjeetsinghjani3@gmail.com` and set your own strong private password directly inside Firebase Console (or set a temporary random secret in Console and immediately click **Reset password** from the live website).
   - Copy the generated **User UID** (`<OWNER_UID>`).
3. In **Realtime Database -> Data** (BEFORE deploying [`database.rules.json`](./database.rules.json) or via Console admin privileges), write these exact non-secret nodes matching `database.rules.json` schema:
   - `/users/<OWNER_UID>`: `{ uid, email: "jagjeetsinghjani3@gmail.com", username: "jaggix", fullName: "Jagjeet Singh", name: "Jagjeet Singh", role: "admin", status: "approved", teamMemberId: 1, active: true, approvedBy: "<OWNER_UID>", createdAt: "<ISO>", updatedAt: "<ISO>" }`
   - `/usernames/jaggix`: `{ uid: "<OWNER_UID>", email: "jagjeetsinghjani3@gmail.com" }`
   - `/teamProfiles/1`: `{ id: 1, authUid: "<OWNER_UID>", name: "Jagjeet Singh", role: "admin", active: true }` (NO `username`/`email`/`pin`)
   - `/teamMembers/1`: update with `authUid: "<OWNER_UID>"` and **delete** `pin`!
   - `/auditLogs/log_bootstrap_<OWNER_UID>`: `{ id: "log_bootstrap_<OWNER_UID>", action: "first_admin_bootstrapped", actorUid: "<OWNER_UID>", actorEmail: "jagjeetsinghjani3@gmail.com", targetUid: "<OWNER_UID>", newRole: "admin", newStatus: "approved", createdAt: "<ISO>" }`

---

## Option B — Audited Idempotent CLI Script (`scripts/bootstrap-first-admin.mjs`)

For deterministic, repeatable multi-path setup (including automatic legacy `pin` removal and immutable `/auditLogs` recording) once you explicitly authorize live cutover:

### Built-In Safety Guards (Tested in `tests/phase6-auth-approval.test.js`)
- Lives in [`scripts/bootstrap-first-admin.mjs`](./scripts/bootstrap-first-admin.mjs) — completely outside `src/`, never bundled by Vite, and never invoked by GitHub Actions.
- Refuses to execute inside any browser context or CI (`GITHUB_ACTIONS=true` / `CI=true`).
- Hard-locks `ALLOWED_OWNER_EMAIL = 'jagjeetsinghjani3@gmail.com'`.
- Refuses to execute if `GOOGLE_APPLICATION_CREDENTIALS` or `FIREBASE_ADMIN_DIR` points inside the Git repository directory.
- Scrubs `pin`, `pinHash`, `pinSalt`, `password`, and `passwordHash` when linking a legacy `/teamMembers/<id>` record (`--link-legacy-team-id`) and warns if any unlinked `/teamMembers` entries still contain legacy credential fields.
- Verifies `auth.getUserByEmail('jagjeetsinghjani3@gmail.com')` matches `--uid` and is enabled.
- **Idempotency:** Safe to re-run (`already_bootstrapped`), and aborts if a *different* UID already holds an approved admin role.
- Never prints tokens, passwords, private keys, or credential file contents.

### Operator Runbook (Do NOT Run Until Approved & Backup Verified)
1. Ensure [`project-mafia-d940c` RTDB JSON backup](./FRESH_START_DATA_CLEANUP_PLAN.md) is safely exported.
2. Create Auth user `jagjeetsinghjani3@gmail.com` in Firebase Console -> copy `<OWNER_UID>`.
3. Generate a temporary service-account key in Firebase Console -> **Project Settings -> Service accounts**, save it to a **private directory OUTSIDE `c:\Project Mafia`** (e.g. `C:\secure-temp\project-mafia-sa.json`), and install `firebase-admin` inside that external temp folder (`npm install --prefix C:\secure-temp\admin-tools firebase-admin`) so root `package.json` stays lean.
4. Run explicitly:
   ```powershell
   $env:GOOGLE_APPLICATION_CREDENTIALS="C:\secure-temp\project-mafia-sa.json"
   $env:FIREBASE_ADMIN_DIR="C:\secure-temp\admin-tools"
   node scripts/bootstrap-first-admin.mjs --confirm-first-admin --uid=<OWNER_UID> --username=jaggix --full-name="Jagjeet Singh" --link-legacy-team-id=1
   ```
5. Verify the returned JSON summary (`status: "bootstrapped"`), then **immediately delete** `C:\secure-temp\project-mafia-sa.json` AND **revoke the temporary key** in Google Cloud Console -> IAM -> Service Accounts -> Keys.
6. Deploy [`database.rules.json`](./database.rules.json) and verify `jagjeetsinghjani3@gmail.com` signs in on the live portal as Admin.
