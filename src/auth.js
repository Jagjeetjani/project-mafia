// @ts-check
/**
 * Project Mafia — Authentication & Role-Based Access Control (RBAC)
 * Supports Admin (full financial & business access) and Workers (strictly zero financials, focused on execution)
 *
 * Security notes (Phase 1 Local Hardening):
 * - PINs for new/updated members and fresh seeds use salted SHA-256 hashes (`pinHash`) instead of plaintext.
 * - Legacy unhashed `pin` records in existing RTDB are verified read-only so production records are never overwritten without approval.
 * - Brute-force rate limiting locks out failed PIN guesses per username for 60s.
 * - Client RBAC guards must be paired with server-side Firebase Auth + RTDB Security Rules (see FIREBASE_MIGRATION_GUIDE.md).
 */
import { getAll, count, bulkAdd, isStoreCloudVerified } from './db.js';

const AUTH_STORAGE_KEY = 'pm_auth_user';
const ATTEMPTS_STORAGE_KEY = 'pm_auth_attempts';
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MS = 60 * 1000;
const VALID_ROLES = new Set(['admin', 'worker']);

function getBootstrapPin() {
  const env = typeof import.meta !== 'undefined' && import.meta.env ? import.meta.env : {};
  return String(env.VITE_BOOTSTRAP_ADMIN_PIN || '1234');
}

export const seedTeamMembers = [
  {
    id: 1,
    username: 'admin',
    name: 'Admin / Owner',
    role: 'admin',
    specialty: 'Management & Business Operations',
    active: true,
    avatarColor: '#8b5cf6',
    createdAt: new Date().toISOString()
  },
  {
    id: 2,
    username: 'rahul',
    name: 'Rahul Sharma',
    role: 'worker',
    specialty: 'Hardware & IoT Assembly',
    active: true,
    avatarColor: '#3b82f6',
    createdAt: new Date().toISOString()
  },
  {
    id: 3,
    username: 'priya',
    name: 'Priya Patel',
    role: 'worker',
    specialty: 'Reports & Academic Assignments',
    active: true,
    avatarColor: '#ec4899',
    createdAt: new Date().toISOString()
  },
  {
    id: 4,
    username: 'aman',
    name: 'Aman Verma',
    role: 'worker',
    specialty: 'Coding & Embedded Firmware',
    active: true,
    avatarColor: '#10b981',
    createdAt: new Date().toISOString()
  }
];

function generateSaltHex(bytes = 16) {
  if (globalThis.crypto?.getRandomValues) {
    const arr = new Uint8Array(bytes);
    globalThis.crypto.getRandomValues(arr);
    return Array.from(arr, b => b.toString(16).padStart(2, '0')).join('');
  }
  return Date.now().toString(16) + '-' + Math.floor(Math.random() * 1e9).toString(16);
}

// Pure-JS SHA-256 fallback for non-HTTPS LAN testing where crypto.subtle is unavailable
function sha256FallbackHex(ascii) {
  const rightRotate = (value, amount) => (value >>> amount) | (value << (32 - amount));
  const maxWord = 2 ** 32;
  let result = '';
  const words = [];
  const asciiBitLength = ascii.length * 8;

  const hash = [];
  const k = [];
  let primeCounter = 0;
  const isComposite = {};
  for (let candidate = 2; primeCounter < 64; candidate++) {
    if (!isComposite[candidate]) {
      for (let i = 0; i < 313; i += candidate) isComposite[i] = candidate;
      hash[primeCounter] = (Math.pow(candidate, 0.5) * maxWord) | 0;
      k[primeCounter++] = (Math.pow(candidate, 1 / 3) * maxWord) | 0;
    }
  }

  ascii += '\x80';
  while (ascii.length % 64 - 56) ascii += '\x00';
  for (let i = 0; i < ascii.length; i++) {
    const j = ascii.charCodeAt(i);
    words[i >> 2] |= j << ((3 - i) % 4) * 8;
  }
  words[words.length] = (asciiBitLength / maxWord) | 0;
  words[words.length] = asciiBitLength;

  for (let j = 0; j < words.length;) {
    const w = words.slice(j, j += 16);
    const oldHash = hash.slice(0);
    for (let i = 0; i < 64; i++) {
      const w15 = w[i - 15], w2 = w[i - 2];
      const a = hash[0], e = hash[4];
      const temp1 = hash[7]
        + (rightRotate(e, 6) ^ rightRotate(e, 11) ^ rightRotate(e, 25))
        + ((e & hash[5]) ^ ((~e) & hash[6]))
        + k[i]
        + (w[i] = (i < 16) ? w[i] : (
          w[i - 16]
          + (rightRotate(w15, 7) ^ rightRotate(w15, 18) ^ (w15 >>> 3))
          + w[i - 7]
          + (rightRotate(w2, 17) ^ rightRotate(w2, 19) ^ (w2 >>> 10))
        ) | 0);
      const temp2 = (rightRotate(a, 2) ^ rightRotate(a, 13) ^ rightRotate(a, 22))
        + ((a & hash[1]) ^ (a & hash[2]) ^ (hash[1] & hash[2]));
      hash[7] = hash[6];
      hash[6] = hash[5];
      hash[5] = hash[4];
      hash[4] = (hash[3] + temp1) | 0;
      hash[3] = hash[2];
      hash[2] = hash[1];
      hash[1] = hash[0];
      hash[0] = (temp1 + temp2) | 0;
    }
    for (let i = 0; i < 8; i++) hash[i] = (hash[i] + oldHash[i]) | 0;
  }

  for (let i = 0; i < 8; i++) {
    for (let j = 3; j + 1; j--) {
      const b = (hash[i] >> (j * 8)) & 255;
      result += ((b < 16) ? '0' : '') + b.toString(16);
    }
  }
  return result;
}

async function digestSha256Hex(text) {
  if (globalThis.crypto?.subtle && typeof TextEncoder !== 'undefined') {
    const bytes = new TextEncoder().encode(text);
    const buf = await globalThis.crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, '0')).join('');
  }
  // Convert UTF-8 bytes safely via encodeURIComponent/unescape idiom for pure-JS SHA-256
  const utf8 = unescape(encodeURIComponent(text));
  return sha256FallbackHex(utf8);
}

function timingSafeEqualStr(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const maxLen = Math.max(a.length, b.length);
  let mismatch = a.length ^ b.length;
  for (let i = 0; i < maxLen; i++) {
    const ca = i < a.length ? a.charCodeAt(i) : 0;
    const cb = i < b.length ? b.charCodeAt(i) : 0;
    mismatch |= (ca ^ cb);
  }
  return mismatch === 0;
}

export async function hashPin(pin, existingSalt = null) {
  const cleanPin = String(pin ?? '').trim();
  if (!cleanPin) throw new Error('PIN cannot be empty');
  const salt = existingSalt || generateSaltHex(16);
  const hash = await digestSha256Hex(`${salt}:${cleanPin}`);
  return `sha256$${salt}$${hash}`;
}

export async function verifyPin(pin, storedPinHash, legacyPlainPin = null) {
  const cleanPin = String(pin ?? '').trim();
  if (!cleanPin) return false;

  if (storedPinHash && typeof storedPinHash === 'string' && storedPinHash.startsWith('sha256$')) {
    const parts = storedPinHash.split('$');
    if (parts.length !== 3) return false;
    const [, salt, expectedHash] = parts;
    const actualHash = await digestSha256Hex(`${salt}:${cleanPin}`);
    return timingSafeEqualStr(actualHash, expectedHash);
  }

  // Read-only fallback for legacy unhashed records in existing production RTDB
  if (legacyPlainPin !== null && legacyPlainPin !== undefined && legacyPlainPin !== '') {
    return timingSafeEqualStr(String(legacyPlainPin).trim(), cleanPin);
  }

  return false;
}

function readAttemptMap() {
  try {
    const store = typeof sessionStorage !== 'undefined' ? sessionStorage : localStorage;
    const raw = store.getItem(ATTEMPTS_STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function writeAttemptMap(map) {
  try {
    const store = typeof sessionStorage !== 'undefined' ? sessionStorage : localStorage;
    store.setItem(ATTEMPTS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors in restricted environments
  }
}

export function getLockoutRemainingMs(username) {
  const cleanUser = (username || '').trim().toLowerCase();
  if (!cleanUser) return 0;
  const map = readAttemptMap();
  const entry = map[cleanUser];
  if (!entry || !entry.lockedUntil) return 0;
  const remaining = entry.lockedUntil - Date.now();
  return remaining > 0 ? remaining : 0;
}

export function resetLoginAttempts(username = null) {
  if (!username) {
    writeAttemptMap({});
    return;
  }
  const map = readAttemptMap();
  delete map[username.trim().toLowerCase()];
  writeAttemptMap(map);
}

/**
 * Get currently logged-in user from storage with strict schema & role validation
 */
export function getCurrentUser() {
  try {
    const raw = localStorage.getItem(AUTH_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      parsed.id === undefined ||
      parsed.id === null ||
      typeof parsed.username !== 'string' ||
      !parsed.username.trim() ||
      !VALID_ROLES.has(parsed.role)
    ) {
      return null;
    }
    return {
      id: parsed.id,
      username: parsed.username,
      name: typeof parsed.name === 'string' ? parsed.name : parsed.username,
      role: parsed.role,
      specialty: typeof parsed.specialty === 'string' ? parsed.specialty : '',
      avatarColor: typeof parsed.avatarColor === 'string' ? parsed.avatarColor : '#6366f1'
    };
  } catch (e) {
    console.warn('Failed to parse auth user:', e);
    return null;
  }
}

/**
 * Set current user in storage (explicitly stripping secret fields) and notify listeners
 */
export function setCurrentUser(user) {
  if (user) {
    const safeSession = {
      id: user.id,
      username: user.username,
      name: user.name,
      role: VALID_ROLES.has(user.role) ? user.role : 'worker',
      specialty: user.specialty || '',
      avatarColor: user.avatarColor || '#6366f1',
      sessionIssuedAt: new Date().toISOString()
    };
    localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(safeSession));
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('auth-changed', { detail: { user: safeSession } }));
    }
    return;
  }

  localStorage.removeItem(AUTH_STORAGE_KEY);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('auth-changed', { detail: { user: null } }));
  }
}

/**
 * Logout current user
 */
export function logout() {
  setCurrentUser(null);
  if (typeof window !== 'undefined') {
    window.location.hash = '';
  }
}

/**
 * Check if active user is Admin
 */
export function isAdmin() {
  const user = getCurrentUser();
  return Boolean(user && user.role === 'admin');
}

/**
 * Check if active user is Worker
 */
export function isWorker() {
  const user = getCurrentUser();
  return Boolean(user && user.role === 'worker');
}

/**
 * Check and seed default team members into database ONLY if store is completely empty.
 * Hashes initial PINs before storage (no plaintext PIN written).
 */
export async function checkAndSeedTeam() {
  try {
    if (!isStoreCloudVerified('teamMembers')) {
      return;
    }
    const currentCount = await count('teamMembers');
    if (currentCount === 0) {
      console.log('Seeding default team accounts with salted PIN hashes...');
      const defaultPin = getBootstrapPin();
      const hashedSeeds = await Promise.all(
        seedTeamMembers.map(async (m) => ({
          ...JSON.parse(JSON.stringify(m)),
          pinHash: await hashPin(defaultPin)
        }))
      );
      await bulkAdd('teamMembers', hashedSeeds);
    }
  } catch (err) {
    console.warn('Could not seed team members:', err);
  }
}

/**
 * Authenticate with username and PIN (with rate limiting & hashed verification)
 */
export async function authenticate(username, pin) {
  const cleanUser = (username || '').trim().toLowerCase();
  const cleanPin = (pin || '').trim();

  if (!cleanUser || !cleanPin) {
    throw new Error('Username and PIN are required');
  }

  const remainingMs = getLockoutRemainingMs(cleanUser);
  if (remainingMs > 0) {
    const secs = Math.ceil(remainingMs / 1000);
    throw new Error(`Too many failed attempts. Please wait ${secs}s before trying again.`);
  }

  const members = await getAll('teamMembers');
  const candidate = members.find(
    m => m.username?.toLowerCase() === cleanUser && m.active !== false
  );

  const valid = candidate
    ? await verifyPin(cleanPin, candidate.pinHash, candidate.pin)
    : false;

  if (!valid || !candidate) {
    const map = readAttemptMap();
    const prev = map[cleanUser] || { count: 0, lockedUntil: 0 };
    const nextCount = prev.count + 1;
    if (nextCount >= MAX_FAILED_ATTEMPTS) {
      map[cleanUser] = { count: 0, lockedUntil: Date.now() + LOCKOUT_MS };
      writeAttemptMap(map);
      throw new Error('Too many failed PIN attempts. Account locked for 60s.');
    }
    map[cleanUser] = { count: nextCount, lockedUntil: 0 };
    writeAttemptMap(map);
    throw new Error('Invalid username or PIN');
  }

  resetLoginAttempts(cleanUser);

  // Never expose raw PIN or hash in session storage
  const sessionUser = {
    id: candidate.id,
    username: candidate.username,
    name: candidate.name,
    role: VALID_ROLES.has(candidate.role) ? candidate.role : 'worker',
    specialty: candidate.specialty || '',
    avatarColor: candidate.avatarColor || '#6366f1'
  };

  setCurrentUser(sessionUser);
  return sessionUser;
}
