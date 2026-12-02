import { describe, it, expect, beforeEach, vi } from 'vitest';

const mockCloudStore = new Map();
const mockIdbStore = new Map();
let trashSeq = 1;
let queueSeq = 1;

function resetStores() {
  mockCloudStore.clear();
  mockIdbStore.clear();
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
    if (!mockCloudStore.has(storeName)) mockCloudStore.set(storeName, new Map());
    mockCloudStore.get(storeName).set(String(data.id), JSON.parse(JSON.stringify(data)));
    return data;
  }),
  cloudDelete: vi.fn(async (storeName, id) => {
    mockCloudStore.get(storeName)?.delete(String(id));
  }),
  cloudClear: vi.fn(async (storeName) => {
    mockCloudStore.set(storeName, new Map());
  }),
  cloudBulkSave: vi.fn(async (storeName, items) => {
    if (!mockCloudStore.has(storeName)) mockCloudStore.set(storeName, new Map());
    const map = mockCloudStore.get(storeName);
    for (const item of items) {
      map.set(String(item.id), JSON.parse(JSON.stringify(item)));
    }
  }),
  cloudGetAll: vi.fn(async (storeName) => {
    const map = mockCloudStore.get(storeName);
    return map ? Array.from(map.values()).map(v => JSON.parse(JSON.stringify(v))) : [];
  }),
  cloudGetById: vi.fn(async (storeName, id) => {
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
  unsubscribeAllStores: vi.fn(),
  unsubscribeAllPaths: vi.fn(),
  isCloudConnected: vi.fn(() => true),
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
      store: { put: (item) => getIdbMap(name).set(item.id, JSON.parse(JSON.stringify(item))) },
      done: Promise.resolve()
    })
  }))
}));

import { setTestSessionUser as setCurrentUser } from '../src/auth.js';
import { initDB, add, getAll, getById, batchOrdersIntoLot, resetDbStateForTests } from '../src/db.js';
import { renderPorterBatches, initPorterBatches } from '../src/pages/porterBatches.js';

describe('Phase 2 — Add to Existing LOT Preservation (HIGH-03)', () => {
  beforeEach(() => {
    localStorage.clear();
    resetStores();
    resetDbStateForTests();
    setCurrentUser({ id: 1, username: 'admin', name: 'Owner', role: 'admin' });
  });

  it('appends new orders starting at maxList + 1 and preserves Porter charges, wholesaler & batch totals', async () => {
    await initDB(['materialOrders', 'porterBatches', 'projectOrders']);

    const pId = await add('projectOrders', { name: 'Riya', projectName: 'Solar Tracker', payment: 4000, materialCost: 0, miscExpenses: 0 });
    const m1 = await add('materialOrders', { customerName: 'Direct 1', orderType: 'Component Order', materialItem: 'ESP32', totalPrice: 600, wholesaleTotal: 350 });
    const m2 = await add('materialOrders', { customerName: 'Direct 2', orderType: 'Component Order', materialItem: 'Servo', totalPrice: 400, wholesaleTotal: 200 });
    const m3 = await add('materialOrders', { customerName: 'Riya', orderType: 'Project Order', linkedProjectId: pId, materialItem: 'Solar Panel', totalPrice: 0, wholesaleTotal: 900 });

    // Create initial LOT-10 with m1 and m2 and Rs.150 Porter charge
    await batchOrdersIntoLot([m1, m2], 'LOT-10', 150, 'Rajindra Electronics', 'Equal Split');

    let ord1 = await getById('materialOrders', m1);
    let ord2 = await getById('materialOrders', m2);
    expect(ord1.lotListNumber).toBe(1);
    expect(ord2.lotListNumber).toBe(2);
    expect(ord1.porterCharge).toBe(75);
    expect(ord2.porterCharge).toBe(75);

    // Append m3 to existing LOT-10 using default append behavior (no explicit porterCharge)
    await batchOrdersIntoLot([m3], 'LOT-10', null, null, null, { appendMode: true });

    ord1 = await getById('materialOrders', m1);
    ord2 = await getById('materialOrders', m2);
    const ord3 = await getById('materialOrders', m3);

    // Existing list numbers must NOT be overwritten; newly appended order gets List 3!
    expect(ord1.lotListNumber).toBe(1);
    expect(ord2.lotListNumber).toBe(2);
    expect(ord3.lotListNumber).toBe(3);

    // Batch totals and original Rs.150 Porter charge must be preserved & re-split across 3 orders (Rs.50 each)
    const batches = await getAll('porterBatches');
    expect(batches).toHaveLength(1);
    const lot10 = batches[0];
    expect(lot10.totalPorterCharge).toBe(150);
    expect(lot10.wholesaler).toBe('Rajindra Electronics');
    expect(lot10.ordersCount).toBe(3);
    expect(lot10.deliveryCostPerOrder).toBe(50);
    expect(lot10.totalWholesaleCost).toBe(1450);

    // Direct sales profit recalculated accurately after Porter split shifted 75 -> 50
    expect(ord1.porterCharge).toBe(50);
    expect(ord1.netProfit).toBe(200); // 600 - 350 - 50
    // Linked project order receives List 3, LOT-10 & wholesale cost sync
    const proj = await getById('projectOrders', pId);
    expect(proj.batchId).toBe('LOT-10');
    expect(proj.lotListNumber).toBe(3);
    expect(proj.materialCost).toBe(900);
    expect(proj.profit).toBe(3100);
  });
});

describe('Phase 2 — Delete Delivery Batch Confirmation Fix (HIGH-05)', () => {
  beforeEach(() => {
    localStorage.clear();
    resetStores();
    resetDbStateForTests();
    setCurrentUser({ id: 1, username: 'admin', name: 'Owner', role: 'admin' });
    document.body.innerHTML = `
      <div id="toast-container"></div>
      <div id="modal-overlay" class="hidden"><div id="modal-container"></div></div>
      <div id="app"></div>
    `;
  });

  it('opens confirm modal with proper title and deletes porterBatch on confirm', async () => {
    await initDB(['porterBatches', 'materialOrders', 'projectOrders']);
    const batchId = await add('porterBatches', {
      lotId: 'LOT-99',
      date: '2026-11-30',
      wholesaler: 'Rajindra Electronics',
      totalPorterCharge: 120,
      ordersCount: 0,
      deliveryCostPerOrder: 0,
      deliveryStatus: 'Delivered',
      allocationMode: 'Equal Split',
      totalWholesaleCost: 0
    });

    document.getElementById('app').innerHTML = renderPorterBatches();
    await initPorterBatches();

    const deleteBtn = document.querySelector(`.btn-delete-batch[data-id="${batchId}"]`);
    expect(deleteBtn).not.toBeNull();
    deleteBtn.click();

    // Wait a tick for async click handler to populate confirm modal
    await new Promise(r => setTimeout(r, 10));
    const modalTitle = document.querySelector('#modal-container .modal-header h2')?.textContent;
    expect(modalTitle).toBe('Delete Delivery Batch');

    document.getElementById('confirm-ok')?.click();
    await new Promise(r => setTimeout(r, 20));

    expect(await getAll('porterBatches')).toHaveLength(0);
  });
});
