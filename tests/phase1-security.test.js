import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

// Mock firebase module before importing db/auth so offline unit tests never contact network
vi.mock('../src/firebase.js', () => ({
  initFirebase: vi.fn(() => ({ app: null, rtdb: null })),
  cloudSave: vi.fn(async (_s, item) => item),
  cloudDelete: vi.fn(async () => {}),
  cloudClear: vi.fn(async () => {}),
  cloudBulkSave: vi.fn(async () => {}),
  cloudGetAll: vi.fn(async () => []),
  cloudGetById: vi.fn(async () => null),
  subscribeToStore: vi.fn(() => () => {}),
  unsubscribeAllStores: vi.fn(),
  isCloudConnected: vi.fn(() => false),
  CLOUD_STORES: [
    'projectOrders', 'materialOrders', 'porterBatches', 'customers',
    'invoices', 'projectTemplates', 'catalog', 'teamMembers',
    'workTasks', 'assignmentOrders', 'staffExpenses'
  ]
}));

// Mock idb so db.js can run offline in jsdom cleanly without IndexedDB globals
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
import { hashPin, verifyPin, getCurrentUser, setCurrentUser, authenticate, resetLoginAttempts, getLockoutRemainingMs } from '../src/auth.js';
import { getAllowedStoresForSession, isStoreAllowedForSession, getAll, add, remove } from '../src/db.js';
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
    expect(sanitizeUrl("java\tscript:alert(1)")).toBe('');
    expect(sanitizeUrl('data:text/html,<script>alert(1)</script>')).toBe('');
    expect(sanitizeUrl('vbscript:msgbox(1)')).toBe('');
    expect(sanitizeUrl('//evil.example.com/phish')).toBe('');
    expect(sanitizeUrl('https://drive.google.com/file/d/123')).toBe('https://drive.google.com/file/d/123');
    expect(sanitizeUrl('http://localhost:5173/test')).toBe('http://localhost:5173/test');

    // QR base64 data URI blocked unless allowDataImage is explicit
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

describe('Phase 1 — Auth, Salted PIN Hashing & Rate Limiting (CRIT-02)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    resetLoginAttempts();
  });

  it('hashes PIN with random salt and verifies securely', async () => {
    const hashA = await hashPin('4921');
    const hashB = await hashPin('4921');
    expect(hashA.startsWith('sha256$')).toBe(true);
    expect(hashA).not.toBe(hashB); // unique salts
    expect(hashA).not.toContain('4921');
    expect(await verifyPin('4921', hashA)).toBe(true);
    expect(await verifyPin('0000', hashA)).toBe(false);
    // Legacy plaintext read-only check still supported without mutation
    expect(await verifyPin('1234', null, '1234')).toBe(true);
  });

  it('validates session schema in getCurrentUser and never stores secrets in localStorage', () => {
    localStorage.setItem('pm_auth_user', JSON.stringify({ id: 99, username: 'hacker', role: 'superadmin' }));
    expect(getCurrentUser()).toBeNull();

    localStorage.setItem('pm_auth_user', JSON.stringify({ role: 'admin' }));
    expect(getCurrentUser()).toBeNull();

    setCurrentUser({ id: 1, username: 'admin', name: 'Owner', role: 'admin', pin: 'secret', pinHash: 'sha256$x$y' });
    const storedRaw = localStorage.getItem('pm_auth_user');
    expect(storedRaw).not.toContain('secret');
    expect(storedRaw).not.toContain('sha256');
    expect(getCurrentUser()?.role).toBe('admin');
  });

  it('locks out user after 5 failed PIN attempts', async () => {
    // Seed a single test team member into localStorage-free mock via auth path?
    // Wait: authenticate calls getAll('teamMembers'), allowed pre-auth -> test with 5 attempts against username
    for (let i = 0; i < 4; i++) {
      await expect(authenticate('rahul', '9999')).rejects.toThrow('Invalid username or PIN');
    }
    await expect(authenticate('rahul', '9999')).rejects.toThrow(/locked/i);
    expect(getLockoutRemainingMs('rahul')).toBeGreaterThan(0);
    await expect(authenticate('rahul', '1234')).rejects.toThrow(/Too many failed attempts/i);
  });
});

describe('Phase 1 — Pre-Auth Sync Gating & Role-Scoped Store Enforcement (CRIT-01, CRIT-03)', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('blocks access to business & financial stores when unauthenticated', async () => {
    expect(getAllowedStoresForSession()).toEqual(['teamMembers']);
    expect(isStoreAllowedForSession('invoices')).toBe(false);
    expect(isStoreAllowedForSession('customers')).toBe(false);
    expect(isStoreAllowedForSession('projectOrders')).toBe(false);

    expect(await getAll('invoices')).toEqual([]);
    await expect(add('invoices', { total: 500 })).rejects.toThrow(/Unauthorized/i);
    await expect(remove('projectOrders', 1)).rejects.toThrow(/Unauthorized/i);
  });

  it('blocks workers from reading or mutating confidential Admin stores', async () => {
    setCurrentUser({ id: 2, username: 'rahul', name: 'Rahul', role: 'worker' });

    const workerStores = getAllowedStoresForSession();
    expect(workerStores).not.toContain('invoices');
    expect(workerStores).not.toContain('customers');
    expect(workerStores).not.toContain('materialOrders');
    expect(workerStores).not.toContain('porterBatches');

    expect(await getAll('invoices')).toEqual([]);
    await expect(add('invoices', { total: 500 })).rejects.toThrow(/Unauthorized/i);
  });

  it('grants Admin access to all 11 cloud stores', () => {
    setCurrentUser({ id: 1, username: 'admin', name: 'Admin', role: 'admin' });
    const adminStores = getAllowedStoresForSession();
    expect(adminStores).toHaveLength(11);
    expect(adminStores).toContain('invoices');
    expect(adminStores).toContain('customers');
  });

  it('never renders plaintext PINs or data-pin attributes inside team table DOM', async () => {
    document.body.innerHTML = `<div id="app">${renderTeamPage()}</div>`;
    setCurrentUser({ id: 1, username: 'admin', name: 'Admin', role: 'admin' });
    // Populate one member with legacy pin & one with hash
    await add('teamMembers', {
      id: 10,
      username: 'tester<img src=x onerror=alert(1)>',
      name: 'Tester<b>XSS</b>',
      role: 'worker',
      specialty: 'QA',
      pin: '8426',
      pinHash: 'sha256$salt$deadbeef'
    });
    await initTeamPage();
    const html = document.getElementById('team-tbody').innerHTML;
    expect(html).not.toContain('data-pin');
    expect(html).not.toContain('8426');
    expect(document.querySelectorAll('#team-tbody img, #team-tbody b').length).toBe(0);
  });
});

describe('Phase 1 — CSP & Static HTML Compliance (MED-04)', () => {
  it('enforces CSP script-src self and removes inline scripts & inline event attributes', () => {
    const html = fs.readFileSync(path.resolve('index.html'), 'utf8');
    expect(html).toContain('http-equiv="Content-Security-Policy"');
    expect(html).toContain("script-src 'self'");
    expect(html).not.toContain("'unsafe-eval'");
    // Only external module script should exist in index.html
    const scriptTags = html.match(/<script\b[^>]*>[\s\S]*?<\/script>/gi) || [];
    expect(scriptTags.length).toBe(1);
    expect(scriptTags[0]).toContain('src="/src/main.js"');

    const loginSrc = fs.readFileSync(path.resolve('src/pages/login.js'), 'utf8');
    expect(loginSrc).not.toMatch(/\sonsubmit\s*=/i);
    expect(loginSrc).not.toContain('1234');
  });
});

describe('Phase 1 — Worker RBAC UI & WorkPortal Sanitization (CRIT-03, CRIT-04)', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('hides topbar global search, notifications, and quick-add for Workers via setupAppForRole', async () => {
    const rawHtml = fs.readFileSync(path.resolve('index.html'), 'utf8');
    const bodyMatch = rawHtml.match(/<body>([\s\S]*)<\/body>/i);
    document.body.innerHTML = bodyMatch ? bodyMatch[1] : '';

    // Prevent jsdom unimplemented scrollTo error
    window.scrollTo = vi.fn();

    const workerUser = { id: 2, username: 'rahul', name: 'Rahul', role: 'worker' };
    setCurrentUser(workerUser);
    setupAppForRole(workerUser);

    expect(document.querySelector('.topbar-search').style.display).toBe('none');
    expect(document.getElementById('btn-notifications').style.display).toBe('none');
    expect(document.getElementById('btn-quick-add').style.display).toBe('none');

    // Now test Admin restores visibility
    const adminUser = { id: 1, username: 'admin', name: 'Admin', role: 'admin' };
    setCurrentUser(adminUser);
    setupAppForRole(adminUser);

    expect(document.querySelector('.topbar-search').style.display).toBe('');
    expect(document.getElementById('btn-notifications').style.display).toBe('');
    expect(document.getElementById('btn-quick-add').style.display).toBe('');
  });

  it('sanitizes XSS tasks, javascript: deliverables/receipts, and redacts client names in Worker expense modal', async () => {
    document.body.innerHTML = `
      <div id="page-container"></div>
      <div id="modal-overlay" class="hidden"><div id="modal-container"></div></div>
      <div id="toast-container"></div>
    `;

    // First create project & evil task as Admin
    setCurrentUser({ id: 1, username: 'admin', name: 'Admin', role: 'admin' });
    await add('projectOrders', { id: 50, name: 'Secret Customer Name', projectName: 'Smart Radar' });
    await add('workTasks', {
      id: 77,
      title: 'Assemble <img src=x onerror=alert(1)>',
      assignedToId: 2,
      assignedToName: 'Rahul',
      status: 'in_progress',
      referenceLinks: ['javascript:alert(1)', 'https://github.com/example/repo'],
      deliverableLink: 'javascript:alert(2)',
      description: '<script>window.__xss=1</script>Assemble board'
    });
    await add('staffExpenses', {
      id: 88,
      workerId: 2,
      workerName: 'Rahul',
      amount: 120,
      category: 'Components',
      description: 'Bought LED <svg onload=alert(1)>',
      billUrl: 'javascript:alert(3)',
      status: 'pending',
      date: '2026-03-10'
    });

    // Switch to Worker
    setCurrentUser({ id: 2, username: 'rahul', name: 'Rahul', role: 'worker' });
    document.getElementById('page-container').innerHTML = renderWorkPortal();
    await initWorkPortal();

    const cardsHtml = document.getElementById('tasks-container').innerHTML;
    expect(cardsHtml).not.toContain('javascript:');
    const renderedLinks = Array.from(document.querySelectorAll('#tasks-container a[href]'));
    expect(renderedLinks.length).toBe(1);
    expect(renderedLinks[0].href).toBe('https://github.com/example/repo');
    expect(document.querySelectorAll('#tasks-container img, #tasks-container script').length).toBe(0);

    // Check Worker expense modal does not expose customer personal name
    await openLogExpenseModal();
    const selectText = document.querySelector('#log-expense-form select[name="linkedOrderId"]').textContent;
    expect(selectText).toContain('Smart Radar');
    expect(selectText).not.toContain('Secret Customer Name');

    // Check Worker team expenses view neutralizes javascript: billUrl and SVG XSS
    await openTeamExpensesModal(null);
    const modalHtml = document.getElementById('modal-container').innerHTML;
    expect(modalHtml).not.toContain('javascript:');
    expect(document.querySelectorAll('#modal-container svg').length).toBe(0);
  });
});
