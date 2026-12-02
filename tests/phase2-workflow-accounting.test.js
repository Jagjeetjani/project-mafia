import { describe, it, expect, beforeEach, vi } from 'vitest';

const mockCloudStore = new Map();
const mockIdbStore = new Map();

function resetStores() {
  mockCloudStore.clear();
  mockIdbStore.clear();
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
    getAll: async (name) => Array.from(getIdbMap(name).values()),
    get: async (name, key) => getIdbMap(name).get(key) ?? getIdbMap(name).get(String(key)),
    put: async (name, item) => getIdbMap(name).set(item.id, JSON.parse(JSON.stringify(item))),
    add: async () => 1,
    delete: async () => {},
    clear: async (name) => getIdbMap(name).clear(),
    transaction: (name) => ({
      store: { put: (item) => getIdbMap(name).set(item.id, JSON.parse(JSON.stringify(item))) },
      done: Promise.resolve()
    })
  }))
}));

// Mock Chart.js canvas rendering in jsdom
const chartInstances = [];
vi.mock('chart.js/auto', () => ({
  default: class MockChart {
    constructor(ctx, config) {
      this.ctx = ctx;
      this.config = config;
      chartInstances.push(this);
    }
    destroy() {}
  }
}));

import { setTestSessionUser as setCurrentUser } from '../src/auth.js';
import {
  initDB, add, update, getById, syncProjectTask, updateTaskStatus,
  settleStaffExpense, getMaterialStats, getDashboardStats, resetDbStateForTests
} from '../src/db.js';
import { renderDashboard, initDashboard } from '../src/pages/dashboard.js';
import { seedProjectOrders, seedMaterialOrders } from '../src/seedData.js';

describe('Phase 2 — Worker Task & Expense Sync (HIGH-08)', () => {
  beforeEach(() => {
    localStorage.clear();
    resetStores();
    resetDbStateForTests();
    chartInstances.length = 0;
    setCurrentUser({ id: 1, username: 'admin', name: 'Owner', role: 'admin' });
  });

  it('syncs task completion to project.status and assignment.status and handles reference clearing & BOM fallback', async () => {
    await initDB(['teamMembers', 'projectOrders', 'assignmentOrders', 'workTasks']);
    await add('teamMembers', { id: 2, username: 'rahul', name: 'Rahul', role: 'worker' });

    const projId = await add('projectOrders', {
      name: 'Client 1',
      projectName: 'Smart Radar',
      payment: 2500,
      status: 'in-assembly',
      materialItem: '• HC-SR04 (1)\n• Servo (1)',
      assignedWorkerId: 2,
      workerReferenceLinks: 'https://drive.google.com/file/d/abc'
    });
    const proj = await getById('projectOrders', projId);
    await syncProjectTask(proj);

    let tasks = Array.from(mockCloudStore.get('workTasks').values());
    expect(tasks).toHaveLength(1);
    expect(tasks[0].description).toContain('HC-SR04');
    expect(tasks[0].referenceLinks).toEqual(['https://drive.google.com/file/d/abc']);

    // Clearing workerReferenceLinks must clear referenceLinks array cleanly
    proj.workerReferenceLinks = '';
    await update('projectOrders', proj);
    await syncProjectTask(proj);
    const updatedTask = await getById('workTasks', tasks[0].id);
    expect(updatedTask.referenceLinks).toEqual([]);

    // Approving task completed must update project.status (NOT orderStatus!)
    await updateTaskStatus(updatedTask.id, 'completed', 'https://github.com/test/repo', 'Ready for dispatch');
    const finalProj = await getById('projectOrders', projId);
    expect(finalProj.status).toBe('completed');
    expect(finalProj.orderStatus).toBeUndefined();

    // Creative assignment completion sync
    const asgId = await add('assignmentOrders', { customerName: 'Neha', title: 'Black Book', totalPrice: 800, status: 'in_progress' });
    const asgTaskId = await add('workTasks', { title: 'Black Book', assignmentId: asgId, assignedToId: 2, status: 'review' });
    await updateTaskStatus(asgTaskId, 'completed');
    const finalAsg = await getById('assignmentOrders', asgId);
    expect(finalAsg.status).toBe('completed');
  });

  it('idempotently settles staff expenses and updates project/assignment costs & net profit', async () => {
    await initDB(['projectOrders', 'assignmentOrders', 'staffExpenses']);

    const projId = await add('projectOrders', {
      name: 'Client E',
      projectName: 'Line Follower',
      payment: 2000,
      materialCost: 600,
      miscExpenses: 50,
      profit: 1350
    });
    const expProjId = await add('staffExpenses', {
      amount: 150,
      expenseType: 'project_specific',
      linkedProjectId: projId,
      description: 'Extra battery holder',
      status: 'pending'
    });

    await settleStaffExpense(expProjId);
    // Second call must be a no-op and NOT double count!
    await settleStaffExpense(expProjId);

    const updatedProj = await getById('projectOrders', projId);
    expect(updatedProj.miscExpenses).toBe(200);
    expect(updatedProj.profit).toBe(1200);

    const asgId = await add('assignmentOrders', {
      customerName: 'Student',
      title: 'Poster Design',
      totalPrice: 1000,
      outOfPocketCost: 100,
      netProfit: 900
    });
    const expAsgId = await add('staffExpenses', {
      amount: 200,
      expenseType: 'project_specific',
      linkedAssignmentId: asgId,
      description: 'Glossy flex print',
      status: 'pending'
    });
    await settleStaffExpense(expAsgId);

    const updatedAsg = await getById('assignmentOrders', asgId);
    expect(updatedAsg.outOfPocketCost).toBe(300);
    expect(updatedAsg.netProfit).toBe(700);
  });
});

describe('Phase 2 — Dashboard Accounting, Read-Time Reconciliation & Seed Cleanup (HIGH-08)', () => {
  beforeEach(() => {
    localStorage.clear();
    resetStores();
    resetDbStateForTests();
    chartInstances.length = 0;
    setCurrentUser({ id: 1, username: 'admin', name: 'Owner', role: 'admin' });
    document.body.innerHTML = `<div id="app"></div>`;
  });

  it('cleans historical anomalies in seedData (#25, #26, #27, #28) without losing legitimate retail orders', () => {
    const m25 = seedMaterialOrders.find(m => m.id === 25);
    const m26 = seedMaterialOrders.find(m => m.id === 26);
    const m27 = seedMaterialOrders.find(m => m.id === 27);
    const m28 = seedMaterialOrders.find(m => m.id === 28);

    expect(m25.orderType).toBe('Project Order');
    expect(m25.linkedProjectId).toBe(9);
    expect(m25.netProfit).toBe(0);

    expect(typeof m26.totalPrice).toBe('number');
    expect(m26.totalPrice).toBe(805);
    expect(m26.netProfit).toBe(173.86);

    expect(m27.orderType).toBe('Project Order');
    expect(m27.linkedProjectId).toBe(12);
    expect(m27.netProfit).toBe(0);

    expect(m28.orderType).toBe('Project Order');
    expect(m28.linkedProjectId).toBe(13);
    expect(m28.netProfit).toBe(0);

    // Ensure project #9, #12, #13 exist matching those foreign keys
    expect(seedProjectOrders.some(p => p.id === 9 && p.materialOrderId === 25)).toBe(true);
    expect(seedProjectOrders.some(p => p.id === 12 && p.materialOrderId === 27)).toBe(true);
    expect(seedProjectOrders.some(p => p.id === 13 && p.materialOrderId === 28)).toBe(true);
  });

  it('reconciles legacy unlinked procurement rows at read time, includes assignments, deducts settled general overhead, and fixes dashboard charts', async () => {
    await initDB(['projectOrders', 'materialOrders', 'assignmentOrders', 'staffExpenses', 'customers']);

    // Project #9 points to Material #25 (simulate unmigrated RTDB record still labeled Component Order without linkedProjectId!)
    await add('projectOrders', {
      id: 9,
      name: 'Client 9',
      projectName: 'Smart Dustbin',
      payment: 1200,
      received: 1200,
      pending: 0,
      materialCost: 605.5,
      miscExpenses: 50,
      profit: 544.5,
      materialOrderId: 25,
      orderDate: '2026-10-10',
      status: 'delivered'
    });
    await add('materialOrders', {
      id: 25,
      customerName: 'Client 9',
      orderType: 'Component Order', // deliberately stale like legacy RTDB
      totalPrice: '',
      wholesaleTotal: '505',
      porterCharge: '100.5',
      netProfit: -605.5,
      orderDate: '2026-10-10'
    });
    // Legitimate direct component sale
    await add('materialOrders', {
      id: 26,
      customerName: 'Tushar',
      orderType: 'Component Order',
      totalPrice: 805,
      received: 805,
      balance: 0,
      wholesaleTotal: 624,
      porterCharge: 7.14,
      netProfit: 173.86,
      orderDate: '2026-10-18'
    });
    // Creative order
    await add('assignmentOrders', {
      id: 50,
      customerName: 'Rohan',
      title: 'Seminar Report',
      totalPrice: 600,
      received: 400,
      balance: 200,
      outOfPocketCost: 100,
      netProfit: 500,
      orderDate: '2026-10-19',
      status: 'in_progress'
    });
    // Settled general workshop overhead + pending (not yet reimbursed) general overhead
    await add('staffExpenses', {
      id: 70,
      expenseType: 'general_overhead',
      amount: 120,
      description: 'Solder flux & glue sticks',
      status: 'reimbursed'
    });
    await add('staffExpenses', {
      id: 71,
      expenseType: 'general_overhead',
      amount: 99,
      description: 'Pending claim',
      status: 'pending'
    });

    const matStats = await getMaterialStats();
    // Legacy unlinked procurement #25 must be excluded from directSales & profits cleanly
    expect(matStats.directSalesCount).toBe(1);
    expect(matStats.projectProcurementCount).toBe(1);
    expect(matStats.totalRevenue).toBe(805);
    expect(matStats.totalProfit).toBe(173.86);

    const dash = await getDashboardStats();
    // Revenue: 1200 (proj) + 805 (mat direct) + 600 (assignment) = 2605
    expect(dash.combinedRevenue).toBe(2605);
    // Pending: 0 + 0 + 200 = 200
    expect(dash.combinedPending).toBe(200);
    // Profit: 544.5 + 173.86 + 500 - 120 (settled general overhead) = 1098.36
    expect(dash.combinedProfit).toBe(1098.36);
    expect(dash.generalOverheadCost).toBe(120);

    // Dashboard charts must include 3 streams & exclude procurement ticket #25 from monthly trend
    document.getElementById('app').innerHTML = renderDashboard();
    await initDashboard();

    const revChart = chartInstances.find(c => c.ctx?.id === 'chart-revenue');
    expect(revChart.config.data.labels).toEqual(['Projects', 'Materials (Direct)', 'Creative Orders']);
    expect(revChart.config.data.datasets[0].data).toEqual([1200, 805, 600]);

    const profitTrend = chartInstances.find(c => c.ctx?.id === 'chart-profit');
    // Monthly Oct 2026 revenue = 1200 + 805 + 600 = 2605 (not excluding #25 would still be 2605 here, profit = 544.5 + 173.86 + 500 = 1218.36, NOT -605.5 dragged!)
    expect(profitTrend.config.data.datasets[0].data[0]).toBe(2605);
    expect(profitTrend.config.data.datasets[1].data[0]).toBeCloseTo(1218.36, 2);
  });
});
