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
  subscribeToStore: vi.fn(() => () => { }),
  subscribeToPath: vi.fn(() => () => {}),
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

vi.mock('chart.js/auto', () => ({
  default: class MockChart {
    destroy() { }
  }
}));

import { setTestSessionUser as setCurrentUser } from '../src/auth.js';
import { add, getAll, resetDbStateForTests } from '../src/db.js';
import { normalizeStatus, getStatusLabel } from '../src/utils.js';
import { renderAssignments, initAssignments } from '../src/pages/assignments.js';
import { renderCustomers, initCustomers, openCustomerHistoryModal } from '../src/pages/customers.js';
import { renderProjectOrders, initProjectOrders, openProjectModal } from '../src/pages/projects.js';
import { renderMaterialOrders, initMaterialOrders } from '../src/pages/materials.js';
import { renderPorterBatches, initPorterBatches } from '../src/pages/porterBatches.js';
import { renderWorkPortal, initWorkPortal } from '../src/pages/workPortal.js';
import { openInvoiceStudioModal } from '../src/pages/invoices.js';
import { updateSidebarBadges } from '../src/main.js';

function setupFullShell(pageHtml = '') {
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

describe('Phase 3 — Creative Order Status Normalization & Badges (MED-03)', () => {
  beforeEach(() => {
    localStorage.clear();
    resetStores();
    resetDbStateForTests();
    setCurrentUser({ id: 1, username: 'admin', name: 'Owner', role: 'admin' });
    setupFullShell();
  });

  it('normalizes in_progress, printing, review statuses with CSS classes and readable labels', async () => {
    expect(normalizeStatus('in_progress')).toBe('in-progress');
    expect(normalizeStatus('printing')).toBe('printing');
    expect(normalizeStatus('review')).toBe('review');
    expect(getStatusLabel('in_progress')).toBe('Writing / Designing');
    expect(getStatusLabel('printing')).toBe('Printing / Binding');
    expect(getStatusLabel('review')).toBe('Ready for Review');

    const css = fs.readFileSync(path.resolve('src/styles/main.css'), 'utf8');
    expect(css).toContain('.status-badge.in-progress');
    expect(css).toContain('.status-badge.printing');
    expect(css).toContain('.status-badge.review');

    await add('assignmentOrders', { id: 'a_prog', customerName: 'A', title: 'Doc 1', totalPrice: 800, status: 'in_progress' });
    await add('assignmentOrders', { id: 'a_prt', customerName: 'B', title: 'Black Book', totalPrice: 1200, status: 'printing' });
    await add('assignmentOrders', { id: 'a_rev', customerName: 'C', title: 'Poster', totalPrice: 600, status: 'review' });

    document.getElementById('page-container').innerHTML = renderAssignments();
    await initAssignments();

    const badges = Array.from(document.querySelectorAll('#assignment-tbody .status-badge'));
    const classes = badges.map(b => b.className);
    const labels = badges.map(b => b.textContent.trim());

    expect(classes.some(c => c.includes('in-progress'))).toBe(true);
    expect(classes.some(c => c.includes('printing'))).toBe(true);
    expect(classes.some(c => c.includes('review'))).toBe(true);
    expect(labels).toContain('Writing / Designing');
    expect(labels).toContain('Printing / Binding');
    expect(labels).toContain('Ready for Review');
  });
});

describe('Phase 3 — Customer 360 Aggregation Across Projects, Materials & Creative Orders (MED-03)', () => {
  beforeEach(() => {
    localStorage.clear();
    resetStores();
    resetDbStateForTests();
    setCurrentUser({ id: 1, username: 'admin', name: 'Owner', role: 'admin' });
    setupFullShell();
  });

  it('aggregates projectOrders, materialOrders, and assignmentOrders by normalized phone OR name, and auto-syncs Creative-only customers', async () => {
    await add('customers', { id: 'cust_aarav', name: 'Aarav Sharma', phone: '9888284126', email: 'aarav@example.com' });

    // 1. Project Order matched by name (phone empty)
    await add('projectOrders', {
      id: 'proj_c1',
      name: 'Aarav Sharma',
      phone: '',
      projectName: 'Autonomous Robot',
      payment: 3000,
      received: 1000,
      pending: 2000,
      status: 'delivered'
    });
    // 2. Material Order matched by leading-zero phone despite abbreviated name
    await add('materialOrders', {
      id: 'mat_c1',
      customerName: 'Aarav S.',
      contactNo: '09888284126',
      materialItem: 'Sensor Pack',
      orderType: 'Direct',
      totalPrice: 400,
      wholesaleTotal: 250,
      received: 400,
      balance: 0,
      orderStatus: 'delivered'
    });
    // 3. Creative / Assignment Order matched by formatted +91 phone
    await add('assignmentOrders', {
      id: 'asgn_c1',
      customerName: 'Aarav Sharma',
      contactNo: '+91 98882-84126',
      title: 'Project Report & PPT',
      serviceCategory: 'Report',
      totalPrice: 1500,
      received: 1500,
      balance: 0,
      status: 'completed'
    });
    // 4. Creative-only customer for autoSync check
    await add('assignmentOrders', {
      id: 'asgn_priya',
      customerName: 'Priya Verma',
      contactNo: '+91 9123456789',
      title: 'Handwritten Assignment',
      serviceCategory: 'Handwritten',
      totalPrice: 700,
      received: 200,
      balance: 500,
      status: 'in_progress'
    });

    document.getElementById('page-container').innerHTML = renderCustomers();
    await initCustomers();

    // Auto-sync from existing directory button ensures Creative-only customers are added (without duplicating Aarav via phone)
    document.getElementById('btn-auto-sync-customers').click();
    await vi.waitFor(async () => {
      const allCusts = await getAll('customers');
      expect(allCusts.some(c => c.name === 'Priya Verma' && c.phone.includes('9123456789'))).toBe(true);
      expect(allCusts.some(c => c.name === 'Aarav S.')).toBe(false);
    });

    const cardsText = document.getElementById('customer-grid').textContent;
    expect(cardsText).toContain('Aarav Sharma');
    expect(cardsText).toContain('4,900'); // 3000 project + 400 material + 1500 creative

    // Open Customer 360 modal via card click (or passing full customer record)
    await openCustomerHistoryModal({ id: 'cust_aarav', name: 'Aarav Sharma', phone: '9888284126', email: 'aarav@example.com' });
    const modalText = document.getElementById('modal-container').textContent;
    expect(modalText).toContain('Project Orders');
    expect(modalText).toContain('Autonomous Robot');
    expect(modalText).toContain('Creative & Assignment Orders');
    expect(modalText).toContain('Project Report & PPT');
    expect(modalText).toContain('Material / Component Orders');
    expect(modalText).toContain('Sensor Pack');
  });
});

describe('Phase 3 — Desktop Sidebar & Mobile Bottom Nav Badge Synchronization (MED-03)', () => {
  beforeEach(() => {
    localStorage.clear();
    resetStores();
    resetDbStateForTests();
    setCurrentUser({ id: 1, username: 'admin', name: 'Owner', role: 'admin' });
    setupFullShell();
  });

  it('does not hardcode stale 37/40/7 bottom badges in index.html and keeps sidebar + mobile badges synced', async () => {
    const indexHtml = fs.readFileSync(path.resolve('index.html'), 'utf8');
    expect(indexHtml).toMatch(/id="bottom-badge-projects"[^>]*>0</);
    expect(indexHtml).toMatch(/id="bottom-badge-materials"[^>]*>0</);
    expect(indexHtml).toMatch(/id="bottom-badge-batches"[^>]*>0</);

    window.addEventListener('pm-badges-dirty', () => {
      updateSidebarBadges();
    });

    await add('projectOrders', { id: 'bp1', customerName: 'P1', projectName: 'X', totalAmount: 100 });
    await add('projectOrders', { id: 'bp2', customerName: 'P2', projectName: 'Y', totalAmount: 200 });
    await add('materialOrders', { id: 'bm1', customerName: 'M1', projectName: 'Z', wholesaleCost: 50 });
    await add('assignmentOrders', { id: 'ba1', customerName: 'A1', title: 'R', totalAmount: 300 });
    await add('porterBatches', { id: 'bb1', lotId: 'LOT-01', totalPorterCharge: 80 });
    await add('workTasks', { id: 'bt1', title: 'Task 1', assignedToId: 1, status: 'pending' });

    await updateSidebarBadges();
    expect(document.getElementById('badge-projects').textContent).toBe('2');
    expect(document.getElementById('bottom-badge-projects').textContent).toBe('2');
    expect(document.getElementById('badge-assignments').textContent).toBe('1');
    expect(document.getElementById('badge-materials').textContent).toBe('1');
    expect(document.getElementById('bottom-badge-materials').textContent).toBe('1');
    expect(document.getElementById('badge-batches').textContent).toBe('1');
    expect(document.getElementById('bottom-badge-batches').textContent).toBe('1');
    expect(document.getElementById('badge-tasks').textContent).toBe('1');
    expect(document.getElementById('bottom-badge-tasks').textContent).toBe('1');

    // Deleting a project order updates both desktop & mobile badges dynamically to '1'
    document.getElementById('page-container').innerHTML = renderProjectOrders();
    await initProjectOrders();
    document.querySelector('.delete-project').click();
    document.getElementById('confirm-ok').click();

    await vi.waitFor(() => {
      expect(document.getElementById('badge-projects').textContent).toBe('1');
      expect(document.getElementById('bottom-badge-projects').textContent).toBe('1');
    });

    // Loading assignments, batches, tasks syncs their badges
    document.getElementById('page-container').innerHTML = renderAssignments();
    await initAssignments();
    expect(document.getElementById('badge-assignments').textContent).toBe('1');

    document.getElementById('page-container').innerHTML = renderPorterBatches();
    await initPorterBatches();
    expect(document.getElementById('badge-batches').textContent).toBe('1');
    expect(document.getElementById('bottom-badge-batches').textContent).toBe('1');

    document.getElementById('page-container').innerHTML = renderMaterialOrders();
    await initMaterialOrders();
    expect(document.getElementById('badge-materials').textContent).toBe('1');

    document.getElementById('page-container').innerHTML = renderWorkPortal();
    await initWorkPortal();
    expect(document.getElementById('badge-tasks').textContent).toBe('1');
    expect(document.getElementById('bottom-badge-tasks').textContent).toBe('1');
  });
});

describe('Phase 3 — Non-Blocking Prompt Modals, Viewport Zoom & Responsive CSS (LOW-01)', () => {
  beforeEach(() => {
    localStorage.clear();
    resetStores();
    resetDbStateForTests();
    setCurrentUser({ id: 1, username: 'admin', name: 'Owner', role: 'admin' });
    setupFullShell();
  });

  afterEach(() => {
    document.getElementById('submodal-overlay')?.remove();
  });

  it('has zero window.prompt() calls in src/, enables pinch-to-zoom viewport, and defines responsive mobile & desktop styles', () => {
    const walk = (dir) => {
      let out = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out = out.concat(walk(full));
        else if (entry.name.endsWith('.js')) out.push(full);
      }
      return out;
    };
    const promptHits = [];
    for (const file of walk(path.resolve('src'))) {
      const text = fs.readFileSync(file, 'utf8');
      if (/\bprompt\s*\(/.test(text)) {
        promptHits.push(path.relative(process.cwd(), file));
      }
    }
    expect(promptHits).toEqual([]);

    const indexHtml = fs.readFileSync(path.resolve('index.html'), 'utf8');
    expect(indexHtml).toMatch(/<meta\s+name="viewport"\s+content="[^"]*width=device-width,\s*initial-scale=1\.0[^"]*"/i);
    expect(indexHtml).not.toMatch(/user-scalable\s*=\s*no/i);
    expect(indexHtml).not.toMatch(/maximum-scale\s*=\s*1(\.0)?/i);

    const css = fs.readFileSync(path.resolve('src/styles/main.css'), 'utf8');
    expect(css).toContain('@media (max-width: 1024px)');
    expect(css).toContain('@media (max-width: 768px)');
    expect(css).toContain('@media (max-width: 480px)');
    expect(css).toContain('@media (max-width: 420px)');
  });

  it('stacks Save Project Recipe prompt on #submodal-overlay without losing open Project Modal form state', async () => {
    await openProjectModal();
    const customerInput = document.querySelector('#modal-container input[name="name"]');
    customerInput.value = 'Unsaved Customer A';

    const bomSearch = document.getElementById('bom-search-input');
    bomSearch.value = 'Arduino Uno';
    document.getElementById('btn-add-bom-item').click();
    expect(document.getElementById('bom-items-list').textContent).toContain('Arduino Uno');

    document.getElementById('btn-save-as-recipe').click();
    const subOverlay = document.getElementById('submodal-overlay');
    expect(subOverlay).not.toBeNull();
    expect(subOverlay.style.zIndex).toBe('10050');

    const promptInput = document.getElementById('prompt-modal-input');
    promptInput.value = 'My Saved Ultrasonic Kit';
    document.getElementById('prompt-modal-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));

    await vi.waitFor(async () => {
      expect(document.getElementById('submodal-overlay')).toBeNull();
      const templates = await getAll('projectTemplates');
      expect(templates.some(t => t.name === 'My Saved Ultrasonic Kit')).toBe(true);
    });

    // Parent project modal stayed open with all unsaved values intact!
    expect(document.getElementById('modal-overlay').classList.contains('hidden')).toBe(false);
    expect(document.querySelector('#modal-container input[name="name"]').value).toBe('Unsaved Customer A');
    expect(document.getElementById('bom-items-list').textContent).toContain('Arduino Uno');
  });

  it('stacks Multi-Input modal on #submodal-overlay when adding Custom Invoice Item without wiping Invoice Studio items', async () => {
    await add('projectOrders', {
      id: 'proj_inv_1',
      name: 'Neha',
      projectName: 'Smart Fan',
      components: 'Relay Module x 1',
      payment: 900
    });
    await openInvoiceStudioModal();

    document.getElementById('btn-add-custom-inv-item').click();
    const subOverlay = document.getElementById('submodal-overlay');
    expect(subOverlay).not.toBeNull();

    subOverlay.querySelector('input[name="name"]').value = 'Laser Cut Box';
    subOverlay.querySelector('input[name="wholesaleCost"]').value = '320';
    subOverlay.querySelector('input[name="sellingPrice"]').value = '0';
    subOverlay.querySelector('#multi-prompt-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));

    await vi.waitFor(() => {
      expect(document.getElementById('submodal-overlay')).toBeNull();
      expect(document.getElementById('inv-items-count').textContent).toBe('1');
      const itemInputs = Array.from(document.querySelectorAll('#inv-items-container input.inv-item-name, #inv-items-container input[type="text"]'));
      expect(itemInputs.some(i => i.value === 'Laser Cut Box')).toBe(true);
      expect(document.querySelector('.item-input-selling').value).toBe('400');
    });

    expect(document.getElementById('modal-overlay').classList.contains('hidden')).toBe(false);
  });

  it('uses non-blocking showPrompt modal for Work Portal admin Request Revision workflow', async () => {
    await add('workTasks', {
      id: 'task_rev_1',
      title: 'Build Circuit',
      assignedToId: 1,
      assignedToName: 'Owner',
      status: 'review',
      comments: []
    });

    document.getElementById('page-container').innerHTML = renderWorkPortal();
    await initWorkPortal();

    const revBtn = document.querySelector('.admin-request-changes[data-id="task_rev_1"]');
    expect(revBtn).not.toBeNull();
    revBtn.click();

    const subOverlay = document.getElementById('submodal-overlay');
    expect(subOverlay).not.toBeNull();
    document.getElementById('prompt-modal-input').value = 'Solder DHT11 pins cleanly';
    document.getElementById('prompt-modal-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));

    await vi.waitFor(async () => {
      expect(document.getElementById('submodal-overlay')).toBeNull();
      const tasks = await getAll('workTasks');
      const updated = tasks.find(t => t.id === 'task_rev_1');
      expect(updated.status).toBe('in_progress');
      expect(updated.comments.some(c => c.text.includes('Solder DHT11 pins cleanly'))).toBe(true);
    });
  });
});
