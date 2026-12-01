# Project Mafia — Final Security Review

**Review Date:** 2026-12-01  
**Branch / Target:** `remediation/audit-fixes` + uncommitted Phase 4 working tree (`c:\Project Mafia`)  
**Scope:** Application XSS/DOM safety, RBAC, Authentication (`src/auth.js`), CSP (`index.html`), Firebase RTDB transport & Security Rules (`database.rules.json`), Secret/History Exposure, and Runtime Dependency Audit.

---

## 1. Security Posture Summary

| Security Control / Surface | Verification Basis | Current Status | Finding ID(s) |
| :--- | :--- | :--- | :--- |
| **Server-Side Authentication & RTDB Access Enforcement** | Static Code & Rule Inspection | **CRITICAL GAP (Deferred Cutover)** | `PRA-CRIT-01` |
| **Proposed `database.rules.json` Least-Privilege & Schema Validation** | Static Inspection (`database.rules.json:1-64`); Emulator blocked on JDK 17 | **HIGH GAP (Unverified on Emulator)** | `PRA-HIGH-03` |
| **Content Security Policy vs Firebase `.lp` Long-Polling** | Real Chrome Execution (`task-2182`, `task-2563`) | **HIGH GAP** | `PRA-HIGH-02` |
| **PIN Hashing (`sha256$<salt>$<hash>`) & Brute-Force Lockout** | Automated Vitest (`phase1-security.test.js`) + Real Chrome Login | **VERIFIED** (Client-side; bootstrap fallback `1234` still noted in `PRA-CRIT-01`) | `PRA-CRIT-01` |
| **Client RBAC & Worker Financial/PII Isolation** | Real Chrome E2E (`task-2552`) + Vitest | **VERIFIED** (UI/client store layer only; server layer pending `PRA-CRIT-01`) | `—` |
| **XSS Prevention (`escapeHtml`, `sanitizeUrl`, `sanitizeCssColor`)** | Automated Vitest (`phase1-security.test.js`) + Real Chrome | **VERIFIED** | `—` |
| **Logout Sensitive Local Cache Wipe** | Real Chrome IndexedDB Inspection (`task-2552`) | **VERIFIED** (`0` records across 7 stores after logout) | `—` |
| **Git Secrets / Seed PII History & Dependencies** | `git log --all -S`, `npm run audit:ci` (`task-2582`) | **MEDIUM** | `PRA-MED-02`, `PRA-MED-03` |

---

## 2. Security Findings & Detailed Evidence

### `PRA-CRIT-01` — Production Firebase Authentication & RTDB Rules Remain Unenforced on Backend
- **Severity:** `CRITICAL`
- **Affected File / Component:** `src/auth.js`, `src/firebase.js`, `src/main.js`, Production RTDB `project-mafia-d940c`
- **Description:** Production authentication still relies on client-side PIN verification against `/teamMembers` and `localStorage.pm_auth_user`; `firebase/auth` is unimported in `src/`, `/users/$uid` and `/orderIndex` are unpopulated, and `database.rules.json` has not been deployed. `src/auth.js:22` also defaults bootstrap PIN to `VITE_BOOTSTRAP_ADMIN_PIN || '1234'` if `/teamMembers` is empty.
- **Technical Root Cause:** Deliberate postponement of Firebase Auth cutover until post-verification deployment stage (`FIREBASE_MIGRATION_GUIDE.md`).
- **Real-World Impact:** Direct HTTP/WebSocket access to the RTDB endpoint or client `localStorage` tampering bypasses client RBAC until server auth & rules are live.
- **Evidence:** Direct inspection of `src/auth.js:1-401`, `src/firebase.js:1-270`, `database.rules.json:1-64`.
- **Reproduction Steps:** Inspect `localStorage` or send REST `GET` requests to the public RTDB URL without an Auth token.
- **Recommended Remediation:** Harden `database.rules.json` per `PRA-HIGH-03`, provision Firebase Auth users (`admin` + workers), populate `/users/$uid` & `/orderIndex`, remove `'1234'` bootstrap default in production builds, and deploy rules after Java 21 emulator validation.
- **Verification Status:** `OPEN` (Postponed per release instruction).

---

### `PRA-HIGH-02` — Content Security Policy (`index.html:6`) Collides With Firebase RTDB `.lp` Long-Polling Fallback
- **Severity:** `HIGH`
- **Affected File / Component:** `index.html:6`, Firebase RTDB transport layer
- **Description:** `index.html:6` configures `script-src 'self'`, which rejects `<script src="https://project-mafia-d940c-default-rtdb.asia-southeast1.firebasedatabase.app/.lp?...">` whenever Firebase RTDB falls back from WebSocket (`wss://`) to JSONP long-polling (`.lp`). Worse, once WebSocket fails once, Firebase persists `firebase:previous_websocket_failure` in `localStorage`, causing subsequent boots to also attempt `.lp` and fail CSP.
- **Technical Root Cause:** Firebase RTDB's legacy browser long-polling implementation relies on cross-origin `<script>` tag JSONP execution (`/.lp`), incompatible with strict `script-src 'self'`.
- **Real-World Impact:** Clients behind corporate firewalls/proxies or experiencing transient WS disconnects suffer repeated CSP violations (`29` console errors observed in `task-2563`) and bricked startup on reload until `localStorage` is cleared.
- **Evidence:** Chrome console CSP violations captured verbatim in `steps/2563/output.txt:6-37,278-307` and initial probe `task-2182`.
- **Reproduction Steps:** Connect cleanly -> drop/abort WebSocket -> restore network -> reload page -> observe `script-src 'self'` violations for `.lp?start=t...` and blank unhydrated screen (`hash: ''`, `badgeProjects: '0'`).
- **Recommended Remediation:** Address both transport stability and CSP policy intentionally: add offline/connection timeouts (`PRA-CRIT-02`), prevent persistent fallback lock (clear stale `firebase:previous_websocket_failure` or evaluate scoping `script-src` strictly to the dedicated RTDB host if long-polling fallback must remain supported vs forcing WS-only transport).
- **Verification Status:** `OPEN`.

---

### `PRA-HIGH-03` — Privilege & Schema Validation Gaps in Staged `database.rules.json` + Unexecuted Emulator Tests
- **Severity:** `HIGH`
- **Affected File / Component:** `database.rules.json:12,16,20,54,60`
- **Description:** Static security review of `database.rules.json` revealed four authorization/validation weaknesses, and live Firebase RTDB Emulator verification could not run due to JVM version constraint (`OpenJDK 17.0.19` vs required Java >= 21 in `firebase-tools@15.19.0`):
  1. **`teamMembers` (`line 12`):** `.read: "auth != null"` lets any signed-in worker read all team records (including any `pin` or salted `pinHash` stored under `/teamMembers`).
  2. **`catalog` & `projectTemplates` (`lines 16,20`):** `.read: "auth != null"` exposes wholesale supplier rates (`wholesale_unit_cost`), margins (`margin_pct`, `unit_profit`), and pricing (`defaultPayment`) to workers.
  3. **`workTasks/$taskId` (`line 54`):** Worker `.write` checks `assignedAuthUid === auth.uid` and `assignedToId` immutability only — does NOT constrain writable fields, permitting a worker to modify `title`, `description`, `adminNotes`, `priority`, `projectId`, or `assignmentId`.
  4. **`staffExpenses/$expenseId` (`line 60`):** Repeats `newData.child('authUid').val() === auth.uid && newData.child('status').val() === 'pending'` twice and has no `.validate` rule enforcing numeric `amount > 0`, valid `expenseType`, or string bounds.
- **Technical Root Cause:** Drafted rules focused on path ownership without separate public-profile vs credential nodes or per-field `.validate` schemas; local workstation lacks JDK 21 to execute `@firebase/rules-unit-testing`.
- **Real-World Impact:** Post-cutover workers with valid Firebase Auth tokens could query wholesale costs/margins via SDK or overwrite admin task briefs/priorities directly against RTDB.
- **Evidence:** Direct file read of `database.rules.json:1-64`; `task-2166` CLI failure (`Error: firebase-tools no longer supports Java version before 21`).
- **Reproduction Steps:** Inspect `database.rules.json:12,16,20,54,60` directly; run `npx firebase emulators:exec --only database ...` on Java 17 -> exits immediately.
- **Recommended Remediation:**
  - Restrict `/teamMembers` admin/owner read or extract public display names into `/teamProfiles` (with zero PIN hashes).
  - Restrict `/catalog` and `/projectTemplates` `.read` to Admins (or expose a non-financial `/catalogPublic` without wholesale cost).
  - Lock `workTasks/$taskId` worker `.write` per-child (`status`, `deliverableLink`, `workerNotes`, `comments`, `updatedAt`) and ensure `.validate` rejects `status === 'completed'` by non-admin.
  - Deduplicate `staffExpenses` rule and add `.validate` (`amount > 0`, `description.length <= 1000`, valid `status`/`expenseType`).
  - Run automated `@firebase/rules-unit-testing` suite under JDK 21 before production cutover.
- **Verification Status:** `OPEN` (Static review complete; Emulator execution `BLOCKED_ENV`).

---

### `PRA-MED-02` — Historical Seed PII & Public Firebase Web Config in Git History
- **Severity:** `MEDIUM`
- **Affected File / Component:** `src/firebase.js:22-31`, historical commits `dc32f87`..`fd52397` / `6e2b424`, current uncommitted working tree
- **Description:** Working directory holds zero `.env` secrets (`.env*` gitignored; `.env.example` clean), while `src/firebase.js:23-31` still retains fallback Firebase web config (`apiKey: "AIzaSy..."`, `projectId: "project-mafia-d940c"`), and earlier commits retain unhashed legacy seed client PII (`src/seedData.js`).
- **Technical Root Cause:** Client-side Firebase web config identifiers are public by design, while historical repo commits captured early development seed datasets.
- **Real-World Impact:** Publicizing Git history would expose historical customer seed records (`src/seedData.js`) and legacy PIN test strings; Firebase Web `apiKey` itself grants zero RTDB bypass once Security Rules (`PRA-CRIT-01`) are enforced.
- **Evidence:** `git log --all -S "AIzaSy"`, `git log --all -S "pinHash"`, `git status -s` (`task-2582`).
- **Recommended Remediation:** Keep repository private (or rewrite history only via coordinated `git filter-repo` if open-sourced), require `.env` build variables in CI without production defaults if moving to multi-environment builds.
- **Verification Status:** `OPEN`.

---

### `PRA-MED-03` — Upstream Transitive Dependency Advisories (`@firebase/firestore` -> `@grpc/grpc-js`)
- **Severity:** `MEDIUM`
- **Affected File / Component:** `package.json` (`firebase@13.1.0`), `scripts/audit-check.mjs`
- **Description:** `npm audit` reports `4` high-severity transitive advisories in `@firebase/firestore`, `@firebase/firestore-compat`, `@grpc/grpc-js`, and `firebase`. `scripts/audit-check.mjs` explicitly allowlists only these 4 unused Firestore/gRPC packages and passes with `0` critical and `0` unallowlisted high runtime vulnerabilities.
- **Technical Root Cause:** Umbrella `firebase@13.1.0` package depends on `@firebase/firestore` even though the app uses only `firebase/app` and `firebase/database`.
- **Real-World Impact:** Negligible browser exposure today since `@firebase/firestore` and `@grpc/grpc-js` are excluded from `dist/assets/`, but upstream updates should be monitored.
- **Evidence:** `npm run audit:ci` output (`task-2582`).
- **Recommended Remediation:** Periodically update `firebase` when upstream patches `@grpc/grpc-js`; retain strict `audit:ci` gate on `0` unallowlisted high/critical runtime advisories.
- **Verification Status:** `OPEN` (Mitigated by CI gate).

---

## 3. Verified Security Controls (Tested & Passed)

1. **Client RBAC Enforcement (`VERIFIED` in Real Chrome, `task-2552`):** Signing in as newly created `Synth Worker One` hid `.topbar-search`, `#btn-notifications`, `#btn-quick-add`, forced hash navigation `#dashboard` -> `#tasks`, and omitted customer phone/PII from `#log-expense-form` `#project-link-group`.
2. **Confidential IndexedDB Cleanup on Logout (`VERIFIED` in Real Chrome, `task-2552`):** Clicking `#btn-logout` reduced `projectOrders`, `materialOrders`, `assignmentOrders`, `porterBatches`, `customers`, `invoices`, and `staffExpenses` in IndexedDB to `0` (`postLogoutSensitiveStoreCounts`).
3. **XSS & URL Protocol Sanitization (`VERIFIED` via Vitest `phase1-security.test.js`, `task-2582`):** `escapeHtml()`, `sanitizeUrl()` (`javascript:` URLs blocked on deliverables/receipts), `sanitizeCssColor()`, and toast/confirm rendering passed 14 security tests.
4. **PIN Hashing & Rate Limiting (`VERIFIED` via Vitest + Real Chrome):** Default/new members store `sha256$<salt>$<hex>`; incorrect PIN triggers lockout after 5 attempts (`phase1-security.test.js`); Chrome rejected wrong PINs and authenticated SHA-256 salted workers cleanly.
