import { describe, it, expect, beforeEach, vi } from 'vitest';

// Simulated persistent cloud & IndexedDB backing stores shared cleanly inside tests
const mockCloudStore = new Map();
const mockIdbStore = new Map();
let cloudOnline = true;
let trashSeq = 1;
let queueSeq = 1;

function resetStores() {
  mockCloudStore.clear();
  mockIdbStore.clear();
  cloudOnline = true;
  trashSeq = 1;
  queueSeq = 1;
}

function getIdbMap(name) {
  if (!mockIdbStore.has(name)) mockIdbStore.set(name, new Map());
  return mockIdbStore.get(name);
}

vi.mock('../src/firebase.js', () => ({
  initFirebase: vi.fn(() => ({ app: {}, rtdb: {} })),
  cloudSave: vi.fn(async (storeName, data) => {
    if (!cloudOnline) throw new Error('Network offline');
    if (!mockCloudStore.has(storeName)) mockCloudStore.set(storeName, new Map());
    mockCloudStore.get(storeName).set(String(data.id), JSON.parse(JSON.stringify(data)));
    return data;
  }),
  cloudDelete: vi.fn(async (storeName, id) => {
    if (!cloudOnline) throw new Error('Network offline');
    mockCloudStore.get(storeName)?.delete(String(id));
  }),
  cloudClear: vi.fn(async (storeName) => {
    if (!cloudOnline) throw new Error('Network offline');
    mockCloudStore.set(storeName, new Map());
  }),
  cloudBulkSave: vi.fn(async (storeName, items) => {
    if (!cloudOnline) throw new Error('Network offline');
    if (!mockCloudStore.has(storeName)) mockCloudStore.set(storeName, new Map());
    const map = mockCloudStore.get(storeName);
    for (const item of items) {
      map.set(String(item.id), JSON.parse(JSON.stringify(item)));
    }
  }),
  cloudGetAll: vi.fn(async (storeName) => {
    if (!cloudOnline) throw new Error('Firebase offline');
    const map = mockCloudStore.get(storeName);
    return map ? Array.from(map.values()).map(v => JSON.parse(JSON.stringify(v))) : [];
  }),
  cloudGetById: vi.fn(async (storeName, id) => {
    if (!cloudOnline) throw new Error('Firebase offline');
    const item = mockCloudStore.get(storeName)?.get(String(id));
    return item ? JSON.parse(JSON.stringify(item)) : null;
  }),
  cloudGetPath: vi.fn(async () => null),
  cloudSetPath: vi.fn(async () => null),
  cloudUpdatePaths: vi.fn(async () => ({})),
  hasUsernameResolverEndpoint: vi.fn(() => false),
  resolveUsernameEmailViaBackend: vi.fn(async () => ({ configured: false, email: '' })),
  initFirebaseAuth: vi.fn(() => null),
  ensureAuthPersistence: vi.fn(async () => {}),
  getCurrentFirebaseAuthUser: vi.fn(() => null),
  waitForInitialAuthUser: vi.fn(async () => null),
  subscribeAuthState: vi.fn(() => () => {}),
  firebaseRegisterEmailPassword: vi.fn(),
  firebaseSignInEmailPassword: vi.fn(),
  firebaseSignInWithGoogle: vi.fn(),
  firebaseConsumeRedirectResult: vi.fn(async () => ({ user: null, error: null, hadPendingRedirect: false })),
  firebaseSignOut: vi.fn(async () => {}),
  firebaseSendEmailVerification: vi.fn(async () => true),
  firebaseSendPasswordReset: vi.fn(async () => {}),
  firebaseDeleteCurrentAuthUser: vi.fn(async () => {}),
  subscribeToStore: vi.fn(() => () => {}),
  subscribeToPath: vi.fn(() => () => {}),
  unsubscribeAllStores: vi.fn(),
  unsubscribeAllPaths: vi.fn(),
  isCloudConnected: vi.fn(() => cloudOnline),
  CLOUD_STORES: [
    'projectOrders', 'materialOrders', 'porterBatches', 'customers',
    'invoices', 'projectTemplates', 'catalog', 'teamMembers',
    'workTasks', 'assignmentOrders', 'staffExpenses'
  ]
}));

vi.mock('idb', () => ({
  openDB: vi.fn(async () => ({
    objectStoreNames: { contains: () => true },
    getAll: async (name) => Array.from(getIdbMap(name).values()).map(v => JSON.parse(JSON.stringify(v))),
    get: async (name, key) => {
      const val = getIdbMap(name).get(key) ?? getIdbMap(name).get(String(key));
      return val ? JSON.parse(JSON.stringify(val)) : undefined;
    },
    put: async (name, item) => {
      getIdbMap(name).set(item.id, JSON.parse(JSON.stringify(item)));
    },
    add: async (name, record) => {
      const id = name === '_trash' ? trashSeq++ : queueSeq++;
      const copy = JSON.parse(JSON.stringify(record));
      if (name === '_trash') copy.trashId = id;
      if (name === '_syncQueue') copy.queueId = id;
      getIdbMap(name).set(id, copy);
      return id;
    },
    delete: async (name, key) => {
      const map = getIdbMap(name);
      map.delete(key);
      if (typeof key === 'number') map.delete(String(key));
    },
    clear: async (name) => {
      getIdbMap(name).clear();
    },
    transaction: (name) => ({
      store: {
        put: (item) => {
          getIdbMap(name).set(item.id, JSON.parse(JSON.stringify(item)));
        }
      },
      done: Promise.resolve()
    })
  }))
}));

import { setTestSessionUser as setCurrentUser } from '../src/auth.js';
import fs from 'node:fs';
import path from 'node:path';
import {
  initDB, getAll, getById, add, update, remove, clearStore, bulkAdd,
  restoreFromTrash, flushOfflineQueue, exportAllData, importData,
  isStoreCloudVerified, resetDbStateForTests
} from '../src/db.js';
import { normalizeId, idsEqual, getDisplayId } from '../src/utils.js';

describe('Phase 2 — Collision-Resistant IDs & Offline Multi-Device Sync (HIGH-01)', () => {
  beforeEach(() => {
    localStorage.clear();
    resetStores();
    resetDbStateForTests();
    setCurrentUser({ id: 1, username: 'admin', name: 'Owner', role: 'admin' });
  });

  it('generates collision-resistant unique IDs while preserving legacy numeric IDs and displayId', async () => {
    // Seed existing legacy integer record in cloud
    mockCloudStore.set('projectOrders', new Map([
      ['14', { id: 14, name: 'Legacy Client', projectName: 'Legacy Drone', payment: 2500 }]
    ]));
    await initDB(['projectOrders']);

    // Verify legacy lookup works with numeric & string ID
    const legacyByNum = await getById('projectOrders', 14);
    const legacyByStr = await getById('projectOrders', '14');
    expect(legacyByNum?.projectName).toBe('Legacy Drone');
    expect(legacyByStr?.id).toBe(14);
    expect(getDisplayId(legacyByNum)).toBe(14);

    // Offline Device A creates a project without explicit id
    cloudOnline = false;
    const idA = await add('projectOrders', { name: 'Offline Client A', projectName: 'Device A Bot', payment: 3000 });
    expect(typeof idA).toBe('string');
    expect(idA.startsWith('prj_')).toBe(true);
    const recA = await getById('projectOrders', idA);
    expect(recA.displayId).toBe(15);

    // Flush offline queue to cloud, then simulate second device rebooting cleanly
    cloudOnline = true;
    const flushedA = await flushOfflineQueue();
    expect(flushedA).toBe(1);

    // Simulate Device B with cleared IDB cache coming online later -> no collision with Device A
    resetDbStateForTests();
    mockIdbStore.clear();
    await initDB(['projectOrders']);
    const idB = await add('projectOrders', { name: 'Client B', projectName: 'Device B Sensor', payment: 1800 });
    expect(typeof idB).toBe('string');
    expect(idB).not.toBe(idA);

    const allCloud = Array.from(mockCloudStore.get('projectOrders').values());
    expect(allCloud).toHaveLength(3);
  });

  it('coalesces duplicate offline queue actions for the same record and prevents duplicate flushes', async () => {
    await initDB(['projectOrders']);
    cloudOnline = false;

    const id = await add('projectOrders', { name: 'Client Q', projectName: 'Initial', payment: 1000 });
    const record = await getById('projectOrders', id);
    record.projectName = 'Updated Twice Offline';
    await update('projectOrders', record);

    const queued = Array.from(getIdbMap('_syncQueue').values());
    // Coalesced down to 1 final save operation instead of 2
    expect(queued).toHaveLength(1);
    expect(queued[0].data.projectName).toBe('Updated Twice Offline');

    cloudOnline = true;
    const [flushed1, flushed2] = await Promise.all([flushOfflineQueue(), flushOfflineQueue()]);
    // Single-flight promise returns consistent count and leaves queue empty
    expect(flushed1).toBe(1);
    expect(flushed2).toBe(1);
    expect(mockCloudStore.get('projectOrders').get(id).projectName).toBe('Updated Twice Offline');
    expect(getIdbMap('_syncQueue').size).toBe(0);
  });

  it('normalizeId & idsEqual safely distinguish numeric and string keys without truncation', () => {
    expect(normalizeId('42')).toBe(42);
    expect(normalizeId('prj_m1abc_09ff')).toBe('prj_m1abc_09ff');
    expect(normalizeId('12abc')).toBe('12abc');
    expect(idsEqual(14, '14')).toBe(true);
    expect(idsEqual('12abc', 12)).toBe(false);
  });
});

describe('Phase 2 — Trash Undo & Foreign-Key Relationship Preservation (HIGH-02)', () => {
  beforeEach(async () => {
    localStorage.clear();
    resetStores();
    resetDbStateForTests();
    setCurrentUser({ id: 1, username: 'admin', name: 'Owner', role: 'admin' });
  });

  it('restores deleted project with its ORIGINAL ID and restores unlinked material & task references', async () => {
    mockCloudStore.set('projectOrders', new Map([
      ['7', { id: 7, name: 'Ananya', projectName: 'CNC Plotter', payment: 5000, materialOrderId: 'mat_100', batchId: 'LOT-09', lotListNumber: 2 }]
    ]));
    mockCloudStore.set('materialOrders', new Map([
      ['mat_100', { id: 'mat_100', displayId: 50, customerName: 'Ananya', orderType: 'Project Order', linkedProjectId: 7, batchId: 'LOT-09', lotListNumber: 2, wholesaleTotal: 2200 }]
    ]));
    mockCloudStore.set('workTasks', new Map([
      ['tsk_55', { id: 'tsk_55', title: 'CNC Plotter', projectId: 7, assignedToId: 2, status: 'in_progress', deliverableLink: 'https://example.com/code' }]
    ]));

    await initDB(['projectOrders', 'materialOrders', 'workTasks']);

    // Delete project #7 -> cleanly unlinks materialOrders and removes orphaned task
    const res = await remove('projectOrders', 7);
    expect(res.success).toBe(true);
    expect(res.trashRecordId).toBeTruthy();

    expect(await getById('projectOrders', 7)).toBeNull();
    const unlinkedMat = await getById('materialOrders', 'mat_100');
    expect(unlinkedMat.linkedProjectId).toBeNull();
    expect(await getById('workTasks', 'tsk_55')).toBeNull();

    // Undo deletion -> must restore exact ID 7 (never create #8!) and restore material link + task
    const restored = await restoreFromTrash(res.trashRecordId);
    expect(restored).toBe(true);

    const restoredProj = await getById('projectOrders', 7);
    expect(restoredProj).not.toBeNull();
    expect(restoredProj.id).toBe(7);
    expect((await getAll('projectOrders'))).toHaveLength(1);

    const relinkedMat = await getById('materialOrders', 'mat_100');
    expect(relinkedMat.linkedProjectId).toBe(7);

    const restoredTask = await getById('workTasks', 'tsk_55');
    expect(restoredTask).not.toBeNull();
    expect(restoredTask.status).toBe('in_progress');
    expect(restoredTask.deliverableLink).toBe('https://example.com/code');
  });
});

describe('Phase 2 — Complete 11-Store Backup, ClearStore IDB & Safe Offline Boot (HIGH-09)', () => {
  beforeEach(() => {
    localStorage.clear();
    resetStores();
    resetDbStateForTests();
    setCurrentUser({ id: 1, username: 'admin', name: 'Owner', role: 'admin' });
  });

  it('exports and imports all 11 stores cleanly and deduplicates bulkAdd into IndexedDB', async () => {
    await initDB();
    await add('projectOrders', { id: 1, name: 'P1', projectName: 'Bot', payment: 1000 });
    await add('assignmentOrders', { id: 2, customerName: 'A1', title: 'Black Book', totalPrice: 600 });
    await add('workTasks', { id: 3, title: 'Task 1', status: 'assigned' });
    await add('staffExpenses', { id: 4, amount: 150, description: 'Glue sticks', status: 'pending' });

    const backup = await exportAllData();
    expect(backup.version).toBe(3);
    expect(Object.keys(backup.data)).toHaveLength(11);
    expect(backup.data.assignmentOrders).toHaveLength(1);
    expect(backup.data.staffExpenses).toHaveLength(1);

    // Clear transactional stores -> verify both memoryCache AND IndexedDB object stores cleared
    await clearStore('projectOrders');
    await clearStore('assignmentOrders');
    expect(await getAll('assignmentOrders')).toEqual([]);
    expect(getIdbMap('assignmentOrders').size).toBe(0);

    // Restore full JSON backup -> verify counts & upsert deduplication without duplicates
    const counts = await importData(backup);
    expect(counts.projectOrders).toBe(1);
    expect(counts.assignmentOrders).toBe(1);
    expect(counts.workTasks).toBe(1);
    expect(counts.staffExpenses).toBe(1);

    // Re-importing same backup should NOT duplicate records in memoryCache or IndexedDB
    await importData(backup);
    expect(await getAll('projectOrders')).toHaveLength(1);
    expect(getIdbMap('projectOrders').size).toBe(1);
  });

  it('does NOT auto-seed catalog, templates, or team members when Firebase cloud fetch failed offline', async () => {
    cloudOnline = false;
    await initDB(['teamMembers', 'catalog', 'projectTemplates', 'projectOrders']);

    expect(isStoreCloudVerified('teamMembers')).toBe(false);
    expect(isStoreCloudVerified('catalog')).toBe(false);
    expect(isStoreCloudVerified('projectTemplates')).toBe(false);

    // Catalog & templates must NOT auto-seed locally or queue cloud writes when cloud failed
    expect(await getAll('catalog')).toEqual([]);
    expect(await getAll('projectTemplates')).toEqual([]);
    expect(getIdbMap('_syncQueue').size).toBe(0);

    // Legacy default PIN bootstrap seeding must not exist in auth module
    const authSrc = fs.readFileSync(path.resolve('src/auth.js'), 'utf8');
    expect(authSrc).not.toContain('checkAndSeedTeam');
    expect(authSrc).not.toContain("'1234'");
    expect(await getAll('teamMembers')).toEqual([]);
  });

  it('queues bulkAdd items into _syncQueue and IndexedDB when cloud is offline', async () => {
    await initDB(['materialOrders']);
    cloudOnline = false;

    const added = await bulkAdd('materialOrders', [
      { customerName: 'Offline Bulk 1', materialItem: 'ESP32', qty: 2, totalPrice: 900 },
      { customerName: 'Offline Bulk 2', materialItem: 'Relay', qty: 3, totalPrice: 450 }
    ]);
    expect(added).toBe(2);
    expect(getIdbMap('materialOrders').size).toBe(2);
    expect(getIdbMap('_syncQueue').size).toBe(2);

    cloudOnline = true;
    const flushed = await flushOfflineQueue();
    expect(flushed).toBe(2);
    expect(mockCloudStore.get('materialOrders').size).toBe(2);
  });
});
