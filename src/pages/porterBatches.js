/**
 * Porter Delivery Batches & Allocation Page
 * Matches user's exact spreadsheet for batching wholesaler deliveries & dynamic per-order cost division
 */
import { getPorterBatches, savePorterBatch, remove, restoreFromTrash, syncPorterBatchAllocation, count } from '../db.js';
import { formatCurrency, formatDate, showToast, showConfirm, showUndoToast, formatDateForInput, escapeHtml, normalizeId, idsEqual, isAlreadyBound, getLocalDateString } from '../utils.js';
import { isAdmin } from '../auth.js';

let currentBatches = [];
let allLoadedBatches = [];
let searchQuery = '';
let statusFilter = '';

function computeNextLotId(batches = []) {
  let maxNum = 0;
  for (const b of batches) {
    const match = String(b?.lotId || '').trim().match(/^LOT-(\d+)$/i);
    if (match) {
      const n = parseInt(match[1], 10);
      if (!isNaN(n) && n > maxNum) maxNum = n;
    }
  }
  const nextNum = Math.max(maxNum + 1, batches.length + 1);
  return `LOT-${String(nextNum).padStart(2, '0')}`;
}

export function renderPorterBatches() {
  return `
    <div class="page-header">
      <div class="page-header-left">
        <h1 class="page-title">Porter Delivery Batches & Allocation</h1>
        <p class="page-subtitle">Consolidated wholesaler delivery lots, Porter charges, and dynamic per-order cost division</p>
      </div>
      <div class="page-header-actions">
        <button class="btn-primary" id="btn-add-batch">
          <span class="material-icons-round">local_shipping</span>
          <span>New Delivery Batch</span>
        </button>
      </div>
    </div>

    <!-- Stats Grid -->
    <div class="stats-grid" id="batch-stats-grid"></div>

    <!-- Batches Table -->
    <div class="table-container">
      <div class="table-toolbar">
        <div class="table-search">
          <span class="material-icons-round">search</span>
          <input type="text" id="batch-search" placeholder="Search by Lot ID, wholesaler..." />
        </div>
        <div class="table-filters">
          <select class="filter-select" id="batch-status-filter">
            <option value="">All Statuses</option>
            <option value="Delivered">Delivered</option>
            <option value="In Transit">In Transit</option>
            <option value="Pending">Pending</option>
          </select>
        </div>
      </div>

      <div class="table-scroll">
        <table class="data-table" id="batches-table">
          <thead>
            <tr>
              <th>Lot ID</th>
              <th>Date</th>
              <th>Wholesaler</th>
              <th>Total Porter Charge</th>
              <th>Orders Count</th>
              <th>Delivery Cost / Order</th>
              <th>Delivery Status</th>
              <th>Allocation Mode</th>
              <th>Total Wholesale Cost</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody id="batches-tbody"></tbody>
        </table>
      </div>
    </div>
  `;
}

export async function initPorterBatches() {
  if (!isAdmin()) return;
  await loadBatches();
  bindBatchEvents();
}

async function loadBatches() {
  const allBatches = await getPorterBatches();
  allLoadedBatches = allBatches;

  currentBatches = allBatches.filter(b => {
    const matchesSearch = !searchQuery ||
      b.lotId?.toLowerCase().includes(searchQuery) ||
      b.wholesaler?.toLowerCase().includes(searchQuery);
    const matchesStatus = !statusFilter || b.deliveryStatus === statusFilter;
    return matchesSearch && matchesStatus;
  });

  renderBatchStats(allBatches);
  renderBatchTable();
  await updateBatchBadges(allBatches.length);
}

async function updateBatchBadges(totalCount) {
  const n = typeof totalCount === 'number' ? totalCount : await count('porterBatches');
  const badge = document.getElementById('badge-batches');
  const bottomBadge = document.getElementById('bottom-badge-batches');
  if (badge) badge.textContent = n;
  if (bottomBadge) bottomBadge.textContent = n;
  window.dispatchEvent(new CustomEvent('pm-badges-dirty'));
}

function renderBatchStats(allBatches) {
  const grid = document.getElementById('batch-stats-grid');
  if (!grid) return;

  const totalPorter = allBatches.reduce((sum, b) => sum + (parseFloat(b.totalPorterCharge) || 0), 0);
  const totalWholesale = allBatches.reduce((sum, b) => sum + (parseFloat(b.totalWholesaleCost) || 0), 0);
  const totalOrdersInLots = allBatches.reduce((sum, b) => sum + (parseInt(b.ordersCount) || 0), 0);

  grid.innerHTML = `
    <div class="stat-card">
      <div class="stat-card-header">
        <div class="stat-card-icon purple">
          <span class="material-icons-round">local_shipping</span>
        </div>
      </div>
      <div class="stat-card-label">Total Batches</div>
      <div class="stat-card-value">${allBatches.length}</div>
    </div>
    <div class="stat-card">
      <div class="stat-card-header">
        <div class="stat-card-icon blue">
          <span class="material-icons-round">receipt</span>
        </div>
      </div>
      <div class="stat-card-label">Orders Handled</div>
      <div class="stat-card-value">${totalOrdersInLots}</div>
    </div>
    <div class="stat-card">
      <div class="stat-card-header">
        <div class="stat-card-icon orange">
          <span class="material-icons-round">two_wheeler</span>
        </div>
      </div>
      <div class="stat-card-label">Total Porter Charges</div>
      <div class="stat-card-value" style="color: var(--accent-orange)">${formatCurrency(totalPorter)}</div>
    </div>
    <div class="stat-card">
      <div class="stat-card-header">
        <div class="stat-card-icon green">
          <span class="material-icons-round">storefront</span>
        </div>
      </div>
      <div class="stat-card-label">Total Wholesaler Cost</div>
      <div class="stat-card-value" style="color: var(--text-success)">${formatCurrency(totalWholesale)}</div>
    </div>
  `;
}

function renderBatchTable() {
  const tbody = document.getElementById('batches-tbody');
  if (!tbody) return;

  if (currentBatches.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="10">
          <div class="empty-state">
            <div class="empty-state-icon">
              <span class="material-icons-round">local_shipping</span>
            </div>
            <h3>No delivery batches found</h3>
            <p>Create a batch to group wholesale orders and automatically split Porter delivery charges.</p>
          </div>
        </td>
      </tr>
    `;
    return;
  }

  tbody.innerHTML = currentBatches.map(b => `
    <tr>
      <td class="cell-name"><strong style="color:var(--accent-purple)">${escapeHtml(b.lotId)}</strong></td>
      <td class="cell-secondary">${escapeHtml(formatDate(b.date))}</td>
      <td>${escapeHtml(b.wholesaler || 'Rajindra Electronics')}</td>
      <td class="cell-money" style="font-weight:600; color:var(--accent-orange);">${escapeHtml(formatCurrency(b.totalPorterCharge))}</td>
      <td>
        <span class="badge" style="background:rgba(124,58,237,0.15); color:var(--accent-purple); padding:3px 10px; border-radius:12px; font-weight:600;">
          ${escapeHtml(b.ordersCount || 0)} orders
        </span>
      </td>
      <td class="cell-money"><strong>${escapeHtml(formatCurrency(b.deliveryCostPerOrder))}</strong></td>
      <td>
        <span class="status-pill status-${escapeHtml((b.deliveryStatus || 'delivered').toLowerCase().replace(/\s+/g, '-'))}">
          ${escapeHtml(b.deliveryStatus || 'Delivered')}
        </span>
      </td>
      <td>
        <span style="font-size:0.8rem; color:var(--text-secondary); background:var(--bg-tertiary); padding:2px 8px; border-radius:4px; border:1px solid var(--border-secondary);">
          ${escapeHtml(b.allocationMode || 'Equal Split')}
        </span>
      </td>
      <td class="cell-money" style="color:var(--text-secondary)">${escapeHtml(formatCurrency(b.totalWholesaleCost))}</td>
      <td>
        <div class="row-actions">
          <button title="Print Multi-Page Packet & Numbered Lists" class="btn-print-lot-packet" data-lot="${escapeHtml(b.lotId)}" style="color:var(--accent-purple)">
            <span class="material-icons-round">print</span>
          </button>
          <button title="Auto-Sync & Re-Split to Orders" class="btn-sync-batch" data-lot="${escapeHtml(b.lotId)}" style="color:var(--accent-green)">
            <span class="material-icons-round">sync</span>
          </button>
          <button title="Edit Batch" class="btn-edit-batch" data-id="${escapeHtml(b.id)}">
            <span class="material-icons-round">edit</span>
          </button>
          <button title="Delete" class="delete btn-delete-batch" data-id="${escapeHtml(b.id)}">
            <span class="material-icons-round">delete</span>
          </button>
        </div>
      </td>
    </tr>
  `).join('');
}

function bindBatchEvents() {
  const tbody = document.getElementById('batches-tbody');
  if (isAlreadyBound(tbody)) return;

  document.getElementById('btn-add-batch')?.addEventListener('click', () => {
    openBatchModal();
  });

  document.getElementById('batch-search')?.addEventListener('input', (e) => {
    const input = /** @type {HTMLInputElement | null} */ (e.target);
    searchQuery = (input?.value || '').trim().toLowerCase();
    loadBatches();
  });

  document.getElementById('batch-status-filter')?.addEventListener('change', (e) => {
    const select = /** @type {HTMLSelectElement | null} */ (e.target);
    statusFilter = select?.value || '';
    loadBatches();
  });

  document.getElementById('batches-tbody')?.addEventListener('click', async (e) => {
    const target = e.target instanceof Element ? e.target : null;
    const printBtn = /** @type {HTMLElement | null} */ (target?.closest('.btn-print-lot-packet'));
    const syncBtn = /** @type {HTMLButtonElement | null} */ (target?.closest('.btn-sync-batch'));
    const editBtn = /** @type {HTMLElement | null} */ (target?.closest('.btn-edit-batch'));
    const deleteBtn = /** @type {HTMLElement | null} */ (target?.closest('.btn-delete-batch'));

    if (printBtn) {
      const lotId = printBtn.dataset.lot;
      if (lotId) {
        const { openLotPdfModal } = await import('./materials.js');
        openLotPdfModal(lotId);
      }
      return;
    }

    if (syncBtn) {
      const lotId = syncBtn.dataset.lot;
      syncBtn.disabled = true;
      try {
        await syncPorterBatchAllocation(lotId);
        showToast(`Recalculated & synchronized Porter split for ${lotId}!`, 'success');
        await loadBatches();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        showToast('Sync error: ' + msg, 'error');
      } finally {
        syncBtn.disabled = false;
      }
    }

    if (editBtn) {
      const id = normalizeId(editBtn.dataset.id);
      const batch = currentBatches.find(b => idsEqual(b.id, id));
      if (batch) openBatchModal(batch);
    }

    if (deleteBtn) {
      const id = normalizeId(deleteBtn.dataset.id);
      const batch = currentBatches.find(b => idsEqual(b.id, id));
      const confirmed = await showConfirm(
        'Delete Delivery Batch',
        `Are you sure you want to delete batch ${batch?.lotId || `#${id}`}? Linked orders will be unbatched.`
      );
      if (confirmed) {
        const res = await remove('porterBatches', id);
        showToast('Batch deleted');
        await loadBatches();
        if (res?.trashRecordId) {
          showUndoToast(`Deleted batch ${batch?.lotId || id}`, async () => {
            await restoreFromTrash(res.trashRecordId);
            showToast('Delivery batch restored!', 'success');
            await loadBatches();
          });
        }
      }
    }
  });
}

export function openBatchModal(batch = null) {
  if (!isAdmin()) {
    showToast('Unauthorized: Admin access required', 'error');
    return;
  }
  const isEdit = !!batch;
  const overlay = document.getElementById('modal-overlay');
  const container = document.getElementById('modal-container');
  if (!overlay || !container) return;

  const defaultLotId = batch?.lotId || computeNextLotId(allLoadedBatches.length ? allLoadedBatches : currentBatches);

  container.innerHTML = `
    <div class="modal-header">
      <h2>${isEdit ? 'Edit Porter Delivery Batch' : 'New Porter Delivery Batch'}</h2>
      <button class="modal-close" id="modal-close">
        <span class="material-icons-round">close</span>
      </button>
    </div>
    <div class="modal-body">
      <form id="batch-form" class="form-grid">
        <div class="form-group">
          <label class="form-label">LOT ID * (e.g. LOT-08)</label>
          <input class="form-input" type="text" name="lotId" id="modal-batch-lot-id" value="${escapeHtml(defaultLotId)}" required />
        </div>
        <div class="form-group">
          <label class="form-label">Delivery Date</label>
          <input class="form-input" type="date" name="date" value="${escapeHtml(formatDateForInput(batch?.date) || getLocalDateString())}" required />
        </div>
        <div class="form-group">
          <label class="form-label">Wholesaler</label>
          <input class="form-input" type="text" name="wholesaler" value="${escapeHtml(batch?.wholesaler || 'Rajindra Electronics')}" />
        </div>
        <div class="form-group">
          <label class="form-label">Total Porter Charge (₹) *</label>
          <input class="form-input" type="number" step="0.01" name="totalPorterCharge" id="modal-total-porter" value="${escapeHtml(batch?.totalPorterCharge || 0)}" required />
        </div>
        <div class="form-group">
          <label class="form-label">Allocation Mode</label>
          <select class="form-select" name="allocationMode" id="modal-allocation-mode">
            <option value="Equal Split" ${batch?.allocationMode !== 'Single Payer / Custom' ? 'selected' : ''}>Equal Split (Auto-divided among orders)</option>
            <option value="Single Payer / Custom" ${batch?.allocationMode === 'Single Payer / Custom' ? 'selected' : ''}>Single Payer / Custom</option>
          </select>
        </div>
        <div class="form-group">
          <label class="form-label">Delivery Status</label>
          <select class="form-select" name="deliveryStatus">
            <option value="Delivered" ${batch?.deliveryStatus === 'Delivered' ? 'selected' : ''}>Delivered</option>
            <option value="In Transit" ${batch?.deliveryStatus === 'In Transit' ? 'selected' : ''}>In Transit</option>
            <option value="Pending" ${batch?.deliveryStatus === 'Pending' ? 'selected' : ''}>Pending</option>
          </select>
        </div>
        <div class="form-group full-width">
          <label class="form-label">Batch Notes</label>
          <textarea class="form-textarea" name="notes" placeholder="Notes about this delivery lot...">${escapeHtml(batch?.notes || '')}</textarea>
        </div>
      </form>
    </div>
    <div class="modal-footer">
      <button class="btn-secondary" id="modal-cancel">Cancel</button>
      <button class="btn-primary" id="modal-save">
        <span class="material-icons-round">save</span>
        <span>${isEdit ? 'Update & Auto-Split' : 'Save & Calculate'}</span>
      </button>
    </div>
  `;

  overlay.classList.remove('hidden');

  const lotIdInput = /** @type {HTMLInputElement | null} */ (document.getElementById('modal-batch-lot-id'));
  if (!isEdit && lotIdInput) {
    lotIdInput.addEventListener('input', () => {
      lotIdInput.dataset.userEdited = 'true';
    });
    getPorterBatches()
      .then((allBatches) => {
        allLoadedBatches = allBatches;
        if (document.body.contains(lotIdInput) && lotIdInput.dataset.userEdited !== 'true') {
          lotIdInput.value = computeNextLotId(allBatches);
        }
      })
      .catch(() => {});
  }

  document.getElementById('modal-close').onclick = () => overlay.classList.add('hidden');
  document.getElementById('modal-cancel').onclick = () => overlay.classList.add('hidden');
  overlay.onclick = (e) => { if (e.target === overlay) overlay.classList.add('hidden'); };

  let isSaving = false;
  document.getElementById('modal-save').onclick = async () => {
    if (isSaving) return;
    const saveBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById('modal-save'));
    const form = /** @type {HTMLFormElement | null} */ (document.getElementById('batch-form'));
    const formData = new FormData(form);
    /** @type {Record<string, any>} */
    const data = Object.fromEntries(formData);
    data.lotId = String(data.lotId || '').trim().toUpperCase();

    if (!data.lotId) {
      showToast('Lot ID is required', 'error');
      return;
    }

    const parsedPorter = parseFloat(String(data.totalPorterCharge));
    if (isNaN(parsedPorter) || parsedPorter < 0) {
      showToast('Total Porter charge must be 0 or greater', 'error');
      return;
    }
    data.totalPorterCharge = parsedPorter;

    if (isEdit) {
      data.id = batch.id;
      if (batch.displayId !== undefined) data.displayId = batch.displayId;
    }

    isSaving = true;
    if (saveBtn) saveBtn.disabled = true;

    try {
      await savePorterBatch(data);
      showToast(isEdit ? 'Batch updated and linked orders synced!' : 'Delivery Batch created!', 'success');
      overlay.classList.add('hidden');
      await loadBatches();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast('Error saving batch: ' + msg, 'error');
    } finally {
      isSaving = false;
      if (saveBtn && document.body.contains(saveBtn)) {
        saveBtn.disabled = false;
      }
    }
  };
}
