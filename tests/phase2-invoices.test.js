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
  cloudSave: vi.fn(async (storeName, data) => data),
  cloudDelete: vi.fn(async () => {}),
  cloudClear: vi.fn(async () => {}),
  cloudBulkSave: vi.fn(async () => {}),
  cloudGetAll: vi.fn(async () => []),
  cloudGetById: vi.fn(async () => null),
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
    get: async () => undefined,
    put: async () => {},
    add: async () => 1,
    delete: async () => {},
    clear: async () => {},
    transaction: () => ({ store: { put: () => {} }, done: Promise.resolve() })
  }))
}));

import { calculateInvoice } from '../src/invoiceCalculator.js';
import { setTestSessionUser as setCurrentUser } from '../src/auth.js';
import { resetDbStateForTests } from '../src/db.js';
import { openInvoiceStudioModal } from '../src/pages/invoices.js';

describe('Phase 2 — Per-Item GST Calculation Accuracy (HIGH-06)', () => {
  it('sums per-item GST accurately across 0%, 5%, 12%, and 18% GST items and reconciles line totals', () => {
    const result = calculateInvoice([
      { name: 'Exempt Book', quantity: 2, unit_price_excl_tax: 200, gst_rate: 0, wholesale_unit_cost: 120 },
      { name: 'Solar Cell', quantity: 1, unit_price_excl_tax: 400, gst_rate: 0.05, wholesale_unit_cost: 300 },
      { name: 'Adapter', quantity: 1, unit_price_excl_tax: 500, gst_rate: 0.12, wholesale_unit_cost: 350 },
      { name: 'ESP32 Board', quantity: 2, unit_price_excl_tax: 500, gst_rate: 0.18, wholesale_unit_cost: 400 }
    ], {
      customerDeliveryFeeAmount: 0,
      deliveryThreshold: 0
    });

    // Subtotals: 400 + 400 + 500 + 1000 = 2300
    expect(result.customer.subtotal).toBe(2300);
    // Per-item GST: 0 + 20 + 60 + 180 = 260 (NOT 2300 * 0.18 = 414!)
    expect(result.customer.total_gst).toBe(260);
    expect(result.customer.product_bill).toBe(2560);
    expect(result.customer.grand_total).toBe(2560);

    // Sum of calculated item line totals must exactly equal subtotal + total_gst
    const sumLineTotals = result.items.reduce((s, item) => s + item.line_total, 0);
    expect(sumLineTotals).toBe(result.customer.subtotal + result.customer.total_gst);
  });

  it('auto-calculates 25% target margin pre-tax price using item gst_rate instead of hardcoded 18%', () => {
    const result = calculateInvoice([
      { name: '5% Tax Item', quantity: 1, wholesale_unit_cost: 400, gst_rate: 0.05 }
    ], { deliveryThreshold: 10000 });

    // Target incl. GST = 400 * 1.25 = 500 -> pre-tax = round(500 / 1.05) = 476
    expect(result.items[0].unit_price_excl_tax).toBe(476);
    expect(result.items[0].line_gst).toBe(23.8);
    expect(result.customer.total_gst).toBe(23.8);
  });
});

describe('Phase 2 — Invoice Studio Input Focus Preservation (HIGH-06)', () => {
  beforeEach(() => {
    localStorage.clear();
    resetStores();
    resetDbStateForTests();
    setCurrentUser({ id: 1, username: 'admin', name: 'Owner', role: 'admin' });
    document.body.innerHTML = `
      <div id="toast-container"></div>
      <div id="modal-overlay" class="hidden"><div id="modal-container"></div></div>
    `;
  });

  it('keeps activeElement focus and updates totals in-place when typing prices, names, or wholesale costs', async () => {
    await openInvoiceStudioModal({
      metadata: { customer_name: 'Test Buyer', invoice_no: 'INV-TEST' },
      items: [
        { name: 'Relay Module', quantity: 2, unit_price_excl_tax: 100, gst_rate: 0.12, wholesale_unit_cost: 60 }
      ],
      delivery: { deliveryThreshold: 10000 }
    });

    const pretaxInput = document.querySelector('.item-input-pretax[data-idx="0"]');
    const nameInput = document.querySelector('.item-input-name[data-idx="0"]');
    const wholesaleInput = document.querySelector('.item-input-wholesale[data-idx="0"]');
    expect(pretaxInput).not.toBeNull();

    // Simulate user typing into pre-tax price field
    pretaxInput.focus();
    pretaxInput.value = '150';
    pretaxInput.dispatchEvent(new Event('input', { bubbles: true }));

    // Focus must remain on the exact same DOM node!
    expect(document.activeElement).toBe(pretaxInput);
    expect(document.querySelector('.item-input-pretax[data-idx="0"]')).toBe(pretaxInput);

    // Line total & GST summary must still update live (2 * 150 * 1.12 = 336 + default ₹50 delivery since < ₹700 = ₹386)
    expect(document.getElementById('sum-subtotal').textContent).toContain('300');
    expect(document.getElementById('sum-gst').textContent).toContain('36');
    expect(document.getElementById('sum-grand-total').textContent).toContain('386');

    // Simulate editing name and wholesale cost in-place
    nameInput.focus();
    nameInput.value = 'Relay Module 5V';
    nameInput.dispatchEvent(new Event('input', { bubbles: true }));
    expect(document.activeElement).toBe(nameInput);

    wholesaleInput.focus();
    wholesaleInput.value = '80';
    wholesaleInput.dispatchEvent(new Event('input', { bubbles: true }));
    expect(document.activeElement).toBe(wholesaleInput);
  });
});
