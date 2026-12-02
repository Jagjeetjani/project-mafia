// @ts-check
/**
 * Admin Team, Account Approval & Access Audit Page
 * Manages user registration requests (Approve/Reject), role assignments ('admin' / 'worker'),
 * account disabling/reactivation, legacy staff roster profile metadata, and audit history.
 * Never collects, stores, displays, or recovers passwords or secret PINs.
 */
import { getAll, update, remove } from '../db.js';
import {
  isAdmin,
  getCurrentUser,
  loadAdminAccountManagementData,
  approveAccount,
  rejectAccount,
  disableAccount,
  reactivateAccount,
  changeAccountRole,
  stripLegacyTeamCredentials
} from '../auth.js';
import {
  showToast,
  showConfirm,
  escapeHtml,
  sanitizeCssColor,
  idsEqual,
  formatDate
} from '../utils.js';

function formatAuditTime(dateStr) {
  if (!dateStr) return '—';
  const dt = new Date(dateStr);
  if (Number.isNaN(dt.getTime())) return formatDate(dateStr);
  return `${formatDate(dateStr)} ${dt.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}`;
}

let accountsList = [];
let auditLogsList = [];
let membersList = [];
let currentTasks = [];
let requestFilter = 'pending';

export function renderTeamPage() {
  if (!isAdmin()) {
    return '<div class="empty-state"><h3>Unauthorized</h3><p>Administrator access required.</p></div>';
  }
  return `
    <div class="page-header">
      <div>
        <h1 class="page-title">Team &amp; Access Control</h1>
        <p class="page-subtitle">Approve user accounts, assign roles, manage workshop staff profiles, and review access audit logs</p>
      </div>
    </div>

    <div class="stats-grid" id="team-summary-cards" style="margin-bottom:20px;"></div>

    <!-- Account Requests & User Access Management -->
    <div class="card" style="margin-bottom:24px;">
      <div class="card-header" style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:12px;">
        <div>
          <h3>Account Requests &amp; User Access</h3>
          <p style="font-size:0.82rem; color:var(--text-tertiary); margin-top:2px;">
            Review new registrations, assign roles explicitly (Admin / Worker), disable, or reactivate accounts
          </p>
        </div>
        <div class="auth-filter-pills" id="account-status-filters">
          <button type="button" class="filter-pill active" data-req-filter="pending">Pending (<span id="count-req-pending">0</span>)</button>
          <button type="button" class="filter-pill" data-req-filter="approved">Approved (<span id="count-req-approved">0</span>)</button>
          <button type="button" class="filter-pill" data-req-filter="rejected">Rejected (<span id="count-req-rejected">0</span>)</button>
          <button type="button" class="filter-pill" data-req-filter="disabled">Disabled (<span id="count-req-disabled">0</span>)</button>
          <button type="button" class="filter-pill" data-req-filter="all">All</button>
        </div>
      </div>

      <div class="table-responsive">
        <table class="data-table">
          <thead>
            <tr>
              <th>Applicant / User</th>
              <th>Username</th>
              <th>Email</th>
              <th>Status</th>
              <th>Role</th>
              <th>Updated</th>
              <th>Access Actions</th>
            </tr>
          </thead>
          <tbody id="account-requests-tbody">
            <tr><td colspan="7" style="text-align:center; padding:24px; color:var(--text-tertiary);">Loading accounts...</td></tr>
          </tbody>
        </table>
      </div>
    </div>

    <!-- Workshop Staff Directory (Display Profile Metadata Only) -->
    <div class="card" style="margin-bottom:24px;">
      <div class="card-header" style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:12px;">
        <div>
          <h3>Workshop Staff Roster</h3>
          <p style="font-size:0.82rem; color:var(--text-tertiary); margin-top:2px;">
            Team members must register via <strong>Create Account</strong> on the sign-in screen and be approved above. Passwords are never visible to administrators.
          </p>
        </div>
      </div>
      <div class="table-responsive">
        <table class="data-table">
          <thead>
            <tr>
              <th>Staff Member</th>
              <th>Account Link</th>
              <th>Role</th>
              <th>Specialty / Dept</th>
              <th>Assigned Tasks</th>
              <th>Status</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody id="team-table-body"></tbody>
        </table>
      </div>
    </div>

    <!-- Immutable Account Audit Log -->
    <div class="card">
      <div class="card-header">
        <div>
          <h3>Access &amp; Approval Audit Log</h3>
          <p style="font-size:0.82rem; color:var(--text-tertiary); margin-top:2px;">
            Tamper-evident chronological record of approvals, rejections, role changes, and account deactivations
          </p>
        </div>
      </div>
      <div class="table-responsive">
        <table class="data-table">
          <thead>
            <tr>
              <th>Timestamp</th>
              <th>Action</th>
              <th>Target User</th>
              <th>Role Change</th>
              <th>By Admin</th>
              <th>Internal Note</th>
            </tr>
          </thead>
          <tbody id="audit-logs-tbody"></tbody>
        </table>
      </div>
    </div>
  `;
}

export async function initTeamPage() {
  if (!isAdmin()) return;
  await refreshTeamAccessView();

  const filterHost = document.getElementById('account-status-filters');
  if (filterHost) {
    filterHost.onclick = (e) => {
      const btn = /** @type {HTMLElement|null} */ (/** @type {HTMLElement} */ (e.target).closest('[data-req-filter]'));
      if (!btn) return;
      requestFilter = btn.getAttribute('data-req-filter') || 'pending';
      updateFilterPills();
      renderAccountRequestsTable();
    };
  }
}

async function refreshTeamAccessView() {
  if (!isAdmin()) return;
  const [mgmt, tasks] = await Promise.all([
    loadAdminAccountManagementData().catch(() => ({ accounts: [], auditLogs: [], teamMembers: [] })),
    getAll('workTasks').catch(() => [])
  ]);

  accountsList = mgmt.accounts || [];
  auditLogsList = mgmt.auditLogs || [];
  membersList = (mgmt.teamMembers || []).length > 0 ? mgmt.teamMembers : await getAll('teamMembers').catch(() => []);
  currentTasks = tasks || [];

  const pendingCount = accountsList.filter(a => a.status === 'pending').length;
  if (pendingCount === 0 && requestFilter === 'pending' && accountsList.length > 0) {
    requestFilter = 'all';
  }

  renderSummaryCards();
  updateFilterPills();
  renderAccountRequestsTable();
  renderTeamRosterTable();
  renderAuditLogTable();
}

function renderSummaryCards() {
  const host = document.getElementById('team-summary-cards');
  if (!host) return;

  const pending = accountsList.filter(a => a.status === 'pending').length;
  const approvedAdmins = accountsList.filter(a => a.status === 'approved' && a.role === 'admin').length;
  const approvedWorkers = accountsList.filter(a => a.status === 'approved' && a.role === 'worker').length;
  const disabledOrRejected = accountsList.filter(a => a.status === 'disabled' || a.status === 'rejected').length;

  host.innerHTML = `
    <div class="stat-card">
      <div class="stat-card-header">
        <div class="stat-card-icon orange"><span class="material-icons-round">hourglass_top</span></div>
      </div>
      <div class="stat-card-value">${pending}</div>
      <div class="stat-card-label">Pending Requests</div>
      <div class="stat-card-sub">${pending > 0 ? 'Awaiting role assignment' : 'All requests reviewed'}</div>
    </div>
    <div class="stat-card">
      <div class="stat-card-header">
        <div class="stat-card-icon green"><span class="material-icons-round">verified_user</span></div>
      </div>
      <div class="stat-card-value">${approvedAdmins + approvedWorkers}</div>
      <div class="stat-card-label">Approved Accounts</div>
      <div class="stat-card-sub">${approvedAdmins} Admin • ${approvedWorkers} Worker</div>
    </div>
    <div class="stat-card">
      <div class="stat-card-header">
        <div class="stat-card-icon red"><span class="material-icons-round">gpp_bad</span></div>
      </div>
      <div class="stat-card-value">${disabledOrRejected}</div>
      <div class="stat-card-label">Rejected / Disabled</div>
      <div class="stat-card-sub">Blocked from operational data</div>
    </div>
    <div class="stat-card">
      <div class="stat-card-header">
        <div class="stat-card-icon purple"><span class="material-icons-round">groups</span></div>
      </div>
      <div class="stat-card-value">${membersList.filter(m => m.active !== false).length}</div>
      <div class="stat-card-label">Active Staff Roster</div>
      <div class="stat-card-sub">${auditLogsList.length} Audit Events Recorded</div>
    </div>
  `;
}

function updateFilterPills() {
  const counts = {
    pending: accountsList.filter(a => a.status === 'pending').length,
    approved: accountsList.filter(a => a.status === 'approved').length,
    rejected: accountsList.filter(a => a.status === 'rejected').length,
    disabled: accountsList.filter(a => a.status === 'disabled').length
  };
  const setTxt = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.textContent = String(val);
  };
  setTxt('count-req-pending', counts.pending);
  setTxt('count-req-approved', counts.approved);
  setTxt('count-req-rejected', counts.rejected);
  setTxt('count-req-disabled', counts.disabled);

  document.querySelectorAll('#account-status-filters .filter-pill').forEach((pill) => {
    pill.classList.toggle('active', pill.getAttribute('data-req-filter') === requestFilter);
  });

  const navBadge = document.getElementById('badge-team');
  if (navBadge) {
    navBadge.textContent = String(counts.pending);
    navBadge.style.display = counts.pending > 0 ? '' : 'none';
  }
}

function renderStatusBadgeHtml(status) {
  if (status === 'approved') return '<span class="badge badge-success">Approved</span>';
  if (status === 'rejected') return '<span class="badge badge-danger">Rejected</span>';
  if (status === 'disabled') return '<span class="badge badge-muted">Disabled</span>';
  return '<span class="badge badge-warning">Pending</span>';
}

function renderRoleBadgeHtml(role) {
  if (role === 'admin') {
    return '<span class="badge badge-purple"><span class="material-icons-round" style="font-size:13px;">admin_panel_settings</span> Admin</span>';
  }
  if (role === 'worker') {
    return '<span class="badge badge-info"><span class="material-icons-round" style="font-size:13px;">engineering</span> Worker</span>';
  }
  return '<span style="color:var(--text-tertiary); font-size:0.8rem;">Unassigned</span>';
}

function renderEmailVerificationBadge(acc) {
  if (acc?.emailVerified !== true) {
    return '<span class="badge badge-warning" style="font-size:0.7rem; margin-left:6px; background:#f59e0b22; color:#b45309; border:1px solid #f59e0b55;">Unverified Email</span>';
  }
  if (acc?.authProvider === 'google.com') {
    return '<span class="badge badge-info" style="font-size:0.7rem; margin-left:6px;">Google Verified</span>';
  }
  return '<span class="badge badge-success" style="font-size:0.7rem; margin-left:6px;">Email Verified</span>';
}

function renderAccountRequestsTable() {
  const tbody = document.getElementById('account-requests-tbody');
  if (!tbody) return;

  const actor = getCurrentUser();
  const filtered = requestFilter === 'all'
    ? accountsList
    : accountsList.filter(a => a.status === requestFilter);

  if (filtered.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="7" style="text-align:center; padding:32px; color:var(--text-tertiary);">
          No ${escapeHtml(requestFilter === 'all' ? '' : requestFilter + ' ')}account records found.
        </td>
      </tr>
    `;
    return;
  }

  tbody.innerHTML = filtered.map((acc) => {
    const isSelf = actor && String(actor.uid || actor.id) === String(acc.uid);
    let actionsHtml = '';

    if (acc.status === 'pending' || acc.status === 'rejected') {
      actionsHtml += `<button type="button" class="btn-primary btn-sm acct-action-btn" data-action="approve" data-uid="${escapeHtml(acc.uid)}">Approve</button> `;
    }
    if (acc.status === 'pending') {
      actionsHtml += `<button type="button" class="btn-secondary btn-sm acct-action-btn" style="border-color:var(--text-danger); color:var(--text-danger);" data-action="reject" data-uid="${escapeHtml(acc.uid)}">Reject</button>`;
    }
    if (acc.status === 'approved') {
      actionsHtml += `<button type="button" class="btn-secondary btn-sm acct-action-btn" data-action="change-role" data-uid="${escapeHtml(acc.uid)}" ${isSelf ? 'disabled title="Self role changes blocked"' : ''}>Change Role</button> `;
      actionsHtml += `<button type="button" class="btn-secondary btn-sm acct-action-btn" style="border-color:var(--text-danger); color:var(--text-danger);" data-action="disable" data-uid="${escapeHtml(acc.uid)}" ${isSelf ? 'disabled title="Cannot disable your own session"' : ''}>Disable</button>`;
    }
    if (acc.status === 'disabled') {
      actionsHtml += `<button type="button" class="btn-primary btn-sm acct-action-btn" data-action="reactivate" data-uid="${escapeHtml(acc.uid)}">Reactivate</button>`;
    }

    return `
      <tr>
        <td>
          <strong>${escapeHtml(acc.fullName || acc.username || 'User')}</strong>
          ${isSelf ? '<span class="badge badge-muted" style="margin-left:6px; font-size:0.7rem;">You</span>' : ''}
        </td>
        <td><code>@${escapeHtml(acc.username || '—')}</code></td>
        <td>
          <span>${escapeHtml(acc.email || '—')}</span>
          ${renderEmailVerificationBadge(acc)}
        </td>
        <td>${renderStatusBadgeHtml(acc.status)}</td>
        <td>${renderRoleBadgeHtml(acc.role)}</td>
        <td style="font-size:0.8rem; color:var(--text-tertiary);">${escapeHtml(formatAuditTime(acc.updatedAt || acc.requestedAt || ''))}</td>
        <td><div style="display:flex; gap:6px; flex-wrap:wrap;">${actionsHtml}</div></td>
      </tr>
    `;
  }).join('');

  tbody.querySelectorAll('.acct-action-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const action = btn.getAttribute('data-action');
      const targetUid = btn.getAttribute('data-uid');
      const account = accountsList.find(a => String(a.uid) === String(targetUid));
      if (!account || !action) return;
      openAccountDecisionModal(action, account);
    });
  });
}

function renderTeamRosterTable() {
  const tbody = document.getElementById('team-table-body');
  if (!tbody) return;

  if (membersList.length === 0) {
    tbody.innerHTML = '<tr><td colspan="7" style="text-align:center; padding:32px; color:var(--text-tertiary);">No team profiles registered yet. Approve a pending account above to populate the staff roster.</td></tr>';
    return;
  }

  tbody.innerHTML = membersList.map((m) => {
    const isMemberAdmin = m.role === 'admin';
    const activeTasksCount = currentTasks.filter(t =>
      (idsEqual(t.assignedToId, m.id) || (m.authUid && t.assignedAuthUid === m.authUid)) &&
      t.status !== 'completed'
    ).length;
    const color = sanitizeCssColor(m.avatarColor, isMemberAdmin ? '#8b5cf6' : '#3b82f6');
    const displayName = m.name || m.username || '?';
    const hasAuth = Boolean(m.authUid);

    return `
      <tr>
        <td>
          <div style="display:flex; align-items:center; gap:10px;">
            <div style="width:36px; height:36px; border-radius:10px; background:${color}; color:#fff; display:flex; align-items:center; justify-content:center; font-weight:700; font-size:0.95rem;">
              ${escapeHtml(displayName.charAt(0).toUpperCase())}
            </div>
            <div>
              <div style="font-weight:600;">${escapeHtml(displayName)}</div>
              <div style="font-size:0.75rem; color:var(--text-tertiary);">@${escapeHtml(m.username || 'unlinked')} ${m.email ? '• ' + escapeHtml(m.email) : ''}</div>
            </div>
          </div>
        </td>
        <td>
          ${hasAuth
            ? '<span class="badge badge-success">Firebase Linked</span>'
            : '<span class="badge badge-warning">Legacy Profile</span>'}
        </td>
        <td>${renderRoleBadgeHtml(m.role)}</td>
        <td>${escapeHtml(m.specialty || '—')}</td>
        <td><span class="badge ${activeTasksCount > 0 ? 'badge-warning' : 'badge-muted'}">${activeTasksCount} Active</span></td>
        <td>
          <span class="badge ${m.active !== false ? 'badge-success' : 'badge-danger'}">
            ${m.active !== false ? 'Active' : 'Inactive'}
          </span>
        </td>
        <td>
          <div style="display:flex; gap:6px;">
            <button type="button" class="btn-icon-sm edit-member-btn" data-id="${escapeHtml(m.id)}" title="Edit Profile">
              <span class="material-icons-round">edit</span>
            </button>
            <button type="button" class="btn-icon-sm text-danger delete-member delete-member-btn" data-id="${escapeHtml(m.id)}" title="Remove Profile">
              <span class="material-icons-round">delete</span>
            </button>
          </div>
        </td>
      </tr>
    `;
  }).join('');

  tbody.querySelectorAll('.edit-member-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const m = membersList.find(x => idsEqual(x.id, btn.getAttribute('data-id')));
      if (m) openStaffProfileModal(m);
    });
  });

  tbody.querySelectorAll('.delete-member-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-id');
      const m = membersList.find(x => idsEqual(x.id, id));
      if (!m) return;
      const confirmed = await showConfirm(
        'Remove Staff Roster Entry',
        `Remove "${m.name}" from the local staff roster? Use "Disable" in Account Access above to revoke login access.`
      );
      if (!confirmed) return;
      await remove('teamMembers', id);
      showToast('Staff roster profile removed', 'info');
      await refreshTeamAccessView();
    });
  });
}

function renderAuditLogTable() {
  const tbody = document.getElementById('audit-logs-tbody');
  if (!tbody) return;

  if (auditLogsList.length === 0) {
    tbody.innerHTML = '<tr><td colspan="6" style="text-align:center; padding:24px; color:var(--text-tertiary);">No account approval or role-change audit events recorded yet.</td></tr>';
    return;
  }

  const labelMap = {
    account_approved: 'Approved',
    account_rejected: 'Rejected',
    account_disabled: 'Disabled',
    role_changed: 'Role Changed'
  };

  tbody.innerHTML = auditLogsList.slice(0, 100).map((entry) => {
    const roleSummary = entry.newRole
      ? `${entry.previousRole || 'none'} -> ${entry.newRole}`
      : (entry.newStatus || '—');

    return `
      <tr>
        <td style="font-size:0.8rem; color:var(--text-tertiary);">${escapeHtml(formatAuditTime(entry.createdAt || ''))}</td>
        <td><span class="badge badge-muted">${escapeHtml(labelMap[entry.action] || entry.action)}</span></td>
        <td>
          <strong>${escapeHtml(entry.targetName || entry.targetUsername || 'User')}</strong>
          <div style="font-size:0.75rem; color:var(--text-tertiary);">@${escapeHtml(entry.targetUsername || '—')} • ${escapeHtml(entry.targetEmail || '—')}</div>
        </td>
        <td>${escapeHtml(roleSummary)}</td>
        <td>${escapeHtml(entry.actorName || entry.actorEmail || 'Admin')}</td>
        <td style="max-width:240px; font-size:0.82rem; color:var(--text-secondary);">${escapeHtml(entry.note || '—')}</td>
      </tr>
    `;
  }).join('');
}

function openAccountDecisionModal(action, account) {
  if (!isAdmin()) return;
  const overlay = document.getElementById('modal-overlay');
  const container = document.getElementById('modal-container');
  if (!overlay || !container) return;

  const isRoleModal = ['approve', 'reactivate', 'change-role'].includes(action);
  const titleMap = {
    approve: `Approve Account: ${account.fullName || account.username}`,
    reactivate: `Reactivate Account: ${account.fullName || account.username}`,
    'change-role': `Change Role: ${account.fullName || account.username}`,
    reject: `Reject Account: ${account.fullName || account.username}`,
    disable: `Disable Account: ${account.fullName || account.username}`
  };
  const submitLabelMap = {
    approve: 'Approve & Grant Access',
    reactivate: 'Reactivate Account',
    'change-role': 'Save New Role',
    reject: 'Reject Request',
    disable: 'Disable Account'
  };

  const unlinkedLegacyMembers = membersList.filter(m => !m.authUid);
  const currentRole = account.role === 'admin' ? 'admin' : 'worker';
  const isVerifiedAccount = account.emailVerified === true;
  const requireIdentityConfirmation = ['approve', 'reactivate'].includes(action) && !isVerifiedAccount;

  container.innerHTML = `
    <div class="modal-header">
      <h2>${escapeHtml(titleMap[action] || 'Account Action')}</h2>
      <button type="button" class="modal-close" id="modal-close"><span class="material-icons-round">close</span></button>
    </div>
    <form id="acct-decision-form">
      <div class="modal-body">
        <p style="color:var(--text-secondary); margin-bottom:8px;">
          Verified Email: <strong>${escapeHtml(account.email || '—')}</strong> ${renderEmailVerificationBadge(account)}<br/>
          Applicant Display Name: <strong>${escapeHtml(account.fullName || account.username)}</strong> (<code>@${escapeHtml(account.username || '—')}</code>)
        </p>
        <p style="font-size:0.78rem; color:var(--text-tertiary); margin-bottom:14px;">
          Full Name and @username are self-chosen by the applicant. Always rely on the email address above to confirm identity.
        </p>

        ${isRoleModal ? `
          <div class="form-group">
            <label class="form-label">Assigned Access Role *</label>
            <select class="form-select" name="role" required>
              <option value="worker" ${currentRole === 'worker' ? 'selected' : ''}>Worker / Staff (My Work Portal Only)</option>
              <option value="admin" ${currentRole === 'admin' ? 'selected' : ''}>Administrator (Full Business Control)</option>
            </select>
          </div>
          ${action === 'approve' ? `
            <div class="form-group">
              <label class="form-label">Link to Existing Legacy Staff Profile (Optional)</label>
              <select class="form-select" name="linkTeamMemberId">
                <option value="">Create / Link Own Staff Profile</option>
                ${unlinkedLegacyMembers.map(m => `
                  <option value="${escapeHtml(m.id)}">${escapeHtml(m.name)} (${escapeHtml(m.role)} • ${escapeHtml(m.specialty || 'Staff')})</option>
                `).join('')}
              </select>
            </div>
            <div class="form-group">
              <label class="form-label">Specialty / Department</label>
              <input class="form-input" type="text" name="specialty" placeholder="e.g. Hardware & IoT, Reports & Creative" />
            </div>
          ` : ''}
          ${requireIdentityConfirmation ? `
            <div class="form-group" style="padding:10px 12px; border-radius:8px; background:#f59e0b18; border:1px solid #f59e0b55;">
              <label style="display:flex; gap:8px; align-items:flex-start; cursor:pointer; font-size:0.85rem; color:var(--text-primary);">
                <input type="checkbox" id="chk-confirm-email-identity" name="confirmEmailIdentity" required style="margin-top:3px;" />
                <span>
                  <strong>Unverified email warning:</strong> This applicant has not verified ownership of <code>${escapeHtml(account.email || '—')}</code> yet.
                  Check this box only after confirming their identity out-of-band.
                </span>
              </label>
            </div>
          ` : ''}
        ` : ''}

        <div class="form-group">
          <label class="form-label">
            Internal Audit Note
            ${action === 'reject' ? '<span style="color:var(--text-tertiary); font-weight:400;">(Stored only in Admin audit log; never exposed to applicant)</span>' : ''}
          </label>
          <textarea class="form-input" name="note" rows="2" placeholder="Optional reason or internal reference..."></textarea>
        </div>
      </div>
      <div class="modal-footer">
        <button type="button" class="btn-secondary" id="modal-cancel">Cancel</button>
        <button type="submit" class="${action === 'reject' || action === 'disable' ? 'btn-danger' : 'btn-primary'}" id="acct-decision-submit">
          <span>${escapeHtml(submitLabelMap[action] || 'Confirm')}</span>
        </button>
      </div>
    </form>
  `;

  overlay.classList.remove('hidden');
  const closeFn = () => overlay.classList.add('hidden');
  document.getElementById('modal-close')?.addEventListener('click', closeFn);
  document.getElementById('modal-cancel')?.addEventListener('click', closeFn);

  document.getElementById('acct-decision-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = /** @type {HTMLFormElement} */ (e.target);
    const confirmIdentityEl = /** @type {HTMLInputElement|null} */ (document.getElementById('chk-confirm-email-identity'));
    if (confirmIdentityEl && !confirmIdentityEl.checked) {
      showToast('Please confirm you verified the unverified applicant email out-of-band.', 'error');
      return;
    }
    const submitBtn = /** @type {HTMLButtonElement|null} */ (document.getElementById('acct-decision-submit'));
    if (submitBtn) submitBtn.disabled = true;

    const note = /** @type {HTMLTextAreaElement|null} */ (form.elements.namedItem('note'))?.value || '';
    const roleVal = /** @type {HTMLSelectElement|null} */ (form.elements.namedItem('role'))?.value || 'worker';
    const linkId = /** @type {HTMLSelectElement|null} */ (form.elements.namedItem('linkTeamMemberId'))?.value || '';
    const specialty = /** @type {HTMLInputElement|null} */ (form.elements.namedItem('specialty'))?.value || '';

    try {
      if (action === 'approve') {
        await approveAccount({
          targetUid: account.uid,
          role: /** @type {'admin'|'worker'} */ (roleVal),
          linkTeamMemberId: linkId || null,
          specialty,
          note,
          expectedStatus: account.status
        });
        showToast(`${account.fullName || account.username} approved as ${roleVal}!`, 'success');
      } else if (action === 'reject') {
        await rejectAccount({ targetUid: account.uid, note, expectedStatus: account.status });
        showToast('Account registration rejected.', 'info');
      } else if (action === 'disable') {
        await disableAccount({ targetUid: account.uid, note, expectedStatus: account.status });
        showToast('Account disabled immediately.', 'warning');
      } else if (action === 'reactivate') {
        await reactivateAccount({
          targetUid: account.uid,
          role: /** @type {'admin'|'worker'} */ (roleVal),
          note,
          expectedStatus: account.status
        });
        showToast('Account reactivated!', 'success');
      } else if (action === 'change-role') {
        await changeAccountRole({
          targetUid: account.uid,
          newRole: /** @type {'admin'|'worker'} */ (roleVal),
          note,
          expectedStatus: account.status
        });
        showToast(`Role updated to ${roleVal}.`, 'success');
      }
      closeFn();
      await refreshTeamAccessView();
    } catch (err) {
      const msg = /** @type {any} */ (err)?.message || 'Action failed.';
      showToast(msg, 'error');
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });
}

function openStaffProfileModal(member) {
  if (!isAdmin() || !member) return;
  const overlay = document.getElementById('modal-overlay');
  const container = document.getElementById('modal-container');
  if (!overlay || !container) return;

  const colors = ['#8b5cf6', '#3b82f6', '#ec4899', '#10b981', '#f59e0b', '#06b6d4', '#ef4444'];
  container.innerHTML = `
    <div class="modal-header">
      <h2>Edit Staff Roster Profile</h2>
      <button type="button" class="modal-close" id="modal-close"><span class="material-icons-round">close</span></button>
    </div>
    <form id="member-profile-form">
      <div class="modal-body">
        <div class="form-grid">
          <div class="form-group">
            <label class="form-label">Display Name *</label>
            <input class="form-input" type="text" name="name" value="${escapeHtml(member.name || '')}" required />
          </div>
          <div class="form-group">
            <label class="form-label">Specialty / Department *</label>
            <input class="form-input" type="text" name="specialty" value="${escapeHtml(member.specialty || '')}" required />
          </div>
          <div class="form-group">
            <label class="form-label">Badge Color</label>
            <div style="display:flex; gap:8px; margin-top:4px;">
              ${colors.map(c => `
                <label style="cursor:pointer;">
                  <input type="radio" name="avatarColor" value="${c}" ${((member.avatarColor || '#3b82f6') === c) ? 'checked' : ''} style="display:none;" />
                  <span class="color-swatch" style="display:inline-block; width:28px; height:28px; border-radius:8px; background:${c}; border:2px solid ${((member.avatarColor || '#3b82f6') === c) ? '#fff' : 'transparent'};"></span>
                </label>
              `).join('')}
            </div>
          </div>
          <div class="form-group" style="display:flex; align-items:center; gap:8px;">
            <input type="checkbox" name="active" id="member-active-chk" ${member.active !== false ? 'checked' : ''} />
            <label for="member-active-chk" style="margin:0; cursor:pointer;">Roster Entry Active (visible in task assignment dropdowns)</label>
          </div>
        </div>
      </div>
      <div class="modal-footer">
        <button type="button" class="btn-secondary" id="modal-cancel">Cancel</button>
        <button type="submit" class="btn-primary">Save Profile</button>
      </div>
    </form>
  `;

  overlay.classList.remove('hidden');
  const closeFn = () => overlay.classList.add('hidden');
  document.getElementById('modal-close')?.addEventListener('click', closeFn);
  document.getElementById('modal-cancel')?.addEventListener('click', closeFn);

  document.getElementById('member-profile-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = /** @type {HTMLFormElement} */ (e.target);
    const updatedMember = stripLegacyTeamCredentials({
      ...member,
      name: (/** @type {HTMLInputElement} */ (form.elements.namedItem('name')).value || '').trim(),
      specialty: (/** @type {HTMLInputElement} */ (form.elements.namedItem('specialty')).value || '').trim(),
      avatarColor: (/** @type {HTMLInputElement} */ (form.elements.namedItem('avatarColor'))?.value) || member.avatarColor || '#3b82f6',
      active: Boolean((/** @type {HTMLInputElement} */ (form.elements.namedItem('active')))?.checked),
      updatedAt: new Date().toISOString()
    });

    await update('teamMembers', updatedMember);
    showToast('Staff profile updated!', 'success');
    closeFn();
    await refreshTeamAccessView();
  });
}
