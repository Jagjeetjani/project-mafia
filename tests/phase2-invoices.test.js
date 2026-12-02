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

import { calculateInvoice, calculateSellingUnitPrice } from '../src/invoiceCalculator.js';
import { setTestSessionUser as setCurrentUser } from '../src/auth.js';
import { resetDbStateForTests } from '../src/db.js';
import { openInvoiceStudioModal } from '../src/pages/invoices.js';

describe('Phase 2 — GST-Free 25% Markup Pricing Accuracy (Updated v1.1)', () => {
  it('calculates multi-item invoice totals accurately without GST and reconciles line totals', () => {
    const result = calculateInvoice([
      { name: 'Exempt Book', quantity: 2, selling_unit_price: 200, wholesale_unit_cost: 120 },
      { name: 'Solar Cell', quantity: 1, selling_unit_price: 400, wholesale_unit_cost: 300 },
      { name: 'Adapter', quantity: 1, selling_unit_price: 500, wholesale_unit_cost: 350 },
      { name: 'ESP32 Board', quantity: 2, selling_unit_price: 500, wholesale_unit_cost: 400 }
    ], {
      customerDeliveryFeeAmount: 0,
      deliveryThreshold: 0
    });

    // Subtotals: 400 + 400 + 500 + 1000 = 2300 (zero GST added)
    expect(result.pricingModel).toBe('no_gst_v2');
    expect(result.customer.subtotal).toBe(2300);
    expect('total_gst' in result.customer).toBe(false);
    expect(result.customer.product_bill).toBe(2300);
    expect(result.customer.grand_total).toBe(2300);

    // Sum of calculated item line totals must exactly equal subtotal
    const sumLineTotals = result.items.reduce((s, item) => s + item.line_total, 0);
    expect(sumLineTotals).toBe(result.customer.subtotal);

    // Gross profit = selling revenue (2300) - wholesale total (240 + 300 + 350 + 800 = 1690) = 610
    expect(result.internal.gross_profit_products).toBe(610);
  });

  it('auto-calculates fixed 25% markup rounded to nearest whole rupee without GST', () => {
    expect(calculateSellingUnitPrice(400)).toBe(500);
    const result = calculateInvoice([
      { name: '5% Legacy-Flagged Item', quantity: 1, wholesale_unit_cost: 400, gst_rate: 0.05 }
    ], { deliveryThreshold: 10000 });

    // Wholesale 400 * 1.25 = 500 selling price, 0 GST
    expect(result.items[0].selling_unit_price).toBe(500);
    expect(result.items[0].gross_profit).toBe(100);
    expect(result.customer.subtotal).toBe(500);
    expect('line_gst' in result.items[0]).toBe(false);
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
        { name: 'Relay Module', quantity: 2, selling_unit_price: 100, wholesale_unit_cost: 60 }
      ],
      delivery: { deliveryThreshold: 10000 }
    });

    const sellingInput = document.querySelector('.item-input-selling[data-idx="0"]');
    const nameInput = document.querySelector('.item-input-name[data-idx="0"]');
    const wholesaleInput = document.querySelector('.item-input-wholesale[data-idx="0"]');
    expect(sellingInput).not.toBeNull();
    expect(document.getElementById('sum-gst')).toBeNull();

    // Simulate user typing into selling price field
    sellingInput.focus();
    sellingInput.value = '150';
    sellingInput.dispatchEvent(new Event('input', { bubbles: true }));

    // Focus must remain on the exact same DOM node!
    expect(document.activeElement).toBe(sellingInput);
    expect(document.querySelector('.item-input-selling[data-idx="0"]')).toBe(sellingInput);

    // Line total & summary update live (2 * 150 = 300 + ₹50 delivery since < ₹700 = ₹350)
    expect(document.getElementById('sum-subtotal').textContent).toContain('300');
    expect(document.getElementById('sum-grand-total').textContent).toContain('350');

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
