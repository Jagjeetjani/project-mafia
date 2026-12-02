import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

// Persistent in-memory Cloud + IDB stores for offline->reload->reconnect simulations
const mockCloudStore = new Map();
const mockIdbStore = new Map();
let cloudOnline = true;
let hangCloud = false;
let trashSeq = 1;
let queueSeq = 1;

function resetPersistentSimulation() {
  mockCloudStore.clear();
  mockIdbStore.clear();
  cloudOnline = true;
  hangCloud = false;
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
    if (hangCloud) {
      await new Promise((_r, reject) => setTimeout(() => reject(new Error('Cloud timeout (mock Lie-Fi)')), 1600));
    }
    if (!cloudOnline) throw new Error('Network offline');
    if (!mockCloudStore.has(storeName)) mockCloudStore.set(storeName, new Map());
    mockCloudStore.get(storeName).set(String(data.id), JSON.parse(JSON.stringify(data)));
    return data;
  }),
  cloudDelete: vi.fn(async (storeName, id) => {
    if (hangCloud) {
      await new Promise((_r, reject) => setTimeout(() => reject(new Error('Cloud timeout (mock Lie-Fi)')), 1600));
    }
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
    if (hangCloud) {
      await new Promise((_r, reject) => setTimeout(() => reject(new Error('Cloud timeout (mock Lie-Fi)')), 1600));
    }
    if (!cloudOnline) throw new Error('Network offline');
    const map = mockCloudStore.get(storeName);
    return map ? Array.from(map.values()).map(v => JSON.parse(JSON.stringify(v))) : [];
  }),
  cloudGetById: vi.fn(async (storeName, id) => {
    if (!cloudOnline) throw new Error('Network offline');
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
  isCloudConnected: vi.fn(() => cloudOnline && !hangCloud),
  CLOUD_STORES: [
    'projectOrders', 'materialOrders', 'porterBatches', 'customers',
    'invoices', 'projectTemplates', 'catalog', 'teamMembers',
    'workTasks', 'assignmentOrders', 'staffExpenses'
  ]
}));

vi.mock('idb', () => ({
  openDB: vi.fn(async () => ({
    objectStoreNames: { contains: () => true },
    getAll: async (store) => Array.from(getIdbMap(store).values()).map(v => JSON.parse(JSON.stringify(v))),
    get: async (store, key) => {
      const val = getIdbMap(store).get(key);
      return val ? JSON.parse(JSON.stringify(val)) : null;
    },
    put: async (store, val) => {
      getIdbMap(store).set(val.id ?? val.queueId ?? val.trashId, JSON.parse(JSON.stringify(val)));
    },
    add: async (store, val) => {
      const keyField = store === '_syncQueue'
        ? 'queueId'
        : store === '_syncQueueQuarantine'
          ? 'quarantineId'
          : 'trashId';
      const key = store === '_syncQueue' ? queueSeq++ : trashSeq++;
      const stored = { ...JSON.parse(JSON.stringify(val)), [keyField]: key };
      getIdbMap(store).set(key, stored);
      return key;
    },
    delete: async (store, key) => {
      getIdbMap(store).delete(key);
    },
    clear: async (store) => {
      getIdbMap(store).clear();
    },
    transaction: (store) => ({
      store: {
        put: async (val) => {
          getIdbMap(store).set(val.id ?? val.queueId ?? val.trashId, JSON.parse(JSON.stringify(val)));
        }
      },
      done: Promise.resolve()
    })
  }))
}));

import { setTestSessionUser as setCurrentUser } from '../src/auth.js';
import {
  initDB, getAll, add, update, remove, syncOnReconnect, resetDbStateForTests
} from '../src/db.js';
import { calculateInvoice, normalizeGstRate } from '../src/invoiceCalculator.js';
import { openInvoiceStudioModal } from '../src/pages/invoices.js';
import { renderWindowedPagination } from '../src/utils.js';
import { initDashboard } from '../src/pages/dashboard.js';

describe('Phase 5 (PRA-CRIT-02) — Offline IDB-First Boot, Restart Overlay & Reconnect Flush', () => {
  beforeEach(() => {
    localStorage.clear();
    resetPersistentSimulation();
    resetDbStateForTests();
    Object.defineProperty(globalThis.navigator, 'onLine', { configurable: true, value: true });
    setCurrentUser({ id: 1, username: 'admin', name: 'Owner', role: 'admin' });
  });

  it('hydrates warm IDB cache within bounded time under hung Lie-Fi and preserves offline creates/edits/deletes across reload + reconnect', async () => {
    // Seed initial record while online
    mockCloudStore.set('projectOrders', new Map([
      ['p_old', { id: 'p_old', displayId: 1, name: 'Remote Old', projectName: 'Old Robot', payment: 1000 }]
    ]));
    await initDB(['projectOrders', 'customers', 'catalog', 'projectTemplates']);

    // Go offline: create one order, update existing order, and delete a temporary one
    cloudOnline = false;
    Object.defineProperty(globalThis.navigator, 'onLine', { configurable: true, value: false });

    const createdId = await add('projectOrders', { name: 'Offline Client', projectName: 'Drone X', payment: 2500 });
    await update('projectOrders', { id: createdId, displayId: 2, name: 'Offline Client', projectName: 'Drone X Pro', payment: 2800 });

    const tempId = await add('projectOrders', { name: 'Temp Client', projectName: 'Temp Build', payment: 500 });
    await remove('projectOrders', tempId);

    // Queue should hold offline mutations locally while cloud still only has p_old
    expect(mockCloudStore.get('projectOrders').has(String(createdId))).toBe(false);
    expect(getIdbMap('_syncQueue').size).toBeGreaterThan(0);

    // Simulate full browser reload while STILL offline (IDB stays intact, memory cache wiped)
    resetDbStateForTests();
    await initDB(['projectOrders']);
    const afterOfflineReload = await getAll('projectOrders');
    expect(afterOfflineReload.some(o => o.id === createdId && o.projectName === 'Drone X Pro')).toBe(true);
    expect(afterOfflineReload.some(o => o.id === tempId)).toBe(false);

    // Now test Lie-Fi hung cloud socket with warm cache on fresh reload (must settle well under 1500ms!)
    resetDbStateForTests();
    Object.defineProperty(globalThis.navigator, 'onLine', { configurable: true, value: true });
    hangCloud = true;
    const t0 = Date.now();
    await initDB(['projectOrders']);
    expect(Date.now() - t0).toBeLessThan(1300);
    const warmLieFiOrders = await getAll('projectOrders');
    expect(warmLieFiOrders.some(o => o.id === createdId && o.projectName === 'Drone X Pro')).toBe(true);

    // Finally restore real connectivity & flush queue on reconnect
    hangCloud = false;
    cloudOnline = true;
    await syncOnReconnect();
    await syncOnReconnect(); // idempotent repeat reconnect check

    expect(getIdbMap('_syncQueue').size).toBe(0);
    const syncedCloud = mockCloudStore.get('projectOrders');
    expect(syncedCloud.get(String(createdId))?.projectName).toBe('Drone X Pro');
    expect(syncedCloud.has(String(tempId))).toBe(false);
  });
});

describe('Phase 5 (PRA-HIGH-01) — GST-Free 25% Markup Pricing, +Custom Item & Discounts', () => {
  beforeEach(() => {
    localStorage.clear();
    resetPersistentSimulation();
    resetDbStateForTests();
    setCurrentUser({ id: 1, username: 'admin', name: 'Owner', role: 'admin' });
  });

  it('retains legacy normalizeGstRate helper, computes GST-free 25% markup with paise precision, discounts & delivery', () => {
    expect(normalizeGstRate(18)).toBe(0.18);
    expect(normalizeGstRate(0.18)).toBe(0.18);
    expect(normalizeGstRate(0)).toBe(0);
    expect(normalizeGstRate('5')).toBe(0.05);
    expect(normalizeGstRate('0.28')).toBe(0.28);

    // Item 1: manual rate 200 -> 200; Item 2: auto 25% on 100 -> 125 * 1.5 = 187.50; Item 3: auto 25% on 999 -> 1249
    const res = calculateInvoice([
      { name: 'Custom Rate', quantity: 1, wholesale_unit_cost: 100, selling_unit_price: 200 },
      { name: 'Fractional Kit', quantity: 1.5, wholesale_unit_cost: 100 },
      { name: 'Boundary Item', quantity: 1, wholesale_unit_cost: 999 }
    ], {
      customerDeliveryFeeAmount: 50,
      deliveryThreshold: 700,
      discount: 25
    });

    expect(res.pricingModel).toBe('no_gst_v2');
    expect(res.items[0].line_total).toBe(200);
    expect(res.items[1].selling_unit_price).toBe(125);
    expect(res.items[1].line_total).toBe(187.5);
    expect(res.items[2].selling_unit_price).toBe(1249);
    expect(res.items[2].gross_profit).toBe(250);

    // subtotal = 200 + 187.5 + 1249 = 1636.50; - discount 25 = 1611.50 (>= 700 free delivery) -> rounded 1612
    expect(res.customer.subtotal).toBe(1636.5);
    expect('total_gst' in res.customer).toBe(false);
    expect(res.customer.discount).toBe(25);
    expect(res.customer.delivery_fee).toBe(0);
    expect(res.customer.round_off).toBe(0.5);
    expect(res.customer.grand_total).toBe(1612);
  });

  it('adds Custom Item with auto 25% markup (no GST input) in Invoice Studio modal and updates discount totals live', async () => {
    document.body.innerHTML = `
      <div id="toast-container"></div>
      <div id="modal-overlay" class="hidden"><div id="modal-container"></div></div>
    `;
    await initDB(['invoices', 'materialOrders', 'projectOrders', 'catalog', 'projectTemplates']);

    await openInvoiceStudioModal(null);
    document.getElementById('btn-add-custom-inv-item').click();
    await new Promise(r => setTimeout(r, 20));

    const promptForm = document.getElementById('multi-prompt-form');
    expect(promptForm.querySelector('input[name="gstPct"]')).toBeNull();
    promptForm.querySelector('input[name="name"]').value = 'Custom Enclosure';
    promptForm.querySelector('input[name="wholesaleCost"]').value = '100';
    promptForm.querySelector('input[name="sellingPrice"]').value = '0';
    promptForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await new Promise(r => setTimeout(r, 20));

    // Auto 25% markup: 100 -> 125 selling price; then manual override to 200
    expect(document.querySelector('.item-input-selling').value).toBe('125');
    expect(document.getElementById('sum-gst')).toBeNull();

    const sellingInput = document.querySelector('.item-input-selling');
    sellingInput.value = '200';
    sellingInput.dispatchEvent(new Event('input', { bubbles: true }));
    expect(document.getElementById('sum-subtotal').textContent).toContain('200.00');

    // Apply ₹10 order discount
    const discInput = document.getElementById('inv-discount');
    discInput.value = '10';
    discInput.dispatchEvent(new Event('input', { bubbles: true }));
    expect(document.getElementById('sum-discount').textContent).toContain('10.00');
    expect(document.getElementById('sum-grand-total').textContent).toContain('240.00');
  });
});

describe('Phase 5 (PRA-HIGH-02 / HIGH-03 / MED-01 / LOW-01) — CSP, Rules, Guards & Windowed Pagination', () => {
  it('permits Firebase RTDB JSONP .lp hosts and reCAPTCHA v3 App Check in CSP without unsafe-inline or unsafe-eval', () => {
    const html = fs.readFileSync(path.resolve('index.html'), 'utf8');
    const cspMatch = html.match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/i);
    expect(cspMatch).toBeTruthy();
    const directives = cspMatch[1].split(';');
    const scriptDirective = directives.find(d => d.trim().startsWith('script-src'));
    const connectDirective = directives.find(d => d.trim().startsWith('connect-src'));
    const frameDirective = directives.find(d => d.trim().startsWith('frame-src'));
    expect(scriptDirective).toContain('https://*.firebasedatabase.app');
    expect(scriptDirective).toContain('https://*.firebaseio.com');
    expect(scriptDirective).toContain('https://www.google.com/recaptcha/');
    expect(scriptDirective).toContain('https://www.gstatic.com/recaptcha/');
    expect(scriptDirective).not.toContain("'unsafe-inline'");
    expect(scriptDirective).not.toContain("'unsafe-eval'");
    expect(connectDirective).toContain('https://firebaseappcheck.googleapis.com');
    expect(frameDirective).toContain('https://www.google.com/recaptcha/');
  });

  it('hardens database.rules.json against worker PII leaks, task tampering, and expense abuse', () => {
    const rules = JSON.parse(fs.readFileSync(path.resolve('database.rules.json'), 'utf8')).rules;
    expect(rules['.read']).toBe(false);
    expect(rules['.write']).toBe(false);
    expect(rules.catalog['.read']).toContain('admin');
    expect(rules.projectTemplates['.read']).toContain('admin');
    expect(rules.teamMembers['.read']).toContain('admin');
    expect(rules.teamProfiles.$memberId['.validate']).toContain("!newData.hasChild('pinHash')");
    expect(rules.workTasks.$taskId['.write']).toContain('assignedAuthUid');
    expect(rules.workTasks.$taskId['.write']).not.toContain("'completed'");
    expect(rules.staffExpenses.$expenseId['.validate']).toContain('<= 1000000');
  });

  it('guards initDashboard cleanly when #dashboard-stats is unmounted and avoids cold SW reload loop', async () => {
    localStorage.clear();
    setCurrentUser({ id: 1, username: 'admin', name: 'Owner', role: 'admin' });
    document.body.innerHTML = '<div id="login-screen"></div>';
    await expect(initDashboard()).resolves.toBeUndefined();

    const mainSrc = fs.readFileSync(path.resolve('src/main.js'), 'utf8');
    expect(mainSrc).toContain('expectSwUpdateReload');
  });

  it('caps rendered pagination buttons via windowed ellipsis for 1000+ records', () => {
    const container = document.createElement('div');
    let lastRequestedPage = null;
    renderWindowedPagination(container, {
      currentPage: 25,
      totalItems: 1000,
      pageSize: 15,
      itemLabel: 'orders',
      onPageChange: (p) => { lastRequestedPage = p; }
    });

    const buttons = container.querySelectorAll('.pagination-controls button');
    expect(buttons.length).toBeLessThanOrEqual(11);
    expect(container.textContent).toContain('...');
    expect(container.querySelector('.pagination-info').textContent).toContain('Showing 361–375 of 1000 orders');

    container.querySelector('button[data-page="26"]').click();
    expect(lastRequestedPage).toBe(26);
  });

  it('quarantines legacy unowned, cross-UID mismatched, and PERMISSION_DENIED sync queue items without blocking valid offline writes (AUD-7C-MED-01)', async () => {
    resetPersistentSimulation();
    resetDbStateForTests();
    Object.defineProperty(globalThis.navigator, 'onLine', { configurable: true, value: true });
    setCurrentUser({ id: 1, uid: '1', username: 'admin', name: 'Owner', role: 'admin', status: 'approved' });

    const dbMod = await import('../src/db.js');
    const idb = await import('idb');
    const localDb = await idb.openDB();

    // Seed: (1) legacy unowned item, (2) cross-user item belonging to uid_other,
    //       (3) poisoned item triggering PERMISSION_DENIED, and (4) valid follow-up item for active user '1'
    await localDb.add('_syncQueue', {
      action: 'save',
      storeName: 'projectOrders',
      data: { id: 'legacy_unowned', name: 'Leak Client', projectName: 'Legacy Leak' },
      timestamp: 100
    });
    await localDb.add('_syncQueue', {
      action: 'save',
      storeName: 'projectOrders',
      ownerUid: 'uid_other_worker',
      data: { id: 'other_user_order', name: 'Other Client', projectName: 'Other User Draft' },
      timestamp: 200
    });
    await localDb.add('_syncQueue', {
      action: 'save',
      storeName: 'projectOrders',
      ownerUid: '1',
      data: { id: 'poisoned_denied', name: 'Poisoned Client', projectName: 'Poison Build' },
      timestamp: 300
    });
    await localDb.add('_syncQueue', {
      action: 'save',
      storeName: 'projectOrders',
      ownerUid: '1',
      data: { id: 'valid_followup', name: 'Valid Client', projectName: 'Valid Build' },
      timestamp: 400
    });

    const fb = await import('../src/firebase.js');
    const origCloudSave = fb.cloudSave.getMockImplementation();
    fb.cloudSave.mockImplementation(async (storeName, data) => {
      if (data?.id === 'poisoned_denied') {
        const permErr = new Error('PERMISSION_DENIED: Permission denied');
        permErr.code = 'PERMISSION_DENIED';
        throw permErr;
      }
      return origCloudSave ? origCloudSave(storeName, data) : data;
    });

    try {
      await initDB(['projectOrders']);
      const visible = await getAll('projectOrders');
      // Unowned and cross-user items must NEVER appear in active user's store
      expect(visible.some(o => o.id === 'legacy_unowned')).toBe(false);
      expect(visible.some(o => o.id === 'other_user_order')).toBe(false);
      // Valid item behind poisoned entry must STILL flush cleanly!
      expect(mockCloudStore.get('projectOrders')?.has('valid_followup')).toBe(true);
      expect(mockCloudStore.get('projectOrders')?.has('legacy_unowned')).toBe(false);
      expect(mockCloudStore.get('projectOrders')?.has('other_user_order')).toBe(false);
      expect(mockCloudStore.get('projectOrders')?.has('poisoned_denied')).toBe(false);

      // Cross-user entry stays intact in _syncQueue while legacy & poisoned entries moved to _syncQueueQuarantine
      const remainingQueue = Array.from(getIdbMap('_syncQueue').values());
      expect(remainingQueue.map(q => q.ownerUid)).toEqual(['uid_other_worker']);

      const quarantined = await dbMod.getQuarantinedSyncQueue();
      expect(quarantined.some(q => q.data?.id === 'legacy_unowned' && q.quarantinedReason === 'missing_or_invalid_owner_uid')).toBe(true);
      expect(quarantined.some(q => q.data?.id === 'poisoned_denied' && /permanent_cloud_error/i.test(q.quarantinedReason))).toBe(true);
    } finally {
      if (origCloudSave) fb.cloudSave.mockImplementation(origCloudSave);
    }
  });
});
