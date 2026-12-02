# Project Mafia — Administrator Account Approval & Access Guide

This guide explains how administrators review new user registrations, assign roles, link legacy staff records, disable/reactivate access, and inspect security audit logs in **Team & Access Control** (`#team`).

> **Security Guarantee:** Staff set their own passwords during **Create Account** via Firebase Authentication. Passwords are never saved to RTDB or IndexedDB, never transmitted to admins, and never recoverable or visible in the admin panel.

---

## 1. Account Status Lifecycle

Every self-registered user goes through the following authoritative server-backed states:

- **`pending` (Default on registration):** User has a valid Firebase Auth login, but cannot load any business screens, IndexedDB caches, tasks, or sanitized indexes. They see the **Pending Admin Approval** screen.
- **`approved`:** Admin has reviewed the user and explicitly assigned either `worker` or `admin` role. Access opens immediately on next refresh or live status sync.
- **`rejected`:** Admin rejected the request. The applicant sees a clean **Account Request Not Approved** message without exposing any internal admin remarks. Admins may later approve a rejected user if needed.
- **`disabled`:** Access revoked immediately. Any active or persisted browser session is redirected to **Account Access Disabled** and cached operational stores are cleared. Admins can reactivate disabled accounts cleanly without requiring re-registration.

---

## 2. Registration Scenarios & Account Identity Verification

Administrators see each applicant's **Email Address**, verified status pill (`Google Verified`, `Email Verified`, or `Unverified Email`), self-chosen `@username`, and Full Name in **Team & Access**. Handle all four registration cases as follows:

1. **New Email & Password Registration:**
   - User creates an account (`status: "pending"`). Firebase sends an email verification link automatically (applicant can click **Resend Verification Email** on the Pending screen).
   - If the applicant still shows **`Unverified Email`**, ask them to click the verification link and hit **Refresh Status**, OR verify out-of-band before approval. The approval modal requires checking the explicit identity-confirmation checkbox before granting access to an unverified email account.
   - **Never rely solely on self-entered Display Name or `@username`** to identify an applicant — always confirm the **Email** address shown in the approval row/modal.
2. **New Google Sign-In Account:**
   - Google authenticates the user and supplies a verified email (`Google Verified`). First-time Google users are routed to **Complete Registration** (`#auth-google-onboarding`) to pick a unique `@username`, then enter `pending` approval just like email signups (never auto-approved).
3. **Existing Email/Password User Signing In with Google (Same Email):**
   - With Firebase Auth's default **One account per email address** setting enabled, Firebase raises `auth/account-exists-with-different-credential`. The sign-in screen prompts the user to sign in with their original Email & Password so duplicate profiles cannot be created.
4. **Existing Google User Using Create Account / Password Recovery:**
   - Attempting Email/Password signup on an existing Google email triggers `auth/email-already-in-use` and directs the user back to existing sign-in/Google sign-in without overwriting `/users/{uid}`, roles, or linked team profiles.

---

## 3. Reviewing & Approving Requests

1. Sign in with an approved **Admin** account and open **Team & Access** (`#team`) in the sidebar.
   - An amber count badge on **Team & Access** indicates pending requests awaiting action.
2. Locate **Account Requests & User Access** and use the status pills (`Pending`, `Approved`, `Rejected`, `Disabled`, `All`).
3. Click **Approve** on a pending or rejected user:
   - Confirm the applicant's **Verified Email** and badge (`Google Verified` / `Email Verified` / `Unverified Email`). If unverified, check the confirmation checkbox only after verifying identity directly with your team member.
   - **Assigned Access Role (Required):** Choose **Worker / Staff (`worker`)** (access restricted strictly to assigned Work Portal tasks and own expense claims) or **Administrator (`admin`)** (full business management, financial records, invoices, catalog, and user approvals).
   - **Link to Existing Legacy Staff Profile (Optional):** If migrating an existing workshop worker who already has historical `workTasks` or `staffExpenses` linked to a numeric legacy `teamMembers` ID (e.g., Rahul / Priya), select their legacy profile so continuity is preserved. Linking automatically scrubs any legacy `pin`, `pinHash`, `pinSalt`, `password`, and `passwordHash` fields. Otherwise leave on *"Create / Link Own Staff Profile"*.
   - **Specialty / Department:** Optional display specialty shown in task assignment dropdowns.
   - **Internal Audit Note:** Optional note recorded strictly in the Admin-only Audit Log.
4. Click **Approve & Grant Access**. This atomically updates `/users/{uid}`, `/registrationRequests/{uid}`, `/teamProfiles/{memberId}`, `/teamMembers`, and appends an immutable entry in `/auditLogs`.

---

## 4. Rejecting, Changing Roles, Disabling & Reactivating

- **Reject Request:** Click **Reject** on a pending user and optionally add an **Internal Audit Note** (for example, *"Duplicate request"* or *"Unrecognized email"*). The internal note stays strictly in Admin-only `/auditLogs` and is **never** sent to `/users/{uid}` or shown to the applicant.
- **Change Role (`worker <-> admin`):** On any **Approved** account (other than your own active admin session), click **Change Role**, pick the new role, optionally add a note, and confirm.
- **Disable Account:** Click **Disable** on an **Approved** user (other than your own active admin session) to revoke access immediately. Disabled users cannot read business data or flush sync queues.
- **Reactivate Account:** Filter to **Disabled**, click **Reactivate**, verify email confirmation if still unverified, choose the role to grant (`worker` or `admin`), and save.

---

## 5. Safety Guards & Audit Accountability

- **Self-Lockout Prevention:** Administrators are prevented in both the UI and [`src/auth.js`](./src/auth.js) from rejecting, disabling, or demoting their own currently signed-in account.
- **Append-Only Audit Trail:** Every approval, rejection, role change, disable, and reactivation creates a timestamped entry in **Access & Approval Audit Log** (`/auditLogs`) recording actor UID/name, target account, status/role transition, and internal remark. RTDB security rules block edits or deletions on existing `/auditLogs` entries even by admins.
- **Staff Directory & Legacy Credential Cleanup (`AUD-7C-LOW-03`):** Use **Workshop Staff Roster** to edit non-secret display metadata (Name, Specialty, Badge Color, Roster Active flag). Do not store PINs or passwords anywhere in staff profiles; any unlinked pre-cutover `teamMembers` entries retaining legacy `pin`, `pinHash`, or `pinSalt` fields must either be linked via Admin approval / `--link-legacy-team-id` or removed/scrubbed during the approved [`FRESH_START_DATA_CLEANUP_PLAN.md`](./FRESH_START_DATA_CLEANUP_PLAN.md) cutover.
