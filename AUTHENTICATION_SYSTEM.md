# Project Mafia — Authentication, Account Approval & Role Architecture

**Status:** Implemented & verified locally (awaiting user approval before deploying rules or enabling production Firebase Auth changes).  
**Key Modules:** [`src/auth.js`](./src/auth.js), [`src/firebase.js`](./src/firebase.js), [`src/sessionStore.js`](./src/sessionStore.js), [`src/db.js`](./src/db.js), [`src/main.js`](./src/main.js), [`src/pages/login.js`](./src/pages/login.js), [`src/pages/team.js`](./src/pages/team.js), [`src/pages/workPortal.js`](./src/pages/workPortal.js), [`database.rules.json`](./database.rules.json).

---

## 1. Authentication Entry Experience (`src/pages/login.js`)

The legacy staff profile-selector cards, quick PIN keypad, and hardcoded default `'1234'` PIN have been completely removed. Unauthenticated users see only the **Project Mafia Account Portal** (`#login-overlay-root`) while `#app` remains hidden and unhydrated:

1. **Sign In:**
   - Single **Email Address** (or **Email Address or Username** when `VITE_USERNAME_LOOKUP_URL` trusted backend resolver is configured) + **Password** input with Show/Hide eye toggle (`aria-label`), Forgot Password link, non-enumerating errors, and client throttling after 5 failed attempts (`getLockoutRemainingMs`).
   - Direct client-side unauthenticated RTDB reads of `/usernames/*` are **disabled** (`database.rules.json` restricts `/usernames/$username/.read` to self or approved admin) so emails and UIDs cannot be harvested by unauthenticated callers. Username sign-in operates via a trusted server-side lookup endpoint (`VITE_USERNAME_LOOKUP_URL`, e.g., Firebase Cloud Function + App Check + rate limit) documented in [`FIREBASE_MIGRATION_GUIDE.md`](./FIREBASE_MIGRATION_GUIDE.md).
2. **Create Account & Google Sign-In:**
   - **Email/Password Registration:** Captures Full Name (`2-80` chars), Username (`/^[a-z0-9][a-z0-9_-]{2,29}$/` — normalized lowercase, rejecting periods `.` for Firebase key safety), Email Address, Password (`>= 8` chars, at least 1 letter + 1 number/symbol, live strength bar), and Confirm Password.
   - **Email Verification:** Immediately dispatches `sendEmailVerification()` upon successful registration so administrators can confirm email ownership via the `Email Verified` / `Unverified Email` badge in **Team & Access**. Users on the **Pending Admin Approval** screen can click **Resend Verification Email** or **Refresh Status** (which calls `fbUser.reload()` and syncs `emailVerified: true` to `/users/{uid}` and `/registrationRequests/{uid}` only when `auth.token.email_verified === true`).
   - **Google Sign-In (`GoogleAuthProvider`):** Supports popup auth with automatic redirect fallback (`signInWithRedirect` + startup `getRedirectResult()` handling). New Google users enter the mandatory **Complete Registration** username onboarding screen (`#auth-google-onboarding`, protected against redundant auth-listener wipes via `data-onboarding-uid`), claim a unique username, and enter the same `pending` approval queue (never auto-approved). When a redirect completes without a session and without an error (e.g. blocked browser storage), `initAuthSession()` displays an explicit retry notice.
   - **Atomic Multi-Path Claim:** Writes `/users/{uid}` (`status: "pending"`, no `role`), `/usernames/{normalizedUsername}` (`{ uid, email }`), and `/registrationRequests/{uid}` (`status: "pending"`). RTDB rules require `auth.token.email != null`, case-insensitive normalized email matching (`.toLowerCase()`), and disallow client-spoofed `emailVerified: true` when `auth.token.email_verified` is false.
   - **Rollback Guard:** If the multi-path RTDB write fails on Email/Password signup (e.g., duplicate username conflict), `firebaseDeleteCurrentAuthUser()` deletes the partial Auth user cleanly so no orphaned account remains.
3. **Forgot Password:**
   - Calls `sendPasswordResetEmail()` with uniform non-enumerating confirmation feedback (accepts email directly in static mode, or email/username when `VITE_USERNAME_LOOKUP_URL` is configured).
4. **Account Status Screen (`pending`, `rejected`, `disabled`):**
   - Users whose authoritative `/users/{uid}` status is not `"approved"` cannot enter `#app` or hydrate operational IndexedDB stores.
   - Displays status badge, account summary (name, `@username`, email, Email Verification status), **Resend Verification Email** (for unverified pending Email/Password users), **Refresh Status** (`recheckCurrentAccountStatus()`), and **Sign Out** (`logout()`).
   - Internal admin rejection notes are never stored on `/users/{uid}` or `/registrationRequests/{uid}` and never shown to applicants.

---

## 2. Session Persistence, Authoritative Checks & Live Revocation

- **Firebase Auth Persistence:** Uses `browserLocalPersistence` via `ensureAuthPersistence()`, surviving page reloads and browser restarts.
- **No Unverified `localStorage` Trust:** `localStorage.pm_auth_user` is scrubbed on boot/logout and never read or trusted for identity, role, or status (`getCurrentUser()` reads strictly from in-memory [`src/sessionStore.js`](./src/sessionStore.js)).
- **Authoritative Status & Role Recheck:** `initAuthSession()` waits for persisted Firebase Auth state (`waitForInitialAuthUser`), queries `/users/{uid}`, and admits entry **only** when `status === 'approved'` and `role` is `'admin'` or `'worker'`.
  - When genuinely offline for an already-approved user, `_authMeta` in IndexedDB (`keyPath: 'uid'`) restores only the matching approved UID's metadata and re-verifies against RTDB immediately upon `'online'` reconnect (`recheckCurrentAccountStatus()`).
- **Real-Time Revocation:** `attachUserStatusWatcher()` subscribes live to `/users/{uid}`. If an Admin disables a user or changes their role, the live listener clears local sensitive stores and immediately redirects the session to the status screen or updated role UI.

---

## 3. Data Privacy, Role Isolation & Offline Queue Segregation

| Capability / Path | Unauthenticated / Pending / Rejected / Disabled | Approved `worker` | Approved `admin` |
| :--- | :---: | :---: | :---: |
| `/users/{uid}` (own status only) | Own record read only | Own record read only | Full read/write (`users/`) |
| `/usernames/{normalized}` | Denied (cannot enumerate or leak emails unauthenticated) | Own username key read only (`uid === auth.uid`) | Full Admin read/write + cleanup |
| `/registrationRequests` | Own record create/read (`pending`) | Own record read only | Full review (`pending`/`approved`/`rejected`/`disabled`) |
| `/auditLogs` | Denied | Denied | Append-only create (`actorUid === auth.uid`) + read (edits/deletes denied) |
| `/teamProfiles`, `/orderIndex` | Denied | Read sanitized summaries (no phones/emails/money/PINs) | Full read/write synced from `teamMembers` & orders |
| `/workTasks` | Denied | Query-scoped read (`assignedAuthUid == auth.uid`); update status (`in_progress`/`review`), `workerNotes`, `deliverableLink` only | Full CRUD & task completion approval (`completed`) |
| `/staffExpenses` | Denied | Query-scoped read/write (`authUid == auth.uid && status == "pending"`) | Full read + settlement (`reimbursed`) |
| `/catalog` (518 items incl. `wholesale_unit_cost`, `margin_pct`, `unit_profit`), `/projectTemplates`, `/projectOrders`, `/assignmentOrders`, `/materialOrders`, `/porterBatches`, `/customers`, `/invoices`, `/teamMembers` | Denied | Denied | Full Admin CRUD |

- **Cross-User Cache Isolation (`src/db.js`):** Signing out (`logout()`) or switching accounts triggers `clearSensitiveSessionData()`, wiping all `ALL_SYNC_STORES`, `_trash`, `_authMeta`, and in-memory caches.
- **Offline Access, Cache Lifetime & Revocation Policy (`AUD-7C-LOW-05`):**
  - **No Arbitrary Time-Based Expiry:** Project Mafia supports workshop floor and delivery operations under intermittent or extended offline connectivity. An arbitrary offline TTL (e.g., expiring local access after N hours offline) is intentionally avoided because it would abruptly lock out field staff before pending offline work can sync.
  - **Strict Compensating Controls:**
    1. `_authMeta` restores offline access **only** when a valid Firebase Auth persisted session already exists for that **exact UID** (`String(cachedMeta.uid) === String(fbUser.uid)`), the cached profile is already `approved` with role `admin` or `worker`, and cloud verification failed strictly due to offline/network timeout. Unauthenticated, `pending`, `rejected`, `disabled`, and `needs_username` states are never admitted offline.
    2. On network reconnect (`online` event / `recheckCurrentAccountStatus()`) or live RTDB `/users/{uid}` changes, `attachUserStatusWatcher()` immediately revokes disabled/rejected access, applies role downgrades, and wipes cached stores (`clearSensitiveSessionData()`).
    3. Switching accounts or signing out explicitly (`logout()`) clears operational stores, `_trash`, and `_authMeta`. Users operating on shared devices must explicitly **Sign Out** when finishing a shift.
- **Per-UID `_syncQueue` Isolation & Poison-Pill Quarantine (`src/db.js`, `DB_VERSION = 5`):**
  - Every offline mutation requires a non-empty string `ownerUid`. `getPendingSyncQueue()`, `overlayPendingSyncQueue()`, `queueOfflineAction()`, `clearStore()`, and `flushOfflineQueue()` strictly match `normalizeQueueOwnerUid(entry.ownerUid) === activeUid` — missing, malformed, or cross-user `ownerUid` entries are **never** overlaid or flushed into the current user's session.
  - Legacy unowned entries and permanently rejected server errors (`PERMISSION_DENIED`, `unauthenticated`, `invalid-argument`, disallowed store for downgraded role) are moved cleanly to IndexedDB `_syncQueueQuarantine` via `quarantineSyncQueueEntry()` so poisoned items neither apply silently nor block subsequent valid queued writes from flushing.
