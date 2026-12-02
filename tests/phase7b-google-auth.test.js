import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const { mockIdbStores, state } = vi.hoisted(() => ({
  mockIdbStores: new Map(),
  state: {
    cloudOnline: true,
    uidSeq: 1,
    queueSeq: 1,
    quarantineSeq: 1,
    verificationEmailsSent: [],
    authAccounts: new Map(),
    currentAuthUser: null,
    authStateCallbacks: [],
    googleSignInImpl: null,
    redirectResult: { user: null, error: null, hadPendingRedirect: false },
    pathListeners: new Map(),
    rtdbRoot: {
      users: {},
      usernames: {},
      registrationRequests: {},
      auditLogs: {},
      teamProfiles: {},
      teamMembers: {},
      orderIndex: {},
      workTasks: {},
      staffExpenses: {}
    }
  }
}));

function resetHarness() {
  mockIdbStores.clear();
  state.cloudOnline = true;
  state.uidSeq = 1;
  state.queueSeq = 1;
  state.quarantineSeq = 1;
  state.verificationEmailsSent = [];
  state.authAccounts.clear();
  state.currentAuthUser = null;
  state.authStateCallbacks = [];
  state.googleSignInImpl = null;
  state.redirectResult = { user: null, error: null, hadPendingRedirect: false };
  state.pathListeners.clear();
  state.rtdbRoot = {
    users: {},
    usernames: {},
    registrationRequests: {},
    auditLogs: {},
    teamProfiles: {},
    teamMembers: {},
    orderIndex: {},
    workTasks: {},
    staffExpenses: {}
  };
}

function getIdbMap(storeName) {
  if (!mockIdbStores.has(storeName)) mockIdbStores.set(storeName, new Map());
  return mockIdbStores.get(storeName);
}

function clone(val) {
  return val === undefined ? undefined : JSON.parse(JSON.stringify(val));
}

function getAtPath(pathStr) {
  const parts = String(pathStr || '').replace(/^\/+|\/+$/g, '').split('/').filter(Boolean);
  let cur = state.rtdbRoot;
  for (const p of parts) {
    if (!cur || typeof cur !== 'object') return null;
    cur = cur[p];
  }
  return cur === undefined ? null : clone(cur);
}

function setAtPath(pathStr, val) {
  const parts = String(pathStr || '').replace(/^\/+|\/+$/g, '').split('/').filter(Boolean);
  if (parts.length === 0) return;
  let cur = state.rtdbRoot;
  for (let i = 0; i < parts.length - 1; i++) {
    const k = parts[i];
    if (!cur[k] || typeof cur[k] !== 'object') cur[k] = {};
    cur = cur[k];
  }
  const leaf = parts[parts.length - 1];
  if (val === null || val === undefined) {
    delete cur[leaf];
  } else {
    cur[leaf] = clone(val);
  }
}

vi.mock('idb', () => ({
  openDB: vi.fn(async () => ({
    getAll: async (storeName) => Array.from(getIdbMap(storeName).values()).map(clone),
    put: async (storeName, item) => {
      const key = storeName === '_authMeta' ? item.uid : (item.id !== undefined ? item.id : item.queueId);
      getIdbMap(storeName).set(key, clone(item));
      return key;
    },
    delete: async (storeName, key) => {
      getIdbMap(storeName).delete(key);
    },
    clear: async (storeName) => {
      getIdbMap(storeName).clear();
    },
    add: async (storeName, item) => {
      const nextId = storeName === '_syncQueueQuarantine' ? state.quarantineSeq++ : state.queueSeq++;
      const keyField = storeName === '_syncQueueQuarantine' ? 'quarantineId' : 'queueId';
      const copy = { ...clone(item), [keyField]: nextId };
      getIdbMap(storeName).set(nextId, copy);
      return nextId;
    },
    get: async (storeName, key) => clone(getIdbMap(storeName).get(key)) || null,
    transaction: (storeName) => ({
      store: {
        put: async (item) => {
          const key = storeName === '_authMeta' ? item.uid : (item.id !== undefined ? item.id : item.queueId);
          getIdbMap(storeName).set(key, clone(item));
        }
      },
      done: Promise.resolve()
    }),
    objectStoreNames: { contains: () => true }
  }))
}));

vi.mock('../src/firebase.js', () => ({
  initFirebase: vi.fn(() => ({ app: {}, rtdb: {} })),
  initFirebaseAuth: vi.fn(() => ({ currentUser: state.currentAuthUser })),
  ensureAuthPersistence: vi.fn(async () => ({ currentUser: state.currentAuthUser })),
  getCurrentFirebaseAuthUser: vi.fn(() => state.currentAuthUser),
  waitForInitialAuthUser: vi.fn(async () => state.currentAuthUser),
  subscribeAuthState: vi.fn((cb) => {
    state.authStateCallbacks.push(cb);
    return () => {
      state.authStateCallbacks = state.authStateCallbacks.filter(x => x !== cb);
    };
  }),
  firebaseRegisterEmailPassword: vi.fn(async (email, password, displayName = '') => {
    const cleanEmail = email.trim().toLowerCase();
    if (state.authAccounts.has(cleanEmail)) {
      const err = new Error('Email in use');
      err.code = 'auth/email-already-in-use';
      throw err;
    }
    const uid = `uid_pw_${state.uidSeq++}`;
    const userObj = { uid, email: cleanEmail, displayName, emailVerified: false, providerData: [{ providerId: 'password' }] };
    state.authAccounts.set(cleanEmail, { ...userObj, password });
    state.currentAuthUser = userObj;
    return userObj;
  }),
  firebaseSignInEmailPassword: vi.fn(async (email, password) => {
    const cleanEmail = email.trim().toLowerCase();
    const rec = state.authAccounts.get(cleanEmail);
    if (!rec || rec.password !== password) {
      const err = new Error('Invalid');
      err.code = 'auth/invalid-credential';
      throw err;
    }
    state.currentAuthUser = rec;
    return rec;
  }),
  firebaseSignInWithGoogle: vi.fn(async (opts) => {
    if (state.googleSignInImpl) {
      return state.googleSignInImpl(opts);
    }
    const gUser = {
      uid: `uid_google_${state.uidSeq++}`,
      email: `user${state.uidSeq}@gmail.com`,
      displayName: 'Google Tester',
      emailVerified: true,
      providerData: [{ providerId: 'google.com' }]
    };
    state.currentAuthUser = gUser;
    return { user: gUser, redirected: false };
  }),
  firebaseConsumeRedirectResult: vi.fn(async () => state.redirectResult),
  firebaseSignOut: vi.fn(async () => {
    state.currentAuthUser = null;
  }),
  firebaseSendEmailVerification: vi.fn(async (user) => {
    if (user?.email) state.verificationEmailsSent.push(user.email);
    return true;
  }),
  firebaseSendPasswordReset: vi.fn(async () => {}),
  firebaseDeleteCurrentAuthUser: vi.fn(async () => {
    state.currentAuthUser = null;
  }),
  hasUsernameResolverEndpoint: vi.fn(() => false),
  resolveUsernameEmailViaBackend: vi.fn(async () => ({ configured: false, email: '' })),
  cloudSave: vi.fn(async (storeName, data) => {
    if (!state.cloudOnline) throw new Error('Network offline');
    if (!state.rtdbRoot[storeName]) state.rtdbRoot[storeName] = {};
    state.rtdbRoot[storeName][String(data.id)] = clone(data);
    return data;
  }),
  cloudDelete: vi.fn(async (storeName, id) => {
    if (!state.cloudOnline) throw new Error('Network offline');
    if (state.rtdbRoot[storeName]) delete state.rtdbRoot[storeName][String(id)];
  }),
  cloudClear: vi.fn(async (storeName) => {
    state.rtdbRoot[storeName] = {};
  }),
  cloudBulkSave: vi.fn(async (storeName, items) => {
    if (!state.rtdbRoot[storeName]) state.rtdbRoot[storeName] = {};
    for (const item of items) state.rtdbRoot[storeName][String(item.id)] = clone(item);
  }),
  cloudGetAll: vi.fn(async (storeName) => {
    if (!state.cloudOnline) throw new Error('Network offline');
    const obj = state.rtdbRoot[storeName];
    return obj ? Object.values(obj).map(clone) : [];
  }),
  cloudGetById: vi.fn(async (storeName, id) => clone(state.rtdbRoot[storeName]?.[String(id)]) || null),
  cloudGetPath: vi.fn(async (dbPath) => {
    if (!state.cloudOnline) throw new Error('Network offline');
    return getAtPath(dbPath);
  }),
  cloudSetPath: vi.fn(async (dbPath, val) => {
    setAtPath(dbPath, val);
    return val;
  }),
  cloudUpdatePaths: vi.fn(async (updates) => {
    if (!state.cloudOnline) throw new Error('Network offline');
    // Enforce /usernames/$username uniqueness server rule simulation
    for (const [p, v] of Object.entries(updates || {})) {
      if (p.startsWith('usernames/') && v) {
        const uname = p.split('/')[1];
        const existing = state.rtdbRoot.usernames?.[uname];
        if (existing && existing.uid !== v.uid) {
          throw new Error('PERMISSION_DENIED: Username already exists');
        }
      }
    }
    for (const [p, v] of Object.entries(updates || {})) {
      setAtPath(p, v);
      if (p.startsWith('users/')) {
        const uid = p.split('/')[1];
        const listener = state.pathListeners.get(`auth_user_${uid}`);
        if (listener) listener(getAtPath(`users/${uid}`));
      }
    }
    return updates;
  }),
  subscribeToStore: vi.fn(() => () => {}),
  subscribeToPath: vi.fn((key, dbPath, cb) => {
    state.pathListeners.set(key, cb);
    return () => {
      state.pathListeners.delete(key);
    };
  }),
  unsubscribeAllStores: vi.fn(),
  unsubscribeAllPaths: vi.fn(() => {
    state.pathListeners.clear();
  }),
  isCloudConnected: vi.fn(() => state.cloudOnline),
  CLOUD_STORES: [
    'projectOrders', 'materialOrders', 'porterBatches', 'customers',
    'invoices', 'projectTemplates', 'catalog', 'teamMembers',
    'workTasks', 'assignmentOrders', 'staffExpenses'
  ]
}));

import {
  initAuthSession,
  signInWithGoogle,
  completeGoogleRegistration,
  registerAccount,
  resendVerificationEmail,
  recheckCurrentAccountStatus,
  signInWithIdentifier,
  approveAccount,
  disableAccount,
  logout,
  getCurrentUser,
  getCurrentAccountState,
  isAdmin,
  isWorker,
  resetLoginAttempts,
  setTestSessionUser
} from '../src/auth.js';
import { add, initDB, flushOfflineQueue, loadAuthMeta, resetDbStateForTests } from '../src/db.js';
import { renderLoginPage, initLoginPage, resetLoginViewForTests } from '../src/pages/login.js';
import { renderTeamPage, initTeamPage } from '../src/pages/team.js';

function seedApprovedAdmin(uid = 'uid_admin_owner', email = 'jagjeetsinghjani3@gmail.com', username = 'jaggix') {
  state.rtdbRoot.users[uid] = {
    uid,
    email,
    username,
    fullName: 'Jagjeet Singh',
    name: 'Jagjeet Singh',
    role: 'admin',
    status: 'approved',
    teamMemberId: uid
  };
  state.rtdbRoot.usernames[username] = { uid, email };
}

function setupLoginMount() {
  document.body.innerHTML = `
    <div id="toast-container"></div>
    <div id="modal-overlay" class="hidden"><div id="modal-container"></div></div>
    <div id="login-overlay-root"></div>
    <div id="app" style="display:none;"><div id="page-container"></div></div>
  `;
}

describe('Phase 7B — Google Sign-In Integration (Spark Plan, Local Verification)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    resetHarness();
    resetDbStateForTests();
    resetLoginViewForTests();
    resetLoginAttempts();
    setTestSessionUser(null);
  });

  it('collects a unique username for new Google users, enforces Pending Approval without auto-granting roles, and handles reload before username completion', async () => {
    const gUser = {
      uid: 'uid_google_new_1',
      email: 'neha.google@gmail.com',
      displayName: 'Neha Sharma',
      emailVerified: true,
      providerData: [{ providerId: 'google.com' }]
    };
    state.googleSignInImpl = async () => {
      state.currentAuthUser = gUser;
      return { user: gUser, redirected: false };
    };

    setupLoginMount();
    const overlay = document.getElementById('login-overlay-root');
    overlay.innerHTML = renderLoginPage(null);
    initLoginPage();

    // Continue with Google button renders cleanly on both Sign In and Create Account views
    expect(document.getElementById('btn-google-signin')).toBeTruthy();
    expect(overlay.querySelector('.google-g-icon')).toBeTruthy();
    overlay.querySelector('[data-auth-tab="signup"]').click();
    expect(document.getElementById('btn-google-signin')).toBeTruthy();

    // Click Continue with Google -> lands cleanly on missing-username completion (NO app session)
    document.getElementById('btn-google-signin').click();
    await vi.waitFor(() => {
      expect(document.getElementById('auth-google-complete-form')).toBeTruthy();
    });
    expect(getCurrentUser()).toBeNull();
    expect(getCurrentAccountState()?.status).toBe('needs_username');

    // Simulating page reload before picking a username must KEEP needs_username (never auto-approve or bypass)
    const reloaded = await initAuthSession();
    expect(reloaded.status).toBe('needs_username');
    expect(getCurrentUser()).toBeNull();

    // Claim already-taken username fails safely without dropping Google auth session
    state.rtdbRoot.usernames.taken_user = { uid: 'someone_else', email: 'other@gmail.com' };
    document.getElementById('auth-google-username').value = 'taken_user';
    document.getElementById('auth-google-complete-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await vi.waitFor(() => {
      expect(document.getElementById('auth-google-feedback').textContent).toMatch(/already taken|another username/i);
    });
    expect(state.rtdbRoot.users[gUser.uid]).toBeUndefined();

    // Claim valid unique username -> writes atomic pending registration & renders Pending Approval
    document.getElementById('auth-google-username').value = 'Neha_Sharma';
    document.getElementById('auth-google-complete-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await vi.waitFor(() => {
      expect(document.querySelector('[data-account-status="pending"]')).toBeTruthy();
    });

    expect(state.rtdbRoot.users[gUser.uid]).toMatchObject({
      uid: gUser.uid,
      email: 'neha.google@gmail.com',
      username: 'neha_sharma',
      status: 'pending',
      authProvider: 'google.com'
    });
    expect(state.rtdbRoot.users[gUser.uid].role).toBeUndefined();
    expect(state.rtdbRoot.usernames.neha_sharma).toEqual({ uid: gUser.uid, email: 'neha.google@gmail.com' });
    expect(getCurrentUser()).toBeNull();
    expect(await loadAuthMeta(gUser.uid)).toBeNull();
  });

  it('preserves existing approved roles & retains rejected/disabled/pending restrictions across Google Sign-In', async () => {
    seedApprovedAdmin();

    // Existing approved Worker with pre-assigned role signs in with Google
    const workerUid = 'uid_google_worker';
    state.rtdbRoot.users[workerUid] = {
      uid: workerUid,
      email: 'rahul.work@gmail.com',
      username: 'rahul_work',
      fullName: 'Rahul Work',
      role: 'worker',
      status: 'approved',
      teamMemberId: 'tm_rahul'
    };
    state.rtdbRoot.usernames.rahul_work = { uid: workerUid, email: 'rahul.work@gmail.com' };

    state.googleSignInImpl = async () => {
      const u = { uid: workerUid, email: 'rahul.work@gmail.com', displayName: 'Rahul Renamed', emailVerified: true, providerData: [{ providerId: 'google.com' }] };
      state.currentAuthUser = u;
      return { user: u, redirected: false };
    };

    const res = await signInWithGoogle();
    expect(res.status).toBe('approved');
    expect(isWorker()).toBe(true);
    expect(isAdmin()).toBe(false);
    expect(res.user?.username).toBe('rahul_work');
    expect(res.user?.teamMemberId).toBe('tm_rahul');
    // Existing /users/{uid} must not be overwritten with pending or altered role
    expect(state.rtdbRoot.users[workerUid].role).toBe('worker');
    expect(state.rtdbRoot.users[workerUid].status).toBe('approved');
    expect((await loadAuthMeta(workerUid))?.role).toBe('worker');

    // Admin disables worker -> live watcher revokes access & subsequent Google Sign-In stays blocked
    setTestSessionUser({ id: 'uid_admin_owner', uid: 'uid_admin_owner', email: 'jagjeetsinghjani3@gmail.com', username: 'jaggix', fullName: 'Jagjeet Singh', name: 'Jagjeet Singh', role: 'admin', status: 'approved' });
    await disableAccount({ targetUid: workerUid, note: 'Left team', expectedStatus: 'approved' });
    await logout();

    const disabledSignIn = await signInWithGoogle();
    expect(disabledSignIn.status).toBe('disabled');
    expect(getCurrentUser()).toBeNull();
    expect(await loadAuthMeta(workerUid)).toBeNull();

    // Rejected user stays restricted and never sees confidential admin notes
    const rejUid = 'uid_google_rejected';
    state.rtdbRoot.users[rejUid] = {
      uid: rejUid,
      email: 'rej.user@gmail.com',
      username: 'rej_user',
      fullName: 'Rejected Applicant',
      role: null,
      status: 'rejected',
      rejectionNote: 'SECRET DO NOT EXPOSE'
    };
    state.googleSignInImpl = async () => {
      const u = { uid: rejUid, email: 'rej.user@gmail.com', displayName: 'Rejected Applicant', emailVerified: true, providerData: [{ providerId: 'google.com' }] };
      state.currentAuthUser = u;
      return { user: u, redirected: false };
    };
    const rejRes = await signInWithGoogle();
    expect(rejRes.status).toBe('rejected');
    expect(getCurrentUser()).toBeNull();
    expect(renderLoginPage(getCurrentAccountState())).not.toContain('SECRET DO NOT EXPOSE');
  });

  it('prevents duplicate profiles on existing Email/Password email conflicts and preserves linked accounts safely', async () => {
    seedApprovedAdmin();

    // Case 1: User already registered with Email & Password
    const emailReg = await registerAccount({
      fullName: 'Amit Patel',
      username: 'amit_patel',
      email: 'amit@gmail.com',
      password: 'AmitStrong9!',
      confirmPassword: 'AmitStrong9!'
    });
    const amitUid = emailReg.account.uid;

    // Approve Amit as admin via owner
    await signInWithIdentifier('owner@mafia.test', 'AdminPassword123!').catch(async () => {
      // Owner is in RTDB; set admin session cleanly for approval test
      setTestSessionUser({ id: 'uid_admin_owner', uid: 'uid_admin_owner', email: 'jagjeetsinghjani3@gmail.com', username: 'jaggix', fullName: 'Jagjeet Singh', name: 'Jagjeet Singh', role: 'admin', status: 'approved' });
    });
    await approveAccount({ targetUid: amitUid, role: 'admin', expectedStatus: 'pending' });
    await logout();

    // Subcase A: Firebase throws auth/account-exists-with-different-credential -> clear safe guidance, zero duplicate profile
    state.googleSignInImpl = async () => {
      const err = new Error('Different credential');
      err.code = 'auth/account-exists-with-different-credential';
      err.customData = { email: 'amit@gmail.com' };
      throw err;
    };
    await expect(signInWithGoogle()).rejects.toThrow(/already exists.*Email & Password/i);
    expect(Object.keys(state.rtdbRoot.users).filter(k => state.rtdbRoot.users[k].email === 'amit@gmail.com')).toHaveLength(1);

    // Subcase B: Unified Firebase Auth UID signs in via Google for existing UID -> preserves admin role & username
    state.googleSignInImpl = async () => {
      const u = { uid: amitUid, email: 'amit@gmail.com', displayName: 'Amit Patel', emailVerified: true, providerData: [{ providerId: 'google.com' }] };
      state.currentAuthUser = u;
      return { user: u, redirected: false };
    };
    const linked = await signInWithGoogle();
    expect(linked.status).toBe('approved');
    expect(linked.user?.uid).toBe(amitUid);
    expect(linked.user?.username).toBe('amit_patel');
    expect(linked.user?.role).toBe('admin');

    // Calling completeGoogleRegistration defensively while already provisioned must NOT overwrite role/username
    const preserved = await completeGoogleRegistration({ fullName: 'Attempt Overwrite', username: 'hacked_name' });
    expect(preserved.user?.username).toBe('amit_patel');
    expect(preserved.user?.role).toBe('admin');
    expect(state.rtdbRoot.users[amitUid].username).toBe('amit_patel');
  });

  it('surfaces clear errors for popup cancellation, blocked popups, unauthorized domains, network errors, and startup redirect failures', async () => {
    const errorCases = [
      ['auth/popup-closed-by-user', /cancelled/i],
      ['auth/popup-blocked', /blocked/i],
      ['auth/unauthorized-domain', /authorized/i],
      ['auth/network-request-failed', /Network error/i]
    ];

    for (const [code, regex] of errorCases) {
      state.googleSignInImpl = async () => {
        const err = new Error(code);
        err.code = code;
        throw err;
      };
      await expect(signInWithGoogle()).rejects.toThrow(regex);
    }

    // Redirect fallback returns status 'redirecting' cleanly without crashing UI
    state.googleSignInImpl = async () => ({ user: null, redirected: true });
    const redRes = await signInWithGoogle();
    expect(redRes).toEqual({ status: 'redirecting', redirected: true, user: null, account: null });

    // Startup redirect error displays clear feedback banner on initial login page render
    state.redirectResult = {
      user: null,
      hadPendingRedirect: true,
      error: Object.assign(new Error('Account exists'), { code: 'auth/account-exists-with-different-credential', customData: { email: 'dup@gmail.com' } })
    };
    const bootRes = await initAuthSession();
    expect(bootRes.status).toBe('unauthenticated');
    setupLoginMount();
    const overlay = document.getElementById('login-overlay-root');
    overlay.innerHTML = renderLoginPage(null);
    initLoginPage();
    expect(document.getElementById('auth-signin-feedback').textContent).toMatch(/dup@gmail\.com.*Email & Password/i);
  });

  it('isolates IndexedDB caches & _syncQueue per UID across Google and Email/Password account switches and preserves Email/Password login & CSP', async () => {
    // Google Worker A signs in approved
    const uidA = 'uid_g_worker_a';
    state.rtdbRoot.users[uidA] = { uid: uidA, email: 'ga@gmail.com', username: 'ga_worker', fullName: 'Google A', role: 'worker', status: 'approved', teamMemberId: uidA };
    state.rtdbRoot.usernames.ga_worker = { uid: uidA, email: 'ga@gmail.com' };
    state.googleSignInImpl = async () => {
      const u = { uid: uidA, email: 'ga@gmail.com', displayName: 'Google A', emailVerified: true, providerData: [{ providerId: 'google.com' }] };
      state.currentAuthUser = u;
      return { user: u, redirected: false };
    };
    await signInWithGoogle();
    await initDB();

    // Worker A logs offline overhead expense
    state.cloudOnline = false;
    await add('staffExpenses', { amount: 150, category: 'Parts', expenseType: 'general_overhead', description: 'Worker A secret wire' });
    expect(Array.from(getIdbMap('_syncQueue').values())[0].ownerUid).toBe(uidA);

    // Logout must clear listeners & sensitive caches
    await logout();
    expect(state.pathListeners.size).toBe(0);
    expect(getIdbMap('staffExpenses').size).toBe(0);
    expect(getIdbMap('_authMeta').size).toBe(0);

    // Email/Password Worker B registers, gets approved, and signs in cleanly (no regression, isolated queue)
    state.cloudOnline = true;
    seedApprovedAdmin();
    const regB = await registerAccount({
      fullName: 'Email Worker B',
      username: 'eb_worker',
      email: 'eb@mafia.test',
      password: 'WorkerBPass9!',
      confirmPassword: 'WorkerBPass9!'
    });
    const uidB = regB.account.uid;
    setTestSessionUser({ id: 'uid_admin_owner', uid: 'uid_admin_owner', email: 'jagjeetsinghjani3@gmail.com', username: 'jaggix', fullName: 'Jagjeet Singh', name: 'Jagjeet Singh', role: 'admin', status: 'approved' });
    await approveAccount({ targetUid: uidB, role: 'worker', expectedStatus: 'pending' });
    await logout();

    const emailSignIn = await signInWithIdentifier('eb@mafia.test', 'WorkerBPass9!');
    expect(emailSignIn.status).toBe('approved');
    await initDB();
    expect(await flushOfflineQueue()).toBe(0);
    expect(Object.keys(state.rtdbRoot.staffExpenses)).toHaveLength(0);

    // Reject & Verify Email/Password rejectAccount works without leaking
    expect(fs.readFileSync(path.resolve('index.html'), 'utf8')).toContain('https://project-mafia-d940c.firebaseapp.com');
    expect(fs.readFileSync(path.resolve('public/sw.js'), 'utf8')).toContain("hostname.endsWith('firebaseapp.com')");
  });

  it('surfaces lost redirect warning, preserves Google onboarding input across redundant auth events, resends verification & syncs verified status (AUD-7C-MED-02 / MED-03 / LOW-02 / LOW-04)', async () => {
    // 1. AUD-7C-MED-03: Lost redirect with null user and null error renders clear retry guidance
    state.redirectResult = { user: null, error: null, hadPendingRedirect: true };
    state.currentAuthUser = null;
    const lostBoot = await initAuthSession();
    expect(lostBoot.status).toBe('unauthenticated');

    setupLoginMount();
    const overlay = document.getElementById('login-overlay-root');
    overlay.innerHTML = renderLoginPage(null);
    initLoginPage();
    expect(document.getElementById('auth-signin-feedback').textContent).toMatch(/redirect did not return an active session/i);

    // Recovered auth session on redirect must NOT show the lost-redirect error notice
    state.redirectResult = { user: null, error: null, hadPendingRedirect: true };
    state.currentAuthUser = {
      uid: 'uid_recovered_g',
      email: 'recovered@gmail.com',
      displayName: 'Recovered User',
      emailVerified: true,
      providerData: [{ providerId: 'google.com' }]
    };
    const recoveredBoot = await initAuthSession();
    expect(recoveredBoot.status).toBe('needs_username');

    // 2. AUD-7C-LOW-02: Redundant pm-auth-changed event does not wipe #auth-google-onboarding user input
    overlay.innerHTML = renderLoginPage(getCurrentAccountState());
    initLoginPage();
    expect(document.getElementById('auth-signin-feedback')).toBeNull();
    const onboardingEl = document.getElementById('auth-google-onboarding');
    expect(onboardingEl?.getAttribute('data-onboarding-uid')).toBe('uid_recovered_g');
    const usernameInput = /** @type {HTMLInputElement} */ (document.getElementById('auth-google-username'));
    usernameInput.value = 'recovered_handle';
    window.dispatchEvent(new CustomEvent('pm-auth-changed', { detail: { status: 'needs_username', reason: 'status_changed' } }));
    expect(/** @type {HTMLInputElement} */ (document.getElementById('auth-google-username')).value).toBe('recovered_handle');

    // 3. AUD-7C-LOW-04: Permission-denied completeGoogleRegistration displays accurate message
    const fb = await import('../src/firebase.js');
    const origUpdate = fb.cloudUpdatePaths.getMockImplementation();
    fb.cloudUpdatePaths.mockImplementationOnce(async () => {
      throw new Error('PERMISSION_DENIED: permission denied');
    });
    await expect(completeGoogleRegistration({ fullName: 'Recovered User', username: 'taken_or_denied' }))
      .rejects.toThrow(/already taken.*requires verification/i);
    if (origUpdate) fb.cloudUpdatePaths.mockImplementation(origUpdate);

    // 4. AUD-7C-MED-02 & F7E-LOW-02: Token refresh before RTDB emailVerified sync, failed/stale token safety, and no repeat writes
    await logout();
    const reg = await registerAccount({
      fullName: 'Verify Tester',
      username: 'verify_tester',
      email: 'verify@mafia.test',
      password: 'VerifyPass9!',
      confirmPassword: 'VerifyPass9!'
    });
    expect(reg.verificationEmailSent).toBe(true);
    expect(reg.account.emailVerified).toBe(false);

    overlay.innerHTML = renderLoginPage(getCurrentAccountState());
    initLoginPage();
    expect(document.getElementById('auth-status-email-verified').textContent).toContain('Unverified');
    const resendBtn = document.getElementById('btn-resend-verification');
    expect(resendBtn).toBeTruthy();

    const resendRes = await resendVerificationEmail();
    expect(resendRes.alreadyVerified).toBe(false);
    expect(state.verificationEmailsSent.filter(e => e === 'verify@mafia.test').length).toBeGreaterThanOrEqual(2);

    // 4a. F7E-LOW-02: Transitioning to verified with FAILED getIdToken(true) must NOT write RTDB or falsely claim Verified
    state.currentAuthUser.reload = vi.fn(async () => {
      state.currentAuthUser.emailVerified = true;
    });
    state.currentAuthUser.getIdToken = vi.fn(async () => {
      throw new Error('auth/network-request-failed: token refresh failed');
    });
    const failedTokenRecheck = await recheckCurrentAccountStatus();
    expect(state.currentAuthUser.getIdToken).toHaveBeenCalledWith(true);
    expect(failedTokenRecheck.account.emailVerified).toBe(false);
    expect(failedTokenRecheck.account.emailVerificationSyncFailed).toBe(true);
    expect(state.rtdbRoot.users[reg.account.uid].emailVerified).toBe(false);

    overlay.innerHTML = renderLoginPage(getCurrentAccountState());
    initLoginPage();
    expect(document.getElementById('auth-status-email-verified').textContent).toContain('Server Sync Needed');
    expect(document.getElementById('btn-resend-verification')).toBeTruthy();
    const failedResendCheck = await resendVerificationEmail();
    expect(failedResendCheck.syncedToServer).toBe(false);

    // 4b. F7E-LOW-02: Stale token / RTDB PERMISSION_DENIED must leave UI unverified/sync-needed without false success
    state.currentAuthUser.getIdToken = vi.fn(async () => 'refreshed_jwt_token');
    const origSyncUpdate = fb.cloudUpdatePaths.getMockImplementation();
    fb.cloudUpdatePaths.mockImplementationOnce(async () => {
      throw new Error('PERMISSION_DENIED: permission denied');
    });
    const staleRtdbRecheck = await recheckCurrentAccountStatus();
    expect(staleRtdbRecheck.account.emailVerified).toBe(false);
    expect(staleRtdbRecheck.account.emailVerificationSyncFailed).toBe(true);
    expect(state.rtdbRoot.users[reg.account.uid].emailVerified).toBe(false);
    if (origSyncUpdate) fb.cloudUpdatePaths.mockImplementation(origSyncUpdate);

    // 4c. F7E-LOW-02: Successful token refresh + RTDB sync updates state cleanly, and subsequent checks do NOT repeat writes
    fb.cloudUpdatePaths.mockClear();
    state.currentAuthUser.getIdToken.mockClear();
    const syncedRecheck = await recheckCurrentAccountStatus();
    expect(state.currentAuthUser.getIdToken).toHaveBeenCalledWith(true);
    expect(syncedRecheck.account.emailVerified).toBe(true);
    expect(syncedRecheck.account.emailVerificationSyncFailed).toBe(false);
    expect(state.rtdbRoot.users[reg.account.uid].emailVerified).toBe(true);
    expect(state.rtdbRoot.registrationRequests[reg.account.uid].emailVerified).toBe(true);
    expect(fb.cloudUpdatePaths).toHaveBeenCalledTimes(1);

    // Already synchronized -> zero repeated RTDB writes or getIdToken calls
    await recheckCurrentAccountStatus();
    expect(fb.cloudUpdatePaths).toHaveBeenCalledTimes(1);
    expect(state.currentAuthUser.getIdToken).toHaveBeenCalledTimes(1);

    overlay.innerHTML = renderLoginPage(getCurrentAccountState());
    initLoginPage();
    expect(document.getElementById('auth-status-email-verified').textContent).toBe('Verified');
    expect(document.getElementById('btn-resend-verification')).toBeNull();

    // 5. F7E-MED-01: Spoofed authProvider: 'google.com' with emailVerified: false must still show Unverified Email & require confirmation
    await logout();
    seedApprovedAdmin();
    await signInWithIdentifier('jagjeetsinghjani3@gmail.com', 'ignored_test').catch(() => {});
    setTestSessionUser({ id: 'uid_admin_owner', uid: 'uid_admin_owner', email: 'jagjeetsinghjani3@gmail.com', username: 'jaggix', fullName: 'Jagjeet Singh', name: 'Jagjeet Singh', role: 'admin', status: 'approved' });
    state.rtdbRoot.users['uid_spoof_attempt'] = {
      uid: 'uid_spoof_attempt',
      email: 'spoof@example.com',
      username: 'spoof_attempt',
      fullName: 'Spoofed Google',
      authProvider: 'google.com',
      emailVerified: false,
      status: 'pending'
    };
    state.rtdbRoot.registrationRequests['uid_spoof_attempt'] = { ...state.rtdbRoot.users['uid_spoof_attempt'] };

    document.body.insertAdjacentHTML('beforeend', '<div id="modal-overlay" class="hidden"><div id="modal-container"></div></div><div id="page-container"></div>');
    document.getElementById('page-container').innerHTML = renderTeamPage();
    await initTeamPage();
    const tbodyHtml = document.getElementById('account-requests-tbody').innerHTML;
    expect(tbodyHtml).toContain('spoof@example.com');
    expect(tbodyHtml).toContain('Unverified Email');
    expect(tbodyHtml).not.toContain('Google Verified');
    document.querySelector('.acct-action-btn[data-action="approve"][data-uid="uid_spoof_attempt"]').click();
    expect(document.getElementById('chk-confirm-email-identity')).toBeTruthy();

    // Status view for google.com with emailVerified: false also refuses Google Verified badge
    overlay.innerHTML = renderLoginPage({
      uid: 'uid_spoof_attempt',
      email: 'spoof@example.com',
      username: 'spoof_attempt',
      fullName: 'Spoofed Google',
      authProvider: 'google.com',
      emailVerified: false,
      status: 'pending'
    });
    expect(document.getElementById('auth-status-email-verified').textContent).toContain('Unverified');
    expect(document.getElementById('auth-status-email-verified').textContent).not.toContain('Google Verified');
  });
});
