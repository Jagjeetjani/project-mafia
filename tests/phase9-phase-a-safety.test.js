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
import { calculateInvoice } from '../src/invoiceCalculator.js';
import {
  openInvoiceStudioModal,
  showInvoicePreview,
  generateInvoiceWhatsAppText,
  normalizeInvoiceForDisplay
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

  it('contains zero imports or manualChunks references to seedData.js in runtime code and Vite config', () => {
    const mainSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/main.js'), 'utf8');
    const viteSrc = fs.readFileSync(path.resolve(process.cwd(), 'vite.config.js'), 'utf8');

    expect(mainSrc).not.toContain('seedData');
    expect(mainSrc).not.toContain('forceSyncPreloadedData');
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

  it('aligns Studio, Tax Invoice, Profit Report, and WhatsApp Quotation across fractional qty, discount, mixed GST, custom threshold, and rounding', () => {
    const rawInvoice = {
      items: [
        { name: 'Wire Roll', quantity: 1.5, unit_price_excl_tax: 120.33, gst_rate: 0.18, wholesale_unit_cost: 90 },
        { name: 'Resistor Pack', quantity: 3, unit_price_excl_tax: 40, gst_rate: 0.05, wholesale_unit_cost: 25 }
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
      customer: { grand_total: 999999 } // Stale mismatched summary must be reconciled
    });

    expect(normalized.customer.grand_total).toBe(calculated.customer.grand_total);
    expect(normalized.customer.discount).toBe(25.5);

    // WhatsApp text must use exact same single-source numbers (discount, threshold, roundoff, grand total)
    const waText = generateInvoiceWhatsAppText({
      ...rawInvoice,
      customer: { subtotal: calculated.customer.subtotal } // partial/uncomputed items should not crash
    });
    expect(waText).toContain('Discount: - ₹25.50');
    expect(waText).toContain(`Delivery Fee: ₹${calculated.customer.delivery_fee.toFixed(2)}`);
    expect(waText).toContain(`*GRAND TOTAL: ₹${calculated.customer.grand_total.toFixed(2)}*`);

    // Preview rendering matches exact totals without hardcoded ₹700 threshold on free delivery
    const freeDeliveryInv = calculateInvoice(
      [{ name: 'Kit Box', quantity: 1, unit_price_excl_tax: 500, gst_rate: 0.18, wholesale_unit_cost: 350 }],
      { deliveryThreshold: 500, discount: 15 },
      rawInvoice.metadata
    );
    showInvoicePreview(freeDeliveryInv, 'invoice');
    const taxHtml = document.getElementById('invoice-preview-content').innerHTML;
    expect(taxHtml).toContain('(Free ≥ ₹500)');
    expect(taxHtml).toContain(`₹${freeDeliveryInv.customer.grand_total.toFixed(2)}`);
    expect(generateInvoiceWhatsAppText(freeDeliveryInv)).toContain('FREE (Order ≥ ₹500)');

    showInvoicePreview(freeDeliveryInv, 'profit');
    const profitHtml = document.getElementById('invoice-preview-content').innerHTML;
    expect(profitHtml).toContain('Order Discount');
    expect(profitHtml).toContain('₹15.00');
  });

  it('guards zero-value, empty, null, and negative inputs without NaN or negative invoice totals and toggles studio header columns cleanly', async () => {
    const emptyCalc = calculateInvoice(null, null, null);
    expect(emptyCalc.customer.grand_total).toBe(0);
    expect(Number.isNaN(emptyCalc.internal.final_net_profit)).toBe(false);

    const zeroAndNegativeCalc = calculateInvoice(
      [{ name: 'Zero Component', quantity: 0, wholesale_unit_cost: -100, unit_price_excl_tax: -50, gst_rate: 0.18 }],
      { customerDeliveryFeeAmount: -25, deliveryThreshold: 0, discount: -10 },
      {}
    );
    expect(zeroAndNegativeCalc.customer.grand_total).toBe(0);
    expect(zeroAndNegativeCalc.customer.delivery_fee).toBe(0);
    expect(Number.isNaN(zeroAndNegativeCalc.internal.final_net_profit)).toBe(false);
    expect(() => generateInvoiceWhatsAppText({ items: [{ name: 'Minimal Item', quantity: 1 }], delivery: {}, metadata: {} })).not.toThrow();

    await openInvoiceStudioModal({
      metadata: { customer_name: 'Grid Check' },
      items: [{ name: 'Sensor', quantity: 1, unit_price_excl_tax: 100, gst_rate: 0.18, wholesale_unit_cost: 60 }]
    });
    const headerRow = document.getElementById('inv-items-header');
    const toggle = /** @type {HTMLInputElement} */ (document.getElementById('check-show-internal-profit'));
    expect(headerRow.style.gridTemplateColumns).toContain('2.2fr');
    toggle.checked = false;
    toggle.dispatchEvent(new Event('change'));
    expect(headerRow.style.gridTemplateColumns).toBe('2.2fr 0.8fr 1fr 1fr 1fr 1fr auto');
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
