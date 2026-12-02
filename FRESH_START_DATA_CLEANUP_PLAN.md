# Project Mafia — Fresh-Start Business Database Cleanup Plan (DRY-RUN ONLY)

> **CRITICAL SAFETY NOTICE — DRY-RUN ONLY:**  
> **Zero production Firebase records and zero user accounts have been deleted or modified.**  
> Unauthenticated probe `GET https://project-mafia-d940c-default-rtdb.asia-southeast1.firebasedatabase.app/.json?shallow=true` returned **`HTTP 401 Permission denied`**, confirming direct unauthenticated read access to production RTDB is currently blocked. Step A requires an authenticated Firebase Console JSON export before executing any cleanup after explicit user approval.

---

## 1. Exact Inventory & Keep / Delete Matrix

### A. PRESERVE (Must Remain Intact)
| Target Path / Module | Observed Count / Source | Why Preserve & Handling |
| :--- | :--- | :--- |
| **`catalog/`** | **`518` items** verified in [`src/data/catalog.json`](./src/data/catalog.json) | Master electronic component pricing catalog including `id`, `name`, `category`, `unit_price_excl_tax`, `wholesale_unit_cost`, `gst_rate`, `margin_pct`, `unit_profit`, and `pricing_notes`. Protected strictly as **Admin-only** in [`database.rules.json`](./database.rules.json). Verify count === `518` after cleanup! |
| **`projectTemplates/`** | **`18` recipes** in [`src/data/projectRecipes.js`](./src/data/projectRecipes.js) (`23` total in live RTDB backup incl. `5` custom templates) | Reusable IoT & electronics BOM blueprints (`recipe-plant-watering`, `recipe-smart-dustbin`, etc.). Keep **Admin-only**. |
| **`users/`** | Newly onboarded Firebase Auth user records | Holds authoritative `{ uid, email, username, fullName, role, status, teamMemberId }`. Bootstrap your Owner Admin record here before cleanup/cutover. |
| **`usernames/`** | Approved & active username index mappings | Minimal `{ uid, email }` sign-in resolver keys (`^[a-z0-9][a-z0-9_-]{2,29}$`). Remove only synthetic/test handles; keep real user mappings intact. |
| **`registrationRequests/`** | Pending/reviewed account requests | Keep active pending or approved staff history cleanly linked to `/users/{uid}`. |
| **`auditLogs/`** | Admin account approval & security log | Append-only immutable trail (`!data.exists()` write rule). Preserve production audit history; delete only non-production QA test entries before live launch if desired via initial Console cutover. |
| **`system/freshStart`** | Boolean flag (`true`) | Set `system/freshStart = true` so `checkAndSeedDatabase()` in [`src/main.js`](./src/main.js) **never** re-populates the old demo orders (`37` projects, `40` materials, `7` porter batches) when operational stores are `0`. |

### B. DELETE AFTER BACKUP & EXPLICIT APPROVAL (Sample / Legacy Test Data)
| Target RTDB Path | Live Snapshot / Historical Footprint | Reason for Deletion |
| :--- | :--- | :--- |
| `projectOrders/` | `82` backed-up orders (`37` seed + QA/historical entries) | Clear demo/test projects for a clean business start. |
| `materialOrders/` | `104` backed-up orders (`40` seed + QA/historical entries) | Clear demo/test procurement logs. |
| `porterBatches/` | `8` backed-up LOTs (`7` seed + entries) | Clear demo delivery batches & split charges. |
| `assignmentOrders/` | Historical / QA creative & assignment orders | Clear test black-book / report / poster orders. |
| `workTasks/` | Task cards linked to deleted test orders | Prevent orphan task references to wiped projects/assignments. |
| `staffExpenses/` | Test expense & reimbursement claims | Clear synthetic claims and old numeric `workerId` ledger entries. |
| `customers/` | `55` backed-up contacts | Rebuild clean directory automatically from real customer orders. |
| `invoices/` | `51` backed-up invoices & stubs | Start invoice numbering fresh without test invoices. |
| `orderIndex/` | Derived sanitized task/expense order picker index | Rebuild cleanly (`0` entries initially) as real projects & assignments are created. |
| `teamMembers/` & `teamProfiles/` (Legacy pre-Auth entries ONLY) | Legacy hardcoded staff profiles containing old `pin` / `pinHash` / `pinSalt` (`admin`, `rahul`, `priya` seeded with default `'1234'`) | Scrub all unlinked legacy credential fields (`pin`, `pinHash`, `pinSalt`, `password`, `passwordHash`) cleanly; link retained staff via Admin approval / `--link-legacy-team-id` (which strips legacy credentials automatically) or remove obsolete entries. |

---

## 2. Browser / IndexedDB Cache Cleanup (All Admin & Worker Devices)

After production RTDB cleanup is approved and executed, clear stale local offline caches once on each browser/device before signing in fresh:
1. Click **Sign Out** (which triggers `clearSensitiveSessionData()` in [`src/db.js`](./src/db.js) to clear cached stores, `_trash`, and `_authMeta`).
2. Or in Chrome DevTools -> **Application** -> **Storage** -> **Clear site data** (wipes `project-mafia-offline-db`, `_syncQueue`, `localStorage`, and caches cleanly), or open DevTools Console and run:
   ```js
   indexedDB.deleteDatabase('project-mafia-offline-db');
   localStorage.removeItem('pm_auth_user');
   localStorage.removeItem('firebase:previous_websocket_failure');
   ```

---

## 3. Safe 4-Step Execution Procedure (DO NOT RUN WITHOUT USER APPROVAL)

1. **Step A — Fresh External Backups (RTDB & Auth Separately — Mandatory First Step):**
   - Export full RTDB JSON **outside** `c:\Project Mafia` via **Firebase Console -> Realtime Database (`project-mafia-d940c-default-rtdb`) -> `⋮` -> Export JSON** (`C:\Users\Acer\Backups\project-mafia\project-mafia-rtdb-YYYYMMDD-HHMMSS.json`), and separately export Firebase Auth accounts externally (`firebase auth:export`) if Auth users exist.
   - Verify byte size, valid JSON, key/catalog counts, export timestamp, project/database identity, and SHA-256 checksum locally without printing customer PII or secrets.
2. **Step B — Confirm Inventory & Owner Bootstrap:**
   - Verify the exported RTDB backup preserves valid `catalog` (`518` items) and `projectTemplates` (`18` core recipes / `23` total incl. `5` custom templates), and confirm your Owner Admin is provisioned via [`scripts/bootstrap-first-admin.mjs`](./scripts/bootstrap-first-admin.mjs) (`--link-legacy-team-id=1`).
3. **Step C — Surgical Wipe (Explicit Approval Gate):**
   - Remove ONLY the 9 transactional/derived nodes listed in Section 1B (`projectOrders`, `materialOrders`, `porterBatches`, `assignmentOrders`, `workTasks`, `staffExpenses`, `customers`, `invoices`, `orderIndex`) + unlinked obsolete legacy PIN-based `teamMembers`/`teamProfiles` entries (preserving `/users`, `/usernames`, `/registrationRequests`, `/auditLogs`, `/catalog`, `/projectTemplates`, and linked Owner `teamMembers/1` / `teamProfiles/1` with legacy credentials scrubbed).
   - Set `/system/freshStart: true` and confirm [`database.rules.json`](./database.rules.json) is published via Firebase Console -> Realtime Database -> Rules.
4. **Step D — Post-Cleanup Verification & Rollback Strategy:**
   - Sign in as Admin -> verify **Catalog** autocomplete still shows all **`518`** components with wholesale/GST/margin values intact, **Project Templates** shows the preserved blueprints without losing custom templates, and operational dashboards start cleanly at **`0`** without re-seeding sample orders.
   - **Rollback:** Prefer **targeted subtree restoration** (importing only affected paths such as `/catalog`, `/projectTemplates`, or `/teamMembers`) because a root-level Firebase Console **Import JSON** overwrites the full database and erases any writes created after the backup timestamp.
