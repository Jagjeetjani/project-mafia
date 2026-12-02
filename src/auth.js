// @ts-check
/**
 * Authentication, Account Approval & Role-Based Session Management
 * Uses Firebase Email/Password Authentication with browserLocalPersistence and
 * authoritative RTDB /users/{uid} status + role verification.
 * Never trusts localStorage for session role/identity or stores plaintext credentials.
 */
import {
  initFirebase,
  initFirebaseAuth,
  ensureAuthPersistence,
  getCurrentFirebaseAuthUser,
  waitForInitialAuthUser,
  subscribeAuthState,
  firebaseRegisterEmailPassword,
  firebaseSignInEmailPassword,
  firebaseSignInWithGoogle,
  firebaseConsumeRedirectResult,
  firebaseSignOut,
  firebaseSendEmailVerification,
  firebaseSendPasswordReset,
  firebaseDeleteCurrentAuthUser,
  cloudGetPath,
  cloudUpdatePaths,
  resolveUsernameEmailViaBackend,
  subscribeToPath,
  unsubscribeAllPaths
} from './firebase.js';
import {
  getAll,
  clearSensitiveSessionData,
  saveAuthMeta,
  loadAuthMeta,
  getLastActiveMetaUid,
  isStoreAllowedForSession,
  syncLocalRecordAfterAtomicCommit
} from './db.js';
import {
  getSessionSnapshot,
  setSessionSnapshot,
  getAccountStateSnapshot,
  setAccountStateSnapshot
} from './sessionStore.js';

/** @typedef {import('./types.d.ts').UserRole} UserRole */
/** @typedef {import('./types.d.ts').AccountStatus} AccountStatus */
/** @typedef {import('./types.d.ts').UserSession} UserSession */

const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_DURATION_MS = 120 * 1000;
const USERNAME_REGEX = /^[a-z0-9][a-z0-9_-]{2,29}$/;
const EMAIL_REGEX = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+$/;
const LEGACY_STORAGE_KEYS = ['pm_auth_user'];

const failedSignInAttempts = new Map();
let unsubscribeFirebaseAuth = null;
let watchedUserUid = null;
let authBootPromise = null;
let manualAuthFlowCount = 0;
let pendingAuthNotice = '';

export function setPendingAuthNotice(message) {
  pendingAuthNotice = String(message || '').trim();
}

export function consumePendingAuthNotice() {
  const msg = pendingAuthNotice;
  pendingAuthNotice = '';
  return msg;
}

function clearLegacyLocalStorageKeys() {
  if (typeof localStorage === 'undefined') return;
  try {
    for (const key of LEGACY_STORAGE_KEYS) {
      localStorage.removeItem(key);
    }
  } catch {
    // ignore storage restriction
  }
}

/** @param {string} raw */
export function normalizeUsername(raw) {
  return String(raw || '').trim().toLowerCase();
}

/** @param {string} raw */
export function normalizeEmail(raw) {
  return String(raw || '').trim().toLowerCase();
}

/** @param {string} identifier */
export function isEmailIdentifier(identifier) {
  return String(identifier || '').trim().includes('@');
}

/**
 * Validate username format (3-30 lowercase alphanumeric, hyphen, underscore; no periods for RTDB key safety).
 * @param {string} raw
 */
export function validateUsername(raw) {
  const normalized = normalizeUsername(raw);
  if (!normalized) {
    return { valid: false, normalized, error: 'Username is required.' };
  }
  if (normalized.length < 3 || normalized.length > 30) {
    return { valid: false, normalized, error: 'Username must be between 3 and 30 characters.' };
  }
  if (!USERNAME_REGEX.test(normalized)) {
    return {
      valid: false,
      normalized,
      error: 'Username may contain only lowercase letters, numbers, hyphens (-), or underscores (_), and must start with a letter or number.'
    };
  }
  return { valid: true, normalized, error: '' };
}

/** @param {string} raw */
export function validateEmail(raw) {
  const normalized = normalizeEmail(raw);
  if (!normalized || !EMAIL_REGEX.test(normalized)) {
    return { valid: false, normalized, error: 'Please enter a valid email address.' };
  }
  return { valid: true, normalized, error: '' };
}

/** @param {string} password */
export function validatePasswordStrength(password) {
  const value = String(password || '');
  const checks = {
    minLength: value.length >= 8,
    hasLetter: /[a-zA-Z]/.test(value),
    hasNumberOrSymbol: /[0-9!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?`~]/.test(value),
    hasMixedCase: /[a-z]/.test(value) && /[A-Z]/.test(value),
    longEnough: value.length >= 12
  };

  let score = 0;
  if (checks.minLength) score += 1;
  if (checks.hasLetter && checks.hasNumberOrSymbol) score += 1;
  if (checks.hasMixedCase) score += 1;
  if (checks.longEnough) score += 1;

  const valid = checks.minLength && checks.hasLetter && checks.hasNumberOrSymbol;
  let label = 'Weak';
  if (score >= 4) label = 'Strong';
  else if (score >= 3) label = 'Good';
  else if (score >= 2) label = 'Fair';

  const error = !checks.minLength
    ? 'Password must be at least 8 characters long.'
    : !checks.hasLetter
      ? 'Password must include at least one letter.'
      : !checks.hasNumberOrSymbol
        ? 'Password must include at least one number or symbol.'
        : '';

  return { valid, score, label, checks, error };
}

function getThrottleKey(identifier) {
  return String(identifier || '').trim().toLowerCase() || '__default__';
}

export function getLockoutRemainingMs(identifier) {
  const rec = failedSignInAttempts.get(getThrottleKey(identifier));
  if (!rec || !rec.lockedUntil) return 0;
  const remaining = rec.lockedUntil - Date.now();
  if (remaining <= 0) {
    failedSignInAttempts.delete(getThrottleKey(identifier));
    return 0;
  }
  return remaining;
}

export function resetLoginAttempts(identifier = null) {
  if (identifier === null) {
    failedSignInAttempts.clear();
  } else {
    failedSignInAttempts.delete(getThrottleKey(identifier));
  }
}

function recordFailedAttempt(identifier) {
  const key = getThrottleKey(identifier);
  const existing = failedSignInAttempts.get(key) || { count: 0, lockedUntil: 0 };
  const nextCount = existing.count + 1;
  const lockedUntil = nextCount >= MAX_FAILED_ATTEMPTS ? Date.now() + LOCKOUT_DURATION_MS : 0;
  failedSignInAttempts.set(key, { count: nextCount, lockedUntil });
  return { count: nextCount, lockedUntil };
}

function createAuditId() {
  const ts = Date.now().toString(36);
  let randHex = '';
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      const bytes = new Uint8Array(4);
      crypto.getRandomValues(bytes);
      randHex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
    }
  } catch {
    // fallback below
  }
  if (!randHex) {
    randHex = Math.floor(Math.random() * 0xffffffff).toString(16).padStart(8, '0');
  }
  return `log_${ts}_${randHex}`;
}

function getErrCode(err) {
  return String(/** @type {any} */(err)?.code || '');
}

function getErrMessage(err) {
  return String(/** @type {any} */(err)?.message || '');
}

function resolveProviderId(fbUser) {
  const providers = Array.isArray(fbUser?.providerData) ? fbUser.providerData : [];
  if (providers.some(p => p?.providerId === 'google.com')) return 'google.com';
  if (fbUser?.providerId === 'google.com') return 'google.com';
  return 'password';
}

export function mapGoogleAuthError(err) {
  const code = getErrCode(err);
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return 'Google sign-in was cancelled. No changes were made.';
  }
  if (code === 'auth/popup-blocked') {
    return 'Your browser blocked the Google sign-in popup. Please allow popups for this site and try again.';
  }
  if (code === 'auth/operation-not-supported-in-this-environment') {
    return 'Google popup sign-in is not supported in this browser environment.';
  }
  if (code === 'auth/unauthorized-domain') {
    return 'This website domain is not authorized for Google Sign-In in Firebase Console.';
  }
  if (code === 'auth/account-exists-with-different-credential') {
    const email = normalizeEmail(/** @type {any} */(err)?.customData?.email || /** @type {any} */(err)?.email || '');
    const emailHint = email ? ` (${email})` : '';
    return `An account already exists with this email${emailHint} using Email & Password. Please sign in with your email and password instead of creating a duplicate profile.`;
  }
  if (code === 'auth/credential-already-in-use') {
    return 'This Google account is already linked to another user profile.';
  }
  if (code === 'auth/user-disabled') {
    return 'This account has been disabled. Please contact your administrator.';
  }
  if (code === 'auth/network-request-failed') {
    return 'Network error during Google Sign-In. Please check your internet connection.';
  }
  if (code === 'auth/operation-not-allowed') {
    return 'Google Sign-In is not yet enabled in Firebase Console Authentication settings.';
  }
  return getErrMessage(err) || 'Google Sign-In could not be completed. Please try again.';
}

function sanitizePublicAccountState(profile) {
  if (!profile) return null;
  return {
    id: profile.teamMemberId ?? String(profile.uid || ''),
    uid: String(profile.uid || ''),
    email: normalizeEmail(profile.email || ''),
    username: normalizeUsername(profile.username || ''),
    fullName: String(profile.fullName || profile.name || '').trim(),
    name: String(profile.fullName || profile.name || '').trim(),
    role: profile.role === 'admin' || profile.role === 'worker' ? profile.role : null,
    status: /** @type {AccountStatus} */ (
      ['pending', 'approved', 'rejected', 'disabled', 'needs_username'].includes(profile.status)
        ? profile.status
        : 'pending'
    ),
    authProvider: profile.authProvider === 'google.com' ? 'google.com' : 'password',
    emailVerified: Boolean(profile.emailVerified === true),
    emailVerificationSyncFailed: Boolean(profile.emailVerificationSyncFailed === true),
    teamMemberId: profile.teamMemberId ?? null,
    specialty: String(profile.specialty || '').trim(),
    avatarColor: String(profile.avatarColor || '#3b82f6'),
    cachedOffline: Boolean(profile.cachedOffline),
    updatedAt: profile.updatedAt || null
  };
}

function buildNeedsUsernameProfile(fbUser) {
  const uid = String(fbUser.uid);
  const cleanName = String(fbUser.displayName || '').trim() || normalizeEmail(fbUser.email || '').split('@')[0] || 'Team Member';
  return {
    uid,
    id: uid,
    teamMemberId: null,
    email: normalizeEmail(fbUser.email || ''),
    username: '',
    fullName: cleanName,
    name: cleanName,
    role: null,
    status: /** @type {AccountStatus} */ ('needs_username'),
    authProvider: resolveProviderId(fbUser),
    emailVerified: Boolean(fbUser?.emailVerified === true),
    emailVerificationSyncFailed: false,
    specialty: '',
    avatarColor: '#3b82f6',
    createdAt: null,
    updatedAt: null,
    cachedOffline: false
  };
}

/**
 * Build a validated session from an RTDB /users/{uid} record (and Auth user fallback).
 * Never surfaces internal admin notes or password/token fields.
 * @param {{ uid: string, email?: string|null, displayName?: string|null, providerData?: any[], emailVerified?: boolean, reload?: () => Promise<void>, getIdToken?: (forceRefresh?: boolean) => Promise<string> }} fbUser
 * @param {any} rtdbUser
 * @param {boolean} cachedOffline
 * @param {{ syncFailed?: boolean }} [syncOptions]
 * @returns {UserSession}
 */
function buildProfileFromRtdb(fbUser, rtdbUser, cachedOffline = false, syncOptions = {}) {
  const uid = String(fbUser.uid);
  const fullName = String(
    rtdbUser?.fullName || rtdbUser?.name || fbUser.displayName || rtdbUser?.username || fbUser.email || 'Team User'
  ).trim();
  const validRole = rtdbUser?.role === 'admin' || rtdbUser?.role === 'worker' ? rtdbUser.role : null;
  const rawStatus = rtdbUser?.status;
  const status = /** @type {AccountStatus} */ (
    rawStatus === 'approved' && validRole
      ? 'approved'
      : (rawStatus === 'rejected' || rawStatus === 'disabled')
        ? rawStatus
        : 'pending'
  );
  const rawProvider = rtdbUser?.authProvider || resolveProviderId(fbUser);
  const authProvider = rawProvider === 'google.com' ? 'google.com' : 'password';
  const serverVerified = Boolean(rtdbUser?.emailVerified === true);
  const syncFailed = Boolean(
    syncOptions?.syncFailed ||
    (!cachedOffline && fbUser?.emailVerified === true && rtdbUser && rtdbUser.emailVerified !== true)
  );
  const emailVerified = Boolean(serverVerified || (cachedOffline && fbUser?.emailVerified === true));

  return {
    uid,
    id: rtdbUser?.teamMemberId ?? uid,
    teamMemberId: rtdbUser?.teamMemberId ?? null,
    email: normalizeEmail(rtdbUser?.email || fbUser.email || ''),
    username: normalizeUsername(rtdbUser?.username || ''),
    fullName,
    name: fullName,
    role: validRole,
    status,
    authProvider,
    emailVerified,
    emailVerificationSyncFailed: syncFailed,
    specialty: String(rtdbUser?.specialty || '').trim(),
    avatarColor: String(rtdbUser?.avatarColor || '#3b82f6'),
    createdAt: rtdbUser?.createdAt || null,
    updatedAt: rtdbUser?.updatedAt || null,
    cachedOffline
  };
}

function shouldCollectMissingUsername(rtdbUser) {
  if (!rtdbUser || typeof rtdbUser !== 'object') return true;
  if (rtdbUser.status === 'disabled' || rtdbUser.status === 'rejected' || rtdbUser.status === 'approved') {
    return false;
  }
  return !normalizeUsername(rtdbUser.username || '');
}

async function refreshVerifiedTokenState(fbUser) {
  if (!fbUser) {
    return { verified: false, transitioned: false, tokenRefreshed: false, tokenRefreshError: null };
  }
  const wasVerified = fbUser.emailVerified === true;
  const isOnline = typeof navigator === 'undefined' || navigator.onLine !== false;
  if (!wasVerified && isOnline && typeof fbUser.reload === 'function') {
    await fbUser.reload().catch(() => { });
  }
  const nowVerified = fbUser.emailVerified === true;
  if (!nowVerified) {
    return { verified: false, transitioned: false, tokenRefreshed: false, tokenRefreshError: null };
  }

  const transitioned = !wasVerified && nowVerified;
  if (transitioned && typeof fbUser.getIdToken === 'function') {
    try {
      await fbUser.getIdToken(true);
      return { verified: true, transitioned: true, tokenRefreshed: true, tokenRefreshError: null };
    } catch (err) {
      console.warn('Could not refresh Firebase ID token after verification:', getErrMessage(err));
      return { verified: true, transitioned: true, tokenRefreshed: false, tokenRefreshError: err };
    }
  }
  return { verified: true, transitioned, tokenRefreshed: false, tokenRefreshError: null };
}

async function syncEmailVerifiedFlagIfNeeded(fbUser, rtdbUser, tokenState = null) {
  if (!fbUser || !fbUser.uid || !rtdbUser || typeof rtdbUser !== 'object') {
    return { rtdbUser, synced: Boolean(rtdbUser?.emailVerified === true), attempted: false, syncFailed: false, error: null };
  }
  if (rtdbUser.emailVerified === true) {
    return { rtdbUser, synced: true, attempted: false, syncFailed: false, error: null };
  }
  if (fbUser.emailVerified !== true) {
    return { rtdbUser, synced: false, attempted: false, syncFailed: false, error: null };
  }
  if (tokenState?.tokenRefreshError) {
    return { rtdbUser, synced: false, attempted: true, syncFailed: true, error: tokenState.tokenRefreshError };
  }

  if (!tokenState?.tokenRefreshed && typeof fbUser.getIdToken === 'function') {
    try {
      await fbUser.getIdToken(true);
    } catch (tokenErr) {
      console.warn('Could not force-refresh ID token before RTDB emailVerified sync:', getErrMessage(tokenErr));
      return { rtdbUser, synced: false, attempted: true, syncFailed: true, error: tokenErr };
    }
  }

  try {
    await cloudUpdatePaths({
      [`users/${fbUser.uid}/emailVerified`]: true,
      [`registrationRequests/${fbUser.uid}/emailVerified`]: true
    });
    return { rtdbUser: { ...rtdbUser, emailVerified: true }, synced: true, attempted: true, syncFailed: false, error: null };
  } catch (rtdbErr) {
    return { rtdbUser, synced: false, attempted: true, syncFailed: true, error: rtdbErr };
  }
}

/**
 * Resolve authoritative account status/role from RTDB /users/{uid}.
 * Falls back to cached IDB _authMeta ONLY when offline and ONLY for an already-approved account matching UID.
 * Returns `needs_username` when authenticated via Firebase (e.g. Google) before claiming a unique username.
 * @param {{ uid: string, email?: string|null, displayName?: string|null, providerData?: any[], emailVerified?: boolean, reload?: () => Promise<void>, getIdToken?: (forceRefresh?: boolean) => Promise<string> }} fbUser
 * @param {{ verified?: boolean, transitioned?: boolean, tokenRefreshed?: boolean, tokenRefreshError?: any } | null} [tokenState]
 */
async function resolveAuthoritativeProfile(fbUser, tokenState = null) {
  if (!fbUser || !fbUser.uid) return { profile: null, offlineUnverified: false };

  const lastMetaUid = await getLastActiveMetaUid();
  if (lastMetaUid && String(lastMetaUid) !== String(fbUser.uid)) {
    await clearSensitiveSessionData({ clearSyncQueue: false });
  }

  try {
    const rtdbUser = await cloudGetPath(`users/${fbUser.uid}`, { allowNull: true, timeoutMs: 7000 });
    if (shouldCollectMissingUsername(rtdbUser)) {
      await clearSensitiveSessionData({ clearSyncQueue: false });
      return {
        profile: buildNeedsUsernameProfile(fbUser),
        offlineUnverified: false
      };
    }

    const syncRes = await syncEmailVerifiedFlagIfNeeded(fbUser, rtdbUser || {}, tokenState);
    const profile = buildProfileFromRtdb(fbUser, syncRes.rtdbUser, false, { syncFailed: syncRes.syncFailed });
    if (profile.status === 'approved' && (profile.role === 'admin' || profile.role === 'worker')) {
      await saveAuthMeta(profile.uid, profile);
    } else {
      await clearSensitiveSessionData({ clearSyncQueue: false });
    }
    return { profile, offlineUnverified: false };
  } catch {
    // Cloud unreachable (offline / timeout): check signed-in UID's local approved _authMeta
    const cachedMeta = await loadAuthMeta(fbUser.uid);
    if (
      cachedMeta &&
      String(cachedMeta.uid) === String(fbUser.uid) &&
      cachedMeta.status === 'approved' &&
      (cachedMeta.role === 'admin' || cachedMeta.role === 'worker')
    ) {
      return {
        profile: buildProfileFromRtdb(fbUser, cachedMeta, true),
        offlineUnverified: false
      };
    }

    await clearSensitiveSessionData({ clearSyncQueue: false });
    return {
      profile: buildProfileFromRtdb(fbUser, { status: 'pending' }, true),
      offlineUnverified: true
    };
  }
}

function dispatchAuthChange(detail = {}) {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('pm-auth-changed', { detail }));
  }
}

async function applyResolvedAccountState(profile, emitEvent = true, reason = 'resolved') {
  clearLegacyLocalStorageKeys();

  if (!profile) {
    setSessionSnapshot(null);
    setAccountStateSnapshot(null);
    if (emitEvent) dispatchAuthChange({ reason, status: 'unauthenticated' });
    return { status: 'unauthenticated', user: null, account: null };
  }

  const sanitizedAccount = sanitizePublicAccountState(profile);
  setAccountStateSnapshot(sanitizedAccount);

  if (profile.status === 'approved' && (profile.role === 'admin' || profile.role === 'worker')) {
    const previousSession = getSessionSnapshot();
    const roleChanged = Boolean(previousSession && previousSession.role !== profile.role);
    const uidChanged = Boolean(previousSession && String(previousSession.uid) !== String(profile.uid));
    if (uidChanged || roleChanged) {
      await clearSensitiveSessionData({ clearSyncQueue: false });
    }
    setSessionSnapshot(profile);
    if (emitEvent) dispatchAuthChange({ reason, status: 'approved', role: profile.role });
    return { status: 'approved', user: profile, account: sanitizedAccount };
  }

  setSessionSnapshot(null);
  await clearSensitiveSessionData({ clearSyncQueue: false });
  if (emitEvent) dispatchAuthChange({ reason, status: profile.status });
  return { status: profile.status, user: null, account: sanitizedAccount };
}

function attachUserStatusWatcher(fbUser) {
  if (!fbUser || !fbUser.uid) return;
  const uid = String(fbUser.uid);
  if (watchedUserUid === uid) return;

  watchedUserUid = uid;
  subscribeToPath(`auth_user_${uid}`, `users/${uid}`, async (rtdbUser) => {
    const currentFbUser = getCurrentFirebaseAuthUser() || fbUser;
    if (!currentFbUser || String(currentFbUser.uid) !== uid) return;

    const prevSession = getSessionSnapshot();
    const prevAccount = getAccountStateSnapshot();
    if (!rtdbUser && prevAccount?.status === 'needs_username') {
      return;
    }
    const nextProfile = shouldCollectMissingUsername(rtdbUser)
      ? buildNeedsUsernameProfile(currentFbUser)
      : buildProfileFromRtdb(currentFbUser, rtdbUser || {}, false);

    if (nextProfile.status === 'approved' && (nextProfile.role === 'admin' || nextProfile.role === 'worker')) {
      await saveAuthMeta(nextProfile.uid, nextProfile);
    }

    const statusChanged =
      prevAccount?.status !== nextProfile.status ||
      prevAccount?.role !== nextProfile.role ||
      prevAccount?.teamMemberId !== nextProfile.teamMemberId ||
      Boolean(prevAccount?.emailVerified) !== Boolean(nextProfile.emailVerified) ||
      Boolean(prevAccount?.emailVerificationSyncFailed) !== Boolean(nextProfile.emailVerificationSyncFailed) ||
      Boolean(prevSession) !== (nextProfile.status === 'approved');

    if (statusChanged) {
      await applyResolvedAccountState(nextProfile, true, 'status_changed');
    } else if (nextProfile.status === 'approved') {
      // Keep profile metadata fresh silently
      setSessionSnapshot(nextProfile);
      setAccountStateSnapshot(sanitizePublicAccountState(nextProfile));
    }
  });
}

function ensureAuthStateObserver() {
  if (unsubscribeFirebaseAuth) return;
  unsubscribeFirebaseAuth = subscribeAuthState(async (fbUser) => {
    if (manualAuthFlowCount > 0) return;
    if (!fbUser) {
      const hadUser = Boolean(getSessionSnapshot() || getAccountStateSnapshot());
      watchedUserUid = null;
      unsubscribeAllPaths();
      if (hadUser) {
        await clearSensitiveSessionData({ clearSyncQueue: false });
        await applyResolvedAccountState(null, true, 'signed_out');
      }
      return;
    }

    const activeAccount = getAccountStateSnapshot();
    if (!activeAccount || String(activeAccount.uid) !== String(fbUser.uid)) {
      const { profile } = await resolveAuthoritativeProfile(fbUser);
      await applyResolvedAccountState(profile, true, 'auth_restored');
      if (profile?.status !== 'needs_username') {
        attachUserStatusWatcher(fbUser);
      }
      return;
    }
    if (activeAccount.status !== 'needs_username') {
      attachUserStatusWatcher(fbUser);
    }
  });
}

/**
 * Initialize Firebase Auth persistence, consume any Google OAuth redirect result,
 * and resolve the current session before rendering app routes.
 */
export async function initAuthSession() {
  if (authBootPromise) return authBootPromise;

  authBootPromise = (async () => {
    clearLegacyLocalStorageKeys();
    initFirebase();
    initFirebaseAuth();
    await ensureAuthPersistence();

    manualAuthFlowCount++;
    try {
      const redirectResult = await firebaseConsumeRedirectResult();
      ensureAuthStateObserver();

      let fbUser = redirectResult?.user || getCurrentFirebaseAuthUser() || await waitForInitialAuthUser(2500);
      if (redirectResult?.error) {
        setPendingAuthNotice(mapGoogleAuthError(redirectResult.error));
      } else if (redirectResult?.hadPendingRedirect && !redirectResult?.user && !fbUser) {
        setPendingAuthNotice(
          'Google sign-in redirect did not return an active session (your browser may have blocked storage or cancelled sign-in). Please try Continue with Google again.'
        );
      }

      const tokenState = fbUser ? await refreshVerifiedTokenState(fbUser) : null;

      if (fbUser && resolveProviderId(fbUser) === 'google.com' && (!fbUser.email || fbUser.emailVerified === false)) {
        await firebaseSignOut().catch(() => { });
        setPendingAuthNotice('Your Google account must provide a verified email address.');
        fbUser = null;
      }

      if (!fbUser) {
        await clearSensitiveSessionData({ clearSyncQueue: false });
        return applyResolvedAccountState(null, false, 'boot_unauthenticated');
      }

      const { profile, offlineUnverified } = await resolveAuthoritativeProfile(fbUser, tokenState);
      if (profile?.status !== 'needs_username') {
        attachUserStatusWatcher(fbUser);
      }
      const result = await applyResolvedAccountState(profile, false, 'boot_resolved');
      return { ...result, offlineUnverified };
    } finally {
      manualAuthFlowCount = Math.max(0, manualAuthFlowCount - 1);
    }
  })().finally(() => {
    authBootPromise = null;
  });

  return authBootPromise;
}

/**
 * Force an online re-check of /users/{uid} status & role (used by Status screen & reconnect handler).
 * @param {{ tokenState?: { verified?: boolean, transitioned?: boolean, tokenRefreshed?: boolean, tokenRefreshError?: any } | null }} [options]
 */
export async function recheckCurrentAccountStatus(options = {}) {
  initFirebase();
  initFirebaseAuth();
  const fbUser = getCurrentFirebaseAuthUser();
  if (!fbUser) {
    return applyResolvedAccountState(null, true, 'recheck_unauthenticated');
  }

  const tokenState = options?.tokenState || await refreshVerifiedTokenState(fbUser);

  const rawRtdbUser = await cloudGetPath(`users/${fbUser.uid}`, { allowNull: true, timeoutMs: 7000 });
  if (shouldCollectMissingUsername(rawRtdbUser)) {
    await clearSensitiveSessionData({ clearSyncQueue: false });
    return applyResolvedAccountState(buildNeedsUsernameProfile(fbUser), true, 'recheck_needs_username');
  }
  const syncRes = await syncEmailVerifiedFlagIfNeeded(fbUser, rawRtdbUser, tokenState);
  const profile = buildProfileFromRtdb(fbUser, syncRes.rtdbUser || {}, false, { syncFailed: syncRes.syncFailed });
  if (profile.status === 'approved' && (profile.role === 'admin' || profile.role === 'worker')) {
    await saveAuthMeta(profile.uid, profile);
  }
  attachUserStatusWatcher(fbUser);
  return applyResolvedAccountState(profile, true, 'recheck');
}

/**
 * Resend Firebase email verification link for signed-in Email/Password applicants.
 */
export async function resendVerificationEmail() {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new Error('An internet connection is required to send a verification email.');
  }
  initFirebase();
  initFirebaseAuth();
  const fbUser = getCurrentFirebaseAuthUser();
  if (!fbUser) {
    throw new Error('Please sign in first to send a verification email.');
  }
  const tokenState = await refreshVerifiedTokenState(fbUser);
  if (fbUser.emailVerified === true) {
    const recheckRes = await recheckCurrentAccountStatus({ tokenState }).catch(() => null);
    const serverSynced = Boolean(
      recheckRes &&
      recheckRes.account?.emailVerified === true &&
      !recheckRes.account?.emailVerificationSyncFailed
    );
    return {
      alreadyVerified: true,
      syncedToServer: serverSynced,
      message: serverSynced
        ? 'Your email address is already verified and synced.'
        : 'Your email appears verified in Firebase Auth, but server synchronization failed. Please click Refresh Status to retry.'
    };
  }
  const sent = await firebaseSendEmailVerification(fbUser);
  if (!sent) {
    throw new Error('Unable to send verification email right now. Please try again shortly.');
  }
  return {
    alreadyVerified: false,
    syncedToServer: true,
    message: `Verification email sent to ${normalizeEmail(fbUser.email || '')}. Please check your inbox and spam folder.`
  };
}

/**
 * Register a new Firebase Email/Password account cleanly in pending state.
 * Performs rollback if /usernames/{normalizedUsername} or RTDB write fails.
 * Never sets an admin role or approved status client-side.
 *
 * @param {{ fullName: string, username: string, email: string, password: string, confirmPassword: string }} payload
 */
export async function registerAccount(payload) {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new Error('An internet connection is required to create an account.');
  }

  const cleanFullName = String(payload?.fullName || '').trim();
  if (cleanFullName.length < 2 || cleanFullName.length > 80) {
    throw new Error('Full name must be between 2 and 80 characters.');
  }

  const usernameCheck = validateUsername(payload?.username || '');
  if (!usernameCheck.valid) {
    throw new Error(usernameCheck.error);
  }

  const emailCheck = validateEmail(payload?.email || '');
  if (!emailCheck.valid) {
    throw new Error(emailCheck.error);
  }

  const password = String(payload?.password || '');
  const confirmPassword = String(payload?.confirmPassword || '');
  const strength = validatePasswordStrength(password);
  if (!strength.valid) {
    throw new Error(strength.error);
  }
  if (password !== confirmPassword) {
    throw new Error('Password and Confirm Password do not match.');
  }

  initFirebase();
  initFirebaseAuth();

  manualAuthFlowCount++;
  try {
    let fbUser;
    try {
      fbUser = await firebaseRegisterEmailPassword(emailCheck.normalized, password, cleanFullName);
    } catch (err) {
      const code = getErrCode(err);
      if (code === 'auth/email-already-in-use') {
        throw new Error('An account with this email already exists. Try signing in or resetting your password.', { cause: err });
      }
      if (code === 'auth/weak-password') {
        throw new Error('Password does not meet security requirements.', { cause: err });
      }
      if (code === 'auth/invalid-email') {
        throw new Error('Please enter a valid email address.', { cause: err });
      }
      if (code === 'auth/network-request-failed') {
        throw new Error('Network error while creating your account. Please check your connection.', { cause: err });
      }
      throw new Error(getErrMessage(err) || 'Unable to create account right now.', { cause: err });
    }

    const now = new Date().toISOString();
    const emailVerified = Boolean(fbUser?.emailVerified === true);
    const userRecord = {
      uid: fbUser.uid,
      email: emailCheck.normalized,
      username: usernameCheck.normalized,
      fullName: cleanFullName,
      name: cleanFullName,
      authProvider: 'password',
      emailVerified,
      status: 'pending',
      createdAt: now,
      updatedAt: now
    };
    const usernameIndex = {
      uid: fbUser.uid,
      email: emailCheck.normalized
    };
    const requestRecord = {
      uid: fbUser.uid,
      email: emailCheck.normalized,
      username: usernameCheck.normalized,
      fullName: cleanFullName,
      authProvider: 'password',
      emailVerified,
      status: 'pending',
      requestedAt: now,
      updatedAt: now
    };

    try {
      await cloudUpdatePaths({
        [`users/${fbUser.uid}`]: userRecord,
        [`usernames/${usernameCheck.normalized}`]: usernameIndex,
        [`registrationRequests/${fbUser.uid}`]: requestRecord
      });
    } catch (rtdbErr) {
      // Atomic cleanup so no orphaned Firebase Auth user remains if username claim / rule check fails
      await firebaseDeleteCurrentAuthUser().catch(() => firebaseSignOut().catch(() => { }));
      const msg = getErrMessage(rtdbErr).toLowerCase();
      if (msg.includes('permission_denied') || msg.includes('permission denied')) {
        throw new Error('This username could not be claimed (it may already be in use). Please try another username.', { cause: rtdbErr });
      }
      throw new Error('Registration could not be finalized. Please check your connection and try again.', { cause: rtdbErr });
    }

    let verificationEmailSent = false;
    try {
      verificationEmailSent = Boolean(await firebaseSendEmailVerification(fbUser));
    } catch (verifyErr) {
      console.warn('Initial verification email could not be sent:', verifyErr);
    }

    ensureAuthStateObserver();
    attachUserStatusWatcher(fbUser);
    const profile = buildProfileFromRtdb(fbUser, userRecord, false);
    const resolved = await applyResolvedAccountState(profile, true, 'registered');
    return { ...resolved, verificationEmailSent };
  } finally {
    manualAuthFlowCount = Math.max(0, manualAuthFlowCount - 1);
  }
}

/**
 * Sign in via Firebase GoogleAuthProvider (popup primary with redirect fallback).
 * Existing approved/pending/rejected/disabled RTDB profiles are preserved without overwriting;
 * brand-new accounts enter `needs_username` first to collect a unique username before entering Pending Approval.
 *
 * @param {{ allowRedirectFallback?: boolean }} [opts]
 */
export async function signInWithGoogle(opts = {}) {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new Error('Network error during Google Sign-In. Please check your internet connection.');
  }

  initFirebase();
  initFirebaseAuth();
  setPendingAuthNotice('');

  manualAuthFlowCount++;
  try {
    let googleRes;
    try {
      googleRes = await firebaseSignInWithGoogle(opts);
    } catch (err) {
      throw new Error(mapGoogleAuthError(err), { cause: err });
    }

    if (googleRes?.redirected) {
      return { status: 'redirecting', redirected: true, user: null, account: null };
    }

    const fbUser = googleRes?.user || getCurrentFirebaseAuthUser();
    if (!fbUser || !fbUser.uid) {
      throw new Error('Google Sign-In did not return a valid Firebase user session.');
    }
    if (!fbUser.email || fbUser.emailVerified === false) {
      await firebaseSignOut().catch(() => { });
      throw new Error('Your Google account must provide a verified email address.');
    }

    resetLoginAttempts(normalizeEmail(fbUser.email));
    ensureAuthStateObserver();

    const { profile, offlineUnverified } = await resolveAuthoritativeProfile(fbUser);
    if (profile?.status !== 'needs_username') {
      attachUserStatusWatcher(fbUser);
    }
    const reason = profile?.status === 'needs_username' ? 'google_needs_username' : 'google_signed_in';
    const resolved = await applyResolvedAccountState(profile, true, reason);
    return { ...resolved, redirected: false, offlineUnverified };
  } finally {
    manualAuthFlowCount = Math.max(0, manualAuthFlowCount - 1);
  }
}

/**
 * Finalize a Google account's first-time registration by claiming a unique private username
 * and entering the Pending Approval workflow atomically (never self-approving and never overwriting existing users).
 *
 * @param {{ fullName?: string, username: string }} payload
 */
export async function completeGoogleRegistration(payload) {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new Error('An internet connection is required to complete registration.');
  }

  initFirebase();
  initFirebaseAuth();

  const fbUser = getCurrentFirebaseAuthUser();
  if (!fbUser || !fbUser.uid) {
    throw new Error('Your Google sign-in session is no longer active. Please continue with Google again.');
  }
  const cleanEmail = normalizeEmail(fbUser.email || '');
  const emailCheck = validateEmail(cleanEmail);
  if (!emailCheck.valid || fbUser.emailVerified === false) {
    await firebaseSignOut().catch(() => { });
    throw new Error('A verified email address from Google is required to register.');
  }

  const fallbackName = String(fbUser.displayName || cleanEmail.split('@')[0] || '').trim();
  const cleanFullName = String(payload?.fullName ?? fallbackName).trim();
  if (cleanFullName.length < 2 || cleanFullName.length > 80) {
    throw new Error('Full name must be between 2 and 80 characters.');
  }

  const usernameCheck = validateUsername(payload?.username || '');
  if (!usernameCheck.valid) {
    throw new Error(usernameCheck.error);
  }

  manualAuthFlowCount++;
  try {
    // Safety guard: never overwrite an existing user profile (race or pre-existing email/password profile)
    const existingUser = await cloudGetPath(`users/${fbUser.uid}`, { allowNull: true, timeoutMs: 7000 });
    if (existingUser && !shouldCollectMissingUsername(existingUser)) {
      const existingProfile = buildProfileFromRtdb(fbUser, existingUser, false);
      if (existingProfile.status === 'approved' && (existingProfile.role === 'admin' || existingProfile.role === 'worker')) {
        await saveAuthMeta(existingProfile.uid, existingProfile);
      }
      ensureAuthStateObserver();
      attachUserStatusWatcher(fbUser);
      return applyResolvedAccountState(existingProfile, true, 'existing_profile_preserved');
    }

    const now = new Date().toISOString();
    const userRecord = {
      uid: fbUser.uid,
      email: emailCheck.normalized,
      username: usernameCheck.normalized,
      fullName: cleanFullName,
      name: cleanFullName,
      authProvider: 'google.com',
      emailVerified: fbUser.emailVerified === true,
      status: 'pending',
      createdAt: now,
      updatedAt: now
    };
    const usernameIndex = {
      uid: fbUser.uid,
      email: emailCheck.normalized
    };
    const requestRecord = {
      uid: fbUser.uid,
      email: emailCheck.normalized,
      username: usernameCheck.normalized,
      fullName: cleanFullName,
      authProvider: 'google.com',
      emailVerified: fbUser.emailVerified === true,
      status: 'pending',
      requestedAt: now,
      updatedAt: now
    };

    try {
      await cloudUpdatePaths({
        [`users/${fbUser.uid}`]: userRecord,
        [`usernames/${usernameCheck.normalized}`]: usernameIndex,
        [`registrationRequests/${fbUser.uid}`]: requestRecord
      });
    } catch (rtdbErr) {
      const msg = getErrMessage(rtdbErr).toLowerCase();
      if (msg.includes('permission_denied') || msg.includes('permission denied')) {
        throw new Error(
          'Registration could not be completed. This username is already taken, or your email account requires verification before registering. Please choose another username.',
          { cause: rtdbErr }
        );
      }
      throw new Error('Could not complete Google registration right now. Please check your connection and try again.', { cause: rtdbErr });
    }

    ensureAuthStateObserver();
    attachUserStatusWatcher(fbUser);
    const profile = buildProfileFromRtdb(fbUser, userRecord, false);
    return applyResolvedAccountState(profile, true, 'google_registered');
  } finally {
    manualAuthFlowCount = Math.max(0, manualAuthFlowCount - 1);
  }
}

/**
 * Sign in with either normalized username OR email + password.
 * Resolves authoritative RTDB /users/{uid} role and approval status.
 *
 * @param {string} identifier
 * @param {string} password
 */
export async function signInWithIdentifier(identifier, password) {
  const cleanIdentifier = String(identifier || '').trim();
  const cleanPassword = String(password || '');
  if (!cleanIdentifier || !cleanPassword) {
    throw new Error('Please enter both your email or username and your password.');
  }

  const throttleKey = cleanIdentifier.toLowerCase();
  const remainingMs = getLockoutRemainingMs(throttleKey);
  if (remainingMs > 0) {
    const secs = Math.ceil(remainingMs / 1000);
    throw new Error(`Too many failed sign-in attempts. Please wait ${secs} seconds or reset your password.`);
  }

  initFirebase();
  initFirebaseAuth();

  let emailToAuth;
  if (isEmailIdentifier(cleanIdentifier)) {
    const emailCheck = validateEmail(cleanIdentifier);
    if (!emailCheck.valid) {
      throw new Error('Please enter a valid email address or username.');
    }
    emailToAuth = emailCheck.normalized;
  } else {
    const normalizedUsername = normalizeUsername(cleanIdentifier);
    if (!USERNAME_REGEX.test(normalizedUsername)) {
      recordFailedAttempt(throttleKey);
      throw new Error('Invalid email/username or password.');
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      throw new Error('Signing in by username requires an internet connection. Please connect or use your email address.');
    }
    const resolved = await resolveUsernameEmailViaBackend(normalizedUsername);
    if (!resolved.configured) {
      throw new Error('Username login is temporarily unavailable. Please sign in using your email address.');
    }
    if (!resolved.email) {
      const attempt = recordFailedAttempt(throttleKey);
      if (attempt.lockedUntil) {
        throw new Error(`Too many failed attempts. Sign-in temporarily paused for ${Math.ceil(LOCKOUT_DURATION_MS / 1000)} seconds.`);
      }
      throw new Error('Invalid email/username or password.');
    }
    emailToAuth = normalizeEmail(resolved.email);
  }

  manualAuthFlowCount++;
  try {
    let fbUser;
    try {
      fbUser = await firebaseSignInEmailPassword(emailToAuth, cleanPassword);
    } catch (err) {
      const code = getErrCode(err);
      if (code === 'auth/too-many-requests') {
        throw new Error('Too many failed sign-in attempts. Please wait a few minutes or reset your password.', { cause: err });
      }
      if (code === 'auth/network-request-failed') {
        throw new Error('Network error during sign-in. Please check your internet connection.', { cause: err });
      }
      if (code === 'auth/user-disabled') {
        throw new Error('This account has been disabled. Please contact your administrator.', { cause: err });
      }
      const attempt = recordFailedAttempt(throttleKey);
      if (attempt.lockedUntil) {
        throw new Error(`Too many failed attempts. Sign-in temporarily paused for ${Math.ceil(LOCKOUT_DURATION_MS / 1000)} seconds.`, { cause: err });
      }
      throw new Error('Invalid email/username or password.', { cause: err });
    }

    resetLoginAttempts(throttleKey);
    ensureAuthStateObserver();
    const { profile, offlineUnverified } = await resolveAuthoritativeProfile(fbUser);
    attachUserStatusWatcher(fbUser);
    const resolved = await applyResolvedAccountState(profile, true, 'signed_in');
    return { ...resolved, offlineUnverified };
  } finally {
    manualAuthFlowCount = Math.max(0, manualAuthFlowCount - 1);
  }
}

/**
 * Send a Firebase password reset email from an email address or mapped username.
 * Uses uniform non-enumerating success copy when target account cannot be verified.
 *
 * @param {string} identifier
 */
export async function requestPasswordReset(identifier) {
  const cleanIdentifier = String(identifier || '').trim();
  if (!cleanIdentifier) {
    throw new Error('Please enter your email address or username.');
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new Error('An internet connection is required to send a password reset email.');
  }

  initFirebase();
  initFirebaseAuth();

  let targetEmail;
  if (isEmailIdentifier(cleanIdentifier)) {
    const emailCheck = validateEmail(cleanIdentifier);
    if (!emailCheck.valid) {
      throw new Error(emailCheck.error);
    }
    targetEmail = emailCheck.normalized;
  } else {
    const usernameCheck = validateUsername(cleanIdentifier);
    if (!usernameCheck.valid) {
      return {
        sent: true,
        message: 'If an account matches that identifier, a password reset link has been sent to its registered email.'
      };
    }
    const resolved = await resolveUsernameEmailViaBackend(usernameCheck.normalized);
    if (!resolved.configured) {
      throw new Error('Username login is temporarily unavailable. Please enter your registered email address.');
    }
    targetEmail = normalizeEmail(resolved.email || '');
  }

  if (targetEmail) {
    try {
      await firebaseSendPasswordReset(targetEmail);
    } catch (err) {
      const code = getErrCode(err);
      if (code === 'auth/network-request-failed') {
        throw new Error('Network error while sending password reset email. Please try again.', { cause: err });
      }
      if (code === 'auth/too-many-requests') {
        throw new Error('Too many password reset requests. Please wait a few minutes and try again.', { cause: err });
      }
      // Deliberately suppress auth/user-not-found to prevent account enumeration
    }
  }

  return {
    sent: true,
    message: 'If an account matches that email or username, a password reset link has been sent.'
  };
}

/**
 * Sign out completely from Firebase Auth, wipe in-memory session & cached local IndexedDB stores.
 */
export async function logout() {
  watchedUserUid = null;
  setPendingAuthNotice('');
  unsubscribeAllPaths();
  setSessionSnapshot(null);
  setAccountStateSnapshot(null);
  clearLegacyLocalStorageKeys();

  await clearSensitiveSessionData({ clearSyncQueue: false }).catch(() => { });
  await firebaseSignOut().catch(() => { });

  dispatchAuthChange({ reason: 'logout', status: 'unauthenticated' });
}

/** @returns {UserSession | null} */
export function getCurrentUser() {
  return getSessionSnapshot();
}

export function getCurrentAccountState() {
  return getAccountStateSnapshot();
}

export function isAdmin() {
  const user = getCurrentUser();
  return Boolean(user && user.status === 'approved' && user.role === 'admin');
}

export function isWorker() {
  const user = getCurrentUser();
  return Boolean(user && user.status === 'approved' && user.role === 'worker');
}

/**
 * Test-only helper for headless Vitest suites simulating an authenticated approved or unapproved state
 * strictly in memory (never touches localStorage).
 * @param {any} user
 */
export function setTestSessionUser(user) {
  const inVitest =
    (typeof import.meta !== 'undefined' && Boolean(/** @type {any} */(import.meta).env?.VITEST)) ||
    Boolean(/** @type {any} */(globalThis)?.process?.env?.VITEST);
  if (!inVitest) {
    throw new Error('Unauthorized: setTestSessionUser is restricted strictly to test environments.');
  }
  clearLegacyLocalStorageKeys();
  if (!user) {
    setSessionSnapshot(null);
    setAccountStateSnapshot(null);
    return null;
  }
  const normalized = {
    ...user,
    uid: String(user.uid || user.id || ''),
    status: user.status || 'approved',
    role: user.role === 'admin' || user.role === 'worker' ? user.role : null,
    fullName: user.fullName || user.name || user.username || 'User',
    name: user.name || user.fullName || user.username || 'User'
  };
  setAccountStateSnapshot(sanitizePublicAccountState(normalized));
  setSessionSnapshot(normalized);
  return getCurrentUser();
}

/* =========================================================================
 * Admin-Only Account Approvals, Role Assignments & Immutable Audit Logs
 * ========================================================================= */

function assertAdminActor() {
  const actor = getCurrentUser();
  if (!actor || actor.status !== 'approved' || actor.role !== 'admin') {
    throw new Error('Unauthorized: Administrator privileges are required.');
  }
  return actor;
}

function normalizeMapRecords(rawObj) {
  if (!rawObj || typeof rawObj !== 'object') return [];
  return Object.entries(rawObj)
    .filter(([, v]) => v && typeof v === 'object')
    .map(([key, v]) => ({ ...v, uid: v.uid || v.id || key }));
}

function buildAuditEntry(actor, action, target, details = {}) {
  const now = new Date().toISOString();
  const id = createAuditId();
  return {
    id,
    action,
    actorUid: String(actor.uid || actor.id || ''),
    actorName: String(actor.fullName || actor.name || actor.username || 'Admin'),
    actorEmail: normalizeEmail(actor.email || ''),
    targetUid: String(target.uid || ''),
    targetEmail: normalizeEmail(target.email || ''),
    targetUsername: normalizeUsername(target.username || ''),
    targetName: String(target.fullName || target.name || target.username || ''),
    previousRole: details.previousRole ?? target.role ?? null,
    newRole: details.newRole ?? null,
    previousStatus: details.previousStatus ?? target.status ?? null,
    newStatus: details.newStatus ?? null,
    note: String(details.note || '').trim().slice(0, 240),
    createdAt: now
  };
}

const LEGACY_CREDENTIAL_FIELDS = ['pin', 'pinHash', 'pinSalt', 'password', 'passwordHash'];

/**
 * Remove legacy plaintext or hashed credential fields from a team member object before saving.
 * Does not touch unrelated records.
 * @param {any} member
 */
export function stripLegacyTeamCredentials(member) {
  if (!member || typeof member !== 'object') return member;
  for (const field of LEGACY_CREDENTIAL_FIELDS) {
    delete member[field];
  }
  return member;
}

function resolvePreservedAuthMeta(existingUser, existingRequest) {
  const rawProvider = existingUser?.authProvider || existingRequest?.authProvider;
  const authProvider = rawProvider === 'google.com' ? 'google.com' : 'password';
  const emailVerified = Boolean(existingUser?.emailVerified === true || existingRequest?.emailVerified === true);
  return { authProvider, emailVerified };
}

async function prepareLinkedTeamMemberMutation({
  targetUser,
  role,
  active,
  preferredMemberId = null,
  specialty = '',
  avatarColor = '#3b82f6'
}) {
  if (!isStoreAllowedForSession('teamMembers')) {
    return {
      memberId: preferredMemberId || targetUser.teamMemberId || targetUser.uid,
      memberRecord: null
    };
  }

  const allMembers = await getAll('teamMembers');
  if (preferredMemberId) {
    const explicitCandidate = allMembers.find(m => String(m.id) === String(preferredMemberId));
    if (explicitCandidate && explicitCandidate.authUid && String(explicitCandidate.authUid) !== String(targetUser.uid)) {
      throw new Error('Conflict: That legacy staff profile is already linked to another user account.');
    }
  }

  const existing = allMembers.find(m =>
    (preferredMemberId && String(m.id) === String(preferredMemberId)) ||
    (targetUser.teamMemberId && String(m.id) === String(targetUser.teamMemberId)) ||
    (m.authUid && String(m.authUid) === String(targetUser.uid)) ||
    (targetUser.email && m.email && normalizeEmail(m.email) === normalizeEmail(targetUser.email)) ||
    (targetUser.username && m.username && normalizeUsername(m.username) === normalizeUsername(targetUser.username))
  );

  const now = new Date().toISOString();
  if (existing) {
    if (existing.authUid && String(existing.authUid) !== String(targetUser.uid)) {
      throw new Error('Conflict: Matching staff roster entry is already bound to a different Auth UID.');
    }
    const cleanMember = stripLegacyTeamCredentials({
      ...existing,
      authUid: String(targetUser.uid),
      name: String(targetUser.fullName || targetUser.name || existing.name || targetUser.username || 'Staff'),
      username: normalizeUsername(targetUser.username || existing.username || ''),
      email: normalizeEmail(targetUser.email || existing.email || ''),
      role,
      specialty: String(specialty || existing.specialty || (role === 'admin' ? 'Owner & Management' : 'Workshop Staff')),
      avatarColor: String(avatarColor || existing.avatarColor || '#3b82f6'),
      active: Boolean(active),
      updatedAt: now
    });
    return { memberId: cleanMember.id, memberRecord: cleanMember };
  }

  const resolvedId = preferredMemberId || targetUser.teamMemberId || String(targetUser.uid);
  const newMember = {
    id: resolvedId,
    authUid: String(targetUser.uid),
    name: String(targetUser.fullName || targetUser.name || targetUser.username || 'Staff'),
    username: normalizeUsername(targetUser.username || ''),
    email: normalizeEmail(targetUser.email || ''),
    role,
    specialty: String(specialty || (role === 'admin' ? 'Owner & Management' : 'Workshop Staff')),
    avatarColor: String(avatarColor || '#3b82f6'),
    active: Boolean(active),
    createdAt: now,
    updatedAt: now
  };
  return { memberId: resolvedId, memberRecord: newMember };
}

async function assertNotLastApprovedAdmin(targetUid) {
  const rawUsers = await cloudGetPath('users', { allowNull: true, timeoutMs: 7000 });
  const users = normalizeMapRecords(rawUsers);
  const approvedAdmins = users.filter(u => u.status === 'approved' && u.role === 'admin');
  if (approvedAdmins.length <= 1 && approvedAdmins.some(u => String(u.uid) === String(targetUid))) {
    throw new Error('Safety guard: Cannot disable or demote the last remaining active administrator account.');
  }
}

function assertExpectedStatus(base, expectedStatus) {
  if (expectedStatus && base?.status && base.status !== expectedStatus) {
    throw new Error(`Concurrent update detected: account status is now "${base.status}". Please refresh the list.`);
  }
}

/**
 * Load users, registrationRequests, auditLogs, and teamMembers for Admin Team & Access Management.
 */
export async function loadAdminAccountManagementData() {
  assertAdminActor();
  const [rawUsers, rawRequests, rawAuditLogs, teamMembers] = await Promise.all([
    cloudGetPath('users', { allowNull: true, timeoutMs: 8000 }).catch(() => null),
    cloudGetPath('registrationRequests', { allowNull: true, timeoutMs: 8000 }).catch(() => null),
    cloudGetPath('auditLogs', { allowNull: true, timeoutMs: 8000 }).catch(() => null),
    getAll('teamMembers').catch(() => [])
  ]);

  const users = normalizeMapRecords(rawUsers);
  const requests = normalizeMapRecords(rawRequests);
  const requestMap = new Map(requests.map(r => [String(r.uid), r]));

  // Merge request records with user records keyed by uid
  const accountMap = new Map();
  for (const r of requests) {
    accountMap.set(String(r.uid), {
      uid: String(r.uid),
      email: normalizeEmail(r.email || ''),
      username: normalizeUsername(r.username || ''),
      fullName: String(r.fullName || r.name || '').trim(),
      authProvider: r.authProvider === 'google.com' ? 'google.com' : 'password',
      emailVerified: Boolean(r.emailVerified === true),
      status: r.status || 'pending',
      role: r.assignedRole || null,
      teamMemberId: r.teamMemberId ?? null,
      requestedAt: r.requestedAt || r.createdAt || null,
      updatedAt: r.updatedAt || null
    });
  }
  for (const u of users) {
    const req = requestMap.get(String(u.uid));
    const { authProvider, emailVerified } = resolvePreservedAuthMeta(u, req);
    accountMap.set(String(u.uid), {
      uid: String(u.uid),
      email: normalizeEmail(u.email || req?.email || ''),
      username: normalizeUsername(u.username || req?.username || ''),
      fullName: String(u.fullName || u.name || req?.fullName || '').trim(),
      authProvider,
      emailVerified,
      status: u.status || req?.status || 'pending',
      role: u.role === 'admin' || u.role === 'worker' ? u.role : null,
      teamMemberId: u.teamMemberId ?? req?.teamMemberId ?? null,
      requestedAt: u.createdAt || req?.requestedAt || null,
      approvedAt: u.approvedAt || req?.reviewedAt || null,
      approvedBy: u.approvedBy || req?.reviewedBy || null,
      updatedAt: u.updatedAt || req?.updatedAt || null
    });
  }

  const accounts = Array.from(accountMap.values()).sort((a, b) => {
    const weight = { pending: 0, approved: 1, rejected: 2, disabled: 3 };
    const wDiff = (weight[a.status] ?? 9) - (weight[b.status] ?? 9);
    if (wDiff !== 0) return wDiff;
    return new Date(b.requestedAt || b.updatedAt || 0).getTime() - new Date(a.requestedAt || a.updatedAt || 0).getTime();
  });

  const auditLogs = normalizeMapRecords(rawAuditLogs).sort(
    (a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime()
  );

  return { accounts, auditLogs, teamMembers };
}

/**
 * Approve a pending or rejected registration and explicitly assign 'admin' or 'worker' role.
 *
 * @param {{ targetUid: string, role: UserRole, linkTeamMemberId?: string|number|null, specialty?: string, avatarColor?: string, note?: string, expectedStatus?: string }} options
 */
export async function approveAccount(options) {
  const actor = assertAdminActor();
  const targetUid = String(options?.targetUid || '').trim();
  const role = options?.role;
  if (!targetUid) throw new Error('Target account UID is required.');
  if (role !== 'admin' && role !== 'worker') {
    throw new Error('An explicit valid role ("admin" or "worker") must be selected.');
  }

  const [existingUser, existingRequest] = await Promise.all([
    cloudGetPath(`users/${targetUid}`, { allowNull: true, timeoutMs: 7000 }),
    cloudGetPath(`registrationRequests/${targetUid}`, { allowNull: true, timeoutMs: 7000 })
  ]);

  const base = existingUser || existingRequest;
  if (!base) {
    throw new Error('Registration record not found.');
  }
  assertExpectedStatus(base, options?.expectedStatus);

  const { authProvider, emailVerified } = resolvePreservedAuthMeta(existingUser, existingRequest);
  const targetUser = {
    uid: targetUid,
    email: normalizeEmail(base.email || ''),
    username: normalizeUsername(base.username || ''),
    fullName: String(base.fullName || base.name || base.username || '').trim(),
    authProvider,
    emailVerified,
    status: base.status || 'pending',
    role: base.role || null,
    teamMemberId: base.teamMemberId ?? null,
    createdAt: base.createdAt || base.requestedAt || new Date().toISOString()
  };

  const { memberId: linkedId, memberRecord } = await prepareLinkedTeamMemberMutation({
    targetUser,
    role,
    active: true,
    preferredMemberId: options?.linkTeamMemberId ?? null,
    specialty: options?.specialty || '',
    avatarColor: options?.avatarColor || '#3b82f6'
  });

  const now = new Date().toISOString();
  const updatedUser = {
    uid: targetUid,
    email: targetUser.email,
    username: targetUser.username,
    fullName: targetUser.fullName,
    name: targetUser.fullName,
    authProvider,
    emailVerified,
    role,
    status: 'approved',
    teamMemberId: linkedId,
    approvedBy: String(actor.uid || actor.id || ''),
    approvedAt: now,
    createdAt: targetUser.createdAt,
    updatedAt: now
  };
  const updatedRequest = {
    uid: targetUid,
    email: targetUser.email,
    username: targetUser.username,
    fullName: targetUser.fullName,
    authProvider,
    emailVerified,
    status: 'approved',
    assignedRole: role,
    teamMemberId: linkedId,
    requestedAt: existingRequest?.requestedAt || targetUser.createdAt,
    reviewedBy: String(actor.uid || actor.id || ''),
    reviewedAt: now,
    updatedAt: now
  };
  const teamProfile = {
    id: String(linkedId),
    authUid: targetUid,
    name: targetUser.fullName,
    role,
    specialty: String(options?.specialty || (role === 'admin' ? 'Owner & Management' : 'Workshop Staff')),
    avatarColor: String(options?.avatarColor || '#3b82f6'),
    active: true,
    updatedAt: now
  };
  const auditEntry = buildAuditEntry(actor, 'account_approved', targetUser, {
    previousRole: base.role || null,
    newRole: role,
    previousStatus: base.status || 'pending',
    newStatus: 'approved',
    note: options?.note || ''
  });

  /** @type {Record<string, any>} */
  const updates = {
    [`users/${targetUid}`]: updatedUser,
    [`registrationRequests/${targetUid}`]: updatedRequest,
    [`teamProfiles/${String(linkedId)}`]: teamProfile,
    [`auditLogs/${auditEntry.id}`]: auditEntry
  };
  if (memberRecord) {
    updates[`teamMembers/${String(linkedId)}`] = memberRecord;
  }

  await cloudUpdatePaths(updates);
  if (memberRecord) {
    await syncLocalRecordAfterAtomicCommit('teamMembers', memberRecord);
  }
  await syncLocalRecordAfterAtomicCommit('teamProfiles', teamProfile);

  return { user: updatedUser, auditEntry };
}

/**
 * Reject an account request. Internal rejection remarks stay strictly inside Admin-only /auditLogs.
 *
 * @param {{ targetUid: string, note?: string, expectedStatus?: string }} options
 */
export async function rejectAccount(options) {
  const actor = assertAdminActor();
  const targetUid = String(options?.targetUid || '').trim();
  if (!targetUid) throw new Error('Target account UID is required.');
  if (String(actor.uid || actor.id) === targetUid) {
    throw new Error('Administrators cannot reject their own active account.');
  }

  const [existingUser, existingRequest] = await Promise.all([
    cloudGetPath(`users/${targetUid}`, { allowNull: true, timeoutMs: 7000 }),
    cloudGetPath(`registrationRequests/${targetUid}`, { allowNull: true, timeoutMs: 7000 })
  ]);
  const base = existingUser || existingRequest;
  if (!base) throw new Error('Account record not found.');
  assertExpectedStatus(base, options?.expectedStatus);

  const now = new Date().toISOString();
  const { authProvider, emailVerified } = resolvePreservedAuthMeta(existingUser, existingRequest);
  const updatedUser = {
    uid: targetUid,
    email: normalizeEmail(base.email || ''),
    username: normalizeUsername(base.username || ''),
    fullName: String(base.fullName || base.name || base.username || '').trim(),
    name: String(base.fullName || base.name || base.username || '').trim(),
    authProvider,
    emailVerified,
    status: 'rejected',
    teamMemberId: base.teamMemberId ?? null,
    createdAt: base.createdAt || base.requestedAt || now,
    updatedAt: now
  };
  const updatedRequest = {
    uid: targetUid,
    email: updatedUser.email,
    username: updatedUser.username,
    fullName: updatedUser.fullName,
    authProvider,
    emailVerified,
    status: 'rejected',
    requestedAt: existingRequest?.requestedAt || updatedUser.createdAt,
    reviewedBy: String(actor.uid || actor.id || ''),
    reviewedAt: now,
    updatedAt: now
  };
  const auditEntry = buildAuditEntry(actor, 'account_rejected', { ...base, uid: targetUid }, {
    previousRole: base.role || null,
    newRole: null,
    previousStatus: base.status || 'pending',
    newStatus: 'rejected',
    note: options?.note || ''
  });

  /** @type {Record<string, any>} */
  const updates = {
    [`users/${targetUid}`]: updatedUser,
    [`registrationRequests/${targetUid}`]: updatedRequest,
    [`auditLogs/${auditEntry.id}`]: auditEntry
  };
  if (base.teamMemberId !== undefined && base.teamMemberId !== null) {
    updates[`teamProfiles/${String(base.teamMemberId)}/active`] = false;
    updates[`teamProfiles/${String(base.teamMemberId)}/updatedAt`] = now;
  }

  await cloudUpdatePaths(updates);
  return { user: updatedUser, auditEntry };
}

/**
 * Disable an approved or pending user account immediately (terminating operational access).
 *
 * @param {{ targetUid: string, note?: string, expectedStatus?: string }} options
 */
export async function disableAccount(options) {
  const actor = assertAdminActor();
  const targetUid = String(options?.targetUid || '').trim();
  if (!targetUid) throw new Error('Target account UID is required.');
  if (String(actor.uid || actor.id) === targetUid) {
    throw new Error('Safety guard: You cannot disable your own currently active administrator account.');
  }

  const [existingUser, existingRequest] = await Promise.all([
    cloudGetPath(`users/${targetUid}`, { allowNull: true, timeoutMs: 7000 }),
    cloudGetPath(`registrationRequests/${targetUid}`, { allowNull: true, timeoutMs: 7000 })
  ]);
  const base = existingUser || existingRequest;
  if (!base) throw new Error('Account record not found.');
  assertExpectedStatus(base, options?.expectedStatus);
  await assertNotLastApprovedAdmin(targetUid);

  const now = new Date().toISOString();
  const { authProvider, emailVerified } = resolvePreservedAuthMeta(existingUser, existingRequest);
  const updatedUser = {
    uid: targetUid,
    email: normalizeEmail(base.email || ''),
    username: normalizeUsername(base.username || ''),
    fullName: String(base.fullName || base.name || base.username || '').trim(),
    name: String(base.fullName || base.name || base.username || '').trim(),
    authProvider,
    emailVerified,
    role: base.role === 'admin' || base.role === 'worker' ? base.role : null,
    status: 'disabled',
    teamMemberId: base.teamMemberId ?? null,
    createdAt: base.createdAt || base.requestedAt || now,
    updatedAt: now
  };
  const updatedRequest = {
    uid: targetUid,
    email: updatedUser.email,
    username: updatedUser.username,
    fullName: updatedUser.fullName,
    authProvider,
    emailVerified,
    status: 'disabled',
    assignedRole: updatedUser.role,
    teamMemberId: updatedUser.teamMemberId,
    requestedAt: existingRequest?.requestedAt || updatedUser.createdAt,
    reviewedBy: String(actor.uid || actor.id || ''),
    reviewedAt: now,
    updatedAt: now
  };

  let updatedMember = null;
  if (updatedUser.teamMemberId && isStoreAllowedForSession('teamMembers')) {
    const members = await getAll('teamMembers');
    const linked = members.find(m => String(m.id) === String(updatedUser.teamMemberId) || String(m.authUid) === targetUid);
    if (linked) {
      updatedMember = stripLegacyTeamCredentials({ ...linked, active: false, updatedAt: now });
    }
  }

  const auditEntry = buildAuditEntry(actor, 'account_disabled', { ...base, uid: targetUid }, {
    previousRole: base.role || null,
    newRole: updatedUser.role,
    previousStatus: base.status || 'approved',
    newStatus: 'disabled',
    note: options?.note || ''
  });

  /** @type {Record<string, any>} */
  const updates = {
    [`users/${targetUid}`]: updatedUser,
    [`registrationRequests/${targetUid}`]: updatedRequest,
    [`auditLogs/${auditEntry.id}`]: auditEntry
  };
  if (updatedUser.teamMemberId) {
    updates[`teamProfiles/${String(updatedUser.teamMemberId)}/active`] = false;
    updates[`teamProfiles/${String(updatedUser.teamMemberId)}/updatedAt`] = now;
  }
  if (updatedMember) {
    updates[`teamMembers/${String(updatedMember.id)}`] = updatedMember;
  }

  await cloudUpdatePaths(updates);
  if (updatedMember) {
    await syncLocalRecordAfterAtomicCommit('teamMembers', updatedMember);
  }
  return { user: updatedUser, auditEntry };
}

/**
 * Reactivate a disabled or rejected account cleanly with an explicit valid role.
 *
 * @param {{ targetUid: string, role?: UserRole, note?: string, expectedStatus?: string }} options
 */
export async function reactivateAccount(options) {
  const actor = assertAdminActor();
  const targetUid = String(options?.targetUid || '').trim();
  if (!targetUid) throw new Error('Target account UID is required.');

  const existingUser = await cloudGetPath(`users/${targetUid}`, { allowNull: true, timeoutMs: 7000 });
  if (!existingUser) throw new Error('Account record not found.');
  assertExpectedStatus(existingUser, options?.expectedStatus);

  const resolvedRole = options?.role || existingUser.role || 'worker';
  return approveAccount({
    targetUid,
    role: resolvedRole,
    linkTeamMemberId: existingUser.teamMemberId ?? null,
    note: options?.note || `Reactivated by ${actor.fullName || actor.name || 'Admin'}`,
    expectedStatus: existingUser.status
  });
}

/**
 * Change an approved user's role ('admin' <-> 'worker') cleanly with self-demotion & last-admin protection.
 *
 * @param {{ targetUid: string, newRole: UserRole, note?: string, expectedStatus?: string }} options
 */
export async function changeAccountRole(options) {
  const actor = assertAdminActor();
  const targetUid = String(options?.targetUid || '').trim();
  const newRole = options?.newRole;
  if (!targetUid) throw new Error('Target account UID is required.');
  if (newRole !== 'admin' && newRole !== 'worker') {
    throw new Error('Role must be "admin" or "worker".');
  }
  if (String(actor.uid || actor.id) === targetUid && newRole !== 'admin') {
    throw new Error('Safety guard: Administrators cannot demote their own active session.');
  }

  const [existingUser, existingRequest] = await Promise.all([
    cloudGetPath(`users/${targetUid}`, { allowNull: true, timeoutMs: 7000 }),
    cloudGetPath(`registrationRequests/${targetUid}`, { allowNull: true, timeoutMs: 7000 })
  ]);
  const base = existingUser || existingRequest;
  if (!base) throw new Error('Account record not found.');
  assertExpectedStatus(base, options?.expectedStatus);
  if (newRole !== 'admin') {
    await assertNotLastApprovedAdmin(targetUid);
  }

  const previousRole = base.role || null;
  const { memberId: linkedId, memberRecord } = await prepareLinkedTeamMemberMutation({
    targetUser: { ...base, uid: targetUid },
    role: newRole,
    active: base.status === 'approved',
    preferredMemberId: base.teamMemberId ?? null
  });

  const now = new Date().toISOString();
  const { authProvider, emailVerified } = resolvePreservedAuthMeta(existingUser, existingRequest);
  const updatedUser = {
    ...base,
    uid: targetUid,
    email: normalizeEmail(base.email || ''),
    username: normalizeUsername(base.username || ''),
    fullName: String(base.fullName || base.name || base.username || '').trim(),
    name: String(base.fullName || base.name || base.username || '').trim(),
    authProvider,
    emailVerified,
    role: newRole,
    status: base.status === 'approved' ? 'approved' : (base.status || 'pending'),
    teamMemberId: linkedId,
    updatedAt: now
  };
  const updatedRequest = {
    ...(existingRequest || {}),
    uid: targetUid,
    email: updatedUser.email,
    username: updatedUser.username,
    fullName: updatedUser.fullName,
    authProvider,
    emailVerified,
    status: updatedUser.status,
    assignedRole: newRole,
    teamMemberId: linkedId,
    updatedAt: now
  };
  const auditEntry = buildAuditEntry(actor, 'role_changed', { ...base, uid: targetUid }, {
    previousRole,
    newRole,
    previousStatus: base.status || null,
    newStatus: updatedUser.status,
    note: options?.note || ''
  });

  /** @type {Record<string, any>} */
  const updates = {
    [`users/${targetUid}`]: updatedUser,
    [`registrationRequests/${targetUid}`]: updatedRequest,
    [`teamProfiles/${String(linkedId)}/role`]: newRole,
    [`teamProfiles/${String(linkedId)}/updatedAt`]: now,
    [`auditLogs/${auditEntry.id}`]: auditEntry
  };
  if (memberRecord) {
    updates[`teamMembers/${String(linkedId)}`] = memberRecord;
  }

  await cloudUpdatePaths(updates);
  if (memberRecord) {
    await syncLocalRecordAfterAtomicCommit('teamMembers', memberRecord);
  }
  return { user: updatedUser, auditEntry };
}
