import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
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

const cloudMocks = vi.hoisted(() => ({
  cloudGetAllCalls: 0,
  cloudDeleteCalls: 0
}));

vi.mock('../src/firebase.js', () => ({
  initFirebase: vi.fn(() => ({ app: {}, rtdb: {} })),
  cloudSave: vi.fn(async (storeName, data) => {
    if (!mockCloudStore.has(storeName)) mockCloudStore.set(storeName, new Map());
    mockCloudStore.get(storeName).set(String(data.id), JSON.parse(JSON.stringify(data)));
    return data;
  }),
  cloudDelete: vi.fn(async (storeName, id) => {
    if (storeName !== 'orderIndex' && storeName !== 'teamProfiles') {
      cloudMocks.cloudDeleteCalls++;
    }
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
    cloudMocks.cloudGetAllCalls++;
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
  ensureAuthPersistence: vi.fn(async () => { }),
  getCurrentFirebaseAuthUser: vi.fn(() => null),
  waitForInitialAuthUser: vi.fn(async () => null),
  subscribeAuthState: vi.fn(() => () => { }),
  firebaseRegisterEmailPassword: vi.fn(),
  firebaseSignInEmailPassword: vi.fn(),
  firebaseSignInWithGoogle: vi.fn(),
  firebaseConsumeRedirectResult: vi.fn(async () => ({ user: null, error: null, hadPendingRedirect: false })),
  firebaseSignOut: vi.fn(async () => { }),
  firebaseSendEmailVerification: vi.fn(async () => true),
  firebaseSendPasswordReset: vi.fn(async () => { }),
  firebaseDeleteCurrentAuthUser: vi.fn(async () => { }),
  subscribeToStore: vi.fn(() => () => { }),
  subscribeToPath: vi.fn(() => () => { }),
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

const chartInstances = vi.hoisted(() => ({ count: 0 }));
vi.mock('chart.js/auto', () => ({
  default: class MockChart {
    constructor() {
      chartInstances.count++;
    }
    destroy() { }
  }
}));

import { setTestSessionUser as setCurrentUser } from '../src/auth.js';
import { add, resetDbStateForTests } from '../src/db.js';
import {
  renderMaterialOrders, initMaterialOrders, openLotPdfModal,
  openConsolidatedProcurementModal, openMaterialModal
} from '../src/pages/materials.js';
import { renderProjectOrders, initProjectOrders, openProjectModal } from '../src/pages/projects.js';
import { renderAssignments, initAssignments } from '../src/pages/assignments.js';
import { renderInvoices, initInvoices, showInvoicePreview, openInvoiceStudioModal } from '../src/pages/invoices.js';
import { renderPorterBatches, initPorterBatches } from '../src/pages/porterBatches.js';
import { renderCustomers, initCustomers } from '../src/pages/customers.js';
import { renderTeamPage as renderTeam, initTeamPage as initTeam } from '../src/pages/team.js';
import { renderWorkPortal, initWorkPortal } from '../src/pages/workPortal.js';
import { renderDashboard, initDashboard } from '../src/pages/dashboard.js';
import { renderImportExport, initImportExport } from '../src/pages/importExport.js';

function setupShellDom(pageHtml = '') {
  document.body.innerHTML = `
    <div id="toast-container"></div>
    <div id="app">
      <aside class="sidebar">
        <span id="badge-projects">0</span>
        <span id="badge-assignments">0</span>
        <span id="badge-materials">0</span>
        <span id="badge-batches">0</span>
        <span id="badge-tasks">0</span>
      </aside>
      <div id="page-container">${pageHtml}</div>
    </div>
    <nav id="mobile-bottom-nav">
      <span id="bottom-badge-projects">0</span>
      <span id="bottom-badge-materials">0</span>
      <span id="bottom-badge-batches">0</span>
      <span id="bottom-badge-tasks">0</span>
    </nav>
    <div id="modal-overlay" class="hidden">
      <div id="modal-container"></div>
    </div>
  `;
}

describe('Phase 3 — Print CSS & Multi-Page LOT/Invoice/Slip Printing (HIGH-04)', () => {
  beforeEach(() => {
    localStorage.clear();
    resetStores();
    resetDbStateForTests();
    cloudMocks.cloudGetAllCalls = 0;
    cloudMocks.cloudDeleteCalls = 0;
    setCurrentUser({ id: 1, username: 'admin', name: 'Owner', role: 'admin' });
    setupShellDom();
    vi.spyOn(window, 'print').mockImplementation(() => { });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    document.body.classList.remove('printing-modal', 'printing-page');
  });

  it('removes destructive body * visibility:hidden rule and configures multi-page print CSS', () => {
    const css = fs.readFileSync(path.resolve('src/styles/main.css'), 'utf8');
    expect(css).not.toMatch(/body\s*\*\s*\{\s*visibility\s*:\s*hidden/i);
    expect(css).toContain('body.printing-modal #app');
    expect(css).toContain('#modal-overlay:not(.hidden) .lot-modal-scroll');
    expect(css).toMatch(/\.lot-print-page\s*\{[\s\S]*break-after:\s*page\s*!important/);
    expect(css).toMatch(/\.lot-print-page:last-child\s*\{[\s\S]*break-after:\s*auto\s*!important/);
    expect(css).toContain('#printable-customer-invoice');
    expect(css).toContain('#printable-profit-report');
    expect(css).toContain('#printable-procurement-sheet');
  });

  it('renders a multi-page LOT packet (>= 4 pages) and safely prints & cleans up printing-modal class', async () => {
    await add('porterBatches', {
      id: 'batch_lot12',
      lotId: 'LOT-12',
      wholesaler: 'Rajindra Electronics',
      totalPorterCharge: 210,
      date: '2026-12-01'
    });
    await add('materialOrders', {
      id: 'mat_1',
      customerName: 'Aarav',
      projectName: 'Smart Blind Stick',
      components: 'Arduino Nano x 1, Ultrasonic HC-SR04 x 1',
      wholesaleCost: 450,
      batchId: 'LOT-12',
      listNumber: 1,
      status: 'pending'
    });
    await add('materialOrders', {
      id: 'mat_2',
      customerName: 'Diya',
      projectName: 'Solar Tracker',
      components: 'Servo SG90 x 2, LDR Module x 2',
      wholesaleCost: 300,
      batchId: 'LOT-12',
      listNumber: 2,
      status: 'pending'
    });
    await add('materialOrders', {
      id: 'mat_3',
      customerName: 'Kabir',
      projectName: 'RFID Gate',
      components: 'RC522 RFID x 1, Relay Module x 1',
      wholesaleCost: 380,
      batchId: 'LOT-12',
      listNumber: 3,
      status: 'pending'
    });

    await openLotPdfModal('LOT-12');

    const pages = document.querySelectorAll('#printable-lot-packet .lot-print-page');
    // Page 1 = Consolidated Master Sourcing Sheet + Pages 2..4 = List 1, 2, 3
    expect(pages.length).toBe(4);
    expect(document.querySelector('#modal-container .lot-modal-scroll')).not.toBeNull();
    expect(document.getElementById('modal-overlay').classList.contains('hidden')).toBe(false);

    document.getElementById('btn-print-lot-pages').click();
    expect(document.body.classList.contains('printing-modal')).toBe(true);
    expect(window.print).toHaveBeenCalledTimes(1);

    window.dispatchEvent(new Event('afterprint'));
    expect(document.body.classList.contains('printing-modal')).toBe(false);
  });

  it('falls back to triggerSafePrint(modal) when popup blocker blocks procurement window.open', async () => {
    await add('materialOrders', {
      id: 'mat_proc_1',
      customerName: 'Rohan',
      projectName: 'Line Follower',
      components: 'BO Motor x 2, L298N x 1',
      wholesaleCost: 260,
      status: 'pending'
    });

    vi.spyOn(window, 'open').mockReturnValue(null);
    await openConsolidatedProcurementModal();

    const printBtn = document.getElementById('btn-print-procure-sheet');
    expect(printBtn).not.toBeNull();
    printBtn.click();

    expect(window.open).toHaveBeenCalled();
    expect(document.body.classList.contains('printing-modal')).toBe(true);
    expect(window.print).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event('afterprint'));
    expect(document.body.classList.contains('printing-modal')).toBe(false);
  });

  it('prints Hardware Box Slip in modal mode and Invoice/Profit/Wholesaler views in page mode', async () => {
    const order = {
      id: 'proj_slip_1',
      displayId: 101,
      customerName: 'Meera Nair',
      projectName: 'Smart Mirror',
      boxNumber: 'B-07',
      deliveryDate: '2026-12-05',
      componentsList: 'Raspberry Pi 4 x 1, HDMI Cable x 1',
      totalAmount: 5500,
      advancePaid: 2000,
      status: 'in-assembly'
    };
    await add('projectOrders', order);

    setupShellDom(renderProjectOrders());
    await initProjectOrders();
    document.querySelector('.print-slip-project').click();

    const slipPrintBtn = document.getElementById('btn-print-box-slip');
    expect(slipPrintBtn).not.toBeNull();
    expect(document.getElementById('slip-print-area')).not.toBeNull();
    slipPrintBtn.click();
    expect(document.body.classList.contains('printing-modal')).toBe(true);
    expect(window.print).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event('afterprint'));

    // Now test Invoice Preview tabs + print button
    const inv = {
      id: 'inv_print_1',
      invoice_number: 'PM-2026-001',
      invoice_date: '2026-12-01',
      customer_name: 'Meera Nair',
      customer_phone: '9888284126',
      items: [{ name: 'Arduino Uno', quantity: 2, unit_price_excl_tax: 400, wholesale_unit_cost: 300, gst_rate: 0.18, line_subtotal: 800, line_gst: 144, line_total: 944 }],
      customer_subtotal: 800,
      total_gst: 144,
      customer_product_bill: 944,
      customer_delivery_fee: 0,
      customer_grand_total: 944,
      wholesaler_subtotal: 600,
      porter_fee: 60,
      wholesaler_grand_total: 660,
      net_profit: 284,
      profit_margin_percent: 30.1,
      is_delivery_free: true
    };
    await add('invoices', inv);

    setupShellDom(renderInvoices());
    await initInvoices();
    showInvoicePreview(inv, 'invoice');
    expect(document.getElementById('printable-customer-invoice')).not.toBeNull();

    document.getElementById('btn-print-current-view').click();
    expect(document.body.classList.contains('printing-page')).toBe(true);
    expect(window.print).toHaveBeenCalledTimes(2);
    window.dispatchEvent(new Event('afterprint'));
    expect(document.body.classList.contains('printing-page')).toBe(false);

    showInvoicePreview(inv, 'profit');
    expect(document.getElementById('printable-profit-report')).not.toBeNull();

    showInvoicePreview(inv, 'wholesaler');
    expect(document.getElementById('printable-procurement-sheet')).not.toBeNull();
  });
});

describe('Phase 3 — Event Listener Deduplication & Zero Modal Leak (HIGH-07)', () => {
  beforeEach(() => {
    localStorage.clear();
    resetStores();
    resetDbStateForTests();
    cloudMocks.cloudDeleteCalls = 0;
    chartInstances.count = 0;
    setCurrentUser({ id: 1, username: 'admin', name: 'Owner', role: 'admin' });
    setupShellDom();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('prevents N× listener binding across repeated init* refreshes on all major pages', async () => {
    await add('projectOrders', { id: 'p_1', name: 'A', projectName: 'P1', payment: 1000, status: 'pending' });
    await add('materialOrders', { id: 'm_1', customerName: 'B', projectName: 'M1', wholesaleTotal: 200, status: 'pending' });
    await add('assignmentOrders', { id: 'a_1', customerName: 'C', title: 'A1', totalPrice: 500, status: 'pending' });
    await add('invoices', { id: 'i_1', invoice_number: 'PM-1', customer_name: 'D', items: [], customer_grand_total: 500 });
    await add('porterBatches', { id: 'b_1', lotId: 'LOT-01', totalPorterCharge: 100 });
    await add('customers', { id: 'c_1', name: 'E', phone: '9888284126' });
    await add('teamMembers', { id: 't_1', name: 'Worker1', username: 'w1', role: 'worker' });
    await add('workTasks', { id: 'w_1', title: 'Task 1', assignedToId: 1, assignedToName: 'Owner', status: 'pending' });

    const assertSingleExecution = async (renderFn, initFn, triggerFn) => {
      setupShellDom(renderFn());
      for (let i = 0; i < 5; i++) {
        await initFn();
      }
      await triggerFn();
    };

    // 1. Projects
    await assertSingleExecution(renderProjectOrders, initProjectOrders, async () => {
      const before = cloudMocks.cloudDeleteCalls;
      document.querySelector('.delete-project').click();
      document.getElementById('confirm-ok').click();
      await vi.waitFor(() => expect(cloudMocks.cloudDeleteCalls).toBe(before + 1));
      await new Promise(r => setTimeout(r, 20));
      expect(cloudMocks.cloudDeleteCalls).toBe(before + 1);
    });

    // 2. Materials
    await assertSingleExecution(renderMaterialOrders, initMaterialOrders, async () => {
      const before = cloudMocks.cloudDeleteCalls;
      document.querySelector('.delete-material').click();
      document.getElementById('confirm-ok').click();
      await vi.waitFor(() => expect(cloudMocks.cloudDeleteCalls).toBe(before + 1));
      await new Promise(r => setTimeout(r, 20));
      expect(cloudMocks.cloudDeleteCalls).toBe(before + 1);
    });

    // 3. Assignments
    await assertSingleExecution(renderAssignments, initAssignments, async () => {
      const before = cloudMocks.cloudDeleteCalls;
      document.querySelector('.delete-assignment').click();
      document.getElementById('confirm-ok').click();
      await vi.waitFor(() => expect(cloudMocks.cloudDeleteCalls).toBe(before + 1));
      await new Promise(r => setTimeout(r, 20));
      expect(cloudMocks.cloudDeleteCalls).toBe(before + 1);
    });

    // 4. Invoices
    await assertSingleExecution(renderInvoices, initInvoices, async () => {
      const before = cloudMocks.cloudDeleteCalls;
      document.querySelector('.delete-invoice').click();
      document.getElementById('confirm-ok').click();
      await vi.waitFor(() => expect(cloudMocks.cloudDeleteCalls).toBe(before + 1));
      await new Promise(r => setTimeout(r, 20));
      expect(cloudMocks.cloudDeleteCalls).toBe(before + 1);
    });

    // 5. Porter Batches
    await assertSingleExecution(renderPorterBatches, initPorterBatches, async () => {
      const before = cloudMocks.cloudDeleteCalls;
      document.querySelector('.btn-delete-batch').click();
      document.getElementById('confirm-ok').click();
      await vi.waitFor(() => expect(cloudMocks.cloudDeleteCalls).toBe(before + 1));
      await new Promise(r => setTimeout(r, 20));
      expect(cloudMocks.cloudDeleteCalls).toBe(before + 1);
    });

    // 6. Work Portal
    await assertSingleExecution(renderWorkPortal, initWorkPortal, async () => {
      const before = cloudMocks.cloudDeleteCalls;
      document.querySelector('.delete-task').click();
      document.getElementById('confirm-ok').click();
      await vi.waitFor(() => expect(cloudMocks.cloudDeleteCalls).toBe(before + 1));
      await new Promise(r => setTimeout(r, 20));
      expect(cloudMocks.cloudDeleteCalls).toBe(before + 1);
    });

    // 7. Team
    await assertSingleExecution(renderTeam, initTeam, async () => {
      const before = cloudMocks.cloudDeleteCalls;
      document.querySelector('.delete-member').click();
      document.getElementById('confirm-ok').click();
      await vi.waitFor(() => expect(cloudMocks.cloudDeleteCalls).toBe(before + 1));
      await new Promise(r => setTimeout(r, 20));
      expect(cloudMocks.cloudDeleteCalls).toBe(before + 1);
    });

    // 8. Customers
    await assertSingleExecution(renderCustomers, initCustomers, async () => {
      const before = cloudMocks.cloudDeleteCalls;
      document.querySelector('.delete-customer').click();
      document.getElementById('confirm-ok').click();
      await vi.waitFor(() => expect(cloudMocks.cloudDeleteCalls).toBe(before + 1));
      await new Promise(r => setTimeout(r, 20));
      expect(cloudMocks.cloudDeleteCalls).toBe(before + 1);
    });

    // 9. Dashboard refresh button
    await assertSingleExecution(renderDashboard, initDashboard, async () => {
      const beforeCharts = chartInstances.count;
      document.getElementById('btn-refresh-dashboard').click();
      await vi.waitFor(() => expect(chartInstances.count).toBeGreaterThan(beforeCharts));
      expect(chartInstances.count - beforeCharts).toBe(3); // 3 charts once, not 15
    });

    // 10. Import/Export
    await assertSingleExecution(renderImportExport, initImportExport, async () => {
      const fileInput = document.getElementById('file-project-csv');
      const clickSpy = vi.spyOn(fileInput, 'click').mockImplementation(() => { });
      document.getElementById('import-project-csv').click();
      expect(clickSpy).toHaveBeenCalledTimes(1);
    });
  });

  it('aborts document-level click listeners every time Project/Material/Invoice modals close (10× cycles)', async () => {
    await add('catalog', { id: 'cat_1', item_name: 'Arduino Uno', gst_rate: 18, base_price: 300 });

    const attachedSignals = [];
    const origDocAdd = document.addEventListener.bind(document);
    vi.spyOn(document, 'addEventListener').mockImplementation((type, listener, options) => {
      if (type === 'click' && options && typeof options === 'object' && options.signal) {
        attachedSignals.push(options.signal);
      }
      return origDocAdd(type, listener, options);
    });

    for (let i = 0; i < 10; i++) {
      await openProjectModal();
      document.getElementById('modal-close').click();
      await openMaterialModal();
      document.getElementById('modal-close').click();
      await openInvoiceStudioModal();
      document.getElementById('modal-close').click();
    }

    // 3 modals × 10 opens = 30 document click listeners registered with AbortSignal, ALL aborted after close
    expect(attachedSignals.length).toBe(30);
    expect(attachedSignals.every(sig => sig.aborted === true)).toBe(true);
  });
});
