// @ts-check
/**
 * Firebase Realtime Database Engine — Pure Cloud Backend
 * All business data is stored exclusively in Firebase Cloud.
 * Updates made on any device (phone, laptop) instantly reflect on all other devices in real-time.
 */
import { initializeApp } from 'firebase/app';
import {
  getAuth,
  setPersistence,
  browserLocalPersistence,
  GoogleAuthProvider,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  signOut as fbSignOut,
  sendEmailVerification as fbSendEmailVerification,
  sendPasswordResetEmail as fbSendPasswordResetEmail,
  onAuthStateChanged as fbOnAuthStateChanged,
  updateProfile as fbUpdateProfile,
  deleteUser as fbDeleteUser
} from 'firebase/auth';
import {
  getDatabase,
  ref,
  set,
  get,
  remove,
  onValue,
  query,
  orderByChild,
  equalTo,
  update as rtdbUpdate,
  goOffline,
  goOnline
} from 'firebase/database';
import {
  initializeAppCheck,
  ReCaptchaV3Provider,
  getToken as fbGetAppCheckToken
} from 'firebase/app-check';
import { getSessionSnapshot } from './sessionStore.js';

// Support Vite environment variables for multi-environment / GitHub Secrets builds,
// keeping the current config fallback until external Firebase secrets cutover is approved.
export const firebaseConfig = {
  apiKey: (typeof import.meta !== 'undefined' && import.meta.env?.VITE_FIREBASE_API_KEY) || "AIzaSyD42FdIg6xJbGRsWisehrzPfTlsMVfM2E0",
  authDomain: (typeof import.meta !== 'undefined' && import.meta.env?.VITE_FIREBASE_AUTH_DOMAIN) || "project-mafia-d940c.firebaseapp.com",
  databaseURL: (typeof import.meta !== 'undefined' && import.meta.env?.VITE_FIREBASE_DATABASE_URL) || "https://project-mafia-d940c-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: (typeof import.meta !== 'undefined' && import.meta.env?.VITE_FIREBASE_PROJECT_ID) || "project-mafia-d940c",
  storageBucket: (typeof import.meta !== 'undefined' && import.meta.env?.VITE_FIREBASE_STORAGE_BUCKET) || "project-mafia-d940c.firebasestorage.app",
  messagingSenderId: (typeof import.meta !== 'undefined' && import.meta.env?.VITE_FIREBASE_MESSAGING_SENDER_ID) || "820279441636",
  appId: (typeof import.meta !== 'undefined' && import.meta.env?.VITE_FIREBASE_APP_ID) || "1:820279441636:web:09355e092efa17d97c54f1",
  measurementId: (typeof import.meta !== 'undefined' && import.meta.env?.VITE_FIREBASE_MEASUREMENT_ID) || "G-42B644YT7Q"
};

export const CLOUD_READ_TIMEOUT_MS = 3500;
export const CLOUD_WRITE_TIMEOUT_MS = 2500;

let app = null;
let auth = null;
let appCheck = null;
let appCheckConfiguredKey = '';
let persistencePromise = null;
let rtdb = null;
let isConnected = false;
let hasConnectedOnce = false;
let knownOfflineAfterConnect = false;
let connectivityListenersBound = false;
const activeListeners = new Map();
const activePathListeners = new Map();

export const CLOUD_STORES = [
  'projectOrders',
  'materialOrders',
  'porterBatches',
  'customers',
  'invoices',
  'projectTemplates',
  'catalog',
  'teamMembers',
  'workTasks',
  'assignmentOrders',
  'staffExpenses'
];

function isBrowserNavigatorOffline() {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

/**
 * Race any Firebase RTDB promise against a clean timeout so disconnected sockets never hang the UI.
 * @template T
 * @param {Promise<T>} promise
 * @param {number} timeoutMs
 * @param {string} label
 * @returns {Promise<T>}
 */
export function withCloudTimeout(promise, timeoutMs, label) {
  let timerId = null;
  const timeoutPromise = new Promise((_resolve, reject) => {
    timerId = setTimeout(() => {
      reject(new Error(`Cloud timeout (${timeoutMs}ms): ${label}`));
    }, timeoutMs);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timerId !== null) clearTimeout(timerId);
  });
}

function assertCloudWritable(operationName) {
  if (isBrowserNavigatorOffline()) {
    throw new Error(`Network offline: ${operationName}`);
  }
  if (knownOfflineAfterConnect && !isConnected) {
    throw new Error(`Cloud disconnected: ${operationName}`);
  }
}

function clearStaleWebsocketFailureFlag() {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem('firebase:previous_websocket_failure');
    }
  } catch {
    // Ignore restricted storage access
  }
}

function forceImmediateReconnect() {
  if (isBrowserNavigatorOffline()) return;
  clearStaleWebsocketFailureFlag();
  knownOfflineAfterConnect = false;
  if (rtdb && !isConnected) {
    try {
      goOffline(rtdb);
      goOnline(rtdb);
    } catch {
      // Fallback safely if mock/stub omits goOffline/goOnline
    }
  }
}

function bindConnectivityEvents() {
  if (connectivityListenersBound || typeof window === 'undefined') return;
  connectivityListenersBound = true;
  window.addEventListener('offline', () => {
    isConnected = false;
    if (hasConnectedOnce) knownOfflineAfterConnect = true;
    dispatchSyncStatus();
  });
  window.addEventListener('online', () => {
    forceImmediateReconnect();
    dispatchSyncStatus();
  });
}

function isPlaceholderConfigValue(val) {
  const s = String(val || '').trim();
  if (!s) return true;
  return /^(your[_-]|placeholder|replace|changeme|example|xxx+|test[_-]?key$)/i.test(s);
}

/**
 * Resolve the public reCAPTCHA v3 App Check site key from Vite env (never placeholder or secret values).
 * @returns {string}
 */
export function getConfiguredAppCheckSiteKey() {
  const procEnv = typeof globalThis !== 'undefined' && globalThis.process?.env ? globalThis.process.env : {};
  const raw =
    (typeof import.meta !== 'undefined' ? import.meta.env?.VITE_RECAPTCHA_SITE_KEY : undefined) ||
    (typeof import.meta !== 'undefined' ? import.meta.env?.VITE_FIREBASE_APP_CHECK_SITE_KEY : undefined) ||
    procEnv.VITE_RECAPTCHA_SITE_KEY ||
    procEnv.VITE_FIREBASE_APP_CHECK_SITE_KEY ||
    '';
  const clean = String(raw || '').trim();
  return isPlaceholderConfigValue(clean) ? '' : clean;
}

export function hasAppCheckSiteKey() {
  return Boolean(getConfiguredAppCheckSiteKey());
}

/**
 * Lazily initialize Firebase App Check (ReCaptchaV3Provider) ONLY when a genuine public site key
 * is supplied via Vite env vars and running in a browser context. Never breaks local dev or tests.
 */
export function initFirebaseAppCheck() {
  const siteKey = getConfiguredAppCheckSiteKey();
  if (!siteKey || typeof window === 'undefined') {
    return null;
  }
  if (!app) {
    initFirebase();
  }
  if (!app) return null;
  if (appCheck && appCheckConfiguredKey === siteKey) {
    return appCheck;
  }
  try {
    appCheck = initializeAppCheck(app, {
      provider: new ReCaptchaV3Provider(siteKey),
      isTokenAutoRefreshEnabled: true
    });
    appCheckConfiguredKey = siteKey;
    return appCheck;
  } catch (err) {
    console.warn('Firebase App Check initialization skipped:', /** @type {any} */ (err)?.message || err);
    appCheck = null;
    appCheckConfiguredKey = '';
    return null;
  }
}

export function getAppCheckStatus() {
  return {
    configured: hasAppCheckSiteKey(),
    initialized: Boolean(appCheck),
    provider: 'recaptcha-v3'
  };
}

/**
 * Fetch an App Check attestation header for backend requests when App Check is active.
 * Returns `{}` safely when App Check is unconfigured or unavailable locally.
 * @returns {Promise<Record<string, string>>}
 */
export async function getAppCheckTokenHeader() {
  const instance = appCheck || initFirebaseAppCheck();
  if (!instance) return {};
  try {
    const tokenRes = await withCloudTimeout(
      fbGetAppCheckToken(instance, false),
      CLOUD_READ_TIMEOUT_MS,
      'getAppCheckToken'
    );
    const token = String(tokenRes?.token || '').trim();
    return token ? { 'X-Firebase-AppCheck': token } : {};
  } catch (err) {
    console.warn('App Check token unavailable:', /** @type {any} */ (err)?.message || err);
    return {};
  }
}

/**
 * Initialize Firebase connection and status tracking
 */
export function initFirebase() {
  bindConnectivityEvents();
  if (rtdb) return { app, rtdb };

  try {
    // Clear stale WebSocket fallback latch when booting online so offline boots
    // never permanently trap subsequent online sessions on JSONP .lp polling.
    if (!isBrowserNavigatorOffline()) {
      clearStaleWebsocketFailureFlag();
    }
    app = initializeApp(firebaseConfig);
    initFirebaseAppCheck();
    rtdb = getDatabase(app);

    // Track online/offline status
    const connectedRef = ref(rtdb, '.info/connected');
    onValue(connectedRef, (snap) => {
      const nextConnected = snap.val() === true;
      isConnected = nextConnected;
      if (nextConnected) {
        hasConnectedOnce = true;
        knownOfflineAfterConnect = false;
      } else if (hasConnectedOnce) {
        knownOfflineAfterConnect = true;
      }
      dispatchSyncStatus();
    });

    console.log('Firebase Cloud Engine active for project:', firebaseConfig.projectId);
    return { app, rtdb };
  } catch (err) {
    console.error('Failed to initialize Firebase:', err);
    isConnected = false;
    dispatchSyncStatus();
    return { app: null, rtdb: null };
  }
}

export function resetFirebaseStateForTests() {
  unsubscribeAllStores();
  unsubscribeAllPaths();
  app = null;
  auth = null;
  appCheck = null;
  appCheckConfiguredKey = '';
  persistencePromise = null;
  rtdb = null;
  isConnected = false;
  hasConnectedOnce = false;
  knownOfflineAfterConnect = false;
}

/**
 * Lazily initialize Firebase Auth with LOCAL persistence (browser/PWA session persistence)
 */
export function initFirebaseAuth() {
  if (!app) initFirebase();
  if (!app) return null;
  if (!auth) {
    auth = getAuth(app);
    persistencePromise = setPersistence(auth, browserLocalPersistence).catch((err) => {
      console.warn('Firebase Auth LOCAL persistence setup warning:', err);
    });
  }
  return auth;
}

export async function ensureAuthPersistence() {
  const authInstance = initFirebaseAuth();
  if (!authInstance) {
    throw new Error('Firebase Auth could not be initialized');
  }
  if (persistencePromise) {
    await persistencePromise;
  }
  return authInstance;
}

export function getCurrentFirebaseAuthUser() {
  const authInstance = initFirebaseAuth();
  return authInstance?.currentUser || null;
}

/**
 * Wait once for Firebase Auth to restore any LOCAL persisted session from browser storage
 * (does not block on remote RTDB calls).
 */
export async function waitForInitialAuthUser(timeoutMs = 2500) {
  const authInstance = await ensureAuthPersistence();
  if (typeof authInstance.authStateReady === 'function') {
    await withCloudTimeout(authInstance.authStateReady(), timeoutMs, 'authStateReady').catch(() => {});
    return authInstance.currentUser || null;
  }

  return await new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(authInstance.currentUser || null);
    }, timeoutMs);
    const unsub = fbOnAuthStateChanged(authInstance, (user) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { unsub(); } catch { /* ignore */ }
      resolve(user || null);
    });
  });
}

export function subscribeAuthState(callback) {
  const authInstance = initFirebaseAuth();
  if (!authInstance) return () => {};
  return fbOnAuthStateChanged(authInstance, (user) => {
    callback(user || null);
  });
}

export async function firebaseRegisterEmailPassword(email, password, displayName = '') {
  const authInstance = await ensureAuthPersistence();
  const cred = await withCloudTimeout(
    createUserWithEmailAndPassword(authInstance, email, password),
    8000,
    'firebaseRegisterEmailPassword'
  );
  if (displayName && cred.user) {
    await fbUpdateProfile(cred.user, { displayName }).catch(() => {});
  }
  return cred.user;
}

export async function firebaseSignInEmailPassword(email, password) {
  const authInstance = await ensureAuthPersistence();
  const cred = await withCloudTimeout(
    signInWithEmailAndPassword(authInstance, email, password),
    8000,
    'firebaseSignInEmailPassword'
  );
  return cred.user;
}

const GOOGLE_REDIRECT_FLAG = 'pm_google_redirect_pending';

export function createGoogleAuthProvider() {
  const provider = new GoogleAuthProvider();
  provider.addScope('email');
  provider.addScope('profile');
  provider.setCustomParameters({ prompt: 'select_account' });
  return provider;
}

/**
 * Sign in via Google OAuth popup first, falling back to redirect when popups are blocked
 * or unsupported (while preserving explicit user cancellation and error codes).
 * @param {{ allowRedirectFallback?: boolean }} [opts]
 * @returns {Promise<{ user: any | null, redirected: boolean }>}
 */
export async function firebaseSignInWithGoogle(opts = {}) {
  const { allowRedirectFallback = true } = opts || {};
  const authInstance = await ensureAuthPersistence();
  const provider = createGoogleAuthProvider();
  try {
    const cred = await signInWithPopup(authInstance, provider);
    return { user: cred?.user || null, redirected: false };
  } catch (err) {
    const code = String(/** @type {any} */ (err)?.code || '');
    const shouldFallbackToRedirect =
      allowRedirectFallback &&
      typeof window !== 'undefined' &&
      (code === 'auth/popup-blocked' || code === 'auth/operation-not-supported-in-this-environment');

    if (shouldFallbackToRedirect) {
      try {
        sessionStorage.setItem(GOOGLE_REDIRECT_FLAG, '1');
      } catch {
        // Ignore restricted sessionStorage
      }
      try {
        await signInWithRedirect(authInstance, provider);
        return { user: null, redirected: true };
      } catch (redirectErr) {
        try { sessionStorage.removeItem(GOOGLE_REDIRECT_FLAG); } catch { /* ignore */ }
        // Attach original popup-blocked hint if redirect also failed because environment rejected it
        const redCode = String(/** @type {any} */ (redirectErr)?.code || '');
        if (!redCode && code) {
          /** @type {any} */ (redirectErr).code = code;
        }
        throw redirectErr;
      }
    }
    throw err;
  }
}

/**
 * Consume any pending Google Sign-In redirect result cleanly at app startup.
 * @returns {Promise<{ user: any | null, error: any | null, hadPendingRedirect: boolean }>}
 */
export async function firebaseConsumeRedirectResult() {
  let hadPendingRedirect = false;
  try {
    hadPendingRedirect = sessionStorage.getItem(GOOGLE_REDIRECT_FLAG) === '1';
    sessionStorage.removeItem(GOOGLE_REDIRECT_FLAG);
  } catch {
    // ignore restricted sessionStorage
  }

  try {
    const authInstance = await ensureAuthPersistence();
    const cred = await withCloudTimeout(
      getRedirectResult(authInstance),
      8000,
      'firebaseConsumeRedirectResult'
    );
    return {
      user: cred?.user || null,
      error: null,
      hadPendingRedirect
    };
  } catch (err) {
    return {
      user: null,
      error: err,
      hadPendingRedirect
    };
  }
}

export async function firebaseSignOut() {
  unsubscribeAllPaths();
  const authInstance = initFirebaseAuth();
  if (authInstance) {
    await fbSignOut(authInstance);
  }
}

export async function firebaseSendEmailVerification(user = null) {
  const authInstance = await ensureAuthPersistence();
  const targetUser = user || authInstance?.currentUser;
  if (!targetUser) return false;
  await withCloudTimeout(
    fbSendEmailVerification(targetUser),
    8000,
    'firebaseSendEmailVerification'
  );
  return true;
}

export async function firebaseSendPasswordReset(email) {
  const authInstance = await ensureAuthPersistence();
  await withCloudTimeout(
    fbSendPasswordResetEmail(authInstance, email),
    8000,
    'firebaseSendPasswordReset'
  );
}

export async function firebaseDeleteCurrentAuthUser() {
  const authInstance = initFirebaseAuth();
  if (authInstance?.currentUser) {
    await fbDeleteUser(authInstance.currentUser);
  }
}

export function isCloudConnected() {
  return isConnected;
}

function dispatchSyncStatus() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('cloud-sync-status', {
        detail: {
          connected: isConnected,
          text: isConnected ? 'Cloud Active' : 'Offline'
        }
      })
    );
  }
}

function assertCloudAvailable(operationName) {
  if (!rtdb) initFirebase();
  if (!rtdb) {
    throw new Error(`Firebase unavailable: ${operationName}`);
  }
  assertCloudWritable(operationName);
}

/**
 * Save or update a single record directly in Firebase Cloud
 */
export async function cloudSave(storeName, item, { timeoutMs = CLOUD_WRITE_TIMEOUT_MS } = {}) {
  assertCloudAvailable(`save ${storeName}`);
  if (!item || item.id === undefined || item.id === null) return;

  const itemRef = ref(rtdb, `${storeName}/${item.id}`);
  const cleanData = JSON.parse(JSON.stringify(item));
  cleanData.updatedAt = cleanData.updatedAt || new Date().toISOString();

  await withCloudTimeout(set(itemRef, cleanData), timeoutMs, `cloudSave(${storeName}/${item.id})`);
  return cleanData;
}

/**
 * Delete a single record from Firebase Cloud
 */
export async function cloudDelete(storeName, id, { timeoutMs = CLOUD_WRITE_TIMEOUT_MS } = {}) {
  assertCloudAvailable(`delete ${storeName}`);
  if (id === undefined || id === null) return;

  const itemRef = ref(rtdb, `${storeName}/${id}`);
  await withCloudTimeout(remove(itemRef), timeoutMs, `cloudDelete(${storeName}/${id})`);
}

/**
 * Clear an entire store in Firebase Cloud
 */
export async function cloudClear(storeName, { timeoutMs = CLOUD_WRITE_TIMEOUT_MS } = {}) {
  assertCloudAvailable(`clear ${storeName}`);
  const storeRef = ref(rtdb, storeName);
  await withCloudTimeout(remove(storeRef), timeoutMs, `cloudClear(${storeName})`);
}

/**
 * Bulk save items into a Firebase Cloud store
 */
export async function cloudBulkSave(storeName, items, { timeoutMs = CLOUD_WRITE_TIMEOUT_MS } = {}) {
  assertCloudAvailable(`bulkSave ${storeName}`);
  if (!items || !items.length) return;

  const updates = {};
  for (const item of items) {
    if (item && item.id !== undefined && item.id !== null) {
      const cleanData = JSON.parse(JSON.stringify(item));
      updates[`${storeName}/${item.id}`] = cleanData;
    }
  }

  if (Object.keys(updates).length > 0) {
    await withCloudTimeout(rtdbUpdate(ref(rtdb), updates), timeoutMs, `cloudBulkSave(${storeName})`);
  }
}

function buildStoreReadTarget(storeName) {
  const baseRef = ref(rtdb, storeName);
  const session = getSessionSnapshot();
  const activeUid = auth?.currentUser?.uid || session?.uid;
  if (session?.role === 'worker' && activeUid) {
    if (storeName === 'workTasks') {
      return query(baseRef, orderByChild('assignedAuthUid'), equalTo(String(activeUid)));
    }
    if (storeName === 'staffExpenses') {
      return query(baseRef, orderByChild('authUid'), equalTo(String(activeUid)));
    }
  }
  return baseRef;
}

/**
 * Get all records from a Firebase Cloud store
 */
export async function cloudGetAll(storeName, { timeoutMs = CLOUD_READ_TIMEOUT_MS } = {}) {
  assertCloudAvailable(`getAll ${storeName}`);

  const targetRef = buildStoreReadTarget(storeName);
  const snap = await withCloudTimeout(get(targetRef), timeoutMs, `cloudGetAll(${storeName})`);
  const val = snap.val();

  if (!val) return [];

  if (Array.isArray(val)) {
    return val
      .filter(item => item !== null && item !== undefined)
      .map((item, idx) => ({
        ...item,
        id: item.id !== undefined ? item.id : idx
      }));
  }

  return Object.entries(val).map(([key, item]) => {
    if (typeof item === 'object' && item !== null) {
      const parsedKey = /^\d+$/.test(key) ? Number(key) : key;
      return {
        ...item,
        id: item.id !== undefined ? item.id : parsedKey
      };
    }
    return { id: key, value: item };
  });
}

/**
 * Get single record by ID from Firebase Cloud
 */
export async function cloudGetById(storeName, id, { timeoutMs = CLOUD_READ_TIMEOUT_MS } = {}) {
  assertCloudAvailable(`getById ${storeName}`);
  const snap = await withCloudTimeout(get(ref(rtdb, `${storeName}/${id}`)), timeoutMs, `cloudGetById(${storeName}/${id})`);
  if (!snap.exists()) return null;
  const val = snap.val();
  const keyStr = String(id);
  const parsedKey = /^\d+$/.test(keyStr) ? Number(keyStr) : keyStr;
  return {
    ...val,
    id: val.id !== undefined ? val.id : parsedKey
  };
}

/**
 * Fetch record counts from Firebase Cloud
 */
export async function getCloudCounts() {
  if (!rtdb) initFirebase();

  const counts = {};
  await Promise.all(
    CLOUD_STORES.map(async (store) => {
      try {
        const items = await cloudGetAll(store);
        counts[store] = items.length;
      } catch (_err) {
        counts[store] = 0;
      }
    })
  );
  return counts;
}

/**
 * Listen for real-time changes to a store in Firebase Cloud
 */
export function subscribeToStore(storeName, callback) {
  if (!rtdb) initFirebase();

  if (activeListeners.has(storeName)) {
    activeListeners.get(storeName)();
    activeListeners.delete(storeName);
  }

  const targetRef = buildStoreReadTarget(storeName);
  const unsubscribe = onValue(targetRef, (snap) => {
    const val = snap.val();
    let items = [];
    if (val) {
      if (Array.isArray(val)) {
        items = val.filter(Boolean).map((item, idx) => ({
          ...item,
          id: item.id !== undefined ? item.id : idx
        }));
      } else {
        items = Object.entries(val).map(([key, item]) => {
          const parsedKey = /^\d+$/.test(key) ? Number(key) : key;
          return {
            ...item,
            id: item.id !== undefined ? item.id : parsedKey
          };
        });
      }
    }
    callback(items);
  });

  activeListeners.set(storeName, unsubscribe);
  return unsubscribe;
}

/**
 * Unsubscribe all active Firebase real-time store listeners (e.g. on logout)
 */
export function unsubscribeAllStores() {
  for (const [, unsub] of activeListeners.entries()) {
    try {
      if (typeof unsub === 'function') unsub();
    } catch {
      // ignore cleanup errors
    }
  }
  activeListeners.clear();
}

export function unsubscribeAllPaths() {
  for (const [, unsub] of activePathListeners.entries()) {
    try {
      if (typeof unsub === 'function') unsub();
    } catch {
      // ignore cleanup errors
    }
  }
  activePathListeners.clear();
}

/**
 * @param {string} dbPath
 * @param {{ timeoutMs?: number, allowNull?: boolean }} [opts]
 */
export async function cloudGetPath(dbPath, opts = {}) {
  const { timeoutMs = CLOUD_READ_TIMEOUT_MS } = opts || {};
  assertCloudAvailable(`getPath ${dbPath}`);
  const cleanPath = String(dbPath || '').replace(/^\/+|\/+$/g, '');
  const snap = await withCloudTimeout(get(ref(rtdb, cleanPath)), timeoutMs, `cloudGetPath(${cleanPath})`);
  return snap.exists() ? snap.val() : null;
}

export async function cloudSetPath(dbPath, value, { timeoutMs = CLOUD_WRITE_TIMEOUT_MS } = {}) {
  assertCloudAvailable(`setPath ${dbPath}`);
  const cleanPath = String(dbPath || '').replace(/^\/+|\/+$/g, '');
  const cleanVal = value === null || value === undefined ? null : JSON.parse(JSON.stringify(value));
  await withCloudTimeout(set(ref(rtdb, cleanPath), cleanVal), timeoutMs, `cloudSetPath(${cleanPath})`);
  return cleanVal;
}

export async function cloudUpdatePaths(updates, { timeoutMs = CLOUD_WRITE_TIMEOUT_MS } = {}) {
  assertCloudAvailable('updatePaths');
  const cleanUpdates = {};
  for (const [k, v] of Object.entries(updates || {})) {
    const cleanKey = String(k || '').replace(/^\/+/, '');
    if (!cleanKey) continue;
    cleanUpdates[cleanKey] = v === null || v === undefined ? null : JSON.parse(JSON.stringify(v));
  }
  if (Object.keys(cleanUpdates).length > 0) {
    await withCloudTimeout(rtdbUpdate(ref(rtdb), cleanUpdates), timeoutMs, 'cloudUpdatePaths');
  }
  return cleanUpdates;
}

function getConfiguredUsernameLookupEndpoint() {
  const procEnv = typeof globalThis !== 'undefined' && globalThis.process?.env ? globalThis.process.env : {};
  const raw =
    (typeof import.meta !== 'undefined' ? import.meta.env?.VITE_USERNAME_LOOKUP_URL : undefined) ||
    procEnv.VITE_USERNAME_LOOKUP_URL ||
    '';
  const clean = String(raw || '').trim();
  return isPlaceholderConfigValue(clean) ? '' : clean;
}

export function hasUsernameResolverEndpoint() {
  return Boolean(getConfiguredUsernameLookupEndpoint());
}

/**
 * Resolve a normalized username via an external trusted Cloud Function / HTTPS endpoint
 * so /usernames/* NEVER needs unauthenticated public RTDB reads.
 * @param {string} normalizedUsername
 */
export async function resolveUsernameEmailViaBackend(normalizedUsername) {
  const endpoint = getConfiguredUsernameLookupEndpoint();
  if (!endpoint) {
    return { configured: false, email: '' };
  }
  const appCheckHeaders = await getAppCheckTokenHeader();
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), CLOUD_READ_TIMEOUT_MS) : null;
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...appCheckHeaders
      },
      body: JSON.stringify({ username: normalizedUsername }),
      signal: controller ? controller.signal : undefined
    });
    if (!res.ok) {
      return { configured: true, email: '' };
    }
    const data = await res.json().catch(() => null);
    return {
      configured: true,
      email: typeof data?.email === 'string' ? data.email.trim().toLowerCase() : ''
    };
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

export function subscribeToPath(listenerKey, dbPath, callback) {
  if (!rtdb) initFirebase();
  if (!rtdb) return () => {};
  const cleanPath = String(dbPath || '').replace(/^\/+|\/+$/g, '');
  if (activePathListeners.has(listenerKey)) {
    try { activePathListeners.get(listenerKey)(); } catch { /* ignore */ }
    activePathListeners.delete(listenerKey);
  }
  const pathRef = ref(rtdb, cleanPath);
  const unsub = onValue(
    pathRef,
    (snap) => {
      callback(snap.exists() ? snap.val() : null);
    },
    (err) => {
      console.warn(`Realtime path listener interrupted (${cleanPath}):`, /** @type {any} */ (err)?.code || err?.message);
    }
  );
  activePathListeners.set(listenerKey, unsub);
  return unsub;
}
