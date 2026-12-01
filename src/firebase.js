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
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut as fbSignOut,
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
import { getSessionSnapshot } from './sessionStore.js';

const env = typeof import.meta !== 'undefined' && import.meta.env ? import.meta.env : {};

// Support Vite environment variables for multi-environment / GitHub Secrets builds,
// keeping the current config fallback until external Firebase secrets cutover is approved.
export const firebaseConfig = {
  apiKey: env.VITE_FIREBASE_API_KEY || "AIzaSyD42FdIg6xJbGRsWisehrzPfTlsMVfM2E0",
  authDomain: env.VITE_FIREBASE_AUTH_DOMAIN || "project-mafia-d940c.firebaseapp.com",
  databaseURL: env.VITE_FIREBASE_DATABASE_URL || "https://project-mafia-d940c-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: env.VITE_FIREBASE_PROJECT_ID || "project-mafia-d940c",
  storageBucket: env.VITE_FIREBASE_STORAGE_BUCKET || "project-mafia-d940c.firebasestorage.app",
  messagingSenderId: env.VITE_FIREBASE_MESSAGING_SENDER_ID || "820279441636",
  appId: env.VITE_FIREBASE_APP_ID || "1:820279441636:web:09355e092efa17d97c54f1",
  measurementId: env.VITE_FIREBASE_MEASUREMENT_ID || "G-42B644YT7Q"
};

export const CLOUD_READ_TIMEOUT_MS = 3500;
export const CLOUD_WRITE_TIMEOUT_MS = 2500;

let app = null;
let auth = null;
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

export async function firebaseSignOut() {
  unsubscribeAllPaths();
  const authInstance = initFirebaseAuth();
  if (authInstance) {
    await fbSignOut(authInstance);
  }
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

export function hasUsernameResolverEndpoint() {
  return Boolean(String(env.VITE_USERNAME_LOOKUP_URL || '').trim());
}

/**
 * Resolve a normalized username via an external trusted Cloud Function / HTTPS endpoint
 * so /usernames/* NEVER needs unauthenticated public RTDB reads.
 * @param {string} normalizedUsername
 */
export async function resolveUsernameEmailViaBackend(normalizedUsername) {
  const endpoint = String(env.VITE_USERNAME_LOOKUP_URL || '').trim();
  if (!endpoint) {
    return { configured: false, email: '' };
  }
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), CLOUD_READ_TIMEOUT_MS) : null;
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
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
