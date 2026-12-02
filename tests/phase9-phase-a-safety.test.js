import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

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
  cloudUpdatePaths: vi.fn(async (updates) => {
    for (const [fullPath, value] of Object.entries(updates || {})) {
      const slashIdx = fullPath.indexOf('/');
      if (slashIdx === -1) continue;
      const storeName = fullPath.slice(0, slashIdx);
      const id = fullPath.slice(slashIdx + 1);
      if (!mockCloudStore.has(storeName)) mockCloudStore.set(storeName, new Map());
      if (value === null || value === undefined) {
        mockCloudStore.get(storeName).delete(id);
      } else {
        mockCloudStore.get(storeName).set(id, JSON.parse(JSON.stringify(value)));
      }
    }
    return updates || {};
  }),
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

import * as firebaseModule from '../src/firebase.js';
import { setTestSessionUser as setCurrentUser } from '../src/auth.js';
import {
  initDB, add, getAll, getById, getLotPacketData, savePorterBatch,
  batchOrdersIntoLot, updateTaskStatus, getDashboardStats,
  resetDbStateForTests
} from '../src/db.js';
import { syncCustomerDirectory } from '../src/main.js';
import { openConsolidatedProcurementModal } from '../src/pages/materials.js';
import { renderWorkPortal, initWorkPortal } from '../src/pages/workPortal.js';
import { renderPorterBatches, initPorterBatches, openBatchModal } from '../src/pages/porterBatches.js';
import { calculateInvoice, calculateSellingUnitPrice, roundNearestRupee } from '../src/invoiceCalculator.js';
import { showConfirm } from '../src/utils.js';
import {
  openInvoiceStudioModal,
  showInvoicePreview,
  generateInvoiceWhatsAppText,
  normalizeInvoiceForDisplay,
  isHistoricalGstInvoice
} from '../src/pages/invoices.js';
import {
  renderCustomers,
  initCustomers,
  openCustomerHistoryModal,
  computeCustomerMetrics
} from '../src/pages/customers.js';

function setupBaseDom() {
  document.body.innerHTML = `
    <div id="toast-container"></div>
    <div id="modal-overlay" class="hidden"><div id="modal-container"></div></div>
    <div id="page-content"></div>
  `;
}

describe('Phase A — Task A1: Remove seedData PII from runtime bundle', () => {
  beforeEach(() => {
    localStorage.clear();
    resetStores();
    resetDbStateForTests();
    setCurrentUser({ id: 1, username: 'admin', name: 'Owner', role: 'admin' });
    setupBaseDom();
  });

  it('removed src/seedData.js completely and contains zero references in runtime code, db helpers, and Vite config', () => {
    const mainSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/main.js'), 'utf8');
    const viteSrc = fs.readFileSync(path.resolve(process.cwd(), 'vite.config.js'), 'utf8');
    const dbSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/db.js'), 'utf8');

    expect(fs.existsSync(path.resolve(process.cwd(), 'src/seedData.js'))).toBe(false);
    expect(mainSrc).not.toContain('seedData');
    expect(mainSrc).not.toContain('forceSyncPreloadedData');
    expect(dbSrc).not.toContain('resetProjectOrdersToSeed');
    expect(dbSrc).not.toContain('resetMaterialOrdersToSeed');
    expect(viteSrc).not.toContain('seedData');
    expect(viteSrc).not.toContain('seed-data');
  });

  it('syncCustomerDirectory derives missing customers from live stores rather than seedData', async () => {
    await initDB(['customers', 'projectOrders', 'materialOrders']);
    await add('projectOrders', { id: 101, name: 'Test Client Alpha', phone: '9000011111', projectName: 'Solar Grid' });
    await add('materialOrders', { id: 201, customerName: 'Test Client Beta', contactNo: '9000022222', materialItem: 'ESP32', totalPrice: 500 });

    await syncCustomerDirectory();
    const customers = await getAll('customers');
    const names = customers.map(c => c.name);
    expect(names).toContain('Test Client Alpha');
    expect(names).toContain('Test Client Beta');
  });
});

describe('Phase A — Task A2: Consolidated Procurement Modal Confirmation Flow', () => {
  beforeEach(() => {
    localStorage.clear();
    resetStores();
    resetDbStateForTests();
    setCurrentUser({ id: 1, username: 'admin', name: 'Owner', role: 'admin' });
    setupBaseDom();
  });

  it('preserves the open procurement modal when confirmation is canceled and completes safely when confirmed', async () => {
    await initDB(['materialOrders', 'porterBatches', 'projectOrders', 'catalog']);
    const matId = await add('materialOrders', {
      customerName: 'Synthetic Buyer',
      orderType: 'Component Order',
      materialItem: 'Arduino Uno (2)',
      totalPrice: 900,
      wholesaleTotal: 600,
      wholesalerStatus: 'Pending'
    });

    await openConsolidatedProcurementModal({
      loadMaterialOrders: vi.fn(async () => {}),
      renderMaterialStats: vi.fn(),
      updateBadges: vi.fn(async () => {})
    });

    const overlay = document.getElementById('modal-overlay');
    expect(overlay.classList.contains('hidden')).toBe(false);

    // Toggle open inline batch box and enter custom LOT & Porter values
    document.getElementById('btn-toggle-batch-box').click();
    const lotInput = /** @type {HTMLInputElement} */ (document.getElementById('batch-lot-id'));
    const porterInput = /** @type {HTMLInputElement} */ (document.getElementById('batch-porter-charge'));
    lotInput.value = 'LOT-55';
    porterInput.value = '180';

    // Click Confirm Batch -> opens stacked confirm dialog
    document.getElementById('btn-confirm-batch').click();
    await new Promise(r => setTimeout(r, 0));

    const subOverlay = document.getElementById('submodal-overlay');
    expect(subOverlay).not.toBeNull();
    expect(overlay.classList.contains('hidden')).toBe(false);

    // Cancel confirmation -> stacked submodal closes, parent procurement modal remains intact!
    /** @type {HTMLElement} */ (subOverlay.querySelector('#confirm-cancel')).click();
    await new Promise(r => setTimeout(r, 0));

    expect(document.getElementById('submodal-overlay')).toBeNull();
    expect(overlay.classList.contains('hidden')).toBe(false);
    expect(/** @type {HTMLInputElement} */ (document.getElementById('batch-lot-id')).value).toBe('LOT-55');
    expect(/** @type {HTMLInputElement} */ (document.getElementById('batch-porter-charge')).value).toBe('180');

    // No batch created yet
    expect((await getAll('porterBatches')).length).toBe(0);

    // Re-trigger and test failure surface before confirming
    /** @type {any} */ (firebaseModule.cloudSave).mockRejectedValueOnce(Object.assign(new Error('PERMISSION_DENIED'), { code: 'PERMISSION_DENIED' }));
    document.getElementById('btn-confirm-batch').click();
    await new Promise(r => setTimeout(r, 0));
    /** @type {HTMLElement} */ (document.querySelector('#submodal-overlay #confirm-ok')).click();
    await new Promise(r => setTimeout(r, 15));

    // Confirm modal stays intact & error toast visible
    expect(overlay.classList.contains('hidden')).toBe(false);
    expect(document.getElementById('toast-container').textContent).toContain('Error batching orders');

    // Now confirm cleanly -> batches into LOT-55
    document.getElementById('btn-confirm-batch').click();
    await new Promise(r => setTimeout(r, 0));
    /** @type {HTMLElement} */ (document.querySelector('#submodal-overlay #confirm-ok')).click();
    await new Promise(r => setTimeout(r, 25));

    const updatedOrder = await getById('materialOrders', matId);
    expect(updatedOrder.batchId).toBe('LOT-55');
    const batches = await getAll('porterBatches');
    expect(batches.some(b => b.lotId === 'LOT-55')).toBe(true);
  });

  it('closes only #submodal-overlay on Escape without closing the underlying open modal', async () => {
    const overlay = document.getElementById('modal-overlay');
    const container = document.getElementById('modal-container');
    container.innerHTML = '<div id="parent-preserved">Open Modal Content</div>';
    overlay.classList.remove('hidden');

    // Simulate a lower document Escape listener (matching main.js global Escape shortcut pattern)
    let lowerClosedParent = false;
    const ac = new AbortController();
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !document.getElementById('submodal-overlay')) {
        lowerClosedParent = true;
      }
    }, { signal: ac.signal });

    const confirmPromise = showConfirm('Confirm Action', 'Cancel only top modal on Escape');
    expect(document.getElementById('submodal-overlay')).not.toBeNull();

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    const res = await confirmPromise;
    ac.abort();

    expect(res).toBe(false);
    expect(document.getElementById('submodal-overlay')).toBeNull();
    expect(overlay.classList.contains('hidden')).toBe(false);
    expect(lowerClosedParent).toBe(false);
    expect(document.getElementById('parent-preserved').textContent).toBe('Open Modal Content');
  });
});

describe('Phase A — Task A3: Completed Work Task Protection', () => {
  beforeEach(() => {
    localStorage.clear();
    resetStores();
    resetDbStateForTests();
    setupBaseDom();
  });

  it('locks completed tasks from worker UI and worker DB mutations while preserving Admin corrections', async () => {
    setCurrentUser({ id: 1, username: 'admin', name: 'Owner', role: 'admin' });
    await initDB(['workTasks', 'teamMembers', 'projectOrders', 'assignmentOrders', 'staffExpenses']);

    await add('teamMembers', { id: 10, name: 'Worker One', username: 'worker1', authUid: 'uid-worker-1', role: 'worker' });
    const completedTaskId = await add('workTasks', {
      id: 501,
      title: 'Finished Robotic Arm',
      type: 'Hardware & IoT',
      assignedToId: 10,
      assignedToName: 'Worker One',
      assignedAuthUid: 'uid-worker-1',
      status: 'completed',
      deliverableLink: 'https://github.com/example/robotic-arm',
      workerNotes: 'Tested and delivered'
    });
    const activeTaskId = await add('workTasks', {
      id: 502,
      title: 'Active Sensor Assembly',
      type: 'Hardware & IoT',
      assignedToId: 10,
      assignedToName: 'Worker One',
      assignedAuthUid: 'uid-worker-1',
      status: 'assigned'
    });

    // Switch to worker session
    setCurrentUser({ id: 10, uid: 'uid-worker-1', username: 'worker1', name: 'Worker One', role: 'worker' });

    // Worker cannot downgrade completed task at the DB layer
    await expect(
      updateTaskStatus(completedTaskId, 'in_progress', 'https://github.com/example/reopen', 'Oops')
    ).rejects.toThrow(/Completed tasks are locked/i);

    const stillCompleted = await getById('workTasks', completedTaskId);
    expect(stillCompleted.status).toBe('completed');

    // Worker CAN update an active task to in_progress even without a deliverable link yet
    const inProgress = await updateTaskStatus(activeTaskId, 'in_progress', '', 'Started wiring');
    expect(inProgress.status).toBe('in_progress');

    // Worker UI: clicking View Work on completed task opens read-only modal (no status select!)
    document.getElementById('page-content').innerHTML = renderWorkPortal();
    await initWorkPortal();
    await new Promise(r => setTimeout(r, 10));

    const viewBtn = /** @type {HTMLElement} */ (document.querySelector(`.update-work-btn[data-id="${completedTaskId}"]`));
    expect(viewBtn).not.toBeNull();
    viewBtn.click();
    await new Promise(r => setTimeout(r, 0));

    const modalHtml = document.getElementById('modal-container').innerHTML;
    expect(modalHtml).toContain('Completed Task Record');
    expect(document.querySelector('#modal-container select[name="status"]')).toBeNull();
    expect(document.getElementById('btn-admin-edit-completed-task')).toBeNull();

    // Switch back to Admin and switch to All Team Tasks view to retain explicit correction capability
    setCurrentUser({ id: 1, username: 'admin', name: 'Owner', role: 'admin' });
    document.getElementById('page-content').innerHTML = renderWorkPortal();
    await initWorkPortal();
    await new Promise(r => setTimeout(r, 10));

    /** @type {HTMLElement} */ (document.querySelector('#admin-work-toggle .segment-btn[data-mode="team_work"]')).click();
    await new Promise(r => setTimeout(r, 10));

    /** @type {HTMLElement} */ (document.querySelector(`.update-work-btn[data-id="${completedTaskId}"]`)).click();
    await new Promise(r => setTimeout(r, 0));
    expect(document.getElementById('btn-admin-edit-completed-task')).not.toBeNull();

    const reopenedByAdmin = await updateTaskStatus(completedTaskId, 'review', '', 'Admin correction review');
    expect(reopenedByAdmin.status).toBe('review');
  });
});

describe('Phase A — Task A4: LOT Duplicate Rejection & Linked Order Rename Integrity', () => {
  beforeEach(() => {
    localStorage.clear();
    resetStores();
    resetDbStateForTests();
    setCurrentUser({ id: 1, username: 'admin', name: 'Owner', role: 'admin' });
    setupBaseDom();
  });

  it('rejects duplicate LOT IDs and propagates LOT renames atomically across linked orders while rolling back on permanent errors', async () => {
    await initDB(['porterBatches', 'materialOrders', 'projectOrders', 'catalog']);

    const projId = await add('projectOrders', {
      id: 701,
      name: 'Client Rename',
      projectName: 'Smart Meter',
      payment: 3000,
      materialCost: 0,
      miscExpenses: 0
    });
    const mat1 = await add('materialOrders', {
      id: 801,
      customerName: 'Direct Buyer',
      orderType: 'Component Order',
      materialItem: 'NodeMCU (2)',
      totalPrice: 800,
      wholesaleTotal: 500
    });
    const mat2 = await add('materialOrders', {
      id: 802,
      customerName: 'Client Rename',
      orderType: 'Project Order',
      linkedProjectId: projId,
      materialItem: 'Current Sensor (1)',
      totalPrice: 0,
      wholesaleTotal: 400
    });

    await batchOrdersIntoLot([mat1, mat2], 'LOT-10', 200, 'Rajindra Electronics', 'Equal Split', { date: '2026-12-01' });
    const [batch] = await getAll('porterBatches');
    expect(batch.lotId).toBe('LOT-10');
    expect(batch.date).toBe('2026-12-01');

    // Duplicate check (case-insensitive)
    await expect(
      savePorterBatch({ lotId: 'lot-10', totalPorterCharge: 100, date: '2026-12-02' })
    ).rejects.toThrow(/already exists/i);

    // UI duplicate guard keeps modal open and shows error toast
    document.getElementById('page-content').innerHTML = renderPorterBatches();
    await initPorterBatches();
    openBatchModal(null);
    const uiLotInput = /** @type {HTMLInputElement} */ (document.getElementById('modal-batch-lot-id'));
    uiLotInput.value = 'LOT-10';
    document.getElementById('modal-save').click();
    await new Promise(r => setTimeout(r, 15));
    expect(document.getElementById('modal-overlay').classList.contains('hidden')).toBe(false);
    expect(document.getElementById('toast-container').textContent).toContain('already exists');

    // Permanent error during LOT rename -> local stores stay completely unchanged on old LOT-10
    /** @type {any} */ (firebaseModule.cloudUpdatePaths).mockRejectedValueOnce(
      Object.assign(new Error('PERMISSION_DENIED'), { code: 'PERMISSION_DENIED' })
    );
    await expect(
      savePorterBatch({ id: batch.id, lotId: 'LOT-10-FAIL', totalPorterCharge: 200 })
    ).rejects.toThrow(/PERMISSION_DENIED/i);

    expect((await getById('porterBatches', batch.id)).lotId).toBe('LOT-10');
    expect((await getById('materialOrders', mat1)).batchId).toBe('LOT-10');
    expect((await getById('projectOrders', projId)).batchId).toBe('LOT-10');

    // Successful LOT rename propagates across batch, materialOrders, and projectOrders while preserving list numbers & splits
    await savePorterBatch({ id: batch.id, lotId: 'lot-10-final', totalPorterCharge: 240, deliveryStatus: 'Delivered' });

    const renamedBatch = await getById('porterBatches', batch.id);
    const updatedM1 = await getById('materialOrders', mat1);
    const updatedM2 = await getById('materialOrders', mat2);
    const updatedProj = await getById('projectOrders', projId);

    expect(renamedBatch.lotId).toBe('LOT-10-FINAL');
    expect(updatedM1.batchId).toBe('LOT-10-FINAL');
    expect(updatedM1.lotId).toBe('LOT-10-FINAL');
    expect(updatedM1.lotListNumber).toBe(1);
    expect(updatedM1.porterCharge).toBe(120);
    expect(updatedM1.netProfit).toBe(180);
    expect(updatedM2.batchId).toBe('LOT-10-FINAL');
    expect(updatedM2.lotListNumber).toBe(2);
    expect(updatedProj.batchId).toBe('LOT-10-FINAL');
    expect(updatedProj.lotListNumber).toBe(2);

    // Case-insensitive LOT packet lookup works seamlessly
    const packet = await getLotPacketData('lot-10-final');
    expect(packet.lists).toHaveLength(2);
    expect(packet.batch.lotId).toBe('LOT-10-FINAL');
  });
});

describe('Phase A — Task A5: Invoice, Preview & WhatsApp Calculation Consistency', () => {
  beforeEach(() => {
    localStorage.clear();
    resetStores();
    resetDbStateForTests();
    setCurrentUser({ id: 1, username: 'admin', name: 'Owner', role: 'admin' });
    setupBaseDom();
    document.body.innerHTML += `
      <div id="invoice-list-container"></div>
      <div id="invoice-page-header"></div>
      <div id="invoice-preview-wrapper" style="display:none;"><div id="invoice-preview-content"></div></div>
      <button id="btn-export-to-component-order-text"></button>
    `;
  });

  it('enforces fixed 25% wholesale markup with nearest-rupee rounding and GST-free profit calculation', () => {
    expect(calculateSellingUnitPrice(100)).toBe(125);
    expect(calculateSellingUnitPrice(200)).toBe(250);
    expect(calculateSellingUnitPrice(500)).toBe(625);
    expect(calculateSellingUnitPrice(999)).toBe(1249);
    expect(calculateSellingUnitPrice(999.50)).toBe(1249);
    expect(calculateSellingUnitPrice(1000)).toBe(1250);
    expect(calculateSellingUnitPrice(1500)).toBe(1875);
    expect(calculateSellingUnitPrice(2000)).toBe(2500);

    // Rounding boundaries & integer paise consistency
    expect(calculateSellingUnitPrice(102)).toBe(128); // 102 * 1.25 = 127.50 -> 128
    expect(calculateSellingUnitPrice(0.40)).toBe(1);  // 0.40 * 1.25 = 0.50 -> 1
    expect(calculateSellingUnitPrice(0.39)).toBe(0);  // 0.39 * 1.25 = 0.4875 -> 0
    expect(roundNearestRupee(1248.75)).toBe(1249);
    expect(roundNearestRupee(1249.375)).toBe(1249);

    const calc1000 = calculateInvoice(
      [{ name: 'Controller Kit', quantity: 1, wholesale_unit_cost: 1000 }],
      { deliveryThreshold: 700, customerDeliveryFeeAmount: 50 },
      { invoice_no: 'INV-1000', customer_name: 'Buyer One' }
    );
    expect(calc1000.items[0].selling_unit_price).toBe(1250);
    expect(calc1000.items[0].gross_profit).toBe(250); // 1250 - 1000
    expect(calc1000.items[0].net_margin_pct).toBe(25);
    expect(calc1000.customer.subtotal).toBe(1250);
    expect(calc1000.customer.delivery_fee).toBe(0);
    expect(calc1000.customer.grand_total).toBe(1250);
    expect(calc1000.internal.final_net_profit).toBe(250);
  });

  it('aligns Studio, Customer Invoice, Profit Report, and WhatsApp Quotation without GST across multi-item, qty, discount, and delivery', () => {
    const rawInvoice = {
      items: [
        { name: 'Wire Roll', quantity: 1.5, wholesale_unit_cost: 90, selling_unit_price: 120.33 },
        { name: 'Resistor Pack', quantity: 3, wholesale_unit_cost: 40 } // auto 25% -> 50 each, 150 total
      ],
      delivery: {
        deliveryThreshold: 500,
        customerDeliveryFeeAmount: 45,
        paidDeliveryFee: 40,
        packagingMisc: 10,
        discount: 25.5
      },
      metadata: {
        invoice_no: 'INV-A5-001',
        customer_name: 'Sample Student',
        invoice_date: '2026-12-02',
        payment_status: 'Paid'
      }
    };

    const calculated = calculateInvoice(rawInvoice.items, rawInvoice.delivery, rawInvoice.metadata);
    const normalized = normalizeInvoiceForDisplay({
      ...rawInvoice,
      customer: { grand_total: 999999 } // Non-historical mismatched summary must reconcile
    });

    expect(normalized.customer.grand_total).toBe(calculated.customer.grand_total);
    expect(normalized.customer.discount).toBe(25.5);

    // WhatsApp text uses single-source numbers and omits GST / Taxable labels
    const waText = generateInvoiceWhatsAppText(rawInvoice);
    expect(waText).not.toMatch(/Total GST|Taxable/i);
    expect(waText).toContain(`Subtotal: ₹${calculated.customer.subtotal.toFixed(2)}`);
    expect(waText).toContain('Discount: - ₹25.50');
    expect(waText).toContain(`Delivery Fee: ₹${calculated.customer.delivery_fee.toFixed(2)}`);
    expect(waText).toContain(`*GRAND TOTAL: ₹${calculated.customer.grand_total.toFixed(2)}*`);

    // Customer Invoice Preview & Profit Report use dynamic threshold and omit GST columns/rows
    const freeDeliveryInv = calculateInvoice(
      [{ name: 'Kit Box', quantity: 1, wholesale_unit_cost: 400 }], // 400 * 1.25 = 500
      { deliveryThreshold: 450, discount: 15 },
      rawInvoice.metadata
    );
    showInvoicePreview(freeDeliveryInv, 'invoice');
    const customerHtml = document.getElementById('invoice-preview-content').innerHTML;
    expect(customerHtml).toContain('CUSTOMER INVOICE / BILL OF SUPPLY');
    expect(customerHtml).not.toContain('TAX INVOICE');
    expect(customerHtml).not.toContain('Total GST');
    expect(customerHtml).not.toContain('Excl. Tax');
    expect(customerHtml).toContain('(Free ≥ ₹450)');
    expect(customerHtml).toContain(`₹${freeDeliveryInv.customer.grand_total.toFixed(2)}`);
    expect(generateInvoiceWhatsAppText(freeDeliveryInv)).toContain('FREE (Order ≥ ₹450)');

    showInvoicePreview(freeDeliveryInv, 'profit');
    const profitHtml = document.getElementById('invoice-preview-content').innerHTML;
    expect(profitHtml).toContain('Order Discount');
    expect(profitHtml).toContain('₹15.00');
  });

  it('preserves archived historical GST invoices untouched without recalculating stored figures', () => {
    const historicalGstInvoice = {
      id: 'inv_legacy_99',
      metadata: {
        invoice_no: 'PM-HIST-099',
        customer_name: 'Legacy Buyer',
        invoice_date: '2026-10-15',
        payment_status: 'Paid'
      },
      items: [
        { name: 'Arduino Uno', quantity: 2, wholesale_unit_cost: 300, unit_price_excl_tax: 400, gst_rate: 0.18, unit_price_incl_gst: 472, line_gst: 144, line_total: 944, wholesale_total: 600, gross_profit: 344 }
      ],
      customer: { subtotal: 800, total_gst: 144, delivery_fee: 0, is_free_delivery: true, round_off: 0, grand_total: 944 },
      internal: { total_wholesale_cost: 600, gross_profit_products: 344, delivery_expense: 0, delivery_fee_charged: 0, final_net_profit: 344, final_net_margin_on_wholesale_pct: 57.33 },
      delivery: { deliveryThreshold: 700, customerDeliveryFeeAmount: 50, deliveryService: 'Porter' }
    };

    expect(isHistoricalGstInvoice(historicalGstInvoice)).toBe(true);
    const preserved = normalizeInvoiceForDisplay(historicalGstInvoice);
    expect(preserved.customer.subtotal).toBe(800);
    expect(preserved.customer.total_gst).toBe(144);
    expect(preserved.customer.grand_total).toBe(944);

    const histWa = generateInvoiceWhatsAppText(historicalGstInvoice);
    expect(histWa).toContain('Subtotal (Taxable): ₹800.00');
    expect(histWa).toContain('Total GST (Archived): ₹144.00');
    expect(histWa).toContain('*GRAND TOTAL: ₹944.00*');
  });

  it('handles zero-value, empty, and excess-discount invoices safely while rejecting invalid negative/NaN wholesale costs and quantities', async () => {
    // Empty & zero-value invoices never produce NaN or negative totals
    const emptyCalc = calculateInvoice([], {}, {});
    expect(emptyCalc.customer.grand_total).toBe(0);
    expect(emptyCalc.customer.delivery_fee).toBe(0);
    expect(Number.isNaN(emptyCalc.internal.final_net_profit)).toBe(false);

    const zeroValueCalc = calculateInvoice(
      [{ name: 'Zero Cost Freebie', quantity: 1, wholesale_unit_cost: 0 }],
      { customerDeliveryFeeAmount: -25, deliveryThreshold: 0, discount: 999 },
      {}
    );
    expect(zeroValueCalc.customer.grand_total).toBe(0);
    expect(zeroValueCalc.customer.discount).toBe(0);
    expect(zeroValueCalc.customer.delivery_fee).toBe(0);
    expect(() => generateInvoiceWhatsAppText({ items: [{ name: 'Minimal Item', quantity: 1 }], delivery: {}, metadata: {} })).not.toThrow();

    // Excess discount cannot yield negative payable amount
    const cappedDiscountCalc = calculateInvoice(
      [{ name: 'Sensor', quantity: 1, wholesale_unit_cost: 100 }],
      { discount: 9999, deliveryThreshold: 700, customerDeliveryFeeAmount: 50 },
      {}
    );
    expect(cappedDiscountCalc.customer.appliedDiscount ?? cappedDiscountCalc.customer.discount).toBe(125);
    expect(cappedDiscountCalc.customer.grand_total).toBe(0);

    // Strict rejection of invalid wholesale costs & invalid quantities
    expect(() => calculateSellingUnitPrice(-10)).toThrow(/non-negative/i);
    expect(() => calculateInvoice([{ name: 'Neg Cost', quantity: 1, wholesale_unit_cost: -100 }])).toThrow(/Invalid wholesale cost/i);
    expect(() => calculateInvoice([{ name: 'NaN Cost', quantity: 1, wholesale_unit_cost: 'abc' }])).toThrow(/Invalid wholesale cost/i);
    expect(() => calculateInvoice([{ name: 'Zero Qty', quantity: 0, wholesale_unit_cost: 100 }])).toThrow(/Invalid quantity/i);
    expect(() => calculateInvoice([{ name: 'Neg Qty', quantity: -2, wholesale_unit_cost: 100 }])).toThrow(/Invalid quantity/i);
    expect(() => calculateInvoice([{ name: 'NaN Qty', quantity: 'xyz', wholesale_unit_cost: 100 }])).toThrow(/Invalid quantity/i);

    await openInvoiceStudioModal({
      metadata: { customer_name: 'Grid Check' },
      items: [{ name: 'Sensor', quantity: 1, wholesale_unit_cost: 60 }]
    });
    const headerRow = document.getElementById('inv-items-header');
    const toggle = /** @type {HTMLInputElement} */ (document.getElementById('check-show-internal-profit'));
    expect(headerRow.style.gridTemplateColumns).toBe('2.3fr 0.8fr 1fr 1fr 1fr 1fr auto');
    toggle.checked = false;
    toggle.dispatchEvent(new Event('change'));
    expect(headerRow.style.gridTemplateColumns).toBe('2.3fr 0.8fr 1fr 1fr auto');
  });
});

describe('Phase A — Task A6: Customer 360 Double-Counting Fix', () => {
  beforeEach(() => {
    localStorage.clear();
    resetStores();
    resetDbStateForTests();
    setCurrentUser({ id: 1, username: 'admin', name: 'Owner', role: 'admin' });
    setupBaseDom();
  });

  it('excludes linked and legacy project procurement tickets so Customer 360 matches dashboard totals across multiple orders', async () => {
    await initDB(['customers', 'projectOrders', 'materialOrders', 'assignmentOrders', 'staffExpenses']);

    const custId = await add('customers', { id: 1, name: 'Multi Order Client', phone: '9876543210' });

    // Project #1 + explicitly linked Project Order procurement ticket
    const p1 = await add('projectOrders', {
      id: 10,
      name: 'Multi Order Client',
      phone: '9876543210',
      projectName: 'Autonomous Car',
      payment: 3000,
      received: 2000,
      pending: 1000,
      materialCost: 900,
      miscExpenses: 0,
      profit: 2100
    });
    await add('materialOrders', {
      id: 110,
      customerName: 'Multi Order Client',
      contactNo: '9876543210',
      orderType: 'Project Order',
      linkedProjectId: p1,
      materialItem: 'Chassis + Motors',
      totalPrice: 0,
      received: 0,
      balance: 0,
      wholesaleTotal: 900,
      netProfit: 0
    });

    // Project #2 + legacy unlinked procurement row (type left as Material Order, linked only via p2.materialOrderId)
    await add('materialOrders', {
      id: 111,
      customerName: 'Multi Order Client',
      contactNo: '9876543210',
      orderType: 'Material Order',
      materialItem: 'Ultrasonic Sensors',
      totalPrice: 9999, // anomalous historical value that must NOT double-count customer spending
      received: 0,
      balance: 0,
      wholesaleTotal: 500,
      netProfit: 0
    });
    await add('projectOrders', {
      id: 11,
      name: 'Multi Order Client',
      phone: '9876543210',
      projectName: 'Maze Bot',
      payment: 2500,
      received: 2500,
      pending: 0,
      materialCost: 500,
      miscExpenses: 0,
      profit: 2000,
      materialOrderId: 111
    });

    // Genuine standalone direct Component Order & Creative Assignment Order
    await add('materialOrders', {
      id: 112,
      customerName: 'Multi Order Client',
      contactNo: '9876543210',
      orderType: 'Component Order',
      materialItem: 'Battery Pack',
      totalPrice: 600,
      received: 400,
      balance: 200,
      wholesaleTotal: 420,
      netProfit: 180
    });
    await add('assignmentOrders', {
      id: 210,
      customerName: 'Multi Order Client',
      contactNo: '9876543210',
      title: 'Project Report',
      totalPrice: 900,
      received: 900,
      balance: 0,
      profit: 900
    });

    const dashStats = await getDashboardStats();
    expect(dashStats.combinedRevenue).toBe(7000); // 3000 + 2500 + 600 + 900

    const [projects, materials, assignments, customers] = await Promise.all([
      getAll('projectOrders'),
      getAll('materialOrders'),
      getAll('assignmentOrders'),
      getAll('customers')
    ]);
    const metrics = computeCustomerMetrics(customers[0], projects, materials, assignments);
    expect(metrics.totalOrders).toBe(4); // 2 projects + 1 direct material + 1 assignment (NOT 6!)
    expect(metrics.procurementTicketCount).toBe(2);
    expect(metrics.totalSpent).toBe(dashStats.combinedRevenue);
    expect(metrics.totalReceived).toBe(5800);
    expect(metrics.totalPending).toBe(1200);

    // Verify rendered customer card & 360 history modal reflect exact deduplicated counts
    document.getElementById('page-content').innerHTML = renderCustomers();
    await initCustomers();
    await new Promise(r => setTimeout(r, 10));

    const card = document.querySelector(`.customer-card[data-id="${custId}"]`);
    expect(card.textContent).toContain('₹7,000');
    expect(card.querySelector('.customer-stat-value').textContent.trim()).toBe('4');

    await openCustomerHistoryModal(customers[0]);
    const historyHtml = document.getElementById('modal-container').innerHTML;
    expect(historyHtml).toContain('Material / Component Orders (1)');
    expect(historyHtml).toContain('Excludes 2 linked project procurement ticket(s)');
  });
});
