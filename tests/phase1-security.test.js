import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const { mockCloudStore } = vi.hoisted(() => ({
  mockCloudStore: new Map()
}));

function resetCloudMock() {
  mockCloudStore.clear();
}

// Mock firebase module before importing db/auth so offline unit tests never contact network
vi.mock('../src/firebase.js', () => ({
  initFirebase: vi.fn(() => ({ app: null, rtdb: null })),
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
  cloudSave: vi.fn(async (storeName, item) => {
    if (!mockCloudStore.has(storeName)) mockCloudStore.set(storeName, new Map());
    mockCloudStore.get(storeName).set(String(item.id), JSON.parse(JSON.stringify(item)));
    return item;
  }),
  cloudDelete: vi.fn(async (storeName, id) => {
    mockCloudStore.get(storeName)?.delete(String(id));
  }),
  cloudClear: vi.fn(async (storeName) => {
    mockCloudStore.set(storeName, new Map());
  }),
  cloudBulkSave: vi.fn(async (storeName, items) => {
    if (!mockCloudStore.has(storeName)) mockCloudStore.set(storeName, new Map());
    for (const item of items) {
      mockCloudStore.get(storeName).set(String(item.id), JSON.parse(JSON.stringify(item)));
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
  hasUsernameResolverEndpoint: vi.fn(() => true),
  resolveUsernameEmailViaBackend: vi.fn(async () => ({ configured: true, email: '' })),
  subscribeToStore: vi.fn(() => () => {}),
  subscribeToPath: vi.fn(() => () => {}),
  unsubscribeAllStores: vi.fn(),
  unsubscribeAllPaths: vi.fn(),
  isCloudConnected: vi.fn(() => false),
  CLOUD_STORES: [
    'projectOrders', 'materialOrders', 'porterBatches', 'customers',
    'invoices', 'projectTemplates', 'catalog', 'teamMembers',
    'workTasks', 'assignmentOrders', 'staffExpenses'
  ]
}));

// Mock idb so db.js can run cleanly in jsdom without native IndexedDB globals
vi.mock('idb', () => ({
  openDB: vi.fn(async () => ({
    getAll: async () => [],
    put: async () => {},
    delete: async () => {},
    clear: async () => {},
    add: async () => 1,
    get: async () => null,
    transaction: () => ({ store: { put: async () => {} }, done: Promise.resolve() }),
    objectStoreNames: { contains: () => true }
  }))
}));

import { escapeHtml, sanitizeUrl, sanitizeCssColor, showToast, showUndoToast, showConfirm } from '../src/utils.js';
import {
  validateUsername,
  validatePasswordStrength,
  signInWithIdentifier,
  getCurrentUser,
  setTestSessionUser,
  resetLoginAttempts,
  getLockoutRemainingMs
} from '../src/auth.js';
import { getAllowedStoresForSession, isStoreAllowedForSession, getAll, add, remove, resetDbStateForTests } from '../src/db.js';
import { renderTeamPage, initTeamPage } from '../src/pages/team.js';
import { renderWorkPortal, initWorkPortal, openLogExpenseModal, openTeamExpensesModal } from '../src/pages/workPortal.js';
import { setupAppForRole } from '../src/main.js';

describe('Phase 1 — XSS & URL Sanitization (CRIT-04)', () => {
  it('escapes HTML meta characters and attribute breakouts cleanly', () => {
    const payload = '<img src=x onerror="alert(1)">\'&test';
    const escaped = escapeHtml(payload);
    expect(escaped).not.toContain('<');
    expect(escaped).not.toContain('>');
    expect(escaped).not.toContain('"');
    expect(escaped).toBe('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;&#39;&amp;test');
  });

  it('blocks dangerous URL schemes and permits only http/https (or image data when allowed)', () => {
    expect(sanitizeUrl('javascript:alert(1)')).toBe('');
    expect(sanitizeUrl('  JaVaScRiPt:alert(1)')).toBe('');
    expect(sanitizeUrl('java\tscript:alert(1)')).toBe('');
    expect(sanitizeUrl('data:text/html,<script>alert(1)</script>')).toBe('');
    expect(sanitizeUrl('vbscript:msgbox(1)')).toBe('');
    expect(sanitizeUrl('//evil.example.com/phish')).toBe('');
    expect(sanitizeUrl('https://drive.google.com/file/d/123')).toBe('https://drive.google.com/file/d/123');
    expect(sanitizeUrl('http://localhost:5173/test')).toBe('http://localhost:5173/test');

    const qrSample = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';
    expect(sanitizeUrl(qrSample)).toBe('');
    expect(sanitizeUrl(qrSample, { allowDataImage: true })).toBe(qrSample);
  });

  it('sanitizes CSS colors strictly to hex format', () => {
    expect(sanitizeCssColor('#8b5cf6')).toBe('#8b5cf6');
    expect(sanitizeCssColor('#fff')).toBe('#fff');
    expect(sanitizeCssColor('#8b5cf6; background: url(https://evil.com)')).toBe('#6366f1');
    expect(sanitizeCssColor('expression(alert(1))')).toBe('#6366f1');
  });

  it('prevents DOM injection inside showToast, showUndoToast, and showConfirm', () => {
    document.body.innerHTML = `
      <div id="toast-container"></div>
      <div id="modal-overlay" class="hidden"><div id="modal-container"></div></div>
    `;
    const xssPayload = '<img src=x onerror=window.__pwned=true><script>window.__pwned=true</script>';

    showToast(xssPayload, 'error"><img src=x>');
    showUndoToast(xssPayload, () => {});
    showConfirm(xssPayload, xssPayload);

    expect(document.querySelectorAll('#toast-container img, #toast-container script').length).toBe(0);
    expect(document.querySelectorAll('#modal-container img, #modal-container script').length).toBe(0);
    expect(document.querySelector('.toast-message').textContent).toContain('<img src=x');
  });
});

describe('Phase 1/6 — Session Integrity, Input Validation & Sign-In Rate Limiting', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    resetCloudMock();
    resetDbStateForTests();
    setTestSessionUser(null);
    resetLoginAttempts();
  });

  it('validates usernames safely (no periods/spaces) and enforces strong password rules', () => {
    expect(validateUsername('Rahul_Sharma').valid).toBe(true);
    expect(validateUsername('Rahul_Sharma').normalized).toBe('rahul_sharma');
    expect(validateUsername('bad.user').valid).toBe(false);
    expect(validateUsername('ab').valid).toBe(false);

    expect(validatePasswordStrength('short1').valid).toBe(false);
    expect(validatePasswordStrength('12345678').valid).toBe(false);
    expect(validatePasswordStrength('Secret99').valid).toBe(true);
  });

  it('never trusts localStorage pm_auth_user and never stores secrets in localStorage', () => {
    localStorage.setItem('pm_auth_user', JSON.stringify({ id: 99, username: 'hacker', role: 'admin', status: 'approved' }));
    expect(getCurrentUser()).toBeNull();

    setTestSessionUser({ id: 1, uid: 'uid_1', username: 'admin', name: 'Owner', role: 'admin', status: 'approved' });
    expect(localStorage.getItem('pm_auth_user')).toBeNull();
    expect(getCurrentUser()?.role).toBe('admin');
  });

  it('throttles repeated failed sign-in attempts per identifier', async () => {
    for (let i = 0; i < 4; i++) {
      await expect(signInWithIdentifier('rahul_staff', 'WrongPass1!')).rejects.toThrow('Invalid email/username or password');
    }
    await expect(signInWithIdentifier('rahul_staff', 'WrongPass1!')).rejects.toThrow(/paused|locked/i);
    expect(getLockoutRemainingMs('rahul_staff')).toBeGreaterThan(0);
    await expect(signInWithIdentifier('rahul_staff', 'ValidPass1!')).rejects.toThrow(/Too many failed/i);
  });
});

describe('Phase 1/6 — Pre-Auth Sync Gating & Role-Scoped Store Enforcement (CRIT-01, CRIT-03)', () => {
  beforeEach(() => {
    localStorage.clear();
    resetCloudMock();
    resetDbStateForTests();
    setTestSessionUser(null);
  });

  it('blocks access to ALL stores when unauthenticated (zero pre-auth cache reads)', async () => {
    expect(getAllowedStoresForSession()).toEqual([]);
    expect(isStoreAllowedForSession('teamMembers')).toBe(false);
    expect(isStoreAllowedForSession('invoices')).toBe(false);
    expect(isStoreAllowedForSession('customers')).toBe(false);
    expect(isStoreAllowedForSession('projectOrders')).toBe(false);

    expect(await getAll('invoices')).toEqual([]);
    await expect(add('invoices', { total: 500 })).rejects.toThrow(/Unauthorized/i);
    await expect(remove('projectOrders', 1)).rejects.toThrow(/Unauthorized/i);
  });

  it('blocks approved workers from reading or mutating confidential Admin stores', async () => {
    setTestSessionUser({ id: 2, uid: 'uid_worker_2', username: 'rahul', name: 'Rahul', role: 'worker', status: 'approved' });

    const workerStores = getAllowedStoresForSession();
    expect(workerStores).not.toContain('invoices');
    expect(workerStores).not.toContain('customers');
    expect(workerStores).not.toContain('catalog');
    expect(workerStores).not.toContain('materialOrders');
    expect(workerStores).not.toContain('porterBatches');
    expect(workerStores).toContain('teamProfiles');
    expect(workerStores).toContain('orderIndex');

    expect(await getAll('invoices')).toEqual([]);
    await expect(add('invoices', { total: 500 })).rejects.toThrow(/Unauthorized/i);
  });

  it('grants Admin access to all 11 business cloud stores', () => {
    setTestSessionUser({ id: 1, uid: 'uid_admin_1', username: 'admin', name: 'Admin', role: 'admin', status: 'approved' });
    const adminStores = getAllowedStoresForSession();
    expect(adminStores).toHaveLength(11);
    expect(adminStores).toContain('invoices');
    expect(adminStores).toContain('customers');
  });

  it('never renders secrets, PINs, or unescaped HTML inside Team Access DOM', async () => {
    setTestSessionUser({ id: 1, uid: 'uid_admin_1', username: 'admin', name: 'Admin', role: 'admin', status: 'approved' });
    document.body.innerHTML = `<div id="app">${renderTeamPage()}</div>`;
    await add('teamMembers', {
      id: 10,
      authUid: 'uid_tester',
      username: 'tester_xss',
      name: 'Tester<b>XSS</b>',
      role: 'worker',
      specialty: 'QA'
    });
    await initTeamPage();
    const html = document.getElementById('team-table-body').innerHTML;
    expect(html).not.toContain('data-pin');
    expect(html).not.toContain('pinHash');
    expect(document.querySelectorAll('#team-table-body img, #team-table-body b').length).toBe(0);
  });
});

describe('Phase 1 — CSP & Static HTML Compliance (MED-04)', () => {
  it('enforces CSP script-src self and removes inline scripts, inline events & default PIN 1234', () => {
    const html = fs.readFileSync(path.resolve('index.html'), 'utf8');
    expect(html).toContain('http-equiv="Content-Security-Policy"');
    expect(html).toContain("script-src 'self'");
    expect(html).not.toContain("'unsafe-eval'");
    const scriptTags = html.match(/<script\b[^>]*>[\s\S]*?<\/script>/gi) || [];
    expect(scriptTags.length).toBe(1);
    expect(scriptTags[0]).toContain('src="/src/main.js"');

    const loginSrc = fs.readFileSync(path.resolve('src/pages/login.js'), 'utf8');
    expect(loginSrc).not.toMatch(/\sonsubmit\s*=/i);
    expect(loginSrc).not.toContain('1234');
    expect(loginSrc).not.toContain('pin-pad');
    expect(loginSrc).not.toContain('staff-card');
  });
});

describe('Phase 1 — Worker RBAC UI & WorkPortal Sanitization (CRIT-03, CRIT-04)', () => {
  beforeEach(() => {
    localStorage.clear();
    resetCloudMock();
    resetDbStateForTests();
    setTestSessionUser(null);
  });

  it('hides topbar global search, notifications, and quick-add for Workers via setupAppForRole', () => {
    const rawHtml = fs.readFileSync(path.resolve('index.html'), 'utf8');
    const bodyMatch = rawHtml.match(/<body>([\s\S]*)<\/body>/i);
    document.body.innerHTML = bodyMatch ? bodyMatch[1] : '';

    window.scrollTo = vi.fn();

    const workerUser = { id: 2, uid: 'uid_worker_2', username: 'rahul', name: 'Rahul', role: 'worker', status: 'approved' };
    setTestSessionUser(workerUser);
    setupAppForRole(workerUser);

    expect(document.querySelector('.topbar-search').style.display).toBe('none');
    expect(document.getElementById('btn-notifications').style.display).toBe('none');
    expect(document.getElementById('btn-quick-add').style.display).toBe('none');

    const adminUser = { id: 1, uid: 'uid_admin_1', username: 'admin', name: 'Admin', role: 'admin', status: 'approved' };
    setTestSessionUser(adminUser);
    setupAppForRole(adminUser);

    expect(document.querySelector('.topbar-search').style.display).toBe('');
    expect(document.getElementById('btn-notifications').style.display).toBe('');
    expect(document.getElementById('btn-quick-add').style.display).toBe('');
  });

  it('sanitizes XSS tasks, javascript: links, and redacts client names via orderIndex in Worker expense modal', async () => {
    document.body.innerHTML = `
      <div id="page-container"></div>
      <div id="modal-overlay" class="hidden"><div id="modal-container"></div></div>
      <div id="toast-container"></div>
    `;

    setTestSessionUser({ id: 1, uid: 'uid_admin_1', username: 'admin', name: 'Admin', role: 'admin', status: 'approved' });
    await add('projectOrders', { id: 50, name: 'Secret Customer Name', projectName: 'Smart Radar' });
    await add('workTasks', {
      id: 77,
      title: 'Assemble <img src=x onerror=alert(1)>',
      assignedToId: 2,
      assignedAuthUid: 'uid_worker_2',
      assignedToName: 'Rahul',
      status: 'in_progress',
      referenceLinks: ['javascript:alert(1)', 'https://github.com/example/repo'],
      deliverableLink: 'javascript:alert(2)',
      description: '<script>window.__xss=1</script>Assemble board'
    });
    await add('staffExpenses', {
      id: 88,
      workerId: 2,
      authUid: 'uid_worker_2',
      workerName: 'Rahul',
      amount: 120,
      category: 'Components',
      description: 'Bought LED <svg onload=alert(1)>',
      billUrl: 'javascript:alert(3)',
      status: 'pending',
      date: '2026-03-10'
    });

    resetDbStateForTests();
    setTestSessionUser({ id: 2, uid: 'uid_worker_2', teamMemberId: 2, username: 'rahul', name: 'Rahul', role: 'worker', status: 'approved' });
    document.getElementById('page-container').innerHTML = renderWorkPortal();
    await initWorkPortal();

    const cardsHtml = document.getElementById('tasks-container').innerHTML;
    expect(cardsHtml).not.toContain('javascript:');
    const renderedLinks = Array.from(document.querySelectorAll('#tasks-container a[href]'));
    expect(renderedLinks.length).toBe(1);
    expect(renderedLinks[0].href).toBe('https://github.com/example/repo');
    expect(document.querySelectorAll('#tasks-container img, #tasks-container script').length).toBe(0);

    await openLogExpenseModal();
    const selectText = document.querySelector('#log-expense-form select[name="linkedOrderId"]').textContent;
    expect(selectText).toContain('Smart Radar');
    expect(selectText).not.toContain('Secret Customer Name');

    await openTeamExpensesModal(null);
    const modalHtml = document.getElementById('modal-container').innerHTML;
    expect(modalHtml).not.toContain('javascript:');
    expect(document.querySelectorAll('#modal-container svg').length).toBe(0);
  });
});
