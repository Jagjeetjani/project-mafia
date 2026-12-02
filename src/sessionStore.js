// @ts-check
/**
 * Project Mafia — Authoritative In-Memory Auth Session Store
 * Held strictly in JavaScript module memory (never trusted from localStorage/sessionStorage).
 */

const VALID_ROLES = new Set(['admin', 'worker']);

/** @type {import('./types.d.ts').UserSession | null} */
let activeSession = null;

/** @type {import('./types.d.ts').UserSession | null} */
let activeAccountState = null;

export function getSessionSnapshot() {
  if (
    !activeSession ||
    activeSession.status !== 'approved' ||
    activeSession.active === false ||
    !VALID_ROLES.has(/** @type {string} */ (activeSession.role))
  ) {
    return null;
  }
  return activeSession;
}

export function setSessionSnapshot(session) {
  if (!session) {
    activeSession = null;
    return null;
  }
  const role = VALID_ROLES.has(session.role) ? session.role : null;
  activeSession = {
    ...session,
    id: session.id ?? session.teamMemberId ?? session.uid,
    uid: String(session.uid || session.id || ''),
    email: typeof session.email === 'string' ? session.email : '',
    username: typeof session.username === 'string' ? session.username : '',
    fullName: typeof session.fullName === 'string' ? session.fullName : (session.name || ''),
    name: typeof session.name === 'string' ? session.name : (session.fullName || session.username || 'Staff'),
    role,
    status: session.status || 'approved',
    teamMemberId: session.teamMemberId ?? session.id ?? session.uid,
    specialty: typeof session.specialty === 'string' ? session.specialty : '',
    avatarColor: typeof session.avatarColor === 'string' ? session.avatarColor : '#6366f1',
    active: session.active !== false
  };
  return activeSession;
}

export function getAccountStateSnapshot() {
  return activeAccountState ? { ...activeAccountState } : null;
}

export function setAccountStateSnapshot(state) {
  activeAccountState = state ? { ...state } : null;
  return getAccountStateSnapshot();
}
