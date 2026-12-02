import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const state = vi.hoisted(() => ({
  cloudOnline: true,
  failAtomicRtdbWrite: false,
  usernameResolverConfigured: true,
  currentAuthUser: null,
  authAccounts: new Map(), // email -> { uid, email, password, displayName }
  rtdbRoot: {
    users: {},
    usernames: {},
    registrationRequests: {},
    auditLogs: {},
    teamProfiles: {},
    orderIndex: {},
    system: {},
    projectOrders: {},
    assignmentOrders: {},
    materialOrders: {},
    porterBatches: {},
    customers: {},
    invoices: {},
    projectTemplates: {},
    catalog: {},
    teamMembers: {},
    workTasks: {},
    staffExpenses: {}
  },
  idbStore: new Map(),
  pathListeners: new Map(),
  authListeners: new Set(),
  resetEmailsSent: [],
  deletedAuthUids: [],
  cloudGetPathCalls: [],
  trashSeq: 1,
  queueSeq: 1,
  uidSeq: 1
}));

function clone(val) {
  return val === undefined ? undefined : JSON.parse(JSON.stringify(val));
}

function getIdbMap(name) {
  if (!state.idbStore.has(name)) state.idbStore.set(name, new Map());
  return state.idbStore.get(name);
}

function readRtdbPath(dbPath) {
  const parts = String(dbPath || '').replace(/^\/+|\/+$/g, '').split('/').filter(Boolean);
  let cursor = state.rtdbRoot;
  for (const part of parts) {
    if (!cursor || typeof cursor !== 'object' || !(part in cursor)) return null;
    cursor = cursor[part];
  }
  return clone(cursor);
}

function writeRtdbPath(dbPath, value) {
  const parts = String(dbPath || '').replace(/^\/+|\/+$/g, '').split('/').filter(Boolean);
  if (parts.length === 0) return;
  let cursor = state.rtdbRoot;
  for (let i = 0; i < parts.length - 1; i++) {
    const k = parts[i];
    if (!cursor[k] || typeof cursor[k] !== 'object') cursor[k] = {};
    cursor = cursor[k];
  }
  const leaf = parts[parts.length - 1];
  if (value === null || value === undefined) {
    delete cursor[leaf];
  } else {
    cursor[leaf] = clone(value);
  }
}

function notifyPathListeners(changedPath) {
  for (const [key, entry] of state.pathListeners.entries()) {
    if (!key) continue;
    if (changedPath === entry.dbPath || changedPath.startsWith(`${entry.dbPath}/`) || entry.dbPath.startsWith(`${changedPath}/`)) {
      entry.cb(readRtdbPath(entry.dbPath));
    }
  }
}

function resetHarness() {
  state.cloudOnline = true;
  state.failAtomicRtdbWrite = false;
  state.usernameResolverConfigured = true;
  state.currentAuthUser = null;
  state.authAccounts.clear();
  state.rtdbRoot = {
    users: {},
    usernames: {},
    registrationRequests: {},
    auditLogs: {},
    teamProfiles: {},
    orderIndex: {},
    system: {},
    projectOrders: {},
    assignmentOrders: {},
    materialOrders: {},
    porterBatches: {},
    customers: {},
    invoices: {},
    projectTemplates: {},
    catalog: {},
    teamMembers: {},
    workTasks: {},
    staffExpenses: {}
  };
  state.idbStore.clear();
  state.pathListeners.clear();
  state.authListeners.clear();
  state.resetEmailsSent = [];
  state.deletedAuthUids = [];
  state.cloudGetPathCalls = [];
  state.trashSeq = 1;
  state.queueSeq = 1;
  state.uidSeq = 1;
}

vi.mock('../src/firebase.js', () => ({
  initFirebase: vi.fn(() => ({ app: {}, rtdb: {} })),
  initFirebaseAuth: vi.fn(() => ({ currentUser: state.currentAuthUser })),
  ensureAuthPersistence: vi.fn(async () => {}),
  getCurrentFirebaseAuthUser: vi.fn(() => state.currentAuthUser),
  waitForInitialAuthUser: vi.fn(async () => state.currentAuthUser),
  subscribeAuthState: vi.fn((cb) => {
    state.authListeners.add(cb);
    return () => state.authListeners.delete(cb);
  }),
  firebaseRegisterEmailPassword: vi.fn(async (email, password, displayName = '') => {
    const cleanEmail = email.trim().toLowerCase();
    if (state.authAccounts.has(cleanEmail)) {
      const err = new Error('Email in use');
      err.code = 'auth/email-already-in-use';
      throw err;
    }
    const uid = `uid_auth_${state.uidSeq++}`;
    const userObj = { uid, email: cleanEmail, displayName };
    state.authAccounts.set(cleanEmail, { ...userObj, password });
    state.currentAuthUser = userObj;
    return userObj;
  }),
  firebaseSignInEmailPassword: vi.fn(async (email, password) => {
    const cleanEmail = email.trim().toLowerCase();
    const rec = state.authAccounts.get(cleanEmail);
    if (!rec || rec.password !== password) {
      const err = new Error('Invalid credentials');
      err.code = 'auth/invalid-credential';
      throw err;
    }
    const userObj = { uid: rec.uid, email: rec.email, displayName: rec.displayName };
    state.currentAuthUser = userObj;
    return userObj;
  }),
  firebaseSignInWithGoogle: vi.fn(),
  firebaseConsumeRedirectResult: vi.fn(async () => ({ user: null, error: null, hadPendingRedirect: false })),
  firebaseSignOut: vi.fn(async () => {
    state.currentAuthUser = null;
  }),
  firebaseSendEmailVerification: vi.fn(async (user) => {
    if (!state.verificationEmailsSent) state.verificationEmailsSent = [];
    if (user?.email) state.verificationEmailsSent.push(user.email);
    return true;
  }),
  firebaseSendPasswordReset: vi.fn(async (email) => {
    state.resetEmailsSent.push(email);
  }),
  firebaseDeleteCurrentAuthUser: vi.fn(async () => {
    if (state.currentAuthUser) {
      state.deletedAuthUids.push(state.currentAuthUser.uid);
      state.authAccounts.delete(state.currentAuthUser.email);
      state.currentAuthUser = null;
    }
  }),
  hasUsernameResolverEndpoint: vi.fn(() => state.usernameResolverConfigured),
  resolveUsernameEmailViaBackend: vi.fn(async (normalizedUsername) => {
    if (!state.usernameResolverConfigured) {
      return { configured: false, email: '' };
    }
    const mapping = state.rtdbRoot.usernames?.[normalizedUsername];
    return { configured: true, email: mapping?.email || '' };
  }),
  cloudSave: vi.fn(async (storeName, data) => {
    if (!state.cloudOnline) throw new Error('Network offline');
    writeRtdbPath(`${storeName}/${data.id}`, data);
    return clone(data);
  }),
  cloudDelete: vi.fn(async (storeName, id) => {
    if (!state.cloudOnline) throw new Error('Network offline');
    writeRtdbPath(`${storeName}/${id}`, null);
  }),
  cloudClear: vi.fn(async (storeName) => {
    if (!state.cloudOnline) throw new Error('Network offline');
    state.rtdbRoot[storeName] = {};
  }),
  cloudBulkSave: vi.fn(async (storeName, items) => {
    if (!state.cloudOnline) throw new Error('Network offline');
    for (const item of items) {
      writeRtdbPath(`${storeName}/${item.id}`, item);
    }
  }),
  cloudGetAll: vi.fn(async (storeName) => {
    if (!state.cloudOnline) throw new Error('Network offline');
    const obj = state.rtdbRoot[storeName] || {};
    return Object.values(obj).map(clone);
  }),
  cloudGetById: vi.fn(async (storeName, id) => {
    if (!state.cloudOnline) throw new Error('Network offline');
    return readRtdbPath(`${storeName}/${id}`);
  }),
  cloudGetPath: vi.fn(async (dbPath) => {
    state.cloudGetPathCalls.push(dbPath);
    if (!state.cloudOnline) throw new Error('Network offline');
    return readRtdbPath(dbPath);
  }),
  cloudSetPath: vi.fn(async (dbPath, val) => {
    if (!state.cloudOnline) throw new Error('Network offline');
    writeRtdbPath(dbPath, val);
    notifyPathListeners(dbPath);
    return clone(val);
  }),
  cloudUpdatePaths: vi.fn(async (updates) => {
    if (!state.cloudOnline) throw new Error('Network offline');
    if (state.failAtomicRtdbWrite) {
      throw new Error('PERMISSION_DENIED: Simulated duplicate username conflict');
    }
    // Simulate RTDB atomic !data.exists() conflict guard for /usernames/*
    const keys = Object.keys(updates || {});
    for (const k of keys) {
      if (k.startsWith('usernames/') && updates[k] !== null) {
        const uname = k.slice('usernames/'.length);
        const existing = state.rtdbRoot.usernames?.[uname];
        if (existing && existing.uid !== updates[k].uid) {
          throw new Error('PERMISSION_DENIED: Username already claimed');
        }
      }
    }
    for (const k of keys) {
      writeRtdbPath(k, updates[k]);
    }
    for (const k of keys) {
      notifyPathListeners(k);
    }
    return clone(updates);
  }),
  subscribeToStore: vi.fn(() => () => {}),
  subscribeToPath: vi.fn((listenerKey, dbPath, cb) => {
    state.pathListeners.set(listenerKey, { dbPath, cb });
    return () => state.pathListeners.delete(listenerKey);
  }),
  unsubscribeAllStores: vi.fn(),
  unsubscribeAllPaths: vi.fn(() => state.pathListeners.clear()),
  isCloudConnected: vi.fn(() => state.cloudOnline),
  CLOUD_STORES: [
    'projectOrders', 'materialOrders', 'porterBatches', 'customers',
    'invoices', 'projectTemplates', 'catalog', 'teamMembers',
    'workTasks', 'assignmentOrders', 'staffExpenses'
  ]
}));

vi.mock('idb', () => ({
  openDB: vi.fn(async () => ({
    objectStoreNames: { contains: () => true },
    getAll: async (store) => Array.from(getIdbMap(store).values()).map(clone),
    get: async (store, key) => {
      const val = getIdbMap(store).get(key) ?? getIdbMap(store).get(String(key));
      return val ? clone(val) : null;
    },
    put: async (store, val) => {
      const k = val.uid ?? val.id ?? val.queueId ?? val.trashId;
      getIdbMap(store).set(k, clone(val));
    },
    add: async (store, val) => {
      const key = store === '_syncQueue' ? state.queueSeq++ : state.trashSeq++;
      const stored = { ...clone(val), [store === '_syncQueue' ? 'queueId' : 'trashId']: key };
      getIdbMap(store).set(key, stored);
      return key;
    },
    delete: async (store, key) => {
      const map = getIdbMap(store);
      map.delete(key);
      if (typeof key === 'number') map.delete(String(key));
    },
    clear: async (store) => {
      getIdbMap(store).clear();
    },
    transaction: (store) => ({
      store: {
        put: async (val) => {
          const k = val.uid ?? val.id ?? val.queueId ?? val.trashId;
          getIdbMap(store).set(k, clone(val));
        }
      },
      done: Promise.resolve()
    })
  }))
}));

import {
  registerAccount,
  signInWithIdentifier,
  requestPasswordReset,
  initAuthSession,
  recheckCurrentAccountStatus,
  logout,
  getCurrentUser,
  getCurrentAccountState,
  isAdmin,
  isWorker,
  approveAccount,
  rejectAccount,
  disableAccount,
  reactivateAccount,
  changeAccountRole,
  loadAdminAccountManagementData,
  stripLegacyTeamCredentials,
  resetLoginAttempts,
  setTestSessionUser
} from '../src/auth.js';
import {
  initDB, add, getAll, getWorkTasks, updateTaskStatus, settleStaffExpense,
  flushOfflineQueue, resetDbStateForTests, loadAuthMeta
} from '../src/db.js';
import { renderLoginPage, initLoginPage, resetLoginViewForTests } from '../src/pages/login.js';
import { renderTeamPage, initTeamPage } from '../src/pages/team.js';

function seedAdminAccount() {
  const uid = 'uid_admin_owner';
  state.authAccounts.set('owner@mafia.test', {
    uid,
    email: 'owner@mafia.test',
    password: 'AdminPassword123!',
    displayName: 'Workshop Owner'
  });
  state.rtdbRoot.users[uid] = {
    uid,
    email: 'owner@mafia.test',
    username: 'owner',
    fullName: 'Workshop Owner',
    name: 'Workshop Owner',
    role: 'admin',
    status: 'approved',
    teamMemberId: 'legacy_admin_1',
    createdAt: '2026-12-01T00:00:00Z'
  };
  state.rtdbRoot.usernames.owner = {
    uid,
    email: 'owner@mafia.test'
  };
  state.rtdbRoot.teamMembers.legacy_admin_1 = {
    id: 'legacy_admin_1',
    authUid: uid,
    username: 'owner',
    email: 'owner@mafia.test',
    name: 'Workshop Owner',
    role: 'admin',
    active: true
  };
  return uid;
}

describe('Phase 6 / 6.1 — Registration, Atomic Claiming, Privacy & Auth Rollback', () => {
  beforeEach(() => {
    localStorage.clear();
    resetHarness();
    resetDbStateForTests();
    resetLoginViewForTests();
    resetLoginAttempts();
    setTestSessionUser(null);
  });

  it('registers atomically without unauthenticated /usernames pre-reads and rolls back duplicate Auth users', async () => {
    const res = await registerAccount({
      fullName: 'Rahul Sharma',
      username: 'Rahul_Sharma',
      email: 'Rahul@Example.COM',
      password: 'StrongPassword9!',
      confirmPassword: 'StrongPassword9!'
    });

    // Zero unauthenticated RTDB pre-reads of usernames/
    expect(state.cloudGetPathCalls.some(p => String(p).startsWith('usernames/'))).toBe(false);

    expect(res.status).toBe('pending');
    expect(getCurrentUser()).toBeNull();
    expect(getCurrentAccountState()?.status).toBe('pending');

    const uid = res.account.uid;
    expect(state.rtdbRoot.users[uid].status).toBe('pending');
    expect(state.rtdbRoot.users[uid].role).toBeUndefined();
    expect(state.rtdbRoot.users[uid].password).toBeUndefined();
    expect(state.rtdbRoot.usernames.rahul_sharma).toEqual({ uid, email: 'rahul@example.com' });
    expect(state.rtdbRoot.registrationRequests[uid].status).toBe('pending');

    // Duplicate username attempt fails atomically on write & cleans up Auth account
    let dupErr = null;
    try {
      await registerAccount({
        fullName: 'Rahul Second',
        username: 'RAHUL_SHARMA',
        email: 'rahul2@example.com',
        password: 'Password123!',
        confirmPassword: 'Password123!'
      });
    } catch (e) {
      dupErr = e;
    }
    expect(dupErr).toBeInstanceOf(Error);
    expect(dupErr.message).toMatch(/already be in use|already in use|taken/i);
    expect(state.authAccounts.has('rahul2@example.com')).toBe(false);
    expect(state.deletedAuthUids.length).toBeGreaterThan(0);

    await expect(registerAccount({
      fullName: 'Dot User',
      username: 'rahul.sharma',
      email: 'dot@example.com',
      password: 'Password123!',
      confirmPassword: 'Password123!'
    })).rejects.toThrow(/lowercase letters, numbers/i);

    await expect(registerAccount({
      fullName: 'Mismatch User',
      username: 'mismatch_user',
      email: 'mis@example.com',
      password: 'Password123!',
      confirmPassword: 'DifferentPassword1!'
    })).rejects.toThrow(/do not match/i);
  });

  it('never leaks unauthenticated RTDB /usernames when resolver backend is unset, while supporting trusted backend + native email login', async () => {
    seedAdminAccount();
    state.usernameResolverConfigured = false;

    // Username sign-in without Cloud Function lookup throws exact Spark notice without querying RTDB
    await expect(signInWithIdentifier('owner', 'AdminPassword123!')).rejects.toThrow(
      'Username login is temporarily unavailable. Please sign in using your email address.'
    );
    await expect(requestPasswordReset('owner')).rejects.toThrow(/email address/i);
    expect(state.cloudGetPathCalls.some(p => String(p).startsWith('usernames/'))).toBe(false);

    // Email sign-in works natively with zero username lookup dependency
    const emailLogin = await signInWithIdentifier('owner@mafia.test', 'AdminPassword123!');
    expect(emailLogin.status).toBe('approved');
    expect(isAdmin()).toBe(true);
  });
});

describe('Phase 6 / 6.1 — Approval Workflow, Concurrency Guards, Offline Auth Meta & Audit Logs', () => {
  beforeEach(() => {
    localStorage.clear();
    resetHarness();
    resetDbStateForTests();
    resetLoginViewForTests();
    resetLoginAttempts();
    setTestSessionUser(null);
  });

  it('saves _authMeta with (uid, profile) for offline restoration and handles email/backend username sign-in', async () => {
    seedAdminAccount();

    const reg = await registerAccount({
      fullName: 'Priya Nair',
      username: 'priya_nair',
      email: 'priya@mafia.test',
      password: 'PriyaPass99!',
      confirmPassword: 'PriyaPass99!'
    });
    const priyaUid = reg.account.uid;

    const pendingSignIn = await signInWithIdentifier('priya@mafia.test', 'PriyaPass99!');
    expect(pendingSignIn.status).toBe('pending');
    expect(getCurrentUser()).toBeNull();
    // Unapproved user must NOT persist _authMeta
    expect(await loadAuthMeta(priyaUid)).toBeNull();

    // Pending user cannot self-approve
    await expect(approveAccount({ targetUid: priyaUid, role: 'admin' })).rejects.toThrow(/Unauthorized/i);

    // Admin signs in and approves Priya atomically
    await signInWithIdentifier('owner@mafia.test', 'AdminPassword123!');
    await approveAccount({
      targetUid: priyaUid,
      role: 'worker',
      specialty: 'CAD & Reports',
      note: 'Verified workshop intern',
      expectedStatus: 'pending'
    });

    // Reject linking another account onto an already-linked teamMember
    const reg2 = await registerAccount({
      fullName: 'Rohan Das',
      username: 'rohan_das',
      email: 'rohan@mafia.test',
      password: 'RohanPass99!',
      confirmPassword: 'RohanPass99!'
    });
    await signInWithIdentifier('owner@mafia.test', 'AdminPassword123!');
    await expect(approveAccount({
      targetUid: reg2.account.uid,
      role: 'worker',
      linkTeamMemberId: priyaUid
    })).rejects.toThrow(/already linked/i);

    // Stale concurrency guard rejects outdated expectedStatus
    await expect(approveAccount({
      targetUid: priyaUid,
      role: 'worker',
      expectedStatus: 'pending'
    })).rejects.toThrow(/Concurrent update/i);

    await logout();

    // Approved worker signs in via username backend resolver -> _authMeta saved accurately
    await signInWithIdentifier('PRIYA_NAIR', 'PriyaPass99!');
    expect(isWorker()).toBe(true);
    const savedMeta = await loadAuthMeta(priyaUid);
    expect(savedMeta?.uid).toBe(priyaUid);
    expect(savedMeta?.role).toBe('worker');
    expect(savedMeta?.status).toBe('approved');

    // Offline reload with unreachable cloud restores ONLY matching approved _authMeta cleanly
    state.cloudOnline = false;
    setTestSessionUser(null);
    resetDbStateForTests();
    const offlineRestored = await initAuthSession();
    expect(offlineRestored.status).toBe('approved');
    expect(offlineRestored.user?.uid).toBe(priyaUid);
    expect(offlineRestored.user?.cachedOffline).toBe(true);

    // Reset password via configured backend
    state.cloudOnline = true;
    const resetRes = await requestPasswordReset('priya_nair');
    expect(resetRes.sent).toBe(true);
    expect(state.resetEmailsSent).toContain('priya@mafia.test');
  });

  it('prevents last-admin disable/demote, hides rejection notes, and leaves teamMembers untouched on atomic write failure', async () => {
    seedAdminAccount();
    const reg = await registerAccount({
      fullName: 'Vikram Dev',
      username: 'vikram_dev',
      email: 'vikram@mafia.test',
      password: 'VikramPass1!',
      confirmPassword: 'VikramPass1!'
    });
    const vikramUid = reg.account.uid;

    // Only 1 approved admin exists (uid_admin_owner) -> self guards block disabling/demoting
    await signInWithIdentifier('owner@mafia.test', 'AdminPassword123!');
    await expect(disableAccount({ targetUid: 'uid_admin_owner' })).rejects.toThrow(/cannot disable/i);
    await expect(changeAccountRole({ targetUid: 'uid_admin_owner', newRole: 'worker' })).rejects.toThrow(/cannot demote/i);

    // Simulate cloudUpdatePaths error during approval -> teamMembers MUST NOT be pre-mutated
    state.failAtomicRtdbWrite = true;
    await expect(approveAccount({ targetUid: vikramUid, role: 'worker' })).rejects.toThrow(/PERMISSION_DENIED/i);
    expect(state.rtdbRoot.teamMembers[vikramUid]).toBeUndefined();
    state.failAtomicRtdbWrite = false;

    // Reject Vikram with internal note
    await rejectAccount({
      targetUid: vikramUid,
      note: 'CONFIDENTIAL HR NOTE: Duplicate unverified ID',
      expectedStatus: 'pending'
    });
    expect(state.rtdbRoot.users[vikramUid].rejectionNote).toBeUndefined();

    await logout();
    const rejSignIn = await signInWithIdentifier('vikram@mafia.test', 'VikramPass1!');
    expect(rejSignIn.status).toBe('rejected');
    expect(renderLoginPage(getCurrentAccountState())).not.toContain('CONFIDENTIAL HR NOTE');

    // Reactivate -> Disable -> Confirm access revoked
    await signInWithIdentifier('owner@mafia.test', 'AdminPassword123!');
    await reactivateAccount({ targetUid: vikramUid, role: 'worker', expectedStatus: 'rejected' });
    await disableAccount({ targetUid: vikramUid, note: 'Departed', expectedStatus: 'approved' });
    await logout();

    const disabledRes = await signInWithIdentifier('vikram@mafia.test', 'VikramPass1!');
    expect(disabledRes.status).toBe('disabled');
    expect(getCurrentUser()).toBeNull();
  });
});

describe('Phase 6 / 6.1 — Cross-User Cache Isolation, Queue Scoping, Auth UI & Clean-Start Preservation', () => {
  beforeEach(() => {
    localStorage.clear();
    resetHarness();
    resetDbStateForTests();
    resetLoginViewForTests();
    resetLoginAttempts();
    setTestSessionUser(null);
  });

  it('isolates cached IndexedDB stores & offline _syncQueue mutations per UID across account switches', async () => {
    seedAdminAccount();
    await signInWithIdentifier('owner@mafia.test', 'AdminPassword123!');

    const regA = await registerAccount({ fullName: 'Worker A', username: 'worker_a', email: 'wa@mafia.test', password: 'PassWord1!', confirmPassword: 'PassWord1!' });
    const regB = await registerAccount({ fullName: 'Worker B', username: 'worker_b', email: 'wb@mafia.test', password: 'PassWord2!', confirmPassword: 'PassWord2!' });

    await signInWithIdentifier('owner@mafia.test', 'AdminPassword123!');
    const uidA = regA.account.uid;
    const uidB = regB.account.uid;
    await approveAccount({ targetUid: uidA, role: 'worker' });
    await approveAccount({ targetUid: uidB, role: 'worker' });

    await initDB();
    await add('workTasks', { id: 'task_a', title: 'Task A', assignedToId: uidA, assignedAuthUid: uidA, status: 'assigned' });
    await add('workTasks', { id: 'task_b', title: 'Task B', assignedToId: uidB, assignedAuthUid: uidB, status: 'assigned' });
    await logout();

    await signInWithIdentifier('wa@mafia.test', 'PassWord1!');
    await initDB();
    expect((await getWorkTasks()).map(t => t.id)).toEqual(['task_a']);
    await expect(updateTaskStatus('task_a', 'completed')).rejects.toThrow(/Unauthorized/i);
    await expect(settleStaffExpense('any_exp')).rejects.toThrow(/Unauthorized/i);

    state.cloudOnline = false;
    await add('staffExpenses', {
      amount: 320,
      category: 'Components',
      expenseType: 'general_overhead',
      description: 'Worker A private wire'
    });
    const queuedEntry = Array.from(getIdbMap('_syncQueue').values())[0];
    expect(queuedEntry.ownerUid).toBe(uidA);

    await logout();
    expect(getIdbMap('workTasks').size).toBe(0);
    expect(getIdbMap('staffExpenses').size).toBe(0);
    expect(getIdbMap('_authMeta').size).toBe(0);

    state.cloudOnline = true;
    await signInWithIdentifier('wb@mafia.test', 'PassWord2!');
    await initDB();
    expect((await getWorkTasks()).map(t => t.id)).toEqual(['task_b']);
    expect(await getAll('staffExpenses')).toEqual([]);
    expect(await flushOfflineQueue()).toBe(0);
    expect(Object.keys(state.rtdbRoot.staffExpenses)).toHaveLength(0);
  });

  it('renders auth portal password toggles, strength meter, Team Access requests & preserves 518-item catalog', async () => {
    seedAdminAccount();
    document.body.innerHTML = `
      <div id="toast-container"></div>
      <div id="modal-overlay" class="hidden"><div id="modal-container"></div></div>
      <div id="login-overlay-root"></div>
      <div id="app" style="display:none;"><div id="page-container"></div></div>
    `;

    const overlay = document.getElementById('login-overlay-root');
    overlay.innerHTML = renderLoginPage(null);
    initLoginPage();

    const pwInput = document.getElementById('auth-signin-password');
    overlay.querySelector('[data-toggle-password="auth-signin-password"]').click();
    expect(pwInput.getAttribute('type')).toBe('text');

    overlay.querySelector('[data-auth-tab="signup"]').click();
    const signupPw = document.getElementById('auth-signup-password');
    signupPw.value = 'SuperStrong99!';
    signupPw.dispatchEvent(new Event('input', { bubbles: true }));
    expect(document.getElementById('auth-pw-strength-label').textContent).toContain('Strong');

    const reg = await registerAccount({
      fullName: 'Neha Singh',
      username: 'neha_singh',
      email: 'neha@mafia.test',
      password: 'NehaPassword9!',
      confirmPassword: 'NehaPassword9!'
    });
    expect(reg.verificationEmailSent).toBe(true);
    expect(state.verificationEmailsSent).toContain('neha@mafia.test');

    // Seed legacy team member containing all legacy credential fields to verify complete stripping on link
    state.rtdbRoot.teamMembers['99'] = {
      id: 99,
      name: 'Legacy Neha',
      role: 'worker',
      pin: '1234',
      pinHash: 'legacyhash',
      pinSalt: 'legacysalt',
      password: 'plainpassword',
      passwordHash: 'pwhash'
    };

    await signInWithIdentifier('owner@mafia.test', 'AdminPassword123!');

    const mgmt = await loadAdminAccountManagementData();
    expect(mgmt.accounts.some(a => a.uid === reg.account.uid && a.status === 'pending' && a.emailVerified === false)).toBe(true);

    document.getElementById('page-container').innerHTML = renderTeamPage();
    await initTeamPage();
    const reqHtml = document.getElementById('account-requests-tbody').innerHTML;
    expect(reqHtml).toContain('Neha Singh');
    expect(reqHtml).toContain('Unverified Email');
    expect(reqHtml).not.toContain('NehaPassword9!');

    // Opening Approve modal for unverified applicant requires identity confirmation checkbox
    const approveBtn = document.querySelector(`.acct-action-btn[data-action="approve"][data-uid="${reg.account.uid}"]`);
    approveBtn.click();
    const identityCheckbox = document.getElementById('chk-confirm-email-identity');
    expect(identityCheckbox).toBeTruthy();
    expect(identityCheckbox.required).toBe(true);
    document.getElementById('modal-cancel').click();

    await approveAccount({ targetUid: reg.account.uid, role: 'worker', linkTeamMemberId: 99, expectedStatus: 'pending' });
    const linkedMember = state.rtdbRoot.teamMembers['99'];
    expect(linkedMember.authUid).toBe(reg.account.uid);
    expect(linkedMember).not.toHaveProperty('pin');
    expect(linkedMember).not.toHaveProperty('pinHash');
    expect(linkedMember).not.toHaveProperty('pinSalt');
    expect(linkedMember).not.toHaveProperty('password');
    expect(linkedMember).not.toHaveProperty('passwordHash');

    // Disable, Reject, Reactivate, Role Change preserve authProvider + emailVerified & clean legacy credentials (F7E-LOW-01 / LOW-03)
    const uidGoogleMeta = 'uid_google_meta_user';
    state.rtdbRoot.users[uidGoogleMeta] = {
      uid: uidGoogleMeta,
      email: 'gmeta@gmail.com',
      username: 'g_meta_user',
      fullName: 'Google Meta User',
      authProvider: 'google.com',
      emailVerified: true,
      status: 'pending',
      createdAt: '2026-12-01T00:00:00.000Z'
    };
    state.rtdbRoot.registrationRequests[uidGoogleMeta] = { ...state.rtdbRoot.users[uidGoogleMeta] };

    const uidVerifiedPw = 'uid_pw_verified_user';
    state.rtdbRoot.users[uidVerifiedPw] = {
      uid: uidVerifiedPw,
      email: 'pwverified@mafia.test',
      username: 'pw_verified',
      fullName: 'Verified Pw User',
      authProvider: 'password',
      emailVerified: true,
      status: 'pending',
      createdAt: '2026-12-01T00:00:00.000Z'
    };
    state.rtdbRoot.registrationRequests[uidVerifiedPw] = { ...state.rtdbRoot.users[uidVerifiedPw] };

    await rejectAccount({ targetUid: uidVerifiedPw, note: 'Test reject preserves metadata', expectedStatus: 'pending' });
    expect(state.rtdbRoot.users[uidVerifiedPw].authProvider).toBe('password');
    expect(state.rtdbRoot.users[uidVerifiedPw].emailVerified).toBe(true);
    expect(state.rtdbRoot.registrationRequests[uidVerifiedPw].authProvider).toBe('password');
    expect(state.rtdbRoot.registrationRequests[uidVerifiedPw].emailVerified).toBe(true);

    await approveAccount({ targetUid: uidVerifiedPw, role: 'worker', expectedStatus: 'rejected' });
    expect(state.rtdbRoot.users[uidVerifiedPw].authProvider).toBe('password');
    expect(state.rtdbRoot.users[uidVerifiedPw].emailVerified).toBe(true);

    await approveAccount({ targetUid: uidGoogleMeta, role: 'worker', expectedStatus: 'pending' });
    expect(state.rtdbRoot.users[uidGoogleMeta].authProvider).toBe('google.com');
    expect(state.rtdbRoot.users[uidGoogleMeta].emailVerified).toBe(true);
    expect(state.rtdbRoot.registrationRequests[uidGoogleMeta].authProvider).toBe('google.com');
    expect(state.rtdbRoot.registrationRequests[uidGoogleMeta].emailVerified).toBe(true);

    await changeAccountRole({ targetUid: uidGoogleMeta, newRole: 'admin', expectedStatus: 'approved' });
    expect(state.rtdbRoot.users[uidGoogleMeta].authProvider).toBe('google.com');
    expect(state.rtdbRoot.users[uidGoogleMeta].emailVerified).toBe(true);

    // Seed legacy credential combinations on linked target & unrelated member
    const linkedMemberId = state.rtdbRoot.users[uidGoogleMeta].teamMemberId;
    state.rtdbRoot.teamMembers[String(linkedMemberId)] = {
      ...state.rtdbRoot.teamMembers[String(linkedMemberId)],
      pin: '1111',
      pinHash: 'h1',
      pinSalt: 's1',
      password: 'p1',
      passwordHash: 'ph1'
    };
    state.rtdbRoot.teamMembers['105'] = {
      id: 105,
      name: 'Unrelated Legacy Member',
      role: 'worker',
      specialty: 'Untouched',
      pin: '9999',
      pinSalt: 'untouched_salt'
    };
    state.rtdbRoot.teamMembers['107'] = {
      id: 107,
      name: 'Edited Roster Member',
      username: 'edited_roster',
      role: 'worker',
      specialty: 'Electronics',
      pinSalt: 'salt_only',
      passwordHash: 'pwhash_only'
    };

    await disableAccount({ targetUid: uidGoogleMeta, expectedStatus: 'approved' });
    expect(state.rtdbRoot.users[uidGoogleMeta].authProvider).toBe('google.com');
    expect(state.rtdbRoot.users[uidGoogleMeta].emailVerified).toBe(true);
    expect(state.rtdbRoot.registrationRequests[uidGoogleMeta].authProvider).toBe('google.com');
    expect(state.rtdbRoot.registrationRequests[uidGoogleMeta].emailVerified).toBe(true);

    for (const credKey of ['pin', 'pinHash', 'pinSalt', 'password', 'passwordHash']) {
      expect(state.rtdbRoot.teamMembers[String(linkedMemberId)]).not.toHaveProperty(credKey);
    }
    // Unrelated team member must remain completely untouched
    expect(state.rtdbRoot.teamMembers['105'].pin).toBe('9999');
    expect(state.rtdbRoot.teamMembers['105'].pinSalt).toBe('untouched_salt');

    await reactivateAccount({ targetUid: uidGoogleMeta, role: 'worker', expectedStatus: 'disabled' });
    expect(state.rtdbRoot.users[uidGoogleMeta].authProvider).toBe('google.com');
    expect(state.rtdbRoot.users[uidGoogleMeta].emailVerified).toBe(true);

    // Editing staff member in Team & Access roster strips partial/all legacy credentials without touching unrelated members
    resetDbStateForTests();
    await initDB(['teamMembers', 'workTasks']);
    await initTeamPage();
    const editBtn107 = document.querySelector('.edit-member-btn[data-id="107"]');
    editBtn107.click();
    const profileForm = document.getElementById('member-profile-form');
    profileForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await vi.waitFor(() => {
      expect(state.rtdbRoot.teamMembers['107'].updatedAt).toBeTruthy();
    });
    expect(state.rtdbRoot.teamMembers['107']).not.toHaveProperty('pinSalt');
    expect(state.rtdbRoot.teamMembers['107']).not.toHaveProperty('passwordHash');
    expect(state.rtdbRoot.teamMembers['105'].pin).toBe('9999');
    expect(stripLegacyTeamCredentials({ id: 1, pin: 'x', password: 'y', pinSalt: 'z' })).toEqual({ id: 1 });

    await recheckCurrentAccountStatus();
    expect(isAdmin()).toBe(true);

    const catalogRaw = JSON.parse(fs.readFileSync(path.resolve('src/data/catalog.json'), 'utf8'));
    expect(catalogRaw).toHaveLength(518);
    expect(catalogRaw[0]).toHaveProperty('wholesale_unit_cost');
    const authSrc = fs.readFileSync(path.resolve('src/auth.js'), 'utf8');
    expect(authSrc).toContain('import.meta).env?.VITEST');
    expect(fs.readFileSync(path.resolve('src/main.js'), 'utf8')).toContain("cloudGetPath('system/freshStart'");

    // Login screen explicitly renders the Spark username-unavailable message when resolver endpoint is absent
    state.usernameResolverConfigured = false;
    await logout();
    overlay.innerHTML = renderLoginPage(null);
    expect(document.getElementById('auth-username-unavailable-notice')?.textContent).toContain(
      'Username login is temporarily unavailable. Please sign in using your email address.'
    );

    // Bootstrap CLI safety preconditions reject browsers, CI, wrong email, unconfirmed calls, and in-repo credentials
    const { assertBootstrapPreconditions } = await import('../scripts/bootstrap-first-admin.mjs');
    expect(() => assertBootstrapPreconditions({ 'confirm-first-admin': true, uid: 'uid_owner_123456' }, {}))
      .toThrow(/browser context/i);
    vi.stubGlobal('window', undefined);
    try {
      expect(() => assertBootstrapPreconditions({ 'confirm-first-admin': true, uid: 'uid_owner_123456' }, { CI: 'true' }))
        .toThrow(/CI \/ GitHub Actions/i);
      expect(() => assertBootstrapPreconditions({ uid: 'uid_owner_123456' }, {}))
        .toThrow(/--confirm-first-admin/i);
      expect(() => assertBootstrapPreconditions(
        { 'confirm-first-admin': true, uid: 'uid_owner_123456', email: 'attacker@example.com' },
        { GOOGLE_APPLICATION_CREDENTIALS: path.resolve('..', 'outside-sa.json') }
      )).toThrow(/Owner email mismatch/i);
      expect(() => assertBootstrapPreconditions(
        { 'confirm-first-admin': true, uid: 'uid_owner_123456', email: 'jagjeetsinghjani3@gmail.com' },
        { GOOGLE_APPLICATION_CREDENTIALS: path.resolve('serviceAccountKey.json') }
      )).toThrow(/inside the repository/i);
      expect(() => assertBootstrapPreconditions(
        { 'confirm-first-admin': true, uid: 'uid_owner_123456', email: 'jagjeetsinghjani3@gmail.com' },
        {
          GOOGLE_APPLICATION_CREDENTIALS: path.resolve('..', 'outside-mafia-cred.json')
        }
      )).toThrow(/does not exist/i);
      const fallbackWinHosts = path.resolve(path.parse(process.cwd()).root, 'Windows', 'System32', 'drivers', 'etc', 'hosts');
      const extTempFile = fs.existsSync(process.execPath) && !path.resolve(process.execPath).startsWith(path.resolve(process.cwd()))
        ? process.execPath
        : fallbackWinHosts;
      if (fs.existsSync(extTempFile)) {
        expect(() => assertBootstrapPreconditions(
          { 'confirm-first-admin': true, uid: 'uid_owner_123456', email: 'jagjeetsinghjani3@gmail.com' },
          {
            GOOGLE_APPLICATION_CREDENTIALS: extTempFile,
            FIREBASE_ADMIN_DIR: path.resolve('node_modules')
          }
        )).toThrow(/FIREBASE_ADMIN_DIR.*inside the repository/i);
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
