# First Owner Administrator Bootstrap Procedure (`jagjeetsinghjani3@gmail.com`)

> **SECURITY POSTURE:** Project Mafia intentionally has **no** "first signed-up user becomes admin" endpoint, **no** default password (`'1234'` removed permanently), **no** plaintext password storage, and **no** permanent bootstrap backdoor. Every self-registered account starts in `pending` state unless provisioned out-of-band by an authorized project owner.

---

## Target Account & Rules Constraints

- **Firebase Project:** `project-mafia-d940c`
- **RTDB URL:** `https://project-mafia-d940c-default-rtdb.asia-southeast1.firebasedatabase.app`
- **Owner Email (Hard-Locked):** `jagjeetsinghjani3@gmail.com`
- **Assigned Role & Status:** `role: 'admin'`, `status: 'approved'`
- **Actual Intended Legacy Record:** In historical `project-mafia-d940c` RTDB data, **`teamMembers/1`** belongs to `Jagjeet Singh` (`id: 1`, `username: 'jaggix'`, legacy credential fields present, `authUid` absent). Linking `teamMembers/1` preserves foreign keys on historical project/material orders while stripping all legacy credential fields (`pin`, `pinHash`, `pinSalt`, `password`, `passwordHash`) required by [`database.rules.json`](./database.rules.json).
- **`authProvider` & `emailVerified` Accuracy:**
  - `authProvider` must match Firebase Auth (`'password'` or `'google.com'`).
  - `emailVerified` (`boolean`) must match the actual `emailVerified` state on Firebase Auth (`true` only if email verification or verified Google link is complete; creating an account via Console **Add user** sets `emailVerified: false` initially — never falsify `emailVerified: true`).

---

## 1. Recommended Procedure — Audited Idempotent CLI (`scripts/bootstrap-first-admin.mjs`)

Use [`scripts/bootstrap-first-admin.mjs`](./scripts/bootstrap-first-admin.mjs) as the **primary bootstrap method**. Unlike manual JSON edits, it queries Firebase Auth directly for the true `uid`, `disabled` state, `providerData` (`authProvider`), and `emailVerified` boolean, guards against overwriting an existing approved admin, scrubs all 5 legacy credential keys from `teamMembers/1`, and writes all 6 synchronized RTDB nodes atomically.

### Built-In Safety Guards (Tested in `tests/phase6-auth-approval.test.js`)
- Lives in [`scripts/bootstrap-first-admin.mjs`](./scripts/bootstrap-first-admin.mjs) — completely outside `src/`, never bundled by Vite, and never executed in GitHub Actions.
- Refuses execution inside browsers or CI (`GITHUB_ACTIONS=true` / `CI=true`).
- Hard-locks `ALLOWED_OWNER_EMAIL = 'jagjeetsinghjani3@gmail.com'`, `ALLOWED_PROJECT_ID = 'project-mafia-d940c'`, and `ALLOWED_DATABASE_URL`.
- Refuses execution if `GOOGLE_APPLICATION_CREDENTIALS` or `FIREBASE_ADMIN_DIR` resolves inside the Git repository directory.
- Validates `--confirm-first-admin`, `--uid` (>= 10 chars, no `/` or `.`), `--username` (`/^[a-z0-9][a-z0-9_-]{2,29}$/`), `--full-name` (1–120 chars), and `auth.getUserByEmail(email).uid === --uid` with `!userRecord.disabled`.
- Checks idempotency (`status: "already_bootstrapped"`) and aborts if a *different* UID already holds `role: 'admin' && status === 'approved'` or if `--username` belongs to another UID.
- Never logs tokens, passwords, private keys, or credential file contents.

### Operator Runbook (Do NOT Execute Until Explicitly Authorized)
1. **Complete Pre-Cutover Backups & Console Checks:**
   - Export fresh external RTDB JSON (+ external `firebase auth:export` if Auth users exist) and verify integrity per [`FIREBASE_MIGRATION_GUIDE.md`](./FIREBASE_MIGRATION_GUIDE.md).
   - Confirm **Email/Password** (and **Google**) sign-in methods are enabled in Firebase Console.
2. **Create Auth User & Copy `<OWNER_UID>`:**
   - Open **Firebase Console -> Authentication -> Users -> Add user**, enter `jagjeetsinghjani3@gmail.com` with your private strong password directly in Console, and copy `<OWNER_UID>`.
3. **Prepare External Temporary Admin Tools (Strictly Outside `c:\Project Mafia`):**
   - Generate a temporary Service Account JSON key in **Firebase Console -> Project Settings -> Service accounts -> Generate new private key**, saving it **outside** the repository (e.g., `C:\secure-temp\project-mafia-sa.json`).
   - Install `firebase-admin` inside an external temp folder so root `package.json` stays untouched: `npm install --prefix C:\secure-temp\admin-tools firebase-admin`.
4. **Execute Bootstrap CLI (Before Requiring Live Web Logins):**
   ```powershell
   $env:GOOGLE_APPLICATION_CREDENTIALS="C:\secure-temp\project-mafia-sa.json"
   $env:FIREBASE_ADMIN_DIR="C:\secure-temp\admin-tools"
   node scripts/bootstrap-first-admin.mjs --confirm-first-admin --uid=<OWNER_UID> --username=jaggix --full-name="Jagjeet Singh" --link-legacy-team-id=1
   ```
5. **Verify Output & RTDB State:**
   - Confirm JSON stdout shows `"status": "bootstrapped"`, `"projectId": "project-mafia-d940c"`, `"uid": "<OWNER_UID>"`, `"username": "jaggix"`, `"teamMemberId": 1`, and `"auditLogId": "log_bootstrap_<OWNER_UID>"`.
   - Confirm in Console Realtime Database that `/users/<OWNER_UID>`, `/usernames/jaggix`, `/registrationRequests/<OWNER_UID>`, `/teamProfiles/1`, `/teamMembers/1` (with zero `pin`/`pinHash`/`pinSalt`/`password`/`passwordHash`), and `/auditLogs/log_bootstrap_<OWNER_UID>` are populated.
6. **Immediately Revoke Temporary Credentials:**
   - Delete `C:\secure-temp\project-mafia-sa.json` (and external `C:\secure-temp` temp dir when done).
   - **Delete/revoke the temporary key** in **Google Cloud Console -> IAM & Admin -> Service Accounts -> Keys**.
7. **Deploy [`database.rules.json`](./database.rules.json) & Sign In:**
   - Publish RTDB rules via Firebase Console (see [`FIREBASE_MIGRATION_GUIDE.md`](./FIREBASE_MIGRATION_GUIDE.md)), then verify `jagjeetsinghjani3@gmail.com` signs in on the portal as Approved Admin (`#dashboard` & `#team`).

---

## 2. Fallback Procedure — Manual Console Data Entry (Use Only If CLI Cannot Be Used)

> **NOTE:** Prefer **Section 1 (`bootstrap-first-admin.mjs`)** above. Manual entry does not inspect Firebase Auth flags automatically and increases human typo risk. Execute **before** deploying [`database.rules.json`](./database.rules.json) or while logged into Firebase Console with administrative RTDB privileges.

1. Create `jagjeetsinghjani3@gmail.com` in **Authentication -> Users -> Add user** and copy `<OWNER_UID>`. Note whether the Auth user's `emailVerified` status is `false` (default on Console Add User) or `true`, and note provider (`"password"` or `"google.com"`).
2. In **Firebase Console -> Realtime Database (`project-mafia-d940c-default-rtdb`) -> Data**, write these schema-compliant records (substituting `<OWNER_UID>`, `<ISO_TIMESTAMP>`, and actual Auth `authProvider` / `emailVerified` values):
   - **`/users/<OWNER_UID>`**:
     ```json
     {
       "uid": "<OWNER_UID>",
       "email": "jagjeetsinghjani3@gmail.com",
       "username": "jaggix",
       "fullName": "Jagjeet Singh",
       "name": "Jagjeet Singh",
       "authProvider": "password",
       "emailVerified": false,
       "role": "admin",
       "status": "approved",
       "teamMemberId": 1,
       "specialty": "Workshop Owner & Operations",
       "avatarColor": "#7e14ff",
       "active": true,
       "approvedBy": "<OWNER_UID>",
       "approvedAt": "<ISO_TIMESTAMP>",
       "createdAt": "<ISO_TIMESTAMP>",
       "updatedAt": "<ISO_TIMESTAMP>"
     }
     ```
   - **`/usernames/jaggix`**:
     ```json
     {
       "uid": "<OWNER_UID>",
       "email": "jagjeetsinghjani3@gmail.com"
     }
     ```
   - **`/registrationRequests/<OWNER_UID>`**:
     ```json
     {
       "uid": "<OWNER_UID>",
       "email": "jagjeetsinghjani3@gmail.com",
       "username": "jaggix",
       "fullName": "Jagjeet Singh",
       "authProvider": "password",
       "emailVerified": false,
       "status": "approved",
       "requestedRole": "admin",
       "assignedRole": "admin",
       "teamMemberId": 1,
       "reviewedBy": "<OWNER_UID>",
       "approvedBy": "<OWNER_UID>",
       "approvedAt": "<ISO_TIMESTAMP>",
       "createdAt": "<ISO_TIMESTAMP>",
       "updatedAt": "<ISO_TIMESTAMP>"
     }
     ```
   - **`/teamProfiles/1`** (publicly sanitized staff directory; **never** add `username`, `email`, `phone`, `pin`, or `password`):
     ```json
     {
       "id": 1,
       "authUid": "<OWNER_UID>",
       "name": "Jagjeet Singh",
       "role": "admin",
       "specialty": "Workshop Owner & Operations",
       "avatarColor": "#7e14ff",
       "active": true
     }
     ```
   - **`/teamMembers/1`**: Preserve non-secret historical fields on existing `teamMembers/1`, set `"id": 1`, `"authUid": "<OWNER_UID>"`, `"username": "jaggix"`, `"email": "jagjeetsinghjani3@gmail.com"`, `"name": "Jagjeet Singh"`, `"role": "admin"`, `"active": true`, and **explicitly delete all legacy credential keys**: `pin`, `pinHash`, `pinSalt`, `password`, `passwordHash` (all 5 are blocked by `database.rules.json`).
   - **`/auditLogs/log_bootstrap_<OWNER_UID>`**:
     ```json
     {
       "id": "log_bootstrap_<OWNER_UID>",
       "action": "first_admin_bootstrapped",
       "actorUid": "<OWNER_UID>",
       "actorName": "Jagjeet Singh",
       "actorEmail": "jagjeetsinghjani3@gmail.com",
       "targetUid": "<OWNER_UID>",
       "targetEmail": "jagjeetsinghjani3@gmail.com",
       "targetUsername": "jaggix",
       "targetName": "Jagjeet Singh",
       "previousRole": null,
       "newRole": "admin",
       "previousStatus": null,
       "newStatus": "approved",
       "note": "Manual Firebase Console bootstrap",
       "createdAt": "<ISO_TIMESTAMP>",
       "timestamp": "<ISO_TIMESTAMP>"
     }
     ```

---

## 3. Recovery If Bootstrap Fails

- **Precondition / Validation Abort Before Write (`GOOGLE_APPLICATION_CREDENTIALS` inside repo, missing `--confirm-first-admin`, wrong `--email`, UID mismatch, disabled Auth user, or another approved admin exists):** Zero RTDB writes occurred. Fix the precondition (or use an existing Admin's `#team` portal if another admin legitimately exists) and re-run safely.
- **Transient Network Error Mid-Command:** `db.ref().update(updates)` sends one atomic multi-path write; re-running `bootstrap-first-admin.mjs` with the same parameters recovers idempotently (`bootstrapped` or `already_bootstrapped`).
- **Corrupted / Mis-linked Manual Edit:** Use **targeted subtree restoration** from the pre-cutover RTDB backup (restoring `/users`, `/usernames`, `/registrationRequests`, `/teamProfiles/1`, `/teamMembers/1` without overwriting unrelated post-backup nodes), verify legacy credential removal, and always delete/revoke any temporary Service Account key before ending the session.
