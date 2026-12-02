// @ts-check
/**
 * Database Module — 100% Cloud-Native with Firebase Realtime Database
 * + Local IndexedDB Offline Resilience & Multi-Device Collision-Proof IDs
 * Real-time synchronization guarantees updates on laptop, mobile, or any device instantly reflect across all devices.
 */
import { openDB } from 'idb';
import {
  initFirebase,
  cloudSave,
  cloudDelete,
  cloudClear,
  cloudBulkSave,
  cloudUpdatePaths,
  cloudGetAll,
  cloudGetById,
  subscribeToStore,
  unsubscribeAllStores,
  CLOUD_STORES
} from './firebase.js';
import { getSessionSnapshot } from './sessionStore.js';
import { normalizeId, idsEqual, getDisplayId, round2, getLocalDateString, findCatalogMatch } from './utils.js';

let _defaultCatalogPromise = null;
async function getDefaultCatalogData() {
  if (!_defaultCatalogPromise) {
    _defaultCatalogPromise = import('./data/catalog.json').then(m => m.default || []);
  }
  return _defaultCatalogPromise;
}

let _defaultRecipesPromise = null;
async function getDefaultProjectRecipes() {
  if (!_defaultRecipesPromise) {
    _defaultRecipesPromise = import('./data/projectRecipes.js').then(m => m.defaultProjectRecipes || []);
  }
  return _defaultRecipesPromise;
}

// In-memory responsive cache for instant UI performance
const memoryCache = new Map();
const initializedStores = new Set();
const cloudVerifiedStores = new Set();
const storeMutationVersion = new Map();
let flushOfflinePromise = null;
let pendingReflush = false;
let reconnectSyncPromise = null;
let pendingReconnectRetry = false;
let reconnectListenersBound = false;

function getStoreVersion(storeName) {
  return storeMutationVersion.get(storeName) || 0;
}

function bumpStoreVersion(storeName) {
  storeMutationVersion.set(storeName, getStoreVersion(storeName) + 1);
}

export function isStoreCloudVerified(storeName) {
  return cloudVerifiedStores.has(storeName);
}

const STORE_ID_PREFIXES = {
  projectOrders: 'prj',
  materialOrders: 'mat',
  customers: 'cus',
  invoices: 'inv',
  porterBatches: 'lot',
  assignmentOrders: 'asg',
  workTasks: 'tsk',
  staffExpenses: 'exp',
  teamMembers: 'tm',
  catalog: 'cat',
  projectTemplates: 'tpl'
};

export function generateUniqueId(storeName = 'pm') {
  const prefix = STORE_ID_PREFIXES[storeName] || 'pm';
  const ts = Date.now().toString(36);
  let randHex = '';
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      const bytes = new Uint8Array(4);
      crypto.getRandomValues(bytes);
      randHex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
    }
  } catch {
    // Fallback below if Web Crypto is unavailable
  }
  if (!randHex) {
    randHex = Math.floor(Math.random() * 0xffffffff).toString(16).padStart(8, '0');
  }
  return `${prefix}_${ts}_${randHex}`;
}

function getNextDisplayId(items = []) {
  let maxDisplay = 0;
  for (const item of items) {
    const raw = getDisplayId(item);
    const n = typeof raw === 'number'
      ? raw
      : (/^\d+$/.test(String(raw ?? '').trim()) ? Number(raw) : NaN);
    if (!Number.isNaN(n) && n > maxDisplay) maxDisplay = n;
  }
  return maxDisplay + 1;
}

const PRE_AUTH_STORES = [];
const SUPPORT_CLOUD_STORES = ['teamProfiles', 'orderIndex'];
const ALL_SYNC_STORES = [...CLOUD_STORES, ...SUPPORT_CLOUD_STORES];
const WORKER_STORES = ['teamProfiles', 'workTasks', 'staffExpenses', 'orderIndex'];

function getSessionRole() {
  const s = getSessionSnapshot();
  return s ? s.role : null;
}

function getSessionUid() {
  const s = getSessionSnapshot();
  return s ? String(s.uid || s.id || '') : null;
}

export function getAllowedStoresForSession(roleOverride = undefined) {
  const role = roleOverride !== undefined ? roleOverride : getSessionRole();
  if (role === 'admin') return [...CLOUD_STORES];
  if (role === 'worker') return [...WORKER_STORES];
  return [...PRE_AUTH_STORES];
}

export function isStoreAllowedForSession(storeName) {
  const role = getSessionRole();
  if (role === 'admin') return ALL_SYNC_STORES.includes(storeName);
  if (role === 'worker') return WORKER_STORES.includes(storeName);
  return false;
}

// === Local IndexedDB Offline Storage & Sync Queue ===
const DB_NAME = 'project-mafia-offline-db';
const DB_VERSION = 5;

let localDbPromise = null;
export function getLocalDB() {
  if (!localDbPromise) {
    localDbPromise = openDB(DB_NAME, DB_VERSION, {
      upgrade(db) {
        ALL_SYNC_STORES.forEach(storeName => {
          if (!db.objectStoreNames.contains(storeName)) {
            db.createObjectStore(storeName, { keyPath: 'id' });
          }
        });
        if (!db.objectStoreNames.contains('_syncQueue')) {
          db.createObjectStore('_syncQueue', { keyPath: 'queueId', autoIncrement: true });
        }
        if (!db.objectStoreNames.contains('_syncQueueQuarantine')) {
          db.createObjectStore('_syncQueueQuarantine', { keyPath: 'quarantineId', autoIncrement: true });
        }
        if (!db.objectStoreNames.contains('_trash')) {
          db.createObjectStore('_trash', { keyPath: 'trashId', autoIncrement: true });
        }
        if (!db.objectStoreNames.contains('_authMeta')) {
          db.createObjectStore('_authMeta', { keyPath: 'uid' });
        }
      }
    });
  }
  return localDbPromise;
}

export async function saveToLocalStore(storeName, item) {
  try {
    const db = await getLocalDB();
    await db.put(storeName, JSON.parse(JSON.stringify(item)));
  } catch (e) {
    console.warn(`Local DB save error (${storeName}):`, e);
  }
}

export async function bulkSaveToLocalStore(storeName, items) {
  try {
    const db = await getLocalDB();
    const tx = db.transaction(storeName, 'readwrite');
    for (const item of items) {
      if (item && item.id !== undefined && item.id !== null) {
        tx.store.put(JSON.parse(JSON.stringify(item)));
      }
    }
    await tx.done;
  } catch (e) {
    console.warn(`Local DB bulk save error (${storeName}):`, e);
  }
}

export async function deleteFromLocalStore(storeName, id) {
  try {
    const db = await getLocalDB();
    const key = normalizeId(id);
    if (key !== null) {
      await db.delete(storeName, key);
    }
  } catch (e) {
    console.warn(`Local DB delete error (${storeName}):`, e);
  }
}

export async function loadFromLocalStore(storeName) {
  try {
    const db = await getLocalDB();
    return await db.getAll(storeName);
  } catch (_e) {
    return [];
  }
}

export async function saveAuthMeta(uidOrProfile, maybeProfile = null) {
  const profile = maybeProfile || (typeof uidOrProfile === 'object' ? uidOrProfile : null);
  const uid = typeof uidOrProfile === 'string' || typeof uidOrProfile === 'number'
    ? String(uidOrProfile)
    : (profile?.uid ? String(profile.uid) : '');
  if (!uid || !profile) return;
  try {
    const db = await getLocalDB();
    if (!db.objectStoreNames.contains('_authMeta')) return;
    // Strip any forbidden secrets defensively before caching non-secret profile metadata offline
    const safeProfile = {
      uid: String(uid),
      email: profile.email || '',
      username: profile.username || '',
      fullName: profile.fullName || profile.name || '',
      name: profile.name || profile.fullName || profile.username || '',
      role: profile.role === 'admin' || profile.role === 'worker' ? profile.role : null,
      status: profile.status || 'pending',
      authProvider: profile.authProvider === 'google.com' ? 'google.com' : 'password',
      emailVerified: Boolean(profile.emailVerified === true),
      teamMemberId: profile.teamMemberId ?? profile.id ?? String(uid),
      specialty: profile.specialty || '',
      avatarColor: profile.avatarColor || '#6366f1',
      active: profile.active !== false
    };
    await db.put('_authMeta', { uid: String(uid), profile: safeProfile, updatedAt: new Date().toISOString() });
  } catch (e) {
    console.warn('saveAuthMeta warning:', e);
  }
}

export async function syncLocalRecordAfterAtomicCommit(storeName, record) {
  if (!record || record.id === undefined || record.id === null) return;
  if (!isStoreAllowedForSession(storeName)) return;
  const copy = JSON.parse(JSON.stringify(record));
  bumpStoreVersion(storeName);
  const items = memoryCache.get(storeName) || [];
  const idx = items.findIndex(i => idsEqual(i.id, copy.id));
  if (idx !== -1) {
    items[idx] = copy;
  } else {
    items.push(copy);
  }
  memoryCache.set(storeName, items);
  await saveToLocalStore(storeName, copy);
}

export async function loadAuthMeta(uid) {
  if (!uid) return null;
  try {
    const db = await getLocalDB();
    if (!db.objectStoreNames.contains('_authMeta')) return null;
    const rec = await db.get('_authMeta', String(uid));
    if (!rec || rec.uid !== String(uid) || !rec.profile) return null;
    return rec.profile;
  } catch {
    return null;
  }
}

export async function clearAuthMeta() {
  try {
    const db = await getLocalDB();
    if (db.objectStoreNames.contains('_authMeta')) {
      await db.clear('_authMeta');
    }
  } catch {
    // ignore auth meta clear errors
  }
}

export async function getLastActiveMetaUid() {
  try {
    const db = await getLocalDB();
    if (!db.objectStoreNames.contains('_authMeta')) return null;
    const all = await db.getAll('_authMeta');
    return all?.[0]?.uid ? String(all[0].uid) : null;
  } catch {
    return null;
  }
}

const PERMANENT_CLOUD_ERROR_CODE_REGEX = /^(permission_denied|permission-denied|unauthenticated|invalid-argument|failed-precondition)$/i;

function normalizeQueueOwnerUid(uid) {
  if (typeof uid !== 'string') return '';
  return uid.trim();
}

function hasValidOwnerUid(entry) {
  return Boolean(entry && normalizeQueueOwnerUid(entry.ownerUid).length > 0);
}

function getCloudErrorSummary(err) {
  const e = /** @type {any} */ (err);
  return String(e?.code || e?.message || err || 'rejected');
}

export function isPermanentCloudError(err) {
  if (!err) return false;
  const e = /** @type {any} */ (err);
  const code = String(e.code || '');
  const msg = String(e.message || err || '');
  return (
    PERMANENT_CLOUD_ERROR_CODE_REGEX.test(code) ||
    /PERMISSION_DENIED|permission denied|insufficient permissions|Unauthorized access to store|validation failed/i.test(msg)
  );
}

async function quarantineSyncQueueEntry(db, entry, reason) {
  if (!db || !entry) return;
  try {
    if (db.objectStoreNames.contains('_syncQueueQuarantine')) {
      const { queueId, ...rest } = entry;
      await db.add('_syncQueueQuarantine', {
        ...rest,
        originalQueueId: queueId ?? null,
        quarantinedReason: reason,
        quarantinedAt: new Date().toISOString()
      });
    }
  } catch (qErr) {
    console.warn('Could not persist quarantined sync queue entry:', qErr);
  }
  if (entry.queueId !== undefined && entry.queueId !== null && db.objectStoreNames.contains('_syncQueue')) {
    await db.delete('_syncQueue', entry.queueId).catch(() => {});
  }
}

export async function getQuarantinedSyncQueue() {
  try {
    const db = await getLocalDB();
    if (!db.objectStoreNames.contains('_syncQueueQuarantine')) return [];
    const items = await db.getAll('_syncQueueQuarantine');
    return (items || []).sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
  } catch {
    return [];
  }
}

async function queueOrQuarantineMutation(action, storeName, data, err, label) {
  if (isPermanentCloudError(err)) {
    const ownerUid = normalizeQueueOwnerUid(getSessionUid() ? String(getSessionUid()) : '');
    const db = await getLocalDB().catch(() => null);
    if (db) {
      await quarantineSyncQueueEntry(
        db,
        {
          action,
          storeName,
          ownerUid: ownerUid || null,
          data: data ? JSON.parse(JSON.stringify(data)) : data,
          timestamp: Date.now()
        },
        `permanent_cloud_error:${err?.code || err?.message || 'rejected'}`
      );
    }
    throw err;
  }
  console.warn(`Cloud ${label} failed for ${storeName}, queued locally:`, err);
  await queueOfflineAction(action, storeName, data);
}

export async function getPendingSyncQueue(ownerUidOverride = undefined) {
  try {
    const db = await getLocalDB();
    const rawUid = ownerUidOverride !== undefined ? ownerUidOverride : getSessionUid();
    const activeUid = normalizeQueueOwnerUid(rawUid ? String(rawUid) : '');
    if (!activeUid) return [];
    const queue = await db.getAll('_syncQueue');
    const owned = [];
    for (const entry of (queue || [])) {
      if (!entry || !hasValidOwnerUid(entry)) {
        if (entry) {
          await quarantineSyncQueueEntry(db, entry, 'missing_or_invalid_owner_uid');
        }
        continue;
      }
      if (normalizeQueueOwnerUid(entry.ownerUid) === activeUid) {
        owned.push(entry);
      }
    }
    return owned.sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
  } catch {
    return [];
  }
}

async function overlayPendingSyncQueue(storeName, baseItems = [], preloadedQueue = null) {
  const queue = preloadedQueue || await getPendingSyncQueue();
  const activeUid = normalizeQueueOwnerUid(getSessionUid() ? String(getSessionUid()) : '');
  if (!activeUid) {
    return Array.isArray(baseItems) ? JSON.parse(JSON.stringify(baseItems)) : [];
  }
  const storeQueue = queue.filter(entry =>
    entry &&
    entry.storeName === storeName &&
    hasValidOwnerUid(entry) &&
    normalizeQueueOwnerUid(entry.ownerUid) === activeUid
  );
  const result = Array.isArray(baseItems) ? JSON.parse(JSON.stringify(baseItems)) : [];
  if (storeQueue.length === 0) return result;

  for (const entry of storeQueue) {
    if (entry.action === 'save' && entry.data && entry.data.id !== undefined && entry.data.id !== null) {
      const idx = result.findIndex(item => idsEqual(item.id, entry.data.id));
      const itemCopy = JSON.parse(JSON.stringify(entry.data));
      if (idx !== -1) {
        result[idx] = itemCopy;
      } else {
        result.push(itemCopy);
      }
    } else if (entry.action === 'delete' && entry.data?.id !== undefined && entry.data?.id !== null) {
      const targetId = entry.data.id;
      for (let i = result.length - 1; i >= 0; i--) {
        if (idsEqual(result[i].id, targetId)) {
          result.splice(i, 1);
        }
      }
    }
  }
  return result;
}

export async function queueOfflineAction(action, storeName, data) {
  try {
    const ownerUid = normalizeQueueOwnerUid(getSessionUid() ? String(getSessionUid()) : '');
    if (!ownerUid) return;
    const db = await getLocalDB();
    const targetId = data?.id;
    // Coalesce stale pending actions ONLY for the exact matching owner UID + store + record
    if (targetId !== undefined && targetId !== null) {
      const existingQueue = await db.getAll('_syncQueue');
      for (const entry of existingQueue) {
        if (
          entry &&
          entry.storeName === storeName &&
          idsEqual(entry.data?.id, targetId) &&
          hasValidOwnerUid(entry) &&
          normalizeQueueOwnerUid(entry.ownerUid) === ownerUid
        ) {
          await db.delete('_syncQueue', entry.queueId);
        }
      }
    }
    await db.add('_syncQueue', {
      action,
      storeName,
      ownerUid,
      data: data ? JSON.parse(JSON.stringify(data)) : data,
      timestamp: Date.now()
    });
    if (flushOfflinePromise) pendingReflush = true;
  } catch (e) {
    console.warn('Sync queue error:', e);
  }
}

export async function flushOfflineQueue() {
  if (flushOfflinePromise) {
    pendingReflush = true;
    return flushOfflinePromise;
  }

  flushOfflinePromise = (async () => {
    let totalFlushed = 0;
    const touchedStores = new Set();
    try {
      const db = await getLocalDB();
      do {
        pendingReflush = false;
        const activeSession = getSessionSnapshot();
        const activeUid = normalizeQueueOwnerUid(activeSession ? String(activeSession.uid || activeSession.id || '') : '');
        if (!activeSession || !activeUid || activeSession.status !== 'approved') break;

        const queue = await db.getAll('_syncQueue');
        if (!queue || queue.length === 0) break;

        // Sort chronologically and isolate strictly to active approved account UID
        queue.sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));

        let stoppedOffline = false;
        for (const item of queue) {
          if (!item || !hasValidOwnerUid(item)) {
            if (item) {
              await quarantineSyncQueueEntry(db, item, 'missing_or_invalid_owner_uid');
            }
            continue;
          }
          if (normalizeQueueOwnerUid(item.ownerUid) !== activeUid) continue;
          if (!isStoreAllowedForSession(item.storeName)) {
            await quarantineSyncQueueEntry(
              db,
              item,
              `disallowed_store_for_role:${activeSession.role || 'unknown'}`
            );
            continue;
          }
          try {
            if (item.action === 'save' && item.data) {
              await cloudSave(item.storeName, item.data);
              await syncDerivedPublicIndexes(item.storeName, item.data, false);
            } else if (item.action === 'delete' && item.data?.id !== undefined && item.data?.id !== null) {
              await cloudDelete(item.storeName, item.data.id);
              await syncDerivedPublicIndexes(item.storeName, item.data, true);
            }
            await db.delete('_syncQueue', item.queueId);
            touchedStores.add(item.storeName);
            totalFlushed++;
          } catch (err) {
            if (isPermanentCloudError(err)) {
              const reasonDetail = getCloudErrorSummary(err);
              console.warn('Quarantining permanently rejected offline sync item:', item?.storeName, reasonDetail);
              await quarantineSyncQueueEntry(
                db,
                item,
                `permanent_cloud_error:${reasonDetail}`
              );
              continue;
            }
            console.warn('Could not flush item:', item, err);
            stoppedOffline = true;
            break; // Stop immediately if network is still offline/unreachable
          }
        }
        if (stoppedOffline) break;
      } while (pendingReflush);

      if (totalFlushed > 0 && typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('pm-badges-dirty'));
        for (const storeName of touchedStores) {
          window.dispatchEvent(new CustomEvent('cloud-data-changed', { detail: { storeName, flushed: true } }));
        }
      }
      return totalFlushed;
    } catch (e) {
      console.warn('Flush offline queue error:', e);
      return totalFlushed;
    } finally {
      flushOfflinePromise = null;
    }
  })();

  return flushOfflinePromise;
}

export async function restoreFromTrash(trashRecordId) {
  try {
    const db = await getLocalDB();
    const record = await db.get('_trash', trashRecordId);
    if (!record || !record.item) return false;

    const { storeName, item, relatedRestores = [] } = record;
    await ensureStoreReady(storeName, true);

    const restoredItem = JSON.parse(JSON.stringify(item));
    // Restore exact original record using its preserved id (never calling add())
    await update(storeName, restoredItem);

    // Restore snapshots / foreign keys that were unlinked cleanly upon deletion
    for (const rel of relatedRestores) {
      try {
        if (!isStoreAllowedForSession(rel.storeName)) continue;
        if (rel.fullRestore) {
          await update(rel.storeName, JSON.parse(JSON.stringify(rel.fullRestore)));
        } else if (rel.prev && rel.id !== undefined && rel.id !== null) {
          const target = await getById(rel.storeName, rel.id);
          if (target) {
            Object.assign(target, rel.prev);
            await update(rel.storeName, target);
          }
        }
      } catch (relErr) {
        console.warn('Related restore warning:', rel, relErr);
      }
    }

    if (storeName === 'materialOrders' && restoredItem.batchId) {
      await syncPorterBatchAllocation(restoredItem.batchId);
    }

    await db.delete('_trash', trashRecordId);
    return true;
  } catch (e) {
    console.error('Error restoring from trash:', e);
    return false;
  }
}

async function syncDerivedIndexRecords(targetStore, indexItems, isDelete = false) {
  if (!isStoreAllowedForSession(targetStore) || !Array.isArray(indexItems) || indexItems.length === 0) return;
  try {
    const cached = memoryCache.get(targetStore) || [];
    if (!isDelete) {
      const map = new Map(cached.map(i => [String(i.id), i]));
      for (const item of indexItems) map.set(String(item.id), item);
      memoryCache.set(targetStore, Array.from(map.values()));
      await bulkSaveToLocalStore(targetStore, indexItems).catch(() => {});
      for (const item of indexItems) {
        try {
          await cloudSave(targetStore, item);
        } catch {
          // Best-effort derived index sync; reconciles on admin reconnect
        }
      }
    } else {
      const delIds = new Set(indexItems.map(i => String(i.id)));
      memoryCache.set(targetStore, cached.filter(i => !delIds.has(String(i.id))));
      for (const item of indexItems) {
        await deleteFromLocalStore(targetStore, item.id).catch(() => {});
        try {
          await cloudDelete(targetStore, item.id);
        } catch {
          // Best-effort derived index delete
        }
      }
    }
  } catch {
    // Non-blocking derived index update
  }
}

async function syncDerivedPublicIndexes(sourceStore, records, isDelete = false) {
  if (getSessionRole() !== 'admin') return;
  const list = Array.isArray(records) ? records.filter(Boolean) : [records].filter(Boolean);
  if (list.length === 0) return;

  const now = new Date().toISOString();
  if (sourceStore === 'projectOrders') {
    const mapped = list.map((p) => ({
      id: `prj_${String(p.id)}`,
      orderId: p.id,
      displayId: getDisplayId(p),
      kind: 'project',
      title: p.projectName || `Project #${getDisplayId(p)}`,
      status: p.status || 'pending',
      updatedAt: p.updatedAt || now
    }));
    await syncDerivedIndexRecords('orderIndex', mapped, isDelete);
  } else if (sourceStore === 'assignmentOrders') {
    const mapped = list.map((a) => ({
      id: `asg_${String(a.id)}`,
      orderId: a.id,
      displayId: getDisplayId(a),
      kind: 'assignment',
      title: a.title || `Assignment #${getDisplayId(a)}`,
      status: a.status || 'pending',
      updatedAt: a.updatedAt || now
    }));
    await syncDerivedIndexRecords('orderIndex', mapped, isDelete);
  } else if (sourceStore === 'teamMembers') {
    const mapped = list.map((m) => ({
      id: String(m.id),
      authUid: m.authUid || m.uid || null,
      name: m.name || m.username || 'Staff',
      role: m.role === 'admin' ? 'admin' : 'worker',
      specialty: m.specialty || '',
      avatarColor: m.avatarColor || '#3b82f6',
      active: m.active !== false,
      updatedAt: m.updatedAt || now
    }));
    await syncDerivedIndexRecords('teamProfiles', mapped, isDelete);
  }
}

async function seedDefaultCatalogAndTemplatesIfVerified(targetStores) {
  if (targetStores.includes('catalog') && cloudVerifiedStores.has('catalog')) {
    const existingCatalog = memoryCache.get('catalog') || [];
    if (existingCatalog.length === 0) {
      const catalogData = await getDefaultCatalogData();
      if (catalogData && catalogData.length > 0) {
        cloudBulkSave('catalog', catalogData).catch(e => console.warn('Catalog cloud save:', e));
        memoryCache.set('catalog', catalogData);
        bulkSaveToLocalStore('catalog', catalogData).catch(() => {});
      }
    }
  }

  if (targetStores.includes('projectTemplates') && cloudVerifiedStores.has('projectTemplates')) {
    const existingTemplates = memoryCache.get('projectTemplates') || [];
    if (existingTemplates.length === 0) {
      const defaultProjectRecipes = await getDefaultProjectRecipes();
      if (defaultProjectRecipes && defaultProjectRecipes.length > 0) {
        cloudBulkSave('projectTemplates', defaultProjectRecipes).catch(e => console.warn('Templates cloud save:', e));
        memoryCache.set('projectTemplates', defaultProjectRecipes);
        bulkSaveToLocalStore('projectTemplates', defaultProjectRecipes).catch(() => {});
      }
    }
  }
}

async function persistStoreSnapshot(storeName, items, hasPendingQueue) {
  if (!hasPendingQueue) {
    try {
      const db = await getLocalDB();
      if (db.objectStoreNames.contains(storeName)) {
        await db.clear(storeName);
      }
    } catch {
      // ignore local snapshot clear error
    }
  }
  if (items.length > 0) {
    await bulkSaveToLocalStore(storeName, items).catch(() => {});
  }
}

async function syncSingleStoreFromCloud(storeName, preloadedQueue = null) {
  const startVersion = getStoreVersion(storeName);
  const cloudItems = await cloudGetAll(storeName);
  if (!isStoreAllowedForSession(storeName)) return;

  const queueToApply = preloadedQueue || await getPendingSyncQueue();
  const hasQueuedForStore = queueToApply.some(q => q && q.storeName === storeName);
  const mergedItems = await overlayPendingSyncQueue(storeName, cloudItems || [], queueToApply);

  cloudVerifiedStores.add(storeName);
  if (getStoreVersion(storeName) === startVersion) {
    memoryCache.set(storeName, mergedItems);
    await persistStoreSnapshot(storeName, mergedItems, hasQueuedForStore);
  }

  // Attach real-time cloud listener (preserving any un-flushed offline queue entries)
  subscribeToStore(storeName, async (updatedItems) => {
    if (!isStoreAllowedForSession(storeName)) return;
    const latestQueue = await getPendingSyncQueue();
    const hasPending = latestQueue.some(q => q && q.storeName === storeName);
    const latestMerged = await overlayPendingSyncQueue(storeName, updatedItems || [], latestQueue);
    memoryCache.set(storeName, latestMerged);
    await persistStoreSnapshot(storeName, latestMerged, hasPending);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('cloud-data-changed', {
          detail: { storeName, count: latestMerged.length }
        })
      );
    }
  });
}

export async function syncOnReconnect() {
  if (reconnectSyncPromise) {
    pendingReconnectRetry = true;
    return reconnectSyncPromise;
  }

  reconnectSyncPromise = (async () => {
    try {
      do {
        pendingReconnectRetry = false;
        if (getSessionRole()) {
          await flushOfflineQueue();
        }
        const allowed = getAllowedStoresForSession();
        const unverified = allowed.filter(s => !cloudVerifiedStores.has(s));
        if (unverified.length === 0) continue;

        const queueSnapshot = await getPendingSyncQueue();
        const syncedNow = [];
        await Promise.all(
          unverified.map(async (storeName) => {
            try {
              await syncSingleStoreFromCloud(storeName, queueSnapshot);
              initializedStores.add(storeName);
              syncedNow.push(storeName);
            } catch {
              // Still unreachable; wait for next online transition
            }
          })
        );

        if (syncedNow.length > 0) {
          await seedDefaultCatalogAndTemplatesIfVerified(syncedNow);
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('pm-badges-dirty'));
            for (const storeName of syncedNow) {
              window.dispatchEvent(new CustomEvent('cloud-data-changed', { detail: { storeName } }));
            }
          }
        }
      } while (pendingReconnectRetry);
    } finally {
      reconnectSyncPromise = null;
    }
  })();

  return reconnectSyncPromise;
}

function bindDbReconnectSync() {
  if (reconnectListenersBound || typeof window === 'undefined') return;
  reconnectListenersBound = true;
  window.addEventListener('online', () => {
    syncOnReconnect().catch(() => {});
  });
  window.addEventListener('cloud-sync-status', (e) => {
    const detail = /** @type {CustomEvent} */ (e)?.detail;
    if (detail?.connected) {
      syncOnReconnect().catch(() => {});
    }
  });
}

/**
 * Initialize Cloud Database and establish real-time listeners scoped by current authenticated role.
 * Hydrates from local IndexedDB immediately so offline startup never stalls on Firebase timeouts,
 * flushes pending offline writes prior to cloud sync, and attaches real-time listeners.
 */
export async function initDB(storesOverride = null) {
  // Initialize Firebase listeners BEFORE db reconnect listeners so online transitions
  // clear stale WebSocket fallback flags and kick goOnline() before flushing _syncQueue.
  initFirebase();
  bindDbReconnectSync();

  const defaultTargetStores = getSessionRole() === 'admin'
    ? ALL_SYNC_STORES
    : getAllowedStoresForSession();
  const targetStores = (Array.isArray(storesOverride) && storesOverride.length > 0)
    ? storesOverride
    : defaultTargetStores;
  const storesToHydrate = targetStores.filter(s => ALL_SYNC_STORES.includes(s) && !initializedStores.has(s));

  if (storesToHydrate.length === 0) return true;

  // 1. Instant local IndexedDB hydration + pending _syncQueue overlay (offline-safe & <15ms)
  const queueSnapshot = await getPendingSyncQueue();
  let warmLocalRecords = 0;

  await Promise.all(
    storesToHydrate.map(async (storeName) => {
      try {
        const localItems = await loadFromLocalStore(storeName);
        const mergedLocal = await overlayPendingSyncQueue(storeName, localItems || [], queueSnapshot);
        memoryCache.set(storeName, mergedLocal);
        if (mergedLocal.length > 0) warmLocalRecords += mergedLocal.length;
      } catch (e) {
        console.warn('Local store prefetch error:', e);
        if (!memoryCache.has(storeName)) memoryCache.set(storeName, []);
      }
      initializedStores.add(storeName);
    })
  );

  initFirebase();

  // 2. Push queued offline mutations BEFORE fetching cloud snapshots to avoid stale overwrites,
  //    bounding total wait time when warm local data is already ready to render.
  const cloudSyncPromise = (async () => {
    if (getSessionRole()) {
      await flushOfflineQueue().catch(() => 0);
    }

    const postFlushQueue = await getPendingSyncQueue();
    await Promise.all(
      storesToHydrate.map(async (storeName) => {
        try {
          await syncSingleStoreFromCloud(storeName, postFlushQueue);
        } catch (err) {
          console.warn(`Error loading cloud store ${storeName}:`, err);
          if (!memoryCache.has(storeName)) {
            memoryCache.set(storeName, []);
          }
        }
      })
    );

    await seedDefaultCatalogAndTemplatesIfVerified(storesToHydrate);
  })();

  // Offline fast-path: if browser reports offline or warm local records exist under Lie-Fi,
  // don't block UI startup beyond a short grace window; cloudSyncPromise continues in background.
  const isOfflineNow = typeof navigator !== 'undefined' && navigator.onLine === false;
  if (warmLocalRecords > 0 && !isOfflineNow) {
    let timerId = null;
    await Promise.race([
      cloudSyncPromise,
      new Promise((resolve) => {
        timerId = setTimeout(resolve, 900);
      })
    ]);
    if (timerId !== null) clearTimeout(timerId);
  } else {
    await cloudSyncPromise;
  }

  return true;
}

/**
 * Wipe confidential cached data and active Firebase subscriptions when signing out or switching accounts
 */
export async function clearSensitiveSessionData(options = {}) {
  const { clearSyncQueue = false } = options || {};
  unsubscribeAllStores();
  flushOfflinePromise = null;
  pendingReflush = false;
  reconnectSyncPromise = null;
  pendingReconnectRetry = false;

  for (const storeName of ALL_SYNC_STORES) {
    memoryCache.delete(storeName);
    initializedStores.delete(storeName);
    cloudVerifiedStores.delete(storeName);
    try {
      const db = await getLocalDB();
      if (db.objectStoreNames.contains(storeName)) {
        await db.clear(storeName);
      }
    } catch {
      // ignore IndexedDB clear error
    }
  }

  try {
    const db = await getLocalDB();
    if (db.objectStoreNames.contains('_trash')) {
      await db.clear('_trash');
    }
    if (db.objectStoreNames.contains('_authMeta')) {
      await db.clear('_authMeta');
    }
    if (clearSyncQueue && db.objectStoreNames.contains('_syncQueue')) {
      await db.clear('_syncQueue');
    }
    if (clearSyncQueue && db.objectStoreNames.contains('_syncQueueQuarantine')) {
      await db.clear('_syncQueueQuarantine');
    }
  } catch {
    // ignore metadata clear error
  }
}

async function ensureStoreReady(storeName, writeOperation = false) {
  if (!isStoreAllowedForSession(storeName)) {
    if (writeOperation) {
      throw new Error(`Unauthorized access to store "${storeName}"`);
    }
    return false;
  }
  if (!initializedStores.has(storeName)) {
    await initDB([storeName]);
  }
  return true;
}

// === Generic Cloud CRUD Operations ===

export async function getAll(storeName) {
  const allowed = await ensureStoreReady(storeName, false);
  if (!allowed) return [];

  if (memoryCache.has(storeName)) {
    return JSON.parse(JSON.stringify(memoryCache.get(storeName)));
  }

  const items = await cloudGetAll(storeName);
  memoryCache.set(storeName, items);
  return items;
}

export async function getById(storeName, id) {
  const allowed = await ensureStoreReady(storeName, false);
  if (!allowed || id === undefined || id === null || id === '') return null;

  const items = memoryCache.get(storeName) || [];
  const found = items.find(i => idsEqual(i.id, id));
  if (found) return JSON.parse(JSON.stringify(found));

  return cloudGetById(storeName, id);
}

export async function add(storeName, data) {
  await ensureStoreReady(storeName, true);

  const items = memoryCache.get(storeName) || [];

  // Collision-resistant internal ID for new records across offline/multi-device clients,
  // while preserving explicit non-colliding IDs (e.g. legacy integers or named recipe IDs).
  let newId = (data.id !== undefined && data.id !== null && data.id !== '')
    ? normalizeId(data.id)
    : generateUniqueId(storeName);

  while (items.some(i => idsEqual(i.id, newId))) {
    newId = generateUniqueId(storeName);
  }

  const nextDisplay = getNextDisplayId(items);
  data.id = newId;
  if (data.displayId === undefined || data.displayId === null || data.displayId === '') {
    data.displayId = typeof newId === 'number' ? newId : nextDisplay;
  }
  data.uid = data.uid || `${storeName}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  if (storeName === 'staffExpenses') {
    const activeSession = getSessionSnapshot();
    const activeUid = getSessionUid();
    if (getSessionRole() === 'worker') {
      data.authUid = activeUid || data.authUid || null;
      data.workerId = activeSession?.teamMemberId ?? activeSession?.id ?? activeUid ?? data.workerId ?? null;
      data.status = 'pending';
      delete data.appliedToOrder;
      delete data.reimbursedAt;
    } else if (!data.authUid && activeUid && idsEqual(data.workerId, activeSession?.teamMemberId ?? activeSession?.id)) {
      data.authUid = activeUid;
    }
  }
  data.createdAt = data.createdAt || new Date().toISOString();
  data.updatedAt = new Date().toISOString();

  // Save to in-memory cache and IndexedDB immediately (instant response)
  bumpStoreVersion(storeName);
  items.push(data);
  memoryCache.set(storeName, items);
  await saveToLocalStore(storeName, data);

  // Save to Firebase Cloud (queue if offline; quarantine/surface permanent permission errors)
  try {
    await cloudSave(storeName, data);
  } catch (err) {
    await queueOrQuarantineMutation('save', storeName, data, err, `save (${newId})`);
  }

  await syncDerivedPublicIndexes(storeName, data, false);

  return newId;
}

export async function update(storeName, data) {
  await ensureStoreReady(storeName, true);

  data.updatedAt = new Date().toISOString();

  // Update in-memory cache and IndexedDB immediately
  bumpStoreVersion(storeName);
  const items = memoryCache.get(storeName) || [];
  const idx = items.findIndex(i => idsEqual(i.id, data.id));
  if (idx !== -1) {
    items[idx] = data;
  } else {
    items.push(data);
  }
  memoryCache.set(storeName, items);
  await saveToLocalStore(storeName, data);

  // Save to Firebase Cloud (queue if offline; quarantine/surface permanent permission errors)
  try {
    await cloudSave(storeName, data);
  } catch (err) {
    await queueOrQuarantineMutation('save', storeName, data, err, `update (${data.id})`);
  }

  await syncDerivedPublicIndexes(storeName, data, false);

  return data.id;
}

async function collectAndUnlinkRelatedRecords(storeName, targetRecord) {
  const relatedRestores = [];
  const targetId = targetRecord.id;

  if (storeName === 'projectOrders') {
    if (isStoreAllowedForSession('materialOrders')) {
      const mats = await getAll('materialOrders');
      for (const m of mats) {
        if (idsEqual(m.linkedProjectId, targetId)) {
          relatedRestores.push({
            storeName: 'materialOrders',
            id: m.id,
            prev: { linkedProjectId: m.linkedProjectId }
          });
          m.linkedProjectId = null;
          await update('materialOrders', m);
        }
      }
    }
    if (isStoreAllowedForSession('workTasks')) {
      const tasks = await getAll('workTasks');
      for (const t of tasks) {
        if (idsEqual(t.projectId, targetId)) {
          relatedRestores.push({ storeName: 'workTasks', id: t.id, fullRestore: JSON.parse(JSON.stringify(t)) });
          await deleteDirectWithoutTrash('workTasks', t.id);
        }
      }
    }
  } else if (storeName === 'materialOrders') {
    if (isStoreAllowedForSession('projectOrders')) {
      const projects = await getAll('projectOrders');
      for (const p of projects) {
        if (idsEqual(p.materialOrderId, targetId)) {
          relatedRestores.push({
            storeName: 'projectOrders',
            id: p.id,
            prev: {
              materialOrderId: p.materialOrderId,
              batchId: p.batchId || '',
              lotListNumber: p.lotListNumber ?? null
            }
          });
          p.materialOrderId = null;
          await update('projectOrders', p);
        }
      }
    }
  } else if (storeName === 'assignmentOrders') {
    if (isStoreAllowedForSession('workTasks')) {
      const tasks = await getAll('workTasks');
      for (const t of tasks) {
        if (idsEqual(t.assignmentId, targetId)) {
          relatedRestores.push({ storeName: 'workTasks', id: t.id, fullRestore: JSON.parse(JSON.stringify(t)) });
          await deleteDirectWithoutTrash('workTasks', t.id);
        }
      }
    }
  } else if (storeName === 'porterBatches') {
    const lotKey = normalizeLotKey(targetRecord.lotId);
    if (lotKey && isStoreAllowedForSession('materialOrders')) {
      const mats = await getAll('materialOrders');
      for (const m of mats) {
        if (normalizeLotKey(m.batchId) === lotKey || normalizeLotKey(m.lotId) === lotKey) {
          relatedRestores.push({
            storeName: 'materialOrders',
            id: m.id,
            prev: {
              batchId: m.batchId,
              lotId: m.lotId,
              lotListNumber: m.lotListNumber ?? null,
              porterCharge: m.porterCharge ?? 0,
              netProfit: m.netProfit ?? 0
            }
          });
          m.batchId = '';
          m.lotId = '';
          m.lotListNumber = null;
          m.porterCharge = 0;
          if (m.orderType !== 'Project Order' && !m.linkedProjectId) {
            m.netProfit = round2((parseFloat(m.totalPrice) || 0) - (parseFloat(m.wholesaleTotal) || 0));
          }
          await update('materialOrders', m);
        }
      }
    }
    if (lotKey && isStoreAllowedForSession('projectOrders')) {
      const projects = await getAll('projectOrders');
      for (const p of projects) {
        if (normalizeLotKey(p.batchId) === lotKey) {
          relatedRestores.push({
            storeName: 'projectOrders',
            id: p.id,
            prev: {
              batchId: p.batchId,
              lotListNumber: p.lotListNumber ?? null
            }
          });
          p.batchId = '';
          p.lotListNumber = null;
          await update('projectOrders', p);
        }
      }
    }
  }

  return relatedRestores;
}

async function deleteDirectWithoutTrash(storeName, id) {
  bumpStoreVersion(storeName);
  const items = memoryCache.get(storeName) || [];
  memoryCache.set(storeName, items.filter(i => !idsEqual(i.id, id)));
  await deleteFromLocalStore(storeName, id);
  try {
    await cloudDelete(storeName, id);
  } catch (err) {
    await queueOrQuarantineMutation('delete', storeName, { id }, err, `cascade delete (${id})`);
  }
}

export async function remove(storeName, id) {
  await ensureStoreReady(storeName, true);

  const items = memoryCache.get(storeName) || [];
  const found = items.find(i => idsEqual(i.id, id));
  const targetKey = found ? found.id : normalizeId(id);
  let trashRecordId = null;

  // Snapshot record + linked references BEFORE deleting for atomic 1-click Undo
  if (found) {
    const foundSnapshot = JSON.parse(JSON.stringify(found));
    const relatedRestores = await collectAndUnlinkRelatedRecords(storeName, foundSnapshot);
    try {
      const db = await getLocalDB();
      trashRecordId = await db.add('_trash', {
        storeName,
        item: foundSnapshot,
        relatedRestores,
        deletedAt: new Date().toISOString()
      });
    } catch (e) {
      console.warn('Trash save error:', e);
    }
  }

  // Refresh items slice after unlinking (in case unlinking touched same store) and remove target
  bumpStoreVersion(storeName);
  const currentItems = memoryCache.get(storeName) || [];
  const filtered = currentItems.filter(i => !idsEqual(i.id, targetKey));
  memoryCache.set(storeName, filtered);
  await deleteFromLocalStore(storeName, targetKey);

  // Delete directly from Firebase Cloud
  try {
    await cloudDelete(storeName, targetKey);
  } catch (err) {
    await queueOrQuarantineMutation('delete', storeName, { id: targetKey }, err, `delete (${targetKey})`);
  }

  if (storeName === 'materialOrders' && found?.batchId) {
    await syncPorterBatchAllocation(found.batchId);
  }

  await syncDerivedPublicIndexes(storeName, { id: targetKey }, true);

  return { success: true, trashRecordId };
}

export async function clearStore(storeName) {
  await ensureStoreReady(storeName, true);

  bumpStoreVersion(storeName);
  await cloudClear(storeName);
  memoryCache.set(storeName, []);
  try {
    const db = await getLocalDB();
    if (db.objectStoreNames.contains(storeName)) {
      await db.clear(storeName);
    }
    const activeUid = normalizeQueueOwnerUid(getSessionUid() ? String(getSessionUid()) : '');
    const queue = await db.getAll('_syncQueue');
    for (const entry of queue) {
      if (
        entry &&
        entry.storeName === storeName &&
        activeUid &&
        hasValidOwnerUid(entry) &&
        normalizeQueueOwnerUid(entry.ownerUid) === activeUid
      ) {
        await db.delete('_syncQueue', entry.queueId);
      }
    }
  } catch (e) {
    console.warn(`Local IndexedDB clear error (${storeName}):`, e);
  }
  return true;
}

export async function count(storeName) {
  const items = await getAll(storeName);
  return items.length;
}

export async function bulkAdd(storeName, items) {
  await ensureStoreReady(storeName, true);
  if (!items || !items.length) return 0;

  const existing = memoryCache.get(storeName) || [];
  const mergedMap = new Map();
  existing.forEach(item => {
    if (item && item.id !== undefined && item.id !== null) {
      mergedMap.set(String(item.id), item);
    }
  });

  let nextDisplay = getNextDisplayId(existing);
  const now = new Date().toISOString();

  const prepared = items.map((item) => {
    const clean = { ...item };
    if (clean.id === undefined || clean.id === null || clean.id === '') {
      let generated = generateUniqueId(storeName);
      while (mergedMap.has(String(generated))) {
        generated = generateUniqueId(storeName);
      }
      clean.id = generated;
    } else {
      clean.id = normalizeId(clean.id);
    }

    if (clean.displayId === undefined || clean.displayId === null || clean.displayId === '') {
      clean.displayId = typeof clean.id === 'number' ? clean.id : nextDisplay++;
    }
    clean.uid = clean.uid || `${storeName}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    clean.createdAt = clean.createdAt || now;
    clean.updatedAt = now;

    mergedMap.set(String(clean.id), clean);
    return clean;
  });

  const mergedList = Array.from(mergedMap.values());
  bumpStoreVersion(storeName);
  memoryCache.set(storeName, mergedList);
  await bulkSaveToLocalStore(storeName, prepared);

  try {
    await cloudBulkSave(storeName, prepared);
  } catch (err) {
    if (isPermanentCloudError(err)) {
      const ownerUid = normalizeQueueOwnerUid(getSessionUid());
      const reasonDetail = getCloudErrorSummary(err);
      const db = await getLocalDB().catch(() => null);
      if (db) {
        for (const entry of prepared) {
          await quarantineSyncQueueEntry(
            db,
            {
              action: 'save',
              storeName,
              ownerUid: ownerUid || null,
              data: entry ? JSON.parse(JSON.stringify(entry)) : entry,
              timestamp: Date.now()
            },
            `permanent_cloud_error:${reasonDetail}`
          );
        }
      }
      throw err;
    }
    console.warn(`Cloud bulk save failed for ${storeName}, queueing ${prepared.length} items locally:`, err);
    for (const entry of prepared) {
      await queueOfflineAction('save', storeName, entry);
    }
  }

  await syncDerivedPublicIndexes(storeName, prepared, false);

  return prepared.length;
}

// === Project Orders Specific ===

export async function getProjectOrders(filters = {}) {
  let orders = await getAll('projectOrders');

  if (filters.status) {
    orders = orders.filter(o => o.status === filters.status);
  }
  if (filters.search) {
    const q = filters.search.toLowerCase();
    orders = orders.filter(o =>
      o.name?.toLowerCase().includes(q) ||
      o.projectName?.toLowerCase().includes(q) ||
      o.phone?.toLowerCase().includes(q)
    );
  }
  if (filters.sortBy) {
    orders.sort((a, b) => {
      const aVal = a[filters.sortBy];
      const bVal = b[filters.sortBy];
      if (filters.sortDir === 'desc') return bVal > aVal ? 1 : -1;
      return aVal > bVal ? 1 : -1;
    });
  }

  return orders;
}

// === Material Orders Specific ===

export async function getMaterialOrders(filters = {}) {
  let orders = await getAll('materialOrders');

  if (filters.orderType) {
    orders = orders.filter(o => o.orderType === filters.orderType);
  }
  if (filters.orderStatus) {
    orders = orders.filter(o => o.orderStatus === filters.orderStatus);
  }
  if (filters.search) {
    const q = filters.search.toLowerCase();
    orders = orders.filter(o =>
      o.customerName?.toLowerCase().includes(q) ||
      o.materialItem?.toLowerCase().includes(q) ||
      o.contactNo?.toLowerCase().includes(q)
    );
  }

  return orders;
}

// === Aggregation Helpers ===

export async function getProjectStats() {
  const orders = await getAll('projectOrders');

  const totalOrders = orders.length;
  const totalOrderValue = orders.reduce((sum, o) => sum + (parseFloat(o.payment) || 0), 0);
  const totalReceived = orders.reduce((sum, o) => sum + (parseFloat(o.received) || 0), 0);
  const totalPending = orders.reduce((sum, o) => sum + (parseFloat(o.pending) || 0), 0);
  const totalMaterialCost = orders.reduce((sum, o) => sum + (parseFloat(o.materialCost) || 0), 0);
  const totalMiscExpenses = orders.reduce((sum, o) => sum + (parseFloat(o.miscExpenses) || 0), 0);
  const totalProfit = orders.reduce((sum, o) => sum + (parseFloat(o.profit) || 0), 0);

  const statusCounts = {};
  orders.forEach(o => {
    const s = o.status || 'Unknown';
    statusCounts[s] = (statusCounts[s] || 0) + 1;
  });

  return {
    totalOrders,
    totalOrderValue,
    totalReceived,
    totalPending,
    totalMaterialCost,
    totalMiscExpenses,
    totalProfit,
    statusCounts,
    orders,
  };
}

/**
 * Build Set of stringified materialOrder IDs referenced by projectOrders.materialOrderId
 * @param {Array<Record<string, any>>} [projectOrders]
 * @returns {Set<string>}
 */
export function buildLinkedMaterialIdSet(projectOrders = []) {
  return new Set(
    (Array.isArray(projectOrders) ? projectOrders : [])
      .map(p => p?.materialOrderId)
      .filter(id => id !== undefined && id !== null && id !== '')
      .map(id => String(id))
  );
}

/**
 * Identify internal Project procurement tickets in materialOrders so they are never
 * double-counted as standalone retail component sales or separate customer orders.
 * @param {Record<string, any>} order
 * @param {Set<string> | Array<Record<string, any>>} [linkedMaterialIdsOrProjects]
 * @returns {boolean}
 */
export function isProjectProcurementOrder(order, linkedMaterialIdsOrProjects = []) {
  if (!order || typeof order !== 'object') return false;
  if (order.orderType === 'Project Order' || Boolean(order.linkedProjectId)) return true;
  const linkedSet = linkedMaterialIdsOrProjects instanceof Set
    ? linkedMaterialIdsOrProjects
    : buildLinkedMaterialIdSet(linkedMaterialIdsOrProjects);
  return order.id !== undefined && order.id !== null && linkedSet.has(String(order.id));
}

export async function getMaterialStats() {
  const [orders, projectOrders] = await Promise.all([
    getAll('materialOrders'),
    isStoreAllowedForSession('projectOrders') ? getAll('projectOrders') : Promise.resolve([])
  ]);

  const totalOrders = orders.length;

  // Non-mutating read-time reconciliation: identify project procurement tickets even if
  // historical records lacked orderType='Project Order' or linkedProjectId (#25, #27, #28)
  const linkedMaterialIdSet = buildLinkedMaterialIdSet(projectOrders);
  const isProcurementOrder = (/** @type {Record<string, any>} */ o) => isProjectProcurementOrder(o, linkedMaterialIdSet);

  // Separate Direct Component Sales (Stream B) from Project Procurement Tickets (Stream A)
  const directSales = orders.filter(o => !isProcurementOrder(o));
  const projectProcurements = orders.filter(o => isProcurementOrder(o));

  // Direct retail component sales: real customer revenue, received, pending, profit
  const totalRevenue = directSales.reduce((sum, o) => sum + (parseFloat(o.totalPrice) || 0), 0);
  const totalReceived = directSales.reduce((sum, o) => sum + (parseFloat(o.received) || 0), 0);
  const totalPendingAmount = directSales.reduce((sum, o) => sum + (parseFloat(o.balance) || 0), 0);
  const directProfit = directSales.reduce((sum, o) => sum + (parseFloat(o.netProfit) || 0), 0);

  // Wholesale costs & porter charges across ALL material orders (direct sales + project procurement)
  const totalWholesaleCost = orders.reduce((sum, o) => sum + (parseFloat(o.wholesaleTotal) || 0), 0);
  const totalPorterCost = orders.reduce((sum, o) => sum + (parseFloat(o.porterCharge) || 0), 0);
  const projectWholesaleCost = projectProcurements.reduce((sum, o) => sum + (parseFloat(o.wholesaleTotal) || 0), 0);

  return {
    totalOrders,
    directSalesCount: directSales.length,
    projectProcurementCount: projectProcurements.length,
    totalRevenue: round2(totalRevenue),              // Real customer revenue from direct component sales
    totalReceived: round2(totalReceived),            // Real customer receipts from direct component sales
    totalPendingAmount: round2(totalPendingAmount),  // Real pending balance from direct component sales
    totalWholesaleCost: round2(totalWholesaleCost),  // Total wholesaler bill across all orders
    totalPorterCost: round2(totalPorterCost),        // Total porter delivery charges
    projectWholesaleCost: round2(projectWholesaleCost),
    totalProfit: round2(directProfit),               // Direct component sales profit only
    directSales,
    orders,
  };
}

export async function getDashboardStats() {
  const [projectStats, materialStats, assignmentStats, customers, staffExpenses] = await Promise.all([
    getProjectStats(),
    getMaterialStats(),
    getAssignmentStats(),
    getAll('customers'),
    getAll('staffExpenses')
  ]);

  const customerCount = customers.length;

  const generalOverheadCost = round2(
    staffExpenses
      .filter(e => e.expenseType === 'general_overhead' && e.status === 'reimbursed')
      .reduce((sum, e) => sum + (parseFloat(e.amount) || 0), 0)
  );
  const generalOverheadPending = round2(
    staffExpenses
      .filter(e => e.expenseType === 'general_overhead' && e.status !== 'reimbursed')
      .reduce((sum, e) => sum + (parseFloat(e.amount) || 0), 0)
  );

  // Accurate Combined Financials across Projects, Direct Materials & Creative Assignments minus settled General Overhead:
  return {
    projectStats,
    materialStats,
    assignmentStats,
    customerCount,
    generalOverheadCost,
    generalOverheadPending,
    combinedProfit: round2(
      projectStats.totalProfit +
      materialStats.totalProfit +
      assignmentStats.totalProfit -
      generalOverheadCost
    ),
    combinedRevenue: round2(
      projectStats.totalOrderValue +
      materialStats.totalRevenue +
      assignmentStats.totalRevenue
    ),
    combinedPending: round2(
      projectStats.totalPending +
      materialStats.totalPendingAmount +
      assignmentStats.totalPending
    ),
    totalWholesaleCost: materialStats.totalWholesaleCost,
    totalPorterCost: materialStats.totalPorterCost,
  };
}

// === Export / Import Data ===

export async function exportAllData() {
  const allowedStores = getAllowedStoresForSession().filter(s => CLOUD_STORES.includes(s));
  const entries = await Promise.all(
    allowedStores.map(async (storeName) => [storeName, await getAll(storeName)])
  );

  const data = Object.fromEntries(entries);

  return {
    exportDate: new Date().toISOString(),
    version: 3,
    stores: allowedStores,
    data,
  };
}

export async function importData(jsonData) {
  const counts = Object.fromEntries(CLOUD_STORES.map(s => [s, 0]));

  if (!jsonData || typeof jsonData.data !== 'object' || jsonData.data === null) {
    return counts;
  }

  for (const [storeName, items] of Object.entries(jsonData.data)) {
    if (!CLOUD_STORES.includes(storeName)) continue;
    if (!isStoreAllowedForSession(storeName)) continue;
    if (Array.isArray(items) && items.length > 0) {
      counts[storeName] = await bulkAdd(storeName, items);
    }
  }

  return counts;
}

// === Porter Batches & Dynamic Cost Allocation ===

function normalizeLotKey(rawLotId) {
  return String(rawLotId || '').trim().toUpperCase();
}

export function normalizeLotId(rawLotId) {
  const clean = normalizeLotKey(rawLotId);
  if (!clean) {
    throw new Error('LOT ID is required');
  }
  if (/[.#$[\]/\\]/.test(clean)) {
    throw new Error('LOT ID cannot contain special path characters (. # $ [ ] / \\)');
  }
  return clean;
}

async function applyUpdatedRecordLocally(storeName, record) {
  bumpStoreVersion(storeName);
  const items = memoryCache.get(storeName) || [];
  const idx = items.findIndex(i => idsEqual(i.id, record.id));
  if (idx !== -1) {
    items[idx] = record;
  } else {
    items.push(record);
  }
  memoryCache.set(storeName, items);
  await saveToLocalStore(storeName, record);
}

/**
 * Create or update a Porter Delivery Batch safely:
 * - Rejects duplicate LOT IDs case-insensitively
 * - Propagates LOT renames atomically across linked materialOrders and projectOrders
 * - Preserves list numbers and recalculates Porter split allocations
 * @param {Record<string, any>} batchInput
 */
export async function savePorterBatch(batchInput) {
  await ensureStoreReady('porterBatches', true);
  if (isStoreAllowedForSession('materialOrders')) {
    await ensureStoreReady('materialOrders', true);
  }
  if (isStoreAllowedForSession('projectOrders')) {
    await ensureStoreReady('projectOrders', true);
  }

  const nextLotId = normalizeLotId(batchInput?.lotId);
  const parsedCharge = parseFloat(String(batchInput?.totalPorterCharge ?? 0)) || 0;
  if (parsedCharge < 0) {
    throw new Error('Total Porter charge cannot be negative');
  }
  const totalPorterCharge = round2(parsedCharge);

  const isEdit = batchInput?.id !== undefined && batchInput?.id !== null && String(batchInput.id).trim() !== '';
  const allBatches = await getAll('porterBatches');
  const duplicate = allBatches.find(
    b => (!isEdit || !idsEqual(b.id, batchInput.id)) && normalizeLotKey(b.lotId) === nextLotId
  );
  if (duplicate) {
    throw new Error(`LOT ID "${nextLotId}" already exists`);
  }

  if (!isEdit) {
    const newBatch = {
      ...batchInput,
      lotId: nextLotId,
      totalPorterCharge,
      ordersCount: 0,
      totalWholesaleCost: 0,
      deliveryCostPerOrder: 0
    };
    const newId = await add('porterBatches', newBatch);
    await syncPorterBatchAllocation(nextLotId);
    return await getById('porterBatches', newId);
  }

  const existingBatch = await getById('porterBatches', batchInput.id);
  if (!existingBatch) {
    throw new Error('Delivery batch not found');
  }

  const nowIso = new Date().toISOString();
  const nextBatch = {
    ...existingBatch,
    ...batchInput,
    id: existingBatch.id,
    displayId: existingBatch.displayId ?? batchInput.displayId ?? existingBatch.id,
    lotId: nextLotId,
    totalPorterCharge,
    ordersCount: existingBatch.ordersCount || 0,
    totalWholesaleCost: existingBatch.totalWholesaleCost || 0,
    deliveryCostPerOrder: existingBatch.deliveryCostPerOrder || 0,
    updatedAt: nowIso
  };

  const oldLotKey = normalizeLotKey(existingBatch.lotId);
  const lotRenamed = Boolean(oldLotKey && oldLotKey !== nextLotId);

  if (!lotRenamed) {
    await update('porterBatches', nextBatch);
    await syncPorterBatchAllocation(nextLotId);
    return await getById('porterBatches', existingBatch.id);
  }

  const updatedMaterials = [];
  if (isStoreAllowedForSession('materialOrders')) {
    const allMaterials = await getAll('materialOrders');
    for (const mat of allMaterials) {
      if (normalizeLotKey(mat.batchId) === oldLotKey || normalizeLotKey(mat.lotId) === oldLotKey) {
        const cloned = JSON.parse(JSON.stringify(mat));
        cloned.batchId = nextLotId;
        cloned.lotId = nextLotId;
        cloned.updatedAt = nowIso;
        updatedMaterials.push(cloned);
      }
    }
  }

  const linkedMaterialIds = new Set(updatedMaterials.map(m => String(m.id)));
  const updatedProjects = [];
  if (isStoreAllowedForSession('projectOrders')) {
    const allProjects = await getAll('projectOrders');
    for (const proj of allProjects) {
      const currentProjLotKey = normalizeLotKey(proj.batchId);
      const matchesOldLot = currentProjLotKey === oldLotKey;
      const matchesLinkedMaterial =
        proj.materialOrderId !== undefined &&
        proj.materialOrderId !== null &&
        linkedMaterialIds.has(String(proj.materialOrderId)) &&
        (!currentProjLotKey || currentProjLotKey === oldLotKey);

      if (matchesOldLot || matchesLinkedMaterial) {
        const cloned = JSON.parse(JSON.stringify(proj));
        cloned.batchId = nextLotId;
        cloned.updatedAt = nowIso;
        updatedProjects.push(cloned);
      }
    }
  }

  /** @type {Record<string, any>} */
  const updates = {
    [`porterBatches/${nextBatch.id}`]: nextBatch
  };
  for (const m of updatedMaterials) {
    updates[`materialOrders/${m.id}`] = m;
  }
  for (const p of updatedProjects) {
    updates[`projectOrders/${p.id}`] = p;
  }

  try {
    await cloudUpdatePaths(updates);
    await applyUpdatedRecordLocally('porterBatches', nextBatch);
    await syncDerivedPublicIndexes('porterBatches', nextBatch, false);
    for (const m of updatedMaterials) {
      await applyUpdatedRecordLocally('materialOrders', m);
      await syncDerivedPublicIndexes('materialOrders', m, false);
    }
    for (const p of updatedProjects) {
      await applyUpdatedRecordLocally('projectOrders', p);
      await syncDerivedPublicIndexes('projectOrders', p, false);
    }
  } catch (err) {
    if (isPermanentCloudError(err)) {
      throw err;
    }
    await update('porterBatches', nextBatch);
    for (const m of updatedMaterials) {
      await update('materialOrders', m);
    }
    for (const p of updatedProjects) {
      await update('projectOrders', p);
    }
  }

  await syncPorterBatchAllocation(nextLotId);
  return await getById('porterBatches', existingBatch.id);
}

export async function getPorterBatches() {
  const batches = await getAll('porterBatches');
  return batches.sort((a, b) => (b.lotId || '').localeCompare(a.lotId || ''));
}

export async function syncPorterBatchAllocation(batchLotId) {
  const batches = await getAll('porterBatches');
  const targetKey = String(batchLotId || '').trim().toUpperCase();
  const batch = batches.find(b => (b.lotId || '').trim().toUpperCase() === targetKey);
  if (!batch) return null;

  const canonicalLotId = batch.lotId;
  const allMaterials = await getAll('materialOrders');
  const batchOrders = allMaterials.filter(m =>
    (m.batchId || '').trim().toUpperCase() === targetKey ||
    (m.lotId || '').trim().toUpperCase() === targetKey
  );

  // Track highest already-assigned list number to assign missing ones without collisions
  let maxListNum = 0;
  for (const ord of batchOrders) {
    const n = parseInt(ord.lotListNumber, 10);
    if (!isNaN(n) && n > maxListNum) maxListNum = n;
  }

  const ordersCount = batchOrders.length;
  let deliveryCostPerOrder = 0;
  const allocationMode = batch.allocationMode || 'Equal Split';
  const totalPorterCharge = parseFloat(batch.totalPorterCharge) || 0;

  if (allocationMode === 'Equal Split' && ordersCount > 0) {
    deliveryCostPerOrder = parseFloat((totalPorterCharge / ordersCount).toFixed(2));
  } else if (allocationMode === 'Single Payer / Custom') {
    deliveryCostPerOrder = parseFloat(batch.deliveryCostPerOrder) || 0;
  }

  let totalWholesaleCost = 0;

  for (let i = 0; i < batchOrders.length; i++) {
    const order = batchOrders[i];
    if (!order.lotListNumber) {
      maxListNum += 1;
      order.lotListNumber = maxListNum;
    }
    order.batchId = canonicalLotId;
    order.lotId = canonicalLotId;
    totalWholesaleCost += parseFloat(order.wholesaleTotal) || 0;

    if (allocationMode === 'Equal Split') {
      order.porterCharge = deliveryCostPerOrder;
    }
    if (order.orderType !== 'Project Order' && !order.linkedProjectId) {
      const unitPrice = parseFloat(order.totalPrice || order.unitPrice) || 0;
      const wholesale = parseFloat(order.wholesaleTotal || order.wholesaleRate) || 0;
      const porter = parseFloat(order.porterCharge) || 0;
      order.netProfit = parseFloat((unitPrice - wholesale - porter).toFixed(2));
    } else {
      order.netProfit = 0;
    }
    await update('materialOrders', order);

    // Sync batchId and list number to linked project regardless of allocation mode
    if (order.linkedProjectId) {
      const proj = await getById('projectOrders', order.linkedProjectId);
      if (proj) {
        proj.batchId = canonicalLotId;
        proj.lotListNumber = order.lotListNumber;
        await update('projectOrders', proj);
      }
    }
  }

  batch.ordersCount = ordersCount;
  batch.totalWholesaleCost = parseFloat(totalWholesaleCost.toFixed(2));
  if (allocationMode === 'Equal Split') {
    batch.deliveryCostPerOrder = deliveryCostPerOrder;
  }

  await update('porterBatches', batch);
  return batch;
}

export async function linkProjectToMaterial(projectId, materialOrderId, miscExpenses = null) {
  const project = await getById('projectOrders', projectId);
  const material = await getById('materialOrders', materialOrderId);

  if (!project || !material) return null;

  const wholesaleCost = parseFloat(material.wholesaleTotal || material.wholesaleRate) || 0;
  project.materialOrderId = material.id;
  project.materialCost = wholesaleCost;
  project.materialItem = material.materialItem || '';

  if (miscExpenses !== null) {
    project.miscExpenses = parseFloat(miscExpenses) || 0;
  }

  const payment = parseFloat(project.payment) || 0;
  const received = parseFloat(project.received) || 0;
  const misc = parseFloat(project.miscExpenses) || 0;

  project.pending = payment - received;
  project.profit = payment - wholesaleCost - misc;

  await update('projectOrders', project);

  material.linkedProjectId = project.id;
  await update('materialOrders', material);

  return project;
}

export async function resetProjectOrdersToSeed(seedOrders) {
  await clearStore('projectOrders');
  const items = JSON.parse(JSON.stringify(seedOrders));
  for (let i = 0; i < items.length; i++) {
    items[i].id = items[i].id ?? (i + 1);
    items[i].displayId = items[i].displayId ?? items[i].id;
  }
  await bulkSaveToLocalStore('projectOrders', items);
  await cloudBulkSave('projectOrders', items);
  memoryCache.set('projectOrders', items);
  return items.length;
}

export async function resetMaterialOrdersToSeed(seedOrders) {
  await clearStore('materialOrders');
  const items = JSON.parse(JSON.stringify(seedOrders));
  for (let i = 0; i < items.length; i++) {
    items[i].id = items[i].id ?? (i + 1);
    items[i].displayId = items[i].displayId ?? items[i].id;
  }
  await bulkSaveToLocalStore('materialOrders', items);
  await cloudBulkSave('materialOrders', items);
  memoryCache.set('materialOrders', items);
  return items.length;
}

// === Project Recipes & Bill of Materials (BOM) ===

export async function getProjectTemplates() {
  const custom = await getAll('projectTemplates');
  if (custom && custom.length > 0) return custom;
  return await getDefaultProjectRecipes();
}

export async function saveProjectTemplate(template) {
  const templates = await getAll('projectTemplates');
  const existing = templates.find(t => 
    t.name.toLowerCase().trim() === template.name.toLowerCase().trim() ||
    idsEqual(t.id, template.id)
  );

  if (existing) {
    template.id = existing.id;
    await update('projectTemplates', template);
  } else {
    template.id = template.id || `recipe-${Date.now()}`;
    await add('projectTemplates', template);
  }
  return template;
}

export async function deleteProjectTemplate(templateId) {
  return remove('projectTemplates', templateId);
}

// === Component Catalog ===

export async function getCatalog() {
  const items = await getAll('catalog');
  if (items && items.length > 0) return items;
  return await getDefaultCatalogData();
}

export async function searchCatalog(query = '', limit = 25) {
  const catalog = await getCatalog();
  if (!query) return catalog.slice(0, limit);
  const q = query.toLowerCase().trim();
  return catalog.filter(item =>
    (item.name && item.name.toLowerCase().includes(q)) ||
    (item.category && item.category.toLowerCase().includes(q)) ||
    (item.pricing_notes && item.pricing_notes.toLowerCase().includes(q))
  ).slice(0, limit);
}

// === Auto-create / Link Material Procurement Order from Project Order ===

export async function autoCreateLinkedMaterialOrder(projectOrder, componentsList = []) {
  if (!projectOrder) return null;
  await ensureStoreReady('materialOrders', true);

  let formattedItems = '';
  if (Array.isArray(componentsList) && componentsList.length > 0) {
    formattedItems = componentsList.map(c => `• ${c.name} (${c.qty || 1})`).join('\n');
  } else if (projectOrder.materialItem) {
    formattedItems = projectOrder.materialItem;
  }

  const allMaterials = await getAll('materialOrders');
  let existingMaterial = null;

  if (projectOrder.materialOrderId) {
    existingMaterial = allMaterials.find(m => idsEqual(m.id, projectOrder.materialOrderId));
  }
  if (!existingMaterial && projectOrder.id) {
    existingMaterial = allMaterials.find(m => idsEqual(m.linkedProjectId, projectOrder.id));
  }

  const materialCost = parseFloat(projectOrder.materialCost) || 0;

  if (existingMaterial) {
    // Update existing linked procurement ticket under customer's name
    // Customer price for parts alone is 0 because the customer is billed for the complete project
    existingMaterial.customerName = projectOrder.name;
    existingMaterial.orderType = 'Project Order';
    existingMaterial.materialItem = formattedItems || existingMaterial.materialItem;
    existingMaterial.unitPrice = 0;
    existingMaterial.totalPrice = 0;
    existingMaterial.received = 0;
    existingMaterial.balance = 0;
    existingMaterial.netProfit = 0;
    existingMaterial.contactNo = projectOrder.phone || existingMaterial.contactNo || '';
    existingMaterial.notes = `Project #${getDisplayId(projectOrder) || ''}: ${projectOrder.projectName || ''}`;
    existingMaterial.linkedProjectId = projectOrder.id;
    if (projectOrder.batchId) existingMaterial.batchId = projectOrder.batchId;
    if (projectOrder.lotListNumber) existingMaterial.lotListNumber = projectOrder.lotListNumber;
    
    // Sync wholesale cost if project has an updated cost
    if (materialCost > 0 && (!existingMaterial.wholesaleTotal || existingMaterial.wholesaleTotal === 0)) {
      existingMaterial.wholesaleTotal = materialCost;
      existingMaterial.wholesaleRate = materialCost;
      existingMaterial.wholesalerStatus = 'Received';
    }

    await update('materialOrders', existingMaterial);
    return existingMaterial;
  } else {
    // Create new linked procurement ticket
    const newMaterial = {
      customerName: projectOrder.name,
      orderType: 'Project Order',
      orderDate: projectOrder.orderDate || getLocalDateString(),
      materialItem: formattedItems,
      qty: 1,
      unitPrice: 0,
      totalPrice: 0,
      received: 0,
      balance: 0,
      wholesaler: 'Rajindra Electronics',
      wholesaleTotal: materialCost,
      wholesaleRate: materialCost,
      batchId: projectOrder.batchId || '',
      lotListNumber: projectOrder.lotListNumber || null,
      porterCharge: 0,
      netProfit: 0,
      wholesalerStatus: materialCost > 0 ? 'Received' : 'Pending',
      orderStatus: projectOrder.status === 'delivered' ? 'delivered' : 'pending',
      contactNo: projectOrder.phone || '',
      notes: `Project #${getDisplayId(projectOrder) || 'New'}: ${projectOrder.projectName || ''}`,
      linkedProjectId: projectOrder.id || null
    };

    const newId = await add('materialOrders', newMaterial);
    newMaterial.id = newId;

    // Link back to project order
    if (projectOrder.id) {
      projectOrder.materialOrderId = newId;
      projectOrder.materialItem = formattedItems;
      await update('projectOrders', projectOrder);
    }

    return newMaterial;
  }
}

// === Consolidated Wholesaler Procurement Generator ===

export async function getConsolidatedProcurement(filterMode = 'pending') {
  const [materialOrders, catalog] = await Promise.all([
    getAll('materialOrders'),
    getCatalog()
  ]);

  // Select which orders to consolidate
  let ordersToProcess;
  if (filterMode === 'pending') {
    // All orders that are un-batched or still pending wholesaler procurement
    ordersToProcess = materialOrders.filter(m =>
      !m.batchId ||
      !m.lotId ||
      m.orderStatus === 'pending' ||
      m.orderStatus === 'waiting' ||
      m.wholesalerStatus?.toLowerCase() === 'pending' ||
      m.wholesaleStatus?.toLowerCase() === 'pending'
    );
  } else if (filterMode.startsWith('LOT-')) {
    ordersToProcess = materialOrders.filter(m => m.batchId === filterMode);
  } else {
    ordersToProcess = materialOrders;
  }

  // Component aggregator map: normalizedName -> { name, totalQty, orders: [...], catalogItem }
  const componentMap = new Map();

  function addComponent(rawName, qty, orderInfo) {
    if (!rawName) return;
    const cleanName = rawName.trim().replace(/^[-•*]\s*/, '').replace(/\s*\(\d+\)$/, '').trim();
    if (!cleanName || cleanName.length < 2) return;

    const key = cleanName.toLowerCase();
    if (!componentMap.has(key)) {
      const matched = findCatalogMatch(cleanName, catalog);

      componentMap.set(key, {
        name: matched ? matched.name : cleanName,
        totalQty: 0,
        orders: [],
        wholesaleUnitCost: matched ? (matched.wholesale_unit_cost || 0) : 0,
        category: matched ? matched.category : 'General'
      });
    }

    const record = componentMap.get(key);
    const parsedQty = parseInt(qty, 10) || 1;
    record.totalQty += parsedQty;
    record.orders.push({
      customerName: orderInfo.customerName || 'Customer',
      orderType: orderInfo.orderType || 'Order',
      orderId: orderInfo.id,
      batchId: orderInfo.batchId || '',
      qty: parsedQty
    });
  }

  // Parse components from materialItem strings
  ordersToProcess.forEach(order => {
    const text = order.materialItem || '';
    if (!text.trim()) return;

    // Splits lines by newline, bullet, or comma
    const lines = text.split(/[\n•\r]+/).filter(l => l.trim().length > 0);
    
    lines.forEach(line => {
      let qty = 1;
      let name = line.trim();

      const qtyMatch1 = line.match(/\((\d+)\)/); // (2)
      const qtyMatch2 = line.match(/—\s*(\d+)/); // — 2
      const qtyMatch3 = line.match(/[x×]\s*(\d+)/i); // x2 or ×2
      const qtyMatch4 = line.match(/Qty:\s*(\d+)/i); // Qty: 2
      const qtyMatch5 = line.match(/^(\d+)\s*[x×]\s+/i); // 2x Item

      if (qtyMatch1) {
        qty = parseInt(qtyMatch1[1], 10);
        name = line.replace(/\(\d+\)/, '');
      } else if (qtyMatch2) {
        qty = parseInt(qtyMatch2[1], 10);
        name = line.replace(/—\s*\d+/, '');
      } else if (qtyMatch3) {
        qty = parseInt(qtyMatch3[1], 10);
        name = line.replace(/[x×]\s*\d+/i, '');
      } else if (qtyMatch4) {
        qty = parseInt(qtyMatch4[1], 10);
        name = line.replace(/Qty:\s*\d+/i, '');
      } else if (qtyMatch5) {
        qty = parseInt(qtyMatch5[1], 10);
        name = line.replace(/^\d+\s*[x×]\s+/i, '');
      }

      addComponent(name, qty, order);
    });
  });

  const consolidatedList = Array.from(componentMap.values()).sort((a, b) => b.totalQty - a.totalQty);
  const totalUnits = consolidatedList.reduce((sum, item) => sum + item.totalQty, 0);
  const estWholesaleTotal = consolidatedList.reduce((sum, item) => sum + (item.totalQty * item.wholesaleUnitCost), 0);

  return {
    items: consolidatedList,
    totalUniqueItems: consolidatedList.length,
    totalUnits,
    estimatedWholesaleTotal: parseFloat(estWholesaleTotal.toFixed(2)),
    orderCount: ordersToProcess.length,
    orders: ordersToProcess
  };
}

export async function batchOrdersIntoLot(
  orderIds,
  lotId,
  porterCharge = null,
  wholesaler = null,
  allocationMode = null,
  options = {}
) {
  if (!orderIds || !orderIds.length || !lotId) return 0;
  const cleanLotId = normalizeLotId(lotId);
  if (porterCharge !== null && porterCharge !== undefined && (parseFloat(porterCharge) || 0) < 0) {
    throw new Error('Porter charge cannot be negative');
  }

  await Promise.all([
    ensureStoreReady('materialOrders', true),
    ensureStoreReady('porterBatches', true)
  ]);

  const targetKey = cleanLotId.toUpperCase();
  const [existingBatches, allMaterials] = await Promise.all([
    getAll('porterBatches'),
    getAll('materialOrders')
  ]);

  const batch = existingBatches.find(b => (b.lotId || '').trim().toUpperCase() === targetKey);
  const canonicalLotId = batch ? batch.lotId : cleanLotId;
  const isAppend = Boolean(options.appendMode || (batch && porterCharge === null));

  // Preserve existing list numbers already inside this LOT so appended orders continue at maxList + 1
  const existingLotOrders = allMaterials.filter(m =>
    (m.batchId || '').trim().toUpperCase() === targetKey ||
    (m.lotId || '').trim().toUpperCase() === targetKey
  );
  let maxListNum = 0;
  for (const existingOrder of existingLotOrders) {
    const n = parseInt(existingOrder.lotListNumber, 10);
    if (!isNaN(n) && n > maxListNum) maxListNum = n;
  }
  if (maxListNum === 0 && existingLotOrders.length > 0) {
    maxListNum = existingLotOrders.length;
  }

  const resolvedWholesaler = (wholesaler && String(wholesaler).trim() && (!isAppend || options.overrideWholesaler))
    ? String(wholesaler).trim()
    : (batch?.wholesaler || (wholesaler ? String(wholesaler).trim() : 'Rajindra Electronics'));

  const resolvedMode = (allocationMode && (!isAppend || options.overrideAllocationMode))
    ? allocationMode
    : (batch?.allocationMode || allocationMode || 'Equal Split');

  const resolvedPorter = (batch && !options.overridePorter && (isAppend || porterCharge === null))
    ? (parseFloat(batch.totalPorterCharge) || 0)
    : (parseFloat(porterCharge) || 0);

  let touchedCount = 0;

  for (let i = 0; i < orderIds.length; i++) {
    const id = orderIds[i];
    const order = await getById('materialOrders', id);
    if (!order) continue;

    const alreadyInThisLot =
      (order.batchId || '').trim().toUpperCase() === targetKey ||
      (order.lotId || '').trim().toUpperCase() === targetKey;

    const listNum = (alreadyInThisLot && order.lotListNumber)
      ? parseInt(order.lotListNumber, 10)
      : ++maxListNum;

    order.batchId = canonicalLotId;
    order.lotId = canonicalLotId;
    order.lotListNumber = listNum;
    order.wholesaleStatus = 'received';
    order.wholesalerStatus = 'Received';
    order.wholesaler = resolvedWholesaler || order.wholesaler || 'Rajindra Electronics';

    await update('materialOrders', order);
    touchedCount++;

    // If linked to a Project Order, update project order with batchId & lotListNumber
    if (order.linkedProjectId) {
      const proj = await getById('projectOrders', order.linkedProjectId);
      if (proj) {
        proj.batchId = canonicalLotId;
        proj.lotListNumber = listNum;
        const wholesale = parseFloat(order.wholesaleTotal) || 0;
        if (wholesale > 0) {
          proj.materialCost = wholesale;
          const pay = parseFloat(proj.payment) || 0;
          const misc = parseFloat(proj.miscExpenses) || 0;
          proj.profit = parseFloat((pay - proj.materialCost - misc).toFixed(2));
        }
        await update('projectOrders', proj);
      }
    }
  }

  const now = (options?.date && String(options.date).trim()) || getLocalDateString();

  if (!batch) {
    await add('porterBatches', {
      lotId: canonicalLotId,
      date: now,
      wholesaler: resolvedWholesaler,
      totalPorterCharge: resolvedPorter,
      ordersCount: touchedCount,
      deliveryCostPerOrder: touchedCount > 0 && resolvedMode === 'Equal Split'
        ? parseFloat((resolvedPorter / touchedCount).toFixed(2))
        : 0,
      deliveryStatus: 'Pending',
      allocationMode: resolvedMode,
      totalWholesaleCost: 0,
      notes: `${canonicalLotId} - ${touchedCount} Consolidated Orders`
    });
  } else {
    batch.totalPorterCharge = resolvedPorter;
    batch.wholesaler = resolvedWholesaler;
    batch.allocationMode = resolvedMode;
    await update('porterBatches', batch);
  }

  // Recompute ordersCount, totalWholesaleCost, Equal Split Porter charge & netProfit across ALL LOT members
  await syncPorterBatchAllocation(canonicalLotId);

  return touchedCount;
}

/**
 * Get comprehensive LOT packet data for multi-page PDF generation & workshop slips
 * Each order is mapped to List 1, List 2, List 3... with its customer, project, and component checklist
 */
export async function getLotPacketData(lotId) {
  const [batches, allMaterials, allProjects, catalog] = await Promise.all([
    getAll('porterBatches'),
    getAll('materialOrders'),
    getAll('projectOrders'),
    getCatalog()
  ]);

  const targetKey = normalizeLotKey(lotId);
  const matchedBatch = batches.find(b => normalizeLotKey(b.lotId) === targetKey);
  const canonicalLotId = matchedBatch?.lotId || String(lotId || '').trim();

  const batch = matchedBatch || {
    lotId: canonicalLotId,
    date: getLocalDateString(),
    wholesaler: 'Rajindra Electronics',
    totalPorterCharge: 0,
    ordersCount: 0,
    deliveryStatus: 'Pending'
  };

  // Find all material orders in this lot (case-insensitive match)
  const lotMaterials = allMaterials.filter(m =>
    normalizeLotKey(m.batchId) === targetKey ||
    normalizeLotKey(m.lotId) === targetKey
  );

  // Sort orders by lotListNumber (or order id)
  lotMaterials.sort((a, b) => (parseInt(a.lotListNumber, 10) || 999) - (parseInt(b.lotListNumber, 10) || 999));

  // Build mapped lists with customer, project details and parsed component items
  const mappedLists = lotMaterials.map((m, idx) => {
    const listNumber = m.lotListNumber || (idx + 1);
    let linkedProj = null;
    if (m.linkedProjectId) {
      linkedProj = allProjects.find(p => String(p.id) === String(m.linkedProjectId));
    }

    const customerName = m.customerName || linkedProj?.name || 'Customer';
    const projectTitle = linkedProj?.projectName || m.notes?.replace(/^Project:\s*/i, '') || m.materialItem?.slice(0, 30) || 'Components';
    const phone = m.contactNo || linkedProj?.phone || '';

    // Parse items into clean array: [{ name, qty }]
    const rawText = m.materialItem || '';
    const lines = rawText.split(/[\n•\r,]+/).filter(l => l.trim().length > 0);
    const components = [];

    lines.forEach(l => {
      let qty = 1;
      let name = l.trim();
      const m1 = l.match(/\((\d+)\)/);
      const m2 = l.match(/—\s*(\d+)/);
      const m3 = l.match(/[x×]\s*(\d+)/i);
      const m4 = l.match(/^(\d+)\s*[x×]\s+/i);
      const m5 = l.match(/Qty:\s*(\d+)/i);

      if (m1) { qty = parseInt(m1[1], 10); name = l.replace(/\(\d+\)/, ''); }
      else if (m2) { qty = parseInt(m2[1], 10); name = l.replace(/—\s*\d+/, ''); }
      else if (m3) { qty = parseInt(m3[1], 10); name = l.replace(/[x×]\s*\d+/i, ''); }
      else if (m4) { qty = parseInt(m4[1], 10); name = l.replace(/^\d+\s*[x×]\s+/i, ''); }
      else if (m5) { qty = parseInt(m5[1], 10); name = l.replace(/Qty:\s*\d+/i, ''); }

      name = name.replace(/^[-*•\s]+/, '').replace(/\s*\(\d+\)$/, '').trim();
      if (name) {
        components.push({ name, qty });
      }
    });

    return {
      listNumber,
      orderId: m.id,
      linkedProjectId: m.linkedProjectId || null,
      customerName,
      projectTitle,
      phone,
      orderDate: m.orderDate || '',
      wholesaleTotal: parseFloat(m.wholesaleTotal) || 0,
      orderStatus: m.orderStatus || 'pending',
      rawText,
      components: components.length > 0 ? components : [{ name: rawText || 'Hardware Kit', qty: 1 }]
    };
  });

  // Build Master Sourcing Checklist (Aggregated across all lists for Rajindra Electronics)
  const masterMap = new Map();
  mappedLists.forEach(list => {
    list.components.forEach(item => {
      const key = item.name.toLowerCase().trim();
      if (!masterMap.has(key)) {
        const matched = findCatalogMatch(item.name, catalog);
        masterMap.set(key, {
          name: matched ? matched.name : item.name,
          category: matched ? matched.category : 'General',
          wholesaleUnitCost: matched ? (matched.wholesale_unit_cost || 0) : 0,
          totalQty: 0,
          lists: []
        });
      }
      const record = masterMap.get(key);
      record.totalQty += item.qty;
      record.lists.push({
        listNumber: list.listNumber,
        customerName: list.customerName,
        qty: item.qty
      });
    });
  });

  const masterList = Array.from(masterMap.values()).sort((a, b) => b.totalQty - a.totalQty);
  const totalUnits = masterList.reduce((sum, item) => sum + item.totalQty, 0);
  const totalWholesaleCost = lotMaterials.reduce((sum, m) => sum + (parseFloat(m.wholesaleTotal) || 0), 0);

  return {
    batch,
    lotId,
    wholesaler: batch.wholesaler || 'Rajindra Electronics',
    date: batch.date || getLocalDateString(),
    totalPorterCharge: parseFloat(batch.totalPorterCharge) || 0,
    totalWholesaleCost: parseFloat(totalWholesaleCost.toFixed(2)),
    deliveryCostPerOrder: parseFloat(batch.deliveryCostPerOrder) || 0,
    orderCount: mappedLists.length,
    totalUnits,
    lists: mappedLists,
    masterList
  };
}

/**
 * =================================================================
 * Team Members & Work Tasks (RBAC & Workshop Delegation)
 * =================================================================
 */

function isOwnedBySessionWorker(record, memberIdField, authUidField) {
  if (!record) return false;
  const activeSession = getSessionSnapshot();
  if (!activeSession || activeSession.role !== 'worker') return false;
  const activeUid = String(activeSession.uid || activeSession.id || '');
  const activeMemberId = activeSession.teamMemberId ?? activeSession.id ?? null;
  if (activeUid && record[authUidField] && String(record[authUidField]) === activeUid) {
    return true;
  }
  if (activeUid && record[memberIdField] !== undefined && record[memberIdField] !== null && String(record[memberIdField]) === activeUid) {
    return true;
  }
  if (activeMemberId !== undefined && activeMemberId !== null && activeMemberId !== '' && idsEqual(record[memberIdField], activeMemberId)) {
    return true;
  }
  return false;
}

export async function getTeamMembers() {
  const role = getSessionRole();
  const storeName = role === 'admin' ? 'teamMembers' : 'teamProfiles';
  const members = await getAll(storeName);
  return members.sort((a, b) => (a.name || '').localeCompare(b.name || ''));
}

export async function getWorkTasks(filters = {}) {
  let tasks = await getAll('workTasks');
  const role = getSessionRole();

  if (role === 'worker') {
    tasks = tasks.filter(t => isOwnedBySessionWorker(t, 'assignedToId', 'assignedAuthUid'));
  } else if (filters.workerId) {
    tasks = tasks.filter(t =>
      idsEqual(t.assignedToId, filters.workerId) ||
      (t.assignedAuthUid && String(t.assignedAuthUid) === String(filters.workerId))
    );
  }

  if (filters.status && filters.status !== 'all') {
    tasks = tasks.filter(t => t.status === filters.status);
  }

  if (filters.search) {
    const q = filters.search.toLowerCase().trim();
    tasks = tasks.filter(t => 
      (t.title && t.title.toLowerCase().includes(q)) ||
      (t.projectName && t.projectName.toLowerCase().includes(q)) ||
      (t.assignedToName && t.assignedToName.toLowerCase().includes(q)) ||
      (t.type && t.type.toLowerCase().includes(q))
    );
  }

  return tasks.sort((a, b) => {
    // Priority first (urgent -> standard -> relaxed), then due date
    const priorityWeight = { urgent: 3, standard: 2, relaxed: 1 };
    const pDiff = (priorityWeight[b.priority] || 2) - (priorityWeight[a.priority] || 2);
    if (pDiff !== 0) return pDiff;
    return new Date(a.dueDate || '9999-12-31').getTime() - new Date(b.dueDate || '9999-12-31').getTime();
  });
}

/**
 * Automatically sync a workTask from a Project Order when an assignment is made
 */
export async function syncProjectTask(project) {
  if (!project) return null;
  const allTasks = await getAll('workTasks');
  const existingTask = allTasks.find(t => idsEqual(t.projectId, project.id));

  // If unassigned and no existing task, nothing to do
  if (!project.assignedWorkerId && !existingTask) {
    return null;
  }

  const teamMembers = await getAll('teamMembers');
  const worker = teamMembers.find(m =>
    idsEqual(m.id, project.assignedWorkerId) ||
    (m.authUid && String(m.authUid) === String(project.assignedWorkerId))
  );

  if (existingTask) {
    if (!project.assignedWorkerId) {
      // Worker unassigned, remove task or mark unassigned
      existingTask.assignedToId = null;
      existingTask.assignedAuthUid = null;
      existingTask.assignedToName = 'Unassigned';
    } else {
      existingTask.assignedToId = worker ? worker.id : project.assignedWorkerId;
      existingTask.assignedAuthUid = worker?.authUid || project.assignedAuthUid || null;
      existingTask.assignedToName = worker ? worker.name : 'Unknown';
    }
    existingTask.title = project.projectName || `Project #${getDisplayId(project)}`;
    existingTask.projectName = project.projectName || '';
    existingTask.type = project.workType || 'Hardware & IoT';
    existingTask.priority = project.workPriority || 'standard';
    existingTask.dueDate = project.workerDeadline || project.deadline || '';
    existingTask.description = project.requirements || project.specs || project.materialItem || '';
    existingTask.adminNotes = project.workerBrief || '';
    if ('workerReferenceLinks' in project) {
      existingTask.referenceLinks = project.workerReferenceLinks ? [project.workerReferenceLinks] : [];
    }
    existingTask.updatedAt = new Date().toISOString();
    await update('workTasks', existingTask);
    return existingTask;
  } else if (project.assignedWorkerId) {
    // Create new task
    const newTask = {
      title: project.projectName || `Project #${getDisplayId(project)}`,
      projectName: project.projectName || '',
      projectId: project.id,
      assignedToId: worker ? worker.id : project.assignedWorkerId,
      assignedAuthUid: worker?.authUid || project.assignedAuthUid || null,
      assignedToName: worker ? worker.name : 'Unknown',
      assignedBy: 'Admin',
      type: project.workType || 'Hardware & IoT',
      priority: project.workPriority || 'standard',
      status: 'assigned', // assigned, in_progress, review, completed
      dueDate: project.workerDeadline || project.deadline || '',
      description: project.requirements || project.specs || project.materialItem || '',
      adminNotes: project.workerBrief || '',
      referenceLinks: project.workerReferenceLinks ? [project.workerReferenceLinks] : [],
      deliverableLink: '',
      workerNotes: '',
      comments: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    const created = await add('workTasks', newTask);
    return created;
  }
}

/**
 * Worker updates task status & deliverable link
 */
export async function updateTaskStatus(taskId, status, deliverableLink = '', workerNotes = '') {
  const role = getSessionRole();
  const normalizedNextStatus = String(status || '').trim().toLowerCase();
  if (role === 'worker' && normalizedNextStatus === 'completed') {
    throw new Error('Unauthorized: Only administrators can mark tasks completed');
  }
  const task = await getById('workTasks', taskId);
  if (!task) throw new Error('Task not found');
  if (role === 'worker' && !isOwnedBySessionWorker(task, 'assignedToId', 'assignedAuthUid')) {
    throw new Error('Unauthorized: Task is not assigned to your account');
  }
  if (role === 'worker' && String(task.status || '').trim().toLowerCase() === 'completed') {
    throw new Error('Unauthorized: Completed tasks are locked and can only be modified by administrators');
  }
  const allowedStatuses = role === 'worker'
    ? ['assigned', 'in_progress', 'review']
    : ['assigned', 'in_progress', 'review', 'completed'];
  if (!allowedStatuses.includes(normalizedNextStatus)) {
    throw new Error(`Invalid task status: ${status}`);
  }

  task.status = normalizedNextStatus;
  if (deliverableLink) task.deliverableLink = deliverableLink;
  if (workerNotes !== undefined && workerNotes !== null && String(workerNotes).trim() !== '') {
    task.workerNotes = String(workerNotes).trim();
  }
  task.updatedAt = new Date().toISOString();

  await update('workTasks', task);

  // If approved/completed and linked to a project order, sync project.status cleanly
  if (status === 'completed' && task.projectId && isStoreAllowedForSession('projectOrders')) {
    const project = await getById('projectOrders', task.projectId);
    if (project && String(project.status || '').toLowerCase() !== 'delivered') {
      project.status = 'completed';
      await update('projectOrders', project);
    }
  }

  // If approved/completed and linked to a creative/assignment order, sync assignment.status cleanly
  if (status === 'completed' && task.assignmentId && isStoreAllowedForSession('assignmentOrders')) {
    const assignment = await getById('assignmentOrders', task.assignmentId);
    if (assignment && String(assignment.status || '').toLowerCase() !== 'delivered') {
      assignment.status = 'completed';
      await update('assignmentOrders', assignment);
    }
  }

  return task;
}

/**
 * Add a comment to a task (internal communication between Admin and Worker)
 */
export async function addTaskComment(taskId, authorName, text) {
  const task = await getById('workTasks', taskId);
  if (!task) throw new Error('Task not found');
  if (getSessionRole() === 'worker' && !isOwnedBySessionWorker(task, 'assignedToId', 'assignedAuthUid')) {
    throw new Error('Unauthorized: Task is not assigned to your account');
  }

  if (!Array.isArray(task.comments)) {
    task.comments = [];
  }

  task.comments.push({
    author: authorName,
    text: text.trim(),
    time: new Date().toISOString()
  });
  task.updatedAt = new Date().toISOString();

  await update('workTasks', task);
  return task;
}

/**
 * =================================================================
 * Assignment & Creative Orders (Reports, Posters, Handwritten Files)
 * =================================================================
 */

export async function getAssignmentOrders(filters = {}) {
  let orders = await getAll('assignmentOrders');

  if (filters.status && filters.status !== 'all') {
    orders = orders.filter(o => o.status === filters.status);
  }

  if (filters.category && filters.category !== 'all') {
    orders = orders.filter(o => o.serviceCategory === filters.category);
  }

  if (filters.search) {
    const q = filters.search.toLowerCase().trim();
    orders = orders.filter(o =>
      (o.title && o.title.toLowerCase().includes(q)) ||
      (o.customerName && o.customerName.toLowerCase().includes(q)) ||
      (o.contactNo && o.contactNo.includes(q)) ||
      (o.serviceCategory && o.serviceCategory.toLowerCase().includes(q)) ||
      (o.assignedWorkerName && o.assignedWorkerName.toLowerCase().includes(q))
    );
  }

  return orders.sort((a, b) => new Date(b.orderDate || 0).getTime() - new Date(a.orderDate || 0).getTime());
}

export async function getAssignmentStats() {
  const orders = await getAll('assignmentOrders');
  const totalOrders = orders.length;
  let totalRevenue = 0;
  let totalReceived = 0;
  let totalPending = 0;
  let totalOutOfPocket = 0;
  let totalProfit = 0;

  orders.forEach(o => {
    const price = parseFloat(o.totalPrice) || 0;
    const rec = parseFloat(o.received) || 0;
    const pend = (o.balance !== undefined && o.balance !== null && o.balance !== '')
      ? parseFloat(o.balance)
      : (price - rec);
    const cost = parseFloat(o.outOfPocketCost) || 0;
    const prof = (o.netProfit !== undefined && o.netProfit !== null && o.netProfit !== '')
      ? parseFloat(o.netProfit)
      : (price - cost);

    totalRevenue += price;
    totalReceived += rec;
    totalPending += pend;
    totalOutOfPocket += cost;
    totalProfit += prof;
  });

  const activeCount = orders.filter(o => o.status !== 'delivered' && o.status !== 'completed').length;

  return {
    totalOrders,
    activeCount,
    totalRevenue: parseFloat(totalRevenue.toFixed(2)),
    totalReceived: parseFloat(totalReceived.toFixed(2)),
    totalPending: parseFloat(totalPending.toFixed(2)),
    totalOutOfPocket: parseFloat(totalOutOfPocket.toFixed(2)),
    totalProfit: parseFloat(totalProfit.toFixed(2)),
    orders,
  };
}

/**
 * Sync Assignment Order to Work Portal for the assigned worker
 */
export async function syncAssignmentTask(assignment) {
  if (!assignment) return null;
  const allTasks = await getAll('workTasks');
  const existingTask = allTasks.find(t => idsEqual(t.assignmentId, assignment.id));

  if (!assignment.assignedWorkerId && !existingTask) {
    return null;
  }

  const teamMembers = await getAll('teamMembers');
  const worker = teamMembers.find(m =>
    idsEqual(m.id, assignment.assignedWorkerId) ||
    (m.authUid && String(m.authUid) === String(assignment.assignedWorkerId))
  );

  if (existingTask) {
    if (!assignment.assignedWorkerId) {
      existingTask.assignedToId = null;
      existingTask.assignedAuthUid = null;
      existingTask.assignedToName = 'Unassigned';
    } else {
      existingTask.assignedToId = worker ? worker.id : assignment.assignedWorkerId;
      existingTask.assignedAuthUid = worker?.authUid || assignment.assignedAuthUid || null;
      existingTask.assignedToName = worker ? worker.name : 'Unknown';
    }
    existingTask.title = assignment.title || `Assignment #${getDisplayId(assignment)}`;
    existingTask.type = assignment.serviceCategory || 'Assignment / Report Writing';
    existingTask.priority = assignment.workerPriority || 'standard';
    existingTask.dueDate = assignment.workerDeadline || assignment.dueDate || '';
    existingTask.description = `${assignment.instructions || ''}\n\nFormat: ${assignment.paperType || 'Standard'} • Pages/Qty: ${assignment.pageCount || '—'} • Binding: ${assignment.bindingType || 'None'}`;
    if ('referenceLinks' in assignment) {
      existingTask.referenceLinks = assignment.referenceLinks ? [assignment.referenceLinks] : [];
    }
    existingTask.updatedAt = new Date().toISOString();
    await update('workTasks', existingTask);
    return existingTask;
  } else if (assignment.assignedWorkerId) {
    const newTask = {
      title: assignment.title || `Assignment #${getDisplayId(assignment)}`,
      assignmentId: assignment.id,
      assignedToId: worker ? worker.id : assignment.assignedWorkerId,
      assignedAuthUid: worker?.authUid || assignment.assignedAuthUid || null,
      assignedToName: worker ? worker.name : 'Unknown',
      assignedBy: 'Admin',
      type: assignment.serviceCategory || 'Assignment / Report Writing',
      priority: assignment.workerPriority || 'standard',
      status: 'assigned',
      dueDate: assignment.workerDeadline || assignment.dueDate || '',
      description: `${assignment.instructions || ''}\n\nFormat: ${assignment.paperType || 'Standard'} • Pages/Qty: ${assignment.pageCount || '—'} • Binding: ${assignment.bindingType || 'None'}`,
      referenceLinks: assignment.referenceLinks ? [assignment.referenceLinks] : [],
      deliverableLink: '',
      workerNotes: '',
      comments: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    return await add('workTasks', newTask);
  }
}

/**
 * =================================================================
 * Staff Expenses & Workshop Reimbursements
 * =================================================================
 */

export async function getStaffExpenses(filters = {}) {
  let expenses = await getAll('staffExpenses');
  const role = getSessionRole();

  if (role === 'worker') {
    expenses = expenses.filter(e => isOwnedBySessionWorker(e, 'workerId', 'authUid'));
  } else if (filters.workerId) {
    expenses = expenses.filter(e =>
      idsEqual(e.workerId, filters.workerId) ||
      (e.authUid && String(e.authUid) === String(filters.workerId))
    );
  }

  if (filters.status && filters.status !== 'all') {
    expenses = expenses.filter(e => e.status === filters.status);
  }

  if (filters.projectId) {
    expenses = expenses.filter(e => idsEqual(e.linkedProjectId, filters.projectId));
  }

  return expenses.sort((a, b) => new Date(b.date || b.createdAt || 0).getTime() - new Date(a.date || a.createdAt || 0).getTime());
}

export async function getExpenseStats(workerId = null) {
  let expenses = await getAll('staffExpenses');
  if (getSessionRole() === 'worker') {
    expenses = expenses.filter(e => isOwnedBySessionWorker(e, 'workerId', 'authUid'));
  } else if (workerId) {
    expenses = expenses.filter(e =>
      idsEqual(e.workerId, workerId) ||
      (e.authUid && String(e.authUid) === String(workerId))
    );
  }

  let totalAmount = 0;
  let pendingAmount = 0;
  let reimbursedAmount = 0;

  expenses.forEach(e => {
    const amt = parseFloat(e.amount) || 0;
    totalAmount += amt;
    if (e.status === 'reimbursed') {
      reimbursedAmount += amt;
    } else {
      pendingAmount += amt;
    }
  });

  return {
    totalCount: expenses.length,
    totalAmount: parseFloat(totalAmount.toFixed(2)),
    pendingAmount: parseFloat(pendingAmount.toFixed(2)),
    reimbursedAmount: parseFloat(reimbursedAmount.toFixed(2))
  };
}

export async function settleStaffExpense(expenseId) {
  if (getSessionRole() !== 'admin') {
    throw new Error('Unauthorized: Only administrators can settle staff expenses');
  }
  const expense = await getById('staffExpenses', expenseId);
  if (!expense) throw new Error('Expense not found');

  // Idempotent guard so clicking settle twice cannot double-deduct order profit
  if (expense.status === 'reimbursed') {
    return expense;
  }

  const amt = parseFloat(expense.amount) || 0;
  expense.status = 'reimbursed';
  expense.reimbursedAt = new Date().toISOString();

  if (!expense.appliedToOrder && amt > 0) {
    if (expense.linkedProjectId && isStoreAllowedForSession('projectOrders')) {
      const proj = await getById('projectOrders', expense.linkedProjectId);
      if (proj) {
        proj.miscExpenses = round2((parseFloat(proj.miscExpenses) || 0) + amt);
        const pay = parseFloat(proj.payment) || 0;
        const mat = parseFloat(proj.materialCost) || 0;
        proj.profit = round2(pay - mat - proj.miscExpenses);
        await update('projectOrders', proj);
        expense.appliedToOrder = true;
      }
    } else if (expense.linkedAssignmentId && isStoreAllowedForSession('assignmentOrders')) {
      const asg = await getById('assignmentOrders', expense.linkedAssignmentId);
      if (asg) {
        asg.outOfPocketCost = round2((parseFloat(asg.outOfPocketCost) || 0) + amt);
        const price = parseFloat(asg.totalPrice) || 0;
        asg.netProfit = round2(price - asg.outOfPocketCost);
        await update('assignmentOrders', asg);
        expense.appliedToOrder = true;
      }
    }
  }

  await update('staffExpenses', expense);
  return expense;
}

export function resetDbStateForTests() {
  unsubscribeAllStores();
  memoryCache.clear();
  initializedStores.clear();
  cloudVerifiedStores.clear();
  storeMutationVersion.clear();
  localDbPromise = null;
  flushOfflinePromise = null;
  pendingReflush = false;
  reconnectSyncPromise = null;
  pendingReconnectRetry = false;
}


