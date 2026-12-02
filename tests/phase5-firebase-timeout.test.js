import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

let onValueHandlers = [];
let mockGetImpl = () => new Promise(() => {}); // Hung by default
let mockSetImpl = () => new Promise(() => {}); // Hung by default
let mockRemoveImpl = () => new Promise(() => {});
let mockUpdateImpl = () => new Promise(() => {});

vi.mock('firebase/app', () => ({
  initializeApp: vi.fn(() => ({ name: '[DEFAULT]' }))
}));

vi.mock('firebase/database', () => ({
  getDatabase: vi.fn(() => ({ type: 'database' })),
  ref: vi.fn((_db, pathStr) => ({ key: pathStr })),
  get: vi.fn((...args) => mockGetImpl(...args)),
  set: vi.fn((...args) => mockSetImpl(...args)),
  remove: vi.fn((...args) => mockRemoveImpl(...args)),
  update: vi.fn((...args) => mockUpdateImpl(...args)),
  onValue: vi.fn((refObj, cb) => {
    onValueHandlers.push({ path: refObj.key, cb });
    return () => {};
  }),
  goOffline: vi.fn(),
  goOnline: vi.fn()
}));

const appCheckMocks = vi.hoisted(() => ({
  initCalls: [],
  tokenValue: 'mock-appcheck-jwt'
}));

vi.mock('firebase/app-check', () => ({
  ReCaptchaV3Provider: vi.fn(function MockReCaptchaV3Provider(siteKey) {
    this.siteKey = siteKey;
  }),
  initializeAppCheck: vi.fn((_app, opts) => {
    appCheckMocks.initCalls.push(opts?.provider?.siteKey || null);
    return { app: _app, provider: opts?.provider };
  }),
  getToken: vi.fn(async () => ({ token: appCheckMocks.tokenValue }))
}));

const authMocks = vi.hoisted(() => ({
  popupImpl: vi.fn(),
  redirectImpl: vi.fn(),
  getRedirectResultImpl: vi.fn(),
  providerSettings: []
}));

vi.mock('firebase/auth', () => ({
  getAuth: vi.fn(() => ({ currentUser: null })),
  setPersistence: vi.fn(async () => {}),
  browserLocalPersistence: { type: 'LOCAL' },
  GoogleAuthProvider: vi.fn(function MockGoogleAuthProvider() {
    this.providerId = 'google.com';
    this.scopes = [];
    this.addScope = (s) => this.scopes.push(s);
    this.setCustomParameters = (p) => {
      authMocks.providerSettings.push(p);
    };
  }),
  createUserWithEmailAndPassword: vi.fn(),
  signInWithEmailAndPassword: vi.fn(),
  signInWithPopup: vi.fn((...args) => authMocks.popupImpl(...args)),
  signInWithRedirect: vi.fn((...args) => authMocks.redirectImpl(...args)),
  getRedirectResult: vi.fn((...args) => authMocks.getRedirectResultImpl(...args)),
  signOut: vi.fn(async () => {}),
  sendEmailVerification: vi.fn(async () => {}),
  sendPasswordResetEmail: vi.fn(async () => {}),
  onAuthStateChanged: vi.fn(() => () => {}),
  updateProfile: vi.fn(async () => {}),
  deleteUser: vi.fn(async () => {})
}));

import {
  goOffline,
  goOnline
} from 'firebase/database';
import {
  withCloudTimeout,
  initFirebase,
  initFirebaseAppCheck,
  getAppCheckStatus,
  getAppCheckTokenHeader,
  resolveUsernameEmailViaBackend,
  firebaseSignInWithGoogle,
  firebaseConsumeRedirectResult,
  cloudSave,
  cloudDelete,
  cloudBulkSave,
  cloudGetAll,
  cloudGetById,
  isCloudConnected,
  resetFirebaseStateForTests
} from '../src/firebase.js';

describe('Phase 5 (PRA-CRIT-02) — Firebase Timeout & Offline Fast-Reject Guards', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    onValueHandlers = [];
    mockGetImpl = () => new Promise(() => {});
    mockSetImpl = () => new Promise(() => {});
    mockRemoveImpl = () => new Promise(() => {});
    mockUpdateImpl = () => new Promise(() => {});
    Object.defineProperty(globalThis.navigator, 'onLine', { configurable: true, value: true });
    resetFirebaseStateForTests();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    appCheckMocks.initCalls = [];
    Object.defineProperty(globalThis.navigator, 'onLine', { configurable: true, value: true });
  });

  it('fast-rejects cloud writes/reads immediately when navigator.onLine is false without calling Firebase set/get', async () => {
    initFirebase();
    Object.defineProperty(globalThis.navigator, 'onLine', { configurable: true, value: false });

    await expect(cloudSave('projectOrders', { id: 'p1', name: 'Offline Order' })).rejects.toThrow(/Network offline/i);
    await expect(cloudDelete('projectOrders', 'p1')).rejects.toThrow(/Network offline/i);
    await expect(cloudBulkSave('projectOrders', [{ id: 'p1' }])).rejects.toThrow(/Network offline/i);
    await expect(cloudGetAll('projectOrders')).rejects.toThrow(/Network offline/i);
    await expect(cloudGetById('projectOrders', 'p1')).rejects.toThrow(/Network offline/i);
  });

  it('fast-rejects after .info/connected drops following an active connection, and recovers on reconnect', async () => {
    initFirebase();
    const infoHandler = onValueHandlers.find(h => h.path === '.info/connected');
    expect(infoHandler).toBeTruthy();

    infoHandler.cb({ val: () => true });
    expect(isCloudConnected()).toBe(true);

    infoHandler.cb({ val: () => false });
    expect(isCloudConnected()).toBe(false);
    await expect(cloudSave('projectOrders', { id: 'p2' })).rejects.toThrow(/Cloud disconnected/i);

    // Restoring .info/connected clears the knownOfflineAfterConnect latch
    mockSetImpl = async () => undefined;
    infoHandler.cb({ val: () => true });
    expect(isCloudConnected()).toBe(true);
    await expect(cloudSave('projectOrders', { id: 'p2', ok: true })).resolves.toMatchObject({ id: 'p2' });
  });

  it('bounds hung Firebase SDK get/set promises with withCloudTimeout', async () => {
    initFirebase();
    const neverEnding = new Promise(() => {});
    const p = expect(withCloudTimeout(neverEnding, 250, 'unit-hang')).rejects.toThrow(/Cloud timeout \(250ms\)/i);
    await vi.advanceTimersByTimeAsync(260);
    await p;

    const savePromise = expect(cloudSave('projectOrders', { id: 'p3' })).rejects.toThrow(/Cloud timeout/i);
    await vi.advanceTimersByTimeAsync(2600);
    await savePromise;

    const readPromise = expect(cloudGetAll('projectOrders')).rejects.toThrow(/Cloud timeout/i);
    await vi.advanceTimersByTimeAsync(3600);
    await readPromise;
  });

  it('clears stale firebase:previous_websocket_failure on online boot/reconnect and cycles goOffline/goOnline', () => {
    localStorage.setItem('firebase:previous_websocket_failure', 'true');
    Object.defineProperty(globalThis.navigator, 'onLine', { configurable: true, value: true });
    initFirebase();
    expect(localStorage.getItem('firebase:previous_websocket_failure')).toBeNull();

    // Simulate drop offline -> SDK sets flag -> online transition clears flag & nudges RTDB
    window.dispatchEvent(new Event('offline'));
    localStorage.setItem('firebase:previous_websocket_failure', 'true');
    window.dispatchEvent(new Event('online'));
    expect(localStorage.getItem('firebase:previous_websocket_failure')).toBeNull();
    expect(goOffline).toHaveBeenCalled();
    expect(goOnline).toHaveBeenCalled();
  });

  it('safely skips App Check when VITE_RECAPTCHA_SITE_KEY is absent or placeholder and attaches X-Firebase-AppCheck when configured', async () => {
    vi.stubEnv('VITE_RECAPTCHA_SITE_KEY', '');
    resetFirebaseStateForTests();
    initFirebase();
    expect(initFirebaseAppCheck()).toBeNull();
    expect(getAppCheckStatus()).toMatchObject({ configured: false, initialized: false, provider: 'recaptcha-v3' });
    expect(await getAppCheckTokenHeader()).toEqual({});

    vi.stubEnv('VITE_RECAPTCHA_SITE_KEY', 'your_site_key_here');
    expect(initFirebaseAppCheck()).toBeNull();
    expect(appCheckMocks.initCalls).toHaveLength(0);

    vi.stubEnv('VITE_RECAPTCHA_SITE_KEY', '6LcValidPublicSiteKey123456');
    vi.stubEnv('VITE_USERNAME_LOOKUP_URL', 'https://asia-southeast1-project-mafia-d940c.cloudfunctions.net/resolveUsernameForAuth');
    const fetchSpy = vi.fn(async () => ({
      ok: true,
      json: async () => ({ email: 'rahul@mafia.test' })
    }));
    vi.stubGlobal('fetch', fetchSpy);

    const ac = initFirebaseAppCheck();
    expect(ac).toBeTruthy();
    expect(appCheckMocks.initCalls).toEqual(['6LcValidPublicSiteKey123456']);
    expect(getAppCheckStatus()).toMatchObject({ configured: true, initialized: true, provider: 'recaptcha-v3' });

    const resolved = await resolveUsernameEmailViaBackend('rahul');
    expect(resolved).toEqual({ configured: true, email: 'rahul@mafia.test' });
    expect(fetchSpy).toHaveBeenCalledWith(
      'https://asia-southeast1-project-mafia-d940c.cloudfunctions.net/resolveUsernameForAuth',
      expect.objectContaining({
        headers: expect.objectContaining({
          'Content-Type': 'application/json',
          'X-Firebase-AppCheck': 'mock-appcheck-jwt'
        })
      })
    );
  });

  it('supports GoogleAuthProvider popup auth, user cancellation without redirect, popup-blocked redirect fallback, and redirect result consumption', async () => {
    resetFirebaseStateForTests();
    sessionStorage.clear();
    authMocks.popupImpl.mockReset();
    authMocks.redirectImpl.mockReset();
    authMocks.getRedirectResultImpl.mockReset();
    authMocks.providerSettings = [];

    // 1. Popup succeeds
    const gUser = { uid: 'uid_google_1', email: 'g1@gmail.com', emailVerified: true };
    authMocks.popupImpl.mockResolvedValueOnce({ user: gUser });
    const ok = await firebaseSignInWithGoogle();
    expect(ok).toEqual({ user: gUser, redirected: false });
    expect(authMocks.providerSettings).toContainEqual({ prompt: 'select_account' });

    // 2. Popup closed by user does NOT fall back to redirect
    const cancelErr = Object.assign(new Error('Closed by user'), { code: 'auth/popup-closed-by-user' });
    authMocks.popupImpl.mockRejectedValueOnce(cancelErr);
    await expect(firebaseSignInWithGoogle()).rejects.toMatchObject({ code: 'auth/popup-closed-by-user' });
    expect(authMocks.redirectImpl).not.toHaveBeenCalled();

    // 3. Popup blocked falls back cleanly to signInWithRedirect and marks session flag
    const blockedErr = Object.assign(new Error('Popup blocked'), { code: 'auth/popup-blocked' });
    authMocks.popupImpl.mockRejectedValueOnce(blockedErr);
    authMocks.redirectImpl.mockResolvedValueOnce(undefined);
    const redirected = await firebaseSignInWithGoogle();
    expect(redirected).toEqual({ user: null, redirected: true });
    expect(authMocks.redirectImpl).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem('pm_google_redirect_pending')).toBe('1');

    // 4. Startup redirect result consumes user cleanly and clears pending flag
    authMocks.getRedirectResultImpl.mockResolvedValueOnce({ user: gUser });
    const consumed = await firebaseConsumeRedirectResult();
    expect(consumed).toEqual({ user: gUser, error: null, hadPendingRedirect: true });
    expect(sessionStorage.getItem('pm_google_redirect_pending')).toBeNull();

    // 5. Startup redirect error (e.g. account conflict) is returned without throwing crash
    const conflictErr = Object.assign(new Error('Account exists'), { code: 'auth/account-exists-with-different-credential' });
    authMocks.getRedirectResultImpl.mockRejectedValueOnce(conflictErr);
    const consumedErr = await firebaseConsumeRedirectResult();
    expect(consumedErr.user).toBeNull();
    expect(consumedErr.error?.code).toBe('auth/account-exists-with-different-credential');
  });
});
