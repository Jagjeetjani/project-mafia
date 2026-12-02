/**
 * Project Mafia — Trusted One-Time First Owner Administrator Bootstrap CLI
 *
 * Strictly CLI-only administrative tool using Firebase Admin SDK.
 * - Never imported by frontend code, Vite builds, or GitHub Actions workflows.
 * - Refuses to execute inside browsers, CI environments, or with credentials stored inside the repository.
 * - Requires explicit --confirm-first-admin, --uid=<FirebaseAuthUID>, --username=<handle>,
 *   --full-name=<name>, and external GOOGLE_APPLICATION_CREDENTIALS outside the repo.
 * - Never creates passwords, stores plaintext secrets, or logs tokens/keys.
 */
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ALLOWED_PROJECT_ID = 'project-mafia-d940c';
export const ALLOWED_OWNER_EMAIL = 'jagjeetsinghjani3@gmail.com';
export const ALLOWED_DATABASE_URL = 'https://project-mafia-d940c-default-rtdb.asia-southeast1.firebasedatabase.app';
const USERNAME_REGEX = /^[a-z0-9][a-z0-9_-]{2,29}$/;

export function parseCliArgs(argv = []) {
  const out = {};
  for (const raw of argv) {
    if (!raw.startsWith('--')) continue;
    const eqIdx = raw.indexOf('=');
    if (eqIdx === -1) {
      out[raw.slice(2)] = true;
    } else {
      out[raw.slice(2, eqIdx)] = raw.slice(eqIdx + 1);
    }
  }
  return out;
}

export function assertPathOutsideRepo(rawPath, envName, repoRoot = process.cwd()) {
  const resolvedRepo = path.resolve(repoRoot);
  const resolvedTarget = path.resolve(String(rawPath || '').trim());
  const rel = path.relative(resolvedRepo, resolvedTarget);
  if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) {
    throw new Error(
      `SECURITY BLOCK: Refusing ${envName} stored inside the repository folder. Move it to a secure temporary directory outside the repo.`
    );
  }
  return resolvedTarget;
}

/**
 * Validate strict safety preconditions before loading credentials or contacting Firebase.
 */
export function assertBootstrapPreconditions(args, env = process.env, repoRoot = process.cwd()) {
  if (typeof window !== 'undefined') {
    throw new Error('SECURITY BLOCK: First-admin bootstrap cannot run inside a browser context.');
  }
  if (env.GITHUB_ACTIONS === 'true' || env.CI === 'true') {
    throw new Error('SECURITY BLOCK: First-admin bootstrap is disabled in CI / GitHub Actions environments.');
  }
  if (args['confirm-first-admin'] !== true) {
    throw new Error('Missing --confirm-first-admin confirmation flag. Refusing unattended execution.');
  }

  const email = String(args.email || ALLOWED_OWNER_EMAIL).trim().toLowerCase();
  if (email !== ALLOWED_OWNER_EMAIL) {
    throw new Error(`SECURITY BLOCK: Owner email mismatch. Expected ${ALLOWED_OWNER_EMAIL}.`);
  }

  const uid = String(args.uid || '').trim();
  if (!uid || uid.length < 10 || uid.includes('/') || uid.includes('.')) {
    throw new Error('Missing or invalid --uid=<FirebaseAuthUID> parameter.');
  }

  const username = String(args.username || 'jaggix').trim().toLowerCase();
  if (!USERNAME_REGEX.test(username)) {
    throw new Error('Invalid --username: use 3–30 lowercase letters, digits, "-" or "_" only.');
  }

  const fullName = String(args['full-name'] || 'Jagjeet Singh').trim();
  if (!fullName || fullName.length > 120) {
    throw new Error('Invalid --full-name (1–120 characters required).');
  }

  const credPathRaw = String(env.GOOGLE_APPLICATION_CREDENTIALS || '').trim();
  if (!credPathRaw) {
    throw new Error('Missing GOOGLE_APPLICATION_CREDENTIALS pointing to a temporary external service-account JSON file.');
  }

  const resolvedCred = assertPathOutsideRepo(credPathRaw, 'GOOGLE_APPLICATION_CREDENTIALS', repoRoot);
  if (!fs.existsSync(resolvedCred)) {
    throw new Error('GOOGLE_APPLICATION_CREDENTIALS file does not exist at the specified external path.');
  }

  const adminDirRaw = String(env.FIREBASE_ADMIN_DIR || '').trim();
  let resolvedAdminDir = null;
  if (adminDirRaw) {
    resolvedAdminDir = assertPathOutsideRepo(adminDirRaw, 'FIREBASE_ADMIN_DIR', repoRoot);
    if (!fs.existsSync(resolvedAdminDir)) {
      throw new Error('FIREBASE_ADMIN_DIR folder does not exist at the specified external path.');
    }
  }

  return {
    email,
    uid,
    username,
    fullName,
    credPath: resolvedCred,
    adminDir: resolvedAdminDir,
    linkLegacyTeamId: args['link-legacy-team-id'] ? String(args['link-legacy-team-id']).trim() : null
  };
}

function loadFirebaseAdminModules(env = process.env, repoRoot = process.cwd()) {
  const externalDirRaw = String(env.FIREBASE_ADMIN_DIR || '').trim();
  const baseFile = externalDirRaw
    ? path.join(assertPathOutsideRepo(externalDirRaw, 'FIREBASE_ADMIN_DIR', repoRoot), 'package.json')
    : import.meta.url;
  const req = createRequire(baseFile);
  const sub = (name) => ['firebase-admin', name].join('/');
  try {
    return {
      adminApp: req(sub('app')),
      adminAuth: req(sub('auth')),
      adminDb: req(sub('database'))
    };
  } catch (err) {
    throw new Error(
      'Unable to load firebase-admin. Install it in an isolated folder outside this repo and set FIREBASE_ADMIN_DIR=<folder> before running this CLI.',
      { cause: err }
    );
  }
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  const opts = assertBootstrapPreconditions(args);
  const { adminApp, adminAuth, adminDb } = loadFirebaseAdminModules(process.env);

  const app = adminApp.getApps().length
    ? adminApp.getApps()[0]
    : adminApp.initializeApp({
        credential: adminApp.applicationDefault(),
        projectId: ALLOWED_PROJECT_ID,
        databaseURL: ALLOWED_DATABASE_URL
      });

  const auth = adminAuth.getAuth(app);
  const db = adminDb.getDatabase(app);

  // Verify the Firebase Auth record exists cleanly with matching email & UID (no default passwords)
  const userRecord = await auth.getUserByEmail(opts.email);
  if (!userRecord || userRecord.uid !== opts.uid) {
    throw new Error('Firebase Auth verification failed: provided --uid does not match the UID registered to jagjeetsinghjani3@gmail.com.');
  }
  if (userRecord.disabled) {
    throw new Error('Firebase Auth user is currently disabled. Enable the Auth user in Firebase Console before bootstrapping.');
  }

  const [usersSnap, usernameSnap, auditSnap] = await Promise.all([
    db.ref('users').get(),
    db.ref(`usernames/${opts.username}`).get(),
    db.ref(`auditLogs/log_bootstrap_${opts.uid}`).get()
  ]);

  const existingUsers = usersSnap.exists() ? usersSnap.val() : {};
  for (const [otherUid, profile] of Object.entries(existingUsers)) {
    if (otherUid !== opts.uid && profile?.role === 'admin' && profile?.status === 'approved') {
      throw new Error(`Idempotency safety check: an approved admin already exists (${otherUid}). Use Team & Access UI for subsequent role grants.`);
    }
  }

  const existingSelf = existingUsers?.[opts.uid] || null;
  const existingUsernameOwner = usernameSnap.exists() ? usernameSnap.val() : null;
  if (existingUsernameOwner && existingUsernameOwner.uid !== opts.uid) {
    throw new Error(`Username "${opts.username}" is already claimed by another UID (${existingUsernameOwner.uid}).`);
  }

  const alreadyProvisioned =
    existingSelf &&
    existingSelf.status === 'approved' &&
    existingSelf.role === 'admin' &&
    existingSelf.username === opts.username &&
    existingSelf.email === opts.email &&
    existingUsernameOwner?.uid === opts.uid &&
    auditSnap.exists();

  if (alreadyProvisioned) {
    console.log(JSON.stringify({
      status: 'already_bootstrapped',
      projectId: ALLOWED_PROJECT_ID,
      uid: opts.uid,
      email: opts.email,
      username: opts.username,
      teamMemberId: existingSelf.teamMemberId || opts.uid
    }, null, 2));
    return;
  }

  const now = new Date().toISOString();
  const authProvider = userRecord.providerData?.some(p => p?.providerId === 'google.com') ? 'google.com' : 'password';
  const emailVerified = userRecord.emailVerified === true;
  const teamMemberKey = opts.linkLegacyTeamId || opts.uid;
  let teamMemberRecord = {
    id: opts.linkLegacyTeamId && /^\d+$/.test(opts.linkLegacyTeamId) ? Number(opts.linkLegacyTeamId) : teamMemberKey,
    authUid: opts.uid,
    username: opts.username,
    email: opts.email,
    name: opts.fullName,
    role: 'admin',
    specialty: 'Workshop Owner & Operations',
    avatarColor: '#7e14ff',
    active: true,
    updatedAt: now
  };

  if (opts.linkLegacyTeamId) {
    const legacySnap = await db.ref(`teamMembers/${teamMemberKey}`).get();
    if (legacySnap.exists()) {
      const legacyVal = legacySnap.val() || {};
      const cleaned = { ...legacyVal };
      delete cleaned.pin;
      delete cleaned.pinHash;
      delete cleaned.pinSalt;
      delete cleaned.password;
      delete cleaned.passwordHash;
      teamMemberRecord = {
        ...cleaned,
        ...teamMemberRecord,
        name: cleaned.name || opts.fullName,
        specialty: cleaned.specialty || teamMemberRecord.specialty,
        avatarColor: cleaned.avatarColor || teamMemberRecord.avatarColor
      };
    }
  } else {
    const teamMembersSnap = await db.ref('teamMembers').get();
    if (teamMembersSnap.exists()) {
      const membersVal = teamMembersSnap.val() || {};
      const legacyWithCreds = Object.entries(membersVal).filter(([, m]) =>
        m && (m.pin !== undefined || m.pinHash !== undefined || m.pinSalt !== undefined || m.password !== undefined || m.passwordHash !== undefined)
      );
      if (legacyWithCreds.length > 0) {
        console.warn(
          `SECURITY WARNING: Found ${legacyWithCreds.length} unlinked legacy /teamMembers record(s) with credential fields. ` +
          'Link them via --link-legacy-team-id=<id> or Team & Access, or run the approved fresh-start cleanup.'
        );
      }
    }
  }

  const updates = {
    [`users/${opts.uid}`]: {
      uid: opts.uid,
      email: opts.email,
      username: opts.username,
      fullName: opts.fullName,
      name: opts.fullName,
      authProvider,
      emailVerified,
      role: 'admin',
      status: 'approved',
      teamMemberId: teamMemberRecord.id,
      specialty: teamMemberRecord.specialty,
      avatarColor: teamMemberRecord.avatarColor,
      active: true,
      approvedBy: opts.uid,
      approvedAt: existingSelf?.approvedAt || now,
      createdAt: existingSelf?.createdAt || now,
      updatedAt: now,
      bootstrapMethod: 'trusted-admin-sdk-cli'
    },
    [`usernames/${opts.username}`]: {
      uid: opts.uid,
      email: opts.email
    },
    [`registrationRequests/${opts.uid}`]: {
      uid: opts.uid,
      email: opts.email,
      username: opts.username,
      fullName: opts.fullName,
      authProvider,
      emailVerified,
      status: 'approved',
      requestedRole: 'admin',
      assignedRole: 'admin',
      teamMemberId: teamMemberRecord.id,
      reviewedBy: opts.uid,
      approvedBy: opts.uid,
      approvedAt: existingSelf?.approvedAt || now,
      createdAt: existingSelf?.createdAt || now,
      updatedAt: now
    },
    [`teamProfiles/${String(teamMemberRecord.id)}`]: {
      id: teamMemberRecord.id,
      authUid: opts.uid,
      name: teamMemberRecord.name,
      role: 'admin',
      specialty: teamMemberRecord.specialty,
      avatarColor: teamMemberRecord.avatarColor,
      active: true
    },
    [`teamMembers/${teamMemberKey}`]: teamMemberRecord
  };

  if (!auditSnap.exists()) {
    updates[`auditLogs/log_bootstrap_${opts.uid}`] = {
      id: `log_bootstrap_${opts.uid}`,
      action: 'first_admin_bootstrapped',
      actorUid: opts.uid,
      actorName: opts.fullName,
      actorEmail: opts.email,
      targetUid: opts.uid,
      targetEmail: opts.email,
      targetUsername: opts.username,
      targetName: opts.fullName,
      previousRole: null,
      newRole: 'admin',
      previousStatus: existingSelf?.status || null,
      newStatus: 'approved',
      note: 'One-time trusted Admin SDK bootstrap for project owner (zero default/plaintext passwords)',
      createdAt: now,
      timestamp: now
    };
  }

  await db.ref().update(updates);

  console.log(JSON.stringify({
    status: 'bootstrapped',
    projectId: ALLOWED_PROJECT_ID,
    uid: opts.uid,
    email: opts.email,
    username: opts.username,
    teamMemberId: teamMemberRecord.id,
    auditLogId: `log_bootstrap_${opts.uid}`
  }, null, 2));
}

const isDirectExecution =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectExecution) {
  main().catch((err) => {
    console.error('Bootstrap aborted safely:', err?.message || err);
    process.exit(1);
  });
}
