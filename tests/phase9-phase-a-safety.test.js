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
  renderInvoices,
  initInvoices,
  createComponentOrderFromInvoice,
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

describe('Phase A Final Fixes — Issues 1–4 Regression Suite', () => {
  beforeEach(() => {
    localStorage.clear();
    resetStores();
    resetDbStateForTests();
    setCurrentUser({ id: 1, uid: '1', username: 'admin', name: 'Owner', role: 'admin', status: 'approved' });
    setupBaseDom();
    document.body.innerHTML += `
      <div id="invoice-list-container"></div>
      <div id="invoice-page-header"></div>
      <div id="invoice-preview-wrapper" style="display:none;"><div id="invoice-preview-content"></div></div>
      <button id="btn-export-to-component-order"><span id="btn-export-to-component-order-text"></span></button>
    `;
  });

  it('Issue 3: respects explicit ₹0 manual selling price while auto-pricing missing/null/empty overrides and rejecting negatives', async () => {
    // 1. Explicit ₹0 keeps zero price & negative gross profit even with positive wholesale cost
    const zeroOverride = calculateInvoice(
      [{ name: 'Complimentary Sensor', quantity: 2, wholesale_unit_cost: 100, selling_unit_price: 0 }],
      { deliveryThreshold: 700, customerDeliveryFeeAmount: 50 }
    );
    expect(zeroOverride.items[0].selling_unit_price).toBe(0);
    expect(zeroOverride.items[0].line_total).toBe(0);
    expect(zeroOverride.items[0].wholesale_total).toBe(200);
    expect(zeroOverride.items[0].gross_profit).toBe(-200);
    expect(zeroOverride.customer.grand_total).toBe(0);
    expect(zeroOverride.internal.final_net_profit).toBe(-200);

    // 2. Missing, null, and empty string selling prices trigger automatic 25% markup
    const autoCases = calculateInvoice([
      { name: 'Missing Price', quantity: 1, wholesale_unit_cost: 100 },
      { name: 'Null Price', quantity: 1, wholesale_unit_cost: 100, selling_unit_price: null },
      { name: 'Empty String Price', quantity: 1, wholesale_unit_cost: 100, selling_unit_price: '' },
      { name: 'Positive Manual Price', quantity: 1, wholesale_unit_cost: 100, selling_unit_price: 200 },
      { name: 'Auto Boundary', quantity: 1, wholesale_unit_cost: 999 }
    ], { deliveryThreshold: 10000, customerDeliveryFeeAmount: 0 });
    expect(autoCases.items[0].selling_unit_price).toBe(125);
    expect(autoCases.items[1].selling_unit_price).toBe(125);
    expect(autoCases.items[2].selling_unit_price).toBe(125);
    expect(autoCases.items[3].selling_unit_price).toBe(200);
    expect(autoCases.items[4].selling_unit_price).toBe(1249);

    // 3. Reject negative manual selling price
    expect(() => calculateInvoice([
      { name: 'Negative Override', quantity: 1, wholesale_unit_cost: 100, selling_unit_price: -1 }
    ])).toThrow(/Invalid selling price/i);
    expect(() => calculateInvoice([
      { name: 'Negative Fractional', quantity: 1, wholesale_unit_cost: 100, selling_unit_price: -0.01 }
    ])).toThrow(/Invalid selling price/i);

    // 4. Studio UI: typing '0' sets explicit ₹0 and persists across save; clearing to '' restores 25% markup
    await initDB(['invoices', 'materialOrders', 'projectOrders', 'catalog']);
    await openInvoiceStudioModal({
      metadata: { customer_name: 'Gift Buyer', invoice_no: 'INV-FREE-1' },
      items: [{ name: 'Starter Kit', quantity: 1, wholesale_unit_cost: 100 }]
    });
    const sellingInput = /** @type {HTMLInputElement} */ (document.querySelector('.item-input-selling[data-idx="0"]'));
    expect(sellingInput.value).toBe('125');

    // Type '0' explicitly -> must stay 0 (line_total ₹0.00)
    sellingInput.value = '0';
    sellingInput.dispatchEvent(new Event('input', { bubbles: true }));
    expect(document.getElementById('sum-grand-total').textContent).toContain('0.00');

    // Save invoice and verify explicit ₹0 survives display normalization & re-opening
    document.getElementById('btn-save-invoice').click();
    await new Promise(r => setTimeout(r, 30));
    const savedList = await getAll('invoices');
    expect(savedList).toHaveLength(1);
    expect(savedList[0].items[0].selling_unit_price).toBe(0);
    expect(normalizeInvoiceForDisplay(savedList[0]).items[0].selling_unit_price).toBe(0);

    await openInvoiceStudioModal(savedList[0]);
    const reopenedSelling = /** @type {HTMLInputElement} */ (document.querySelector('.item-input-selling[data-idx="0"]'));
    expect(reopenedSelling.value).toBe('0');

    // Clearing input back to '' restores 25% auto-markup (125)
    reopenedSelling.value = '';
    reopenedSelling.dispatchEvent(new Event('input', { bubbles: true }));
    expect(document.getElementById('sum-subtotal').textContent).toContain('125.00');
  });

  it('Issue 4: incorporates positive and negative round-off adjustments accurately into final_net_profit in integer paise', () => {
    // 1. Positive round-off (+₹0.50): pre-round = 1611.50 -> grand_total = 1612, wholesale = 1299
    const posRound = calculateInvoice([
      { name: 'Wire Roll', quantity: 1.5, wholesale_unit_cost: 90, selling_unit_price: 120.33 }, // 180.50
      { name: 'Resistor Pack', quantity: 3, wholesale_unit_cost: 40 }, // 150.00
      { name: 'Controller', quantity: 1, wholesale_unit_cost: 1044, selling_unit_price: 1306 } // 1306.00
    ], {
      deliveryThreshold: 700,
      customerDeliveryFeeAmount: 50,
      paidDeliveryFee: 40,
      packagingMisc: 10,
      discount: 25
    });
    // subtotal = 180.50 + 150 + 1306 = 1636.50; - discount 25 = 1611.50 -> grand_total 1612, round_off +0.50
    expect(posRound.customer.round_off).toBe(0.5);
    expect(posRound.customer.grand_total).toBe(1612);
    // wholesale = 135 + 120 + 1044 = 1299; gross_profit_products = 1636.50 - 1299 = 337.50
    // final_net_profit = 337.50 - 25 - 50 + 0 + 0.50 = 263.00 === 1612 - 1299 - 50
    expect(posRound.internal.final_net_profit).toBe(263);

    // 2. Negative round-off (-₹0.40) with fractional discount + delivery fee charged (< threshold)
    const negRoundWithDelivery = calculateInvoice([
      { name: 'Sensor Board', quantity: 2, wholesale_unit_cost: 100 } // auto 125 x 2 = 250; wholesale = 200
    ], {
      deliveryThreshold: 700,
      customerDeliveryFeeAmount: 50,
      paidDeliveryFee: 35,
      packagingMisc: 0,
      discount: 10.6
    });
    // product_bill = 250 - 10.60 = 239.40 (< 700 -> +50 delivery) -> pre-round = 289.40 -> grand_total = 289, round_off = -0.40
    expect(negRoundWithDelivery.customer.product_bill).toBe(239.4);
    expect(negRoundWithDelivery.customer.delivery_fee).toBe(50);
    expect(negRoundWithDelivery.customer.round_off).toBe(-0.4);
    expect(negRoundWithDelivery.customer.grand_total).toBe(289);
    // gross_profit_products = 50; final_net_profit = 50 - 10.60 - 35 + 50 - 0.40 = 54 === 289 - 200 - 35
    expect(negRoundWithDelivery.internal.final_net_profit).toBe(54);

    // 3. Fractional discount + negative round-off boundary (-₹0.49)
    const fractionalFree = calculateInvoice([
      { name: 'Battery Charger', quantity: 1, wholesale_unit_cost: 500, selling_unit_price: 800 }
    ], {
      deliveryThreshold: 700,
      customerDeliveryFeeAmount: 50,
      paidDeliveryFee: 45,
      discount: 45.51
    });
    // product_bill = 800 - 45.51 = 754.49 (>= 700 free delivery) -> grand_total = 754, round_off = -0.49
    expect(fractionalFree.customer.round_off).toBe(-0.49);
    expect(fractionalFree.customer.grand_total).toBe(754);
    // final_net_profit = 300 - 45.51 - 45 - 0.49 = 209 === 754 - 500 - 45
    expect(fractionalFree.internal.final_net_profit).toBe(209);
  });

  it('Issue 1: preserves historical GST invoices on metadata edits, handles legacy item discounts, aligns Edit/Preview WhatsApp & print, and guards financial conversion', async () => {
    await initDB(['invoices', 'materialOrders', 'projectOrders', 'catalog']);

    const clipboardCalls = [];
    const origClipboard = navigator.clipboard;
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: vi.fn(async (txt) => { clipboardCalls.push(txt); })
      }
    });
    const origPrint = window.print;
    window.print = vi.fn();

    try {
      // Historical GST invoice WITH pre-tax item discount, delivery, round-off, payments & internal remarks
      const legacyGstRecord = {
        id: 'inv_hist_disc_1',
        pricingModel: 'gst_legacy',
        isHistoricalGst: true,
        payments: [{ amount: 500, date: '2026-10-10', mode: 'UPI' }],
        received: 500,
        items: [
          {
            name: 'Motor Driver Module',
            quantity: 2,
            wholesale_unit_cost: 200,
            unit_price_excl_tax: 300,
            discount: 50, // Pre-tax ₹50 item discount -> net excl = 550 -> incl 649.00
            gst_rate: 0.18,
            unit_price_incl_gst: 354,
            line_total_excl_tax: 550,
            line_gst: 99,
            line_total: 649,
            wholesale_total: 400,
            gross_profit: 249
          }
        ],
        customer: {
          subtotal: 550,
          total_gst: 99,
          discount: 0,
          delivery_fee: 49.6,
          is_free_delivery: false,
          product_bill: 649,
          round_off: 0.4,
          grand_total: 699
        },
        internal: {
          total_wholesale_cost: 400,
          gross_profit_products: 249,
          delivery_expense: 40,
          delivery_fee_charged: 49.6,
          final_net_profit: 259,
          final_net_margin_on_wholesale_pct: 64.75
        },
        delivery: {
          deliveryService: 'Porter',
          paidDeliveryFee: 40,
          packagingMisc: 0,
          customerDeliveryFeeAmount: 49.6,
          deliveryThreshold: 700,
          discount: 0
        },
        metadata: {
          invoice_no: 'PM-GST-2026-01',
          customer_name: 'Meera Legacy',
          phone: '9876543210',
          delivery_address: 'Sector 22, Chandigarh',
          order_notes: 'Original note',
          internal_remarks: 'Advance via UPI',
          invoice_date: '2026-10-10',
          order_type: 'Component Order',
          payment_status: 'Partial'
        }
      };
      await add('invoices', legacyGstRecord);

      expect(isHistoricalGstInvoice(legacyGstRecord)).toBe(true);
      const norm = normalizeInvoiceForDisplay(legacyGstRecord);
      expect(norm.pricingModel).toBe('gst_legacy');
      expect(norm.customer.subtotal).toBe(550);
      expect(norm.customer.total_gst).toBe(99);
      expect(norm.customer.delivery_fee).toBe(49.6);
      expect(norm.customer.round_off).toBe(0.4);
      expect(norm.customer.grand_total).toBe(699);
      expect(norm.internal.final_net_profit).toBe(259);
      expect(norm.items[0].line_total).toBe(649);
      expect(norm.payments).toEqual([{ amount: 500, date: '2026-10-10', mode: 'UPI' }]);

      // Verify fallback line_total calculation when legacy item discount exists without stored line_total
      const fallbackDiscountNorm = normalizeInvoiceForDisplay({
        id: 'inv_hist_no_linetotal',
        items: [{ name: 'Driver', quantity: 2, unit_price_excl_tax: 300, discount: 50, gst_rate: 0.18 }],
        customer: { subtotal: 550, total_gst: 99, grand_total: 649 }
      });
      expect(fallbackDiscountNorm.items[0].line_total).toBe(649);

      // Verify Preview + Print preserves archived GST figures and legacy item discount indicator
      showInvoicePreview(legacyGstRecord, 'invoice');
      const previewHtml = document.getElementById('invoice-preview-content').innerHTML;
      expect(previewHtml).toContain('ARCHIVED TAX INVOICE');
      expect(previewHtml).toContain('₹550.00');
      expect(previewHtml).toContain('₹99.00');
      expect(previewHtml).toContain('₹649.00');
      expect(previewHtml).toContain('₹699.00');
      expect(previewHtml).toContain('Legacy item discount applied');

      document.getElementById('invoice-preview-wrapper').insertAdjacentHTML('afterbegin', '<button id="btn-print-current-view"></button>');
      document.getElementById('page-content').innerHTML = renderInvoices();
      await initInvoices();
      showInvoicePreview(legacyGstRecord, 'invoice');
      document.getElementById('btn-print-current-view')?.click();
      expect(window.print).toHaveBeenCalledTimes(1);
      window.dispatchEvent(new Event('afterprint'));

      // Open Edit Modal and make METADATA-ONLY changes (notes, payment status, internal remarks)
      await openInvoiceStudioModal(legacyGstRecord);
      expect(document.getElementById('sum-subtotal').textContent).toContain('550.00');
      expect(document.getElementById('sum-archived-gst').textContent).toContain('99.00');
      expect(document.getElementById('sum-grand-total').textContent).toContain('699.00');
      expect(document.getElementById('profit-net').textContent).toContain('259.00');

      const paymentSelect = /** @type {HTMLSelectElement} */ (document.getElementById('inv-payment-status'));
      const notesInput = /** @type {HTMLTextAreaElement} */ (document.getElementById('inv-notes'));
      const remarksInput = /** @type {HTMLTextAreaElement} */ (document.getElementById('inv-internal-remarks'));
      paymentSelect.value = 'Paid';
      notesInput.value = 'Balance settled by cash';
      remarksInput.value = 'Verified settlement #99';

      // Edit-modal WhatsApp must match Preview-modal WhatsApp for updated metadata + preserved GST figures
      document.getElementById('btn-inv-copy-whatsapp').click();
      await new Promise(r => setTimeout(r, 15));
      const editModalWa = clipboardCalls[clipboardCalls.length - 1];
      const previewWaWithUpdatedMeta = generateInvoiceWhatsAppText({
        ...legacyGstRecord,
        metadata: {
          ...legacyGstRecord.metadata,
          payment_status: 'Paid',
          order_notes: 'Balance settled by cash',
          internal_remarks: 'Verified settlement #99'
        }
      });
      expect(editModalWa).toBe(previewWaWithUpdatedMeta);
      expect(editModalWa).toContain('Subtotal (Taxable): ₹550.00');
      expect(editModalWa).toContain('Total GST (Archived): ₹99.00');
      expect(editModalWa).toContain('*GRAND TOTAL: ₹699.00*');

      // Save metadata-only edits -> NO conversion prompt, preserves gst_legacy & all original financial fields!
      document.getElementById('btn-save-invoice').click();
      await new Promise(r => setTimeout(r, 30));
      expect(document.getElementById('submodal-overlay')).toBeNull();

      const afterMetaSave = await getById('invoices', 'inv_hist_disc_1');
      expect(afterMetaSave.pricingModel).toBe('gst_legacy');
      expect(afterMetaSave.isHistoricalGst).toBe(true);
      expect(afterMetaSave.customer).toEqual(legacyGstRecord.customer);
      expect(afterMetaSave.internal).toEqual(legacyGstRecord.internal);
      expect(afterMetaSave.items).toEqual(legacyGstRecord.items);
      expect(afterMetaSave.payments).toEqual(legacyGstRecord.payments);
      expect(afterMetaSave.received).toBe(500);
      expect(afterMetaSave.metadata.payment_status).toBe('Paid');
      expect(afterMetaSave.metadata.order_notes).toBe('Balance settled by cash');
      expect(afterMetaSave.metadata.internal_remarks).toBe('Verified settlement #99');

      // Now open again and edit FINANCIAL value (bump qty 2 -> 3): must show conversion confirmation
      await openInvoiceStudioModal(afterMetaSave);
      document.querySelector('.btn-qty-inc[data-idx="0"]').click();
      expect(document.getElementById('sum-archived-gst-row').style.display).toBe('none');

      // Click Save -> conversion dialog appears -> CANCEL it -> original GST record MUST remain untouched!
      document.getElementById('btn-save-invoice').click();
      await new Promise(r => setTimeout(r, 20));
      const convModal = document.getElementById('submodal-overlay');
      expect(convModal).not.toBeNull();
      expect(convModal.textContent).toContain('Convert Historical GST Invoice');
      expect(convModal.textContent).toContain('gst_legacy');
      expect(convModal.textContent).toContain('no_gst_v2');

      /** @type {HTMLElement} */ (convModal.querySelector('#confirm-cancel')).click();
      await new Promise(r => setTimeout(r, 20));
      expect(document.getElementById('submodal-overlay')).toBeNull();

      const afterCancel = await getById('invoices', 'inv_hist_disc_1');
      expect(afterCancel.pricingModel).toBe('gst_legacy');
      expect(afterCancel.customer.total_gst).toBe(99);
      expect(afterCancel.customer.grand_total).toBe(699);
      expect(afterCancel.items[0].quantity).toBe(2);

      // Now Save again and CONFIRM conversion -> updates cleanly to no_gst_v2 with legacy discount honored (3*354 - 59 = 1003)
      document.getElementById('btn-save-invoice').click();
      await new Promise(r => setTimeout(r, 20));
      const convModal2 = document.getElementById('submodal-overlay');
      expect(convModal2).not.toBeNull();
      /** @type {HTMLElement} */ (convModal2.querySelector('#confirm-ok')).click();
      await new Promise(r => setTimeout(r, 30));

      const afterConfirm = await getById('invoices', 'inv_hist_disc_1');
      expect(afterConfirm.pricingModel).toBe('no_gst_v2');
      expect(afterConfirm.isHistoricalGst).toBe(false);
      expect('total_gst' in afterConfirm.customer).toBe(false);
      expect(afterConfirm.items[0].quantity).toBe(3);
      expect(afterConfirm.items[0].discount).toBe(59);
      expect(afterConfirm.items[0].line_total).toBe(1003);
    } finally {
      window.print = origPrint;
      if (origClipboard !== undefined) {
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: origClipboard });
      }
    }
  });

  it('Issue 2: hardens Component Order push (Customer Invoice note, in-flight lock, error visibility, non-negative balance & payment history)', async () => {
    await initDB(['invoices', 'materialOrders', 'projectOrders', 'catalog']);

    // Verify no stale "From Tax Invoice" wording remains in src/pages/invoices.js
    const invoicesSource = fs.readFileSync(path.resolve('src/pages/invoices.js'), 'utf8');
    expect(invoicesSource).not.toContain('From Tax Invoice');

    // 1. Studio Modal Push: repeated clicks while deferred + note uses "From Customer Invoice"
    await openInvoiceStudioModal({
      metadata: { customer_name: 'Push Buyer', invoice_no: 'INV-PUSH-01', payment_status: 'Pending' },
      items: [{ name: 'OLED Display', quantity: 2, wholesale_unit_cost: 160, selling_unit_price: 250 }]
    });

    const origCloudSave = firebaseModule.cloudSave.getMockImplementation();
    let releaseDeferredSave = null;
    let deferredMode = true;
    firebaseModule.cloudSave.mockImplementation(async (storeName, data) => {
      if (storeName === 'materialOrders' && deferredMode) {
        await new Promise((resolve) => { releaseDeferredSave = resolve; });
      }
      return origCloudSave ? origCloudSave(storeName, data) : data;
    });

    try {
      const modalPushBtn = /** @type {HTMLButtonElement} */ (document.getElementById('btn-modal-push-to-order'));
      modalPushBtn.click();
      await new Promise(r => setTimeout(r, 10));
      expect(modalPushBtn.disabled).toBe(true);

      // Repeated clicks while in-flight must be ignored
      modalPushBtn.click();
      modalPushBtn.click();
      await new Promise(r => setTimeout(r, 10));

      deferredMode = false;
      releaseDeferredSave?.();
      await new Promise(r => setTimeout(r, 30));

      expect(modalPushBtn.disabled).toBe(false);
      const createdOrders = await getAll('materialOrders');
      expect(createdOrders).toHaveLength(1);
      expect(createdOrders[0].notes).toBe('From Customer Invoice INV-PUSH-01');
      expect(createdOrders[0].totalPrice).toBe(550); // 2*250 + 50 delivery (< 700)
      expect(createdOrders[0].balance).toBe(550);

      // 2. Permanent cloud error during push surfaces toast AND restores button in finally
      firebaseModule.cloudSave.mockImplementationOnce(async () => {
        const permErr = new Error('PERMISSION_DENIED: write denied');
        /** @type {any} */ (permErr).code = 'PERMISSION_DENIED';
        throw permErr;
      });
      modalPushBtn.click();
      await new Promise(r => setTimeout(r, 30));
      expect(modalPushBtn.disabled).toBe(false);
      expect(document.getElementById('toast-container').textContent).toMatch(/Error pushing to Component Order/i);

      // 3. Excessive prior payments & payment history preserved + balance clamped >= 0 (never negative)
      const orderWithExcessPayment = await add('materialOrders', {
        id: 'mat_overpaid_1',
        displayId: 77,
        customerName: 'Overpaid Buyer',
        materialItem: 'Old Item (1)',
        totalPrice: 2000,
        received: 1500,
        balance: 500,
        payments: [{ amount: 1500, mode: 'UPI', date: '2026-11-15' }],
        paymentHistory: [{ id: 'p1', amount: 1500 }]
      });
      const smallerInvoice = {
        id: 'inv_sync_clamp_1',
        mappedComponentOrderId: orderWithExcessPayment,
        items: [{ name: 'Updated Sensor', quantity: 2, selling_unit_price: 500, wholesale_unit_cost: 350 }],
        customer: { grand_total: 1000 },
        internal: { total_wholesale_cost: 700, final_net_profit: 300 },
        metadata: {
          invoice_no: 'INV-CLAMP-01',
          customer_name: 'Overpaid Buyer',
          phone: '9876500000',
          payment_status: 'Pending',
          component_order_id: orderWithExcessPayment
        }
      };
      await add('invoices', smallerInvoice);

      // Auto-confirm showConfirm dialog triggered by createComponentOrderFromInvoice
      const pushPromise = createComponentOrderFromInvoice(smallerInvoice, { triggerBtn: modalPushBtn });
      await new Promise(r => setTimeout(r, 15));
      const confirmBtn = /** @type {HTMLElement | null} */ (document.querySelector('#submodal-overlay #confirm-ok') || document.getElementById('confirm-ok'));
      confirmBtn?.click();
      await pushPromise;

      const syncedOrder = await getById('materialOrders', orderWithExcessPayment);
      expect(syncedOrder.totalPrice).toBe(1000);
      expect(syncedOrder.received).toBe(1500);
      expect(syncedOrder.balance).toBe(0);
      expect(syncedOrder.payments).toEqual([{ amount: 1500, mode: 'UPI', date: '2026-11-15' }]);
      expect(syncedOrder.paymentHistory).toEqual([{ id: 'p1', amount: 1500 }]);
      expect(modalPushBtn.disabled).toBe(false);

      // Also verify modal Sync to Order #77 preserves excessive received & clamps balance = 0
      await openInvoiceStudioModal({
        ...smallerInvoice,
        items: [{ name: 'Updated Sensor', quantity: 2, selling_unit_price: 450, wholesale_unit_cost: 300 }] // 900 < 1500
      });
      const pushExistingBtn = /** @type {HTMLButtonElement} */ (document.getElementById('btn-modal-push-to-order'));
      pushExistingBtn.click();
      await new Promise(r => setTimeout(r, 30));

      const syncedViaModal = await getById('materialOrders', orderWithExcessPayment);
      expect(syncedViaModal.totalPrice).toBe(900);
      expect(syncedViaModal.received).toBe(1500);
      expect(syncedViaModal.balance).toBe(0);
      expect(syncedViaModal.payments).toEqual([{ amount: 1500, mode: 'UPI', date: '2026-11-15' }]);
      expect(syncedViaModal.paymentHistory).toEqual([{ id: 'p1', amount: 1500 }]);

      // 4. createComponentOrderFromInvoice concurrent lock + button disable + error handling
      const previewBtn = /** @type {HTMLButtonElement} */ (document.getElementById('btn-export-to-component-order'));
      let releasePreviewSave = null;
      let holdPreview = true;
      firebaseModule.cloudSave.mockImplementation(async (storeName, data) => {
        if (storeName === 'materialOrders' && holdPreview) {
          await new Promise((resolve) => { releasePreviewSave = resolve; });
        }
        return origCloudSave ? origCloudSave(storeName, data) : data;
      });
      const countBeforeConcurrent = (await getAll('materialOrders')).length;
      const firstCall = createComponentOrderFromInvoice({
        id: 'inv_concurrent_1',
        items: [{ name: 'Nano', quantity: 1 }],
        customer: { grand_total: 300 },
        metadata: { invoice_no: 'INV-CONC-1', customer_name: 'Concurrent User' }
      }, { triggerBtn: previewBtn });
      await new Promise(r => setTimeout(r, 10));
      expect(previewBtn.disabled).toBe(true);
      const duplicateCall = await createComponentOrderFromInvoice({
        id: 'inv_concurrent_1',
        items: [{ name: 'Nano', quantity: 1 }],
        customer: { grand_total: 300 },
        metadata: { invoice_no: 'INV-CONC-1', customer_name: 'Concurrent User' }
      }, { triggerBtn: previewBtn });
      expect(duplicateCall).toBeNull();
      holdPreview = false;
      releasePreviewSave?.();
      await firstCall;
      expect(previewBtn.disabled).toBe(false);
      expect((await getAll('materialOrders')).length).toBe(countBeforeConcurrent + 1);

      firebaseModule.cloudSave.mockImplementationOnce(async () => {
        const permErr = new Error('PERMISSION_DENIED: order create denied');
        /** @type {any} */ (permErr).code = 'PERMISSION_DENIED';
        throw permErr;
      });
      const errRes = await createComponentOrderFromInvoice({
        id: 'inv_err_push_1',
        items: [{ name: 'Nano', quantity: 1 }],
        customer: { grand_total: 300 },
        metadata: { invoice_no: 'INV-ERR-1', customer_name: 'Err User' }
      }, { triggerBtn: previewBtn });
      expect(errRes).toBeNull();
      expect(previewBtn.disabled).toBe(false);
      expect(document.getElementById('toast-container').textContent).toMatch(/Error pushing invoice to Component Order/i);
    } finally {
      firebaseModule.cloudSave.mockImplementation(origCloudSave);
    }
  });

  it('Pre-release Micro-Fix: normalizes top-level legacy discount & round_off cleanly while preserving nested precedence, explicit zeroes, and archived GST totals', () => {
    const baseLegacyGst = {
      id: 'inv_legacy_flat_fallback',
      pricingModel: 'gst_legacy',
      isHistoricalGst: true,
      items: [
        {
          name: 'Arduino Uno R3',
          quantity: 2,
          wholesale_unit_cost: 300,
          unit_price_excl_tax: 400,
          gst_rate: 0.18,
          unit_price_incl_gst: 472,
          line_gst: 144,
          line_total: 944,
          wholesale_total: 600,
          gross_profit: 344
        }
      ],
      customer: {
        subtotal: 800,
        total_gst: 144,
        delivery_fee: 0,
        is_free_delivery: true,
        grand_total: 919
      },
      internal: {
        total_wholesale_cost: 600,
        gross_profit_products: 344,
        delivery_expense: 0,
        delivery_fee_charged: 0,
        final_net_profit: 319,
        final_net_margin_on_wholesale_pct: 53.17
      },
      metadata: {
        invoice_no: 'PM-HIST-FLAT-01',
        customer_name: 'Legacy Flat Buyer',
        invoice_date: '2026-09-25',
        payment_status: 'Paid'
      }
    };

    // 1. Top-level discount only (nested delivery.discount & customer.discount omitted)
    const discOnly = normalizeInvoiceForDisplay({
      ...JSON.parse(JSON.stringify(baseLegacyGst)),
      discount: 25.5
    });
    expect(discOnly.isHistoricalGst).toBe(true);
    expect(discOnly.pricingModel).toBe('gst_legacy');
    expect(discOnly.customer.discount).toBe(25.5);
    expect(discOnly.delivery.discount).toBe(25.5);
    expect(discOnly.customer.round_off).toBe(0);
    expect(discOnly.customer.subtotal).toBe(800);
    expect(discOnly.customer.total_gst).toBe(144);
    expect(discOnly.customer.grand_total).toBe(919);

    // 2. Top-level round_off only (including negative round_off)
    const roundOnlyPos = normalizeInvoiceForDisplay({
      ...JSON.parse(JSON.stringify(baseLegacyGst)),
      round_off: 0.45
    });
    expect(roundOnlyPos.customer.round_off).toBe(0.45);
    expect(roundOnlyPos.customer.discount).toBe(0);
    expect(roundOnlyPos.customer.total_gst).toBe(144);

    const roundOnlyNeg = normalizeInvoiceForDisplay({
      ...JSON.parse(JSON.stringify(baseLegacyGst)),
      round_off: -0.35
    });
    expect(roundOnlyNeg.customer.round_off).toBe(-0.35);
    expect(roundOnlyNeg.customer.grand_total).toBe(919);

    // 3. Both top-level discount and round_off together
    const bothTopLevel = normalizeInvoiceForDisplay({
      ...JSON.parse(JSON.stringify(baseLegacyGst)),
      discount: 40,
      round_off: -0.25
    });
    expect(bothTopLevel.customer.discount).toBe(40);
    expect(bothTopLevel.delivery.discount).toBe(40);
    expect(bothTopLevel.customer.round_off).toBe(-0.25);
    expect(bothTopLevel.customer.subtotal).toBe(800);
    expect(bothTopLevel.customer.total_gst).toBe(144);
    expect(bothTopLevel.customer.grand_total).toBe(919);
    expect(bothTopLevel.internal.final_net_profit).toBe(319);

    // Verify WhatsApp output also preserves archived GST totals & fallen-back fields cleanly
    const flatWa = generateInvoiceWhatsAppText(bothTopLevel);
    expect(flatWa).toContain('Subtotal (Taxable): ₹800.00');
    expect(flatWa).toContain('Total GST (Archived): ₹144.00');
    expect(flatWa).toContain('Discount: - ₹40.00');
    expect(flatWa).toContain('Round Off: -₹0.25');
    expect(flatWa).toContain('*GRAND TOTAL: ₹919.00*');

    // 4. Nested fields take strict precedence over top-level fallbacks
    const nestedPositive = normalizeInvoiceForDisplay({
      ...JSON.parse(JSON.stringify(baseLegacyGst)),
      discount: 99,
      round_off: 0.99,
      delivery: { discount: 15 },
      customer: { ...baseLegacyGst.customer, discount: 30, round_off: -0.15 }
    });
    expect(nestedPositive.customer.discount).toBe(15);
    expect(nestedPositive.delivery.discount).toBe(15);
    expect(nestedPositive.customer.round_off).toBe(-0.15);

    // 5. Explicit zero values: nested 0 overrides non-zero top-level; explicit top-level 0 works too
    const nestedExplicitZero = normalizeInvoiceForDisplay({
      ...JSON.parse(JSON.stringify(baseLegacyGst)),
      discount: 75,
      round_off: -0.45,
      delivery: { discount: 0 },
      customer: { ...baseLegacyGst.customer, discount: 0, round_off: 0 }
    });
    expect(Object.is(nestedExplicitZero.customer.discount, 0)).toBe(true);
    expect(Object.is(nestedExplicitZero.delivery.discount, 0)).toBe(true);
    expect(Object.is(nestedExplicitZero.customer.round_off, 0)).toBe(true);

    const topLevelExplicitZero = normalizeInvoiceForDisplay({
      ...JSON.parse(JSON.stringify(baseLegacyGst)),
      discount: 0,
      round_off: 0
    });
    expect(Object.is(topLevelExplicitZero.customer.discount, 0)).toBe(true);
    expect(Object.is(topLevelExplicitZero.customer.round_off, 0)).toBe(true);
    expect(topLevelExplicitZero.customer.total_gst).toBe(144);
    expect(topLevelExplicitZero.customer.grand_total).toBe(919);

    // Non-historical empty-items summary also honors top-level & nested explicit 0 properly
    const emptyNonGstZero = normalizeInvoiceForDisplay({
      id: 'inv_nongst_empty_0',
      pricingModel: 'no_gst_v2',
      items: [],
      discount: 50,
      round_off: 0.4,
      delivery: { discount: 0 },
      customer: { subtotal: 0, delivery_fee: 0, round_off: 0, grand_total: 0 }
    });
    expect(Object.is(emptyNonGstZero.customer.discount, 0)).toBe(true);
    expect(Object.is(emptyNonGstZero.customer.round_off, 0)).toBe(true);
  });
});
