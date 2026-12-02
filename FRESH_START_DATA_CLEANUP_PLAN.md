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
| **`projectTemplates/`** | **`18` recipes** verified in [`src/data/projectRecipes.js`](./src/data/projectRecipes.js) | Reusable IoT & electronics BOM blueprints (`recipe-plant-watering`, `recipe-smart-dustbin`, etc.). Keep **Admin-only**. |
| **`users/`** | Newly onboarded Firebase Auth user records | Holds authoritative `{ uid, email, username, fullName, role, status, teamMemberId }`. Bootstrap your Owner Admin record here before cleanup/cutover. |
| **`usernames/`** | Approved & active username index mappings | Minimal `{ uid, email }` sign-in resolver keys (`^[a-z0-9][a-z0-9_-]{2,29}$`). Remove only synthetic/test handles; keep real user mappings intact. |
| **`registrationRequests/`** | Pending/reviewed account requests | Keep active pending or approved staff history cleanly linked to `/users/{uid}`. |
| **`auditLogs/`** | Admin account approval & security log | Append-only immutable trail (`!data.exists()` write rule). Preserve production audit history; delete only non-production QA test entries before live launch if desired via initial Console cutover. |
| **`system/freshStart`** | Boolean flag (`true`) | Set `system/freshStart = true` so `checkAndSeedDatabase()` in [`src/main.js`](./src/main.js) **never** re-populates the old demo orders (`37` projects, `40` materials, `7` porter batches) when operational stores are `0`. |

### B. DELETE AFTER BACKUP & EXPLICIT APPROVAL (Sample / Legacy Test Data)
| Target RTDB Path | Historical Seed / Test Footprint | Reason for Deletion |
| :--- | :--- | :--- |
| `projectOrders/` | `37` historical sample orders + QA entries | Clear demo/test projects for a clean business start. |
| `materialOrders/` | `40` historical sample orders + QA entries | Clear demo/test procurement logs. |
| `porterBatches/` | `7` historical delivery LOTs (`LOT-01`.. etc.) | Clear demo delivery batches & split charges. |
| `assignmentOrders/` | Historical / QA creative & assignment orders | Clear test black-book / report / poster orders. |
| `workTasks/` | Task cards linked to deleted test orders | Prevent orphan task references to wiped projects/assignments. |
| `staffExpenses/` | Test expense & reimbursement claims | Clear synthetic claims and old numeric `workerId` ledger entries. |
| `customers/` | Test & auto-extracted sample contacts | Rebuild clean directory automatically from real customer orders. |
| `invoices/` | Historical test invoices & sequential preview stubs | Start invoice numbering fresh without test invoices. |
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

1. **Step A — Full Export Backup (Mandatory First Step):**
   - Open **Firebase Console -> Realtime Database (`project-mafia-d940c`) -> `⋮` -> Export JSON** and download a complete snapshot (`project-mafia-backup-YYYY-MM-DD.json`).
   - Also export via Admin **Import / Export -> Full Backup (JSON)** inside the live app for secondary local verification (`11` core stores).
2. **Step B — Confirm Inventory & Owner Bootstrap:**
   - Verify the exported backup contains valid `catalog` (`518` items) and `projectTemplates` (`18` items), and confirm your Owner **Firebase Auth** account UID is ready.
3. **Step C — Surgical Wipe (Explicit Approval Gate):**
   - Remove ONLY the 9 transactional/derived nodes listed in Section 1B (`projectOrders`, `materialOrders`, `porterBatches`, `assignmentOrders`, `workTasks`, `staffExpenses`, `customers`, `invoices`, `orderIndex`) + obsolete legacy PIN-based `teamMembers`/`teamProfiles` entries.
   - Set `/system/freshStart: true`, write your approved Owner `/users/{ownerUid}` & `/usernames/{ownerUsername}` & `/teamMembers/{ownerUid}` & `/teamProfiles/{ownerUid}` records cleanly, and deploy [`database.rules.json`](./database.rules.json).
4. **Step D — Post-Cleanup Verification & Rollback Ready:**
   - Sign in as Admin -> verify **Catalog** autocomplete still shows all **`518`** components with wholesale/GST/margin values intact, **Project Templates** shows all **`18`** blueprints, and operational dashboards start cleanly at **`0`** without re-seeding sample orders.
   - **Rollback:** If anything unexpected occurred, re-import `project-mafia-backup-YYYY-MM-DD.json` in Firebase Console **Import JSON** or selectively restore `catalog` / individual nodes without data loss.
