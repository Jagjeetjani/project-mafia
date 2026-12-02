import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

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
  cloudDelete: vi.fn(async () => { }),
  cloudClear: vi.fn(async () => { }),
  cloudBulkSave: vi.fn(async () => { }),
  cloudGetAll: vi.fn(async () => []),
  cloudGetById: vi.fn(async () => null),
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
    get: async (name, key) => getIdbMap(name).get(key),
    put: async (name, item) => { getIdbMap(name).set(item.id, JSON.parse(JSON.stringify(item))); },
    add: async () => 1,
    delete: async () => { },
    clear: async () => { },
    transaction: () => ({ store: { put: () => { } }, done: Promise.resolve() })
  }))
}));

import {
  parseCSV, sanitizePhoneForWhatsApp, getLocalDateString,
  formatDate, formatDateForInput, getPaymentAging, findCatalogMatch
} from '../src/utils.js';
import { calculateInvoice } from '../src/invoiceCalculator.js';
import { parseComponentsFromText } from '../src/pages/invoices.js';
import { defaultProjectRecipes } from '../src/data/projectRecipes.js';
import { add, resetDbStateForTests } from '../src/db.js';
import { setTestSessionUser as setCurrentUser } from '../src/auth.js';
import { renderProjectOrders, initProjectOrders } from '../src/pages/projects.js';
import { renderMaterialOrders, initMaterialOrders } from '../src/pages/materials.js';
import { renderAssignments, initAssignments } from '../src/pages/assignments.js';

describe('Phase 3 — RFC-4180 CSV Parsing (MED-02)', () => {
  it('parses commas in quotes, escaped quotes, multiline LF/CRLF fields, BOM, Unicode, and empty values', () => {
    const csv = [
      '\uFEFFCustomer,Project,Components,Notes,Amount',
      '"Sharma, Riya","Smart ""Alpha"" Rover","Arduino Uno x 1\nServo SG90 x 2","₹1,500 advance • स्मार्ट सिंचाई 🚀",2500',
      '"Verma, Aman","Line\r\nBot","","",0',
      '',
      'Karan,"5"" Display",,'
    ].join('\r\n');

    const rows = parseCSV(csv);
    expect(rows).toHaveLength(3);

    expect(rows[0].Customer).toBe('Sharma, Riya');
    expect(rows[0].Project).toBe('Smart "Alpha" Rover');
    expect(rows[0].Components).toBe('Arduino Uno x 1\nServo SG90 x 2');
    expect(rows[0].Notes).toBe('₹1,500 advance • स्मार्ट सिंचाई 🚀');
    expect(rows[0].Amount).toBe('2500');

    expect(rows[1].Customer).toBe('Verma, Aman');
    expect(rows[1].Project).toBe('Line\r\nBot');
    expect(rows[1].Components).toBe('');
    expect(rows[1].Notes).toBe('');
    expect(rows[1].Amount).toBe('0');

    expect(rows[2].Customer).toBe('Karan');
    expect(rows[2].Project).toBe('5" Display');
    expect(rows[2].Components).toBe('');
    expect(rows[2].Amount).toBe('');
  });
});

describe('Phase 3 — WhatsApp Phone Normalization & Safe Dialogs (MED-02)', () => {
  beforeEach(() => {
    localStorage.clear();
    resetStores();
    resetDbStateForTests();
    setCurrentUser({ id: 1, username: 'admin', name: 'Owner', role: 'admin' });
    document.body.innerHTML = `
      <div id="toast-container"></div>
      <div id="page-container"></div>
      <div id="modal-overlay" class="hidden"><div id="modal-container"></div></div>
    `;
  });

  it('normalizes domestic, leading-zero, 0091, +91-0, and international E.164 phone numbers safely', () => {
    expect(sanitizePhoneForWhatsApp('9888284126')).toBe('919888284126');
    expect(sanitizePhoneForWhatsApp('09888284126')).toBe('919888284126');
    expect(sanitizePhoneForWhatsApp('+91 098882 84126')).toBe('919888284126');
    expect(sanitizePhoneForWhatsApp('0091-98882-84126')).toBe('919888284126');
    expect(sanitizePhoneForWhatsApp('+91 (98882) 84126')).toBe('919888284126');
    expect(sanitizePhoneForWhatsApp('+1 415 555 2671')).toBe('14155552671');
    expect(sanitizePhoneForWhatsApp('+44 20 7946 0958')).toBe('442079460958');
    expect(sanitizePhoneForWhatsApp('')).toBe('');
    expect(sanitizePhoneForWhatsApp(null)).toBe('');
    expect(sanitizePhoneForWhatsApp('1234')).toBe('');
  });

  it('renders valid WhatsApp links for normalized numbers and disables wa.me links when phone is invalid or missing', async () => {
    await add('projectOrders', { id: 'p_badphone', name: 'BadPhoneClient', phone: '123', projectName: 'SolarBot', payment: 1000, received: 0, pending: 1000, status: 'pending' });
    await add('materialOrders', { id: 'm_badphone', customerName: 'BadPhoneMat', contactNo: '123', projectName: 'Kit A', totalPrice: 300, balance: 300, status: 'pending' });
    await add('assignmentOrders', { id: 'a_phone', customerName: 'Riya', contactNo: '09888284126', title: 'Black Book', totalPrice: 900, balance: 200, status: 'pending' });
    await add('assignmentOrders', { id: 'a_nophone', customerName: 'Anil', contactNo: '0000', title: 'Poster', totalPrice: 300, balance: 300, status: 'pending' });

    // Projects invalid phone dialog (phone='123' fails E.164 normalization)
    document.getElementById('page-container').innerHTML = renderProjectOrders();
    await initProjectOrders();
    document.querySelector('.whatsapp-project').click();
    expect(document.querySelector('#modal-container a[href*="wa.me/?text="]')).toBeNull();
    expect(document.body.textContent).toContain('No valid phone number');

    // Materials invalid phone dialog (contactNo='123' fails E.164 normalization)
    document.getElementById('page-container').innerHTML = renderMaterialOrders();
    await initMaterialOrders();
    document.querySelector('.whatsapp-material').click();
    expect(document.querySelector('#modal-container a[href*="wa.me/?text="]')).toBeNull();
    expect(document.body.textContent).toContain('No valid phone number');

    // Assignments valid & missing phone + Close modal footer button
    document.getElementById('page-container').innerHTML = renderAssignments();
    await initAssignments();
    document.querySelector('.whatsapp-assignment[data-id="a_phone"]').click();
    const validLink = document.querySelector('#modal-container a[href*="wa.me/919888284126"]');
    expect(validLink).not.toBeNull();
    const cancelBtn = document.getElementById('modal-cancel');
    expect(cancelBtn).not.toBeNull();
    cancelBtn.click();
    expect(document.getElementById('modal-overlay').classList.contains('hidden')).toBe(true);

    document.querySelector('.whatsapp-assignment[data-id="a_nophone"]').click();
    expect(document.querySelector('#modal-container a[href*="wa.me/?text="]')).toBeNull();
    expect(document.body.textContent).toContain('No valid phone number');
  });
});

describe('Phase 3 — Local Timezone & Midnight Date Handling (MED-02)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('has zero raw new Date().toISOString().split("T")[0] calls in src/', () => {
    const walk = (dir) => {
      let out = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out = out.concat(walk(full));
        else if (entry.name.endsWith('.js')) out.push(full);
      }
      return out;
    };
    const offenders = [];
    for (const file of walk(path.resolve('src'))) {
      const text = fs.readFileSync(file, 'utf8');
      if (/toISOString\(\)\.split\(/.test(text)) {
        offenders.push(path.relative(process.cwd(), file));
      }
    }
    expect(offenders).toEqual([]);
  });

  it('formats local calendar dates accurately around midnight and calculates invoice dates & payment aging locally', () => {
    vi.useFakeTimers();
    // Construct a local 00:15 AM instant and verify getLocalDateString matches local Y/M/D (even when UTC differs)
    const midnightLocal = new Date(2026, 11, 2, 0, 15, 0); // Dec 2, 2026 00:15 local
    vi.setSystemTime(midnightLocal);

    expect(getLocalDateString()).toBe('2026-12-02');
    const calc = calculateInvoice([], {});
    expect(calc.metadata.invoice_date).toBe('2026-12-02');

    expect(formatDateForInput('18/10/2026')).toBe('2026-10-18');
    expect(formatDateForInput('2026-12-02')).toBe('2026-12-02');
    expect(formatDate('2026-12-02')).toContain('02');
    expect(formatDate('2026-12-02')).toContain('Dec');

    // Payment aging check for order placed 10 days before Dec 2 (Nov 22) with pending balance
    const aging = getPaymentAging({
      status: 'delivered',
      payment: 2000,
      received: 500,
      pending: 1500,
      orderDate: '2026-11-22'
    });
    expect(aging).not.toBeNull();
    expect(aging.days).toBe(10);
    expect(aging.level).toBe('warning');
  });
});

describe('Phase 3 — Project Recipes <-> Real Catalog Matching (MED-02)', () => {
  const catalog = JSON.parse(fs.readFileSync(path.resolve('src/data/catalog.json'), 'utf8'));

  it('matches standard recipe components accurately against real catalog.json without bogus substring price matches', () => {
    let matched = 0;
    let unmatched = [];
    const totalComponents = defaultProjectRecipes.reduce((s, r) => s + r.components.length, 0);

    for (const recipe of defaultProjectRecipes) {
      for (const comp of recipe.components) {
        const hit = findCatalogMatch(comp.name, catalog);
        if (hit) {
          matched++;
          expect(typeof hit.wholesale_unit_cost).toBe('number');
          expect(hit.wholesale_unit_cost).toBeGreaterThanOrEqual(0);
        } else {
          unmatched.push(comp.name);
        }
      }
    }

    // At least 136/140 curated recipe components match real catalog items cleanly
    expect(totalComponents).toBeGreaterThanOrEqual(140);
    expect(matched).toBeGreaterThanOrEqual(136);

    // Specialty items NOT in catalog must return null instead of wrong substring prices like "12V Egg Incubator"
    expect(findCatalogMatch('12V Solenoid Lock', catalog)).toBeNull();
    expect(findCatalogMatch('LM7805 Voltage Regulator', catalog)).toBeNull();
    expect(findCatalogMatch('IR LED 5mm', catalog)).toBeNull();
    expect(findCatalogMatch('NPN Phototransistor 5mm (L14G2)', catalog)).toBeNull();
    expect(unmatched.every(name => [
      '12V Solenoid Lock',
      'LM7805 Voltage Regulator',
      'IR LED 5mm',
      'NPN Phototransistor 5mm (L14G2)'
    ].includes(name))).toBe(true);
  });

  it('parseComponentsFromText uses findCatalogMatch and populates wholesale cost + gst_rate accurately', () => {
    const parsed = parseComponentsFromText('ESP32 30-Pin Module x 2, 12V Solenoid Lock x 1', catalog);
    expect(parsed).toHaveLength(2);

    const esp = parsed[0];
    const catalogEsp = findCatalogMatch('ESP32 30-Pin Module', catalog);
    expect(esp.quantity).toBe(2);
    expect(esp.wholesale_unit_cost).toBe(catalogEsp.wholesale_unit_cost);
    expect(esp.gst_rate).toBe(catalogEsp.gst_rate > 1 ? catalogEsp.gst_rate / 100 : catalogEsp.gst_rate);

    const lock = parsed[1];
    expect(lock.name).toBe('12V Solenoid Lock');
    expect(lock.wholesale_unit_cost).toBe(0);
  });
});
