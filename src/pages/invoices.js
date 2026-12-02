/**
 * Invoices Page — Customer Invoice Generator & Profit Studio
 * Commercial Pricing: Fixed 25% markup over wholesale cost rounded to nearest whole rupee (No GST).
 * ₹700 free delivery rule, dual customer/internal summaries, and professional PDF/print.
 */
import { getAll, add, update, remove, searchCatalog, getCatalog } from '../db.js';
import { calculateInvoice, calculateSellingUnitPrice, generateDefaultInvoiceNo, numberToWords, normalizeGstRate } from '../invoiceCalculator.js';
import {
  formatCurrency, formatDate, formatDateForInput,
  showToast, showConfirm, debounce, escapeHtml, sanitizeUrl,
  normalizeId, idsEqual, getDisplayId, triggerSafePrint,
  isAlreadyBound, createModalAbortSignal, closeModalOverlay, getLocalDateString, findCatalogMatch, showMultiInputModal
} from '../utils.js';
import { isAdmin } from '../auth.js';
import { navigate } from '../main.js';

/**
 * Smart Component Parser — handles comma, newline, bullet separated lists
 * and auto-matches against wholesale catalog (No GST added).
 */
export function parseComponentsFromText(text, catalog = []) {
  if (!text) return [];
  const rawParts = text.split(/[\n•\r,]+/).map(p => p.trim()).filter(p => p.length > 0);
  const items = [];
  rawParts.forEach(l => {
    let qty = 1;
    let name = l;
    const m = l.match(/\((\d+)\)/) || l.match(/x\s*(\d+)/i) || l.match(/(\d+)\s*(?:pcs|units|nos)/i);
    if (m) {
      qty = parseInt(m[1], 10);
      name = l.replace(m[0], '').trim();
    }
    name = name.replace(/^[-*•\s]+/, '').trim();
    if (!name) return;

    const matched = findCatalogMatch(name, catalog);
    items.push({
      name: matched ? matched.name : name,
      quantity: qty,
      wholesale_unit_cost: matched ? (matched.wholesale_unit_cost || 0) : 0,
      selling_unit_price: 0,
      autoPrice: true
    });
  });
  return items;
}

let invoices = [];
const currentFilter = {
  search: '',
  type: '',
  status: ''
};
let currentViewingInvoice = null;
let currentPreviewTab = 'invoice'; // 'invoice' | 'profit' | 'wholesaler'

export function renderInvoices() {
  return `
    <div class="page-header" id="invoice-page-header">
      <div class="page-header-left">
        <h1 class="page-title">Invoices &amp; Profit Studio</h1>
        <p class="page-subtitle">Customer Bill of Supply, 25% markup pricing calculator, and wholesale tracking</p>
      </div>
      <div class="page-header-actions">
        <button class="btn-primary" id="btn-create-invoice">
          <span class="material-icons-round">receipt_long</span>
          <span>Create Invoice & Calculate</span>
        </button>
      </div>
    </div>

    <!-- Main List Container -->
    <div class="table-container" id="invoice-list-container">
      <div class="table-toolbar">
        <div class="table-search">
          <span class="material-icons-round">search</span>
          <input type="text" id="invoice-search" placeholder="Search by customer, invoice #, phone..." />
        </div>
        <div class="table-filters">
          <select class="filter-select" id="invoice-type-filter">
            <option value="">All Types</option>
            <option value="Component Order">Component Order</option>
            <option value="Project Order">Project Order</option>
            <option value="Kit Order">Kit Order</option>
            <option value="Bulk Order">Bulk Order</option>
            <option value="Custom Order">Custom Order</option>
          </select>
          <select class="filter-select" id="invoice-status-filter">
            <option value="">All Statuses</option>
            <option value="Paid">Paid</option>
            <option value="Pending">Pending</option>
            <option value="Partial">Partial</option>
            <option value="COD">COD</option>
          </select>
        </div>
      </div>

      <div class="table-scroll">
        <table class="data-table" id="invoices-table">
          <thead>
            <tr>
              <th>Invoice #</th>
              <th>Customer</th>
              <th>Date</th>
              <th>Type</th>
              <th>Items</th>
              <th>Wholesale Cost</th>
              <th>Grand Total</th>
              <th>Net Profit</th>
              <th>Margin</th>
              <th>Status</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody id="invoice-tbody"></tbody>
        </table>
      </div>
    </div>

    <!-- Interactive Invoice Preview & Print Studio (hidden by default) -->
    <div id="invoice-preview-wrapper" style="display: none; margin-top: 16px;">
      <div class="page-header" style="background:var(--bg-card); padding:16px 20px; border-radius:var(--radius-md); border:1px solid var(--border-primary); margin-bottom:20px;">
        <div class="page-header-left" style="display:flex; align-items:center; gap:16px;">
          <button class="btn-secondary" id="btn-back-to-list">
            <span class="material-icons-round">arrow_back</span>
            <span>Back to Invoices</span>
          </button>
          <!-- Preview Tabs -->
          <div style="display:flex; gap:6px; background:var(--bg-tertiary); padding:4px; border-radius:var(--radius-md); border:1px solid var(--border-primary);">
            <button class="btn-xs preview-tab active" data-tab="invoice" id="tab-btn-invoice">
              📄 Customer Invoice
            </button>
            <button class="btn-xs preview-tab" data-tab="profit" id="tab-btn-profit">
              📊 Internal Profit Report
            </button>
            <button class="btn-xs preview-tab" data-tab="wholesaler" id="tab-btn-wholesaler">
              📦 Wholesaler Dispatch
            </button>
          </div>
        </div>
        <div class="page-header-actions" style="display:flex; gap:8px;">
          <button class="btn-secondary" id="btn-export-to-component-order" title="Add items list from this invoice to Component Order">
            <span class="material-icons-round" style="color:var(--accent-primary-light);">playlist_add</span>
            <span id="btn-export-to-component-order-text">Add List to Component Order</span>
          </button>
          <button class="btn-secondary" id="btn-copy-preview-whatsapp">
            <span class="material-icons-round" style="color:#25D366;">chat</span>
            <span>Copy WhatsApp</span>
          </button>
          <button class="btn-primary" id="btn-print-current-view">
            <span class="material-icons-round">print</span>
            <span>Print / Save PDF</span>
          </button>
        </div>
      </div>

      <div id="invoice-preview-content"></div>
    </div>
  `;
}

export async function initInvoices() {
  if (!isAdmin()) return;
  await loadInvoices();
  bindInvoiceEvents();
}

async function loadInvoices() {
  const allInvoices = await getAll('invoices');
  invoices = allInvoices.filter(inv => {
    const q = currentFilter.search.toLowerCase().trim();
    const matchSearch = !q ||
      (inv.metadata?.invoice_no && inv.metadata.invoice_no.toLowerCase().includes(q)) ||
      (inv.invoiceNumber && inv.invoiceNumber.toLowerCase().includes(q)) ||
      (inv.metadata?.customer_name && inv.metadata.customer_name.toLowerCase().includes(q)) ||
      (inv.customerName && inv.customerName.toLowerCase().includes(q)) ||
      (inv.metadata?.phone && inv.metadata.phone.includes(q)) ||
      (inv.customerPhone && inv.customerPhone.includes(q));

    const type = inv.metadata?.order_type || inv.orderType || '';
    const matchType = !currentFilter.type || type.toLowerCase() === currentFilter.type.toLowerCase();

    const status = inv.metadata?.payment_status || inv.paymentStatus || 'Pending';
    const matchStatus = !currentFilter.status || status.toLowerCase() === currentFilter.status.toLowerCase();

    return matchSearch && matchType && matchStatus;
  });

  invoices.sort((a, b) => new Date(b.metadata?.invoice_date || b.date || b.createdAt || 0).getTime() - new Date(a.metadata?.invoice_date || a.date || a.createdAt || 0).getTime());
  renderInvoiceTable();
}

function renderInvoiceTable() {
  const tbody = document.getElementById('invoice-tbody');
  if (!tbody) return;

  if (invoices.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="11">
          <div class="empty-state">
            <div class="empty-state-icon">
              <span class="material-icons-round">receipt_long</span>
            </div>
            <h3>No invoices found</h3>
            <p>Generate your first customer invoice with auto-calculated 25% markup pricing.</p>
          </div>
        </td>
      </tr>
    `;
    return;
  }

  tbody.innerHTML = invoices.map(inv => {
    const meta = inv.metadata || {
      invoice_no: inv.invoiceNumber || inv.invoice_number || 'INV-001',
      customer_name: inv.customerName || inv.customer_name || 'Customer',
      invoice_date: inv.date || inv.invoice_date || '',
      order_type: inv.orderType || 'Component Order',
      payment_status: inv.paymentStatus || 'Pending'
    };
    const customer = inv.customer || {
      grand_total: inv.customer_grand_total ?? inv.total ?? 0
    };
    const internal = inv.internal || {
      total_wholesale_cost: inv.wholesaler_subtotal ?? 0,
      final_net_profit: inv.net_profit ?? 0,
      final_net_margin_on_wholesale_pct: inv.profit_margin_percent ?? 0
    };

    const marginPct = parseFloat(internal.final_net_margin_on_wholesale_pct || 0);
    let marginClass = 'mid';
    if (marginPct >= 24) marginClass = 'high';
    else if (marginPct < 15) marginClass = 'low';

    const statusClass = meta.payment_status?.toLowerCase() === 'paid' ? 'completed' : 'pending';

    return `
      <tr data-id="${escapeHtml(inv.id)}">
        <td class="cell-name font-mono" style="color:var(--accent-primary-light); font-weight:700;">
          ${escapeHtml(meta.invoice_no)}
          ${(inv.mappedComponentOrderId || meta.component_order_id) ? `
            <div style="margin-top:3px;">
              <span class="status-badge badge-jump-material" data-order-id="${escapeHtml(inv.mappedComponentOrderId || meta.component_order_id)}" style="cursor:pointer; display:inline-flex; align-items:center; gap:2px; font-size:0.68rem; background:rgba(99,102,241,0.12); color:var(--accent-primary-light); border:1px solid rgba(99,102,241,0.25);" title="Click to view Component Order #${escapeHtml(inv.mappedComponentOrderId || meta.component_order_id)}">
                <span class="material-icons-round" style="font-size:11px;">link</span> Order #${escapeHtml(inv.mappedComponentOrderId || meta.component_order_id)}
              </span>
            </div>
          ` : ''}
        </td>
        <td class="cell-name">
          <div>${escapeHtml(meta.customer_name)}</div>
          ${meta.phone && meta.phone !== 'N/A' ? `<div style="font-size:0.75rem; color:var(--text-tertiary);">${escapeHtml(meta.phone)}</div>` : ''}
        </td>
        <td class="cell-secondary">${escapeHtml(formatDate(meta.invoice_date))}</td>
        <td><span class="status-badge" style="font-size:0.72rem; background:var(--bg-elevated);">${escapeHtml(meta.order_type)}</span></td>
        <td>${inv.items?.length || 0} items</td>
        <td class="cell-money">${escapeHtml(formatCurrency(internal.total_wholesale_cost))}</td>
        <td class="cell-money font-bold" style="color:var(--text-primary);">${escapeHtml(formatCurrency(customer.grand_total))}</td>
        <td class="cell-money positive">${escapeHtml(formatCurrency(internal.final_net_profit))}</td>
        <td>
          <span class="margin-pill ${marginClass}">${marginPct > 0 ? '+' : ''}${marginPct.toFixed(1)}%</span>
        </td>
        <td><span class="status-badge ${statusClass}">${escapeHtml(meta.payment_status)}</span></td>
        <td>
          <div class="row-actions">
            <button title="${(inv.mappedComponentOrderId || meta.component_order_id) ? 'Sync list to Component Order #' + escapeHtml(inv.mappedComponentOrderId || meta.component_order_id) : 'Add list to Component Order'}" class="btn-invoice-to-order" data-id="${escapeHtml(inv.id)}">
              <span class="material-icons-round" style="color:var(--accent-primary-light);">playlist_add</span>
            </button>
            <button title="View / Print Customer Invoice" class="view-invoice" data-id="${escapeHtml(inv.id)}">
              <span class="material-icons-round">visibility</span>
            </button>
            <button title="Edit Invoice" class="edit-invoice" data-id="${escapeHtml(inv.id)}">
              <span class="material-icons-round">edit</span>
            </button>
            <button title="Delete Invoice" class="delete delete-invoice" data-id="${escapeHtml(inv.id)}">
              <span class="material-icons-round">delete</span>
            </button>
          </div>
        </td>
      </tr>
    `;
  }).join('');
}

function bindInvoiceEvents() {
  const tbody = document.getElementById('invoice-tbody');
  if (isAlreadyBound(tbody)) return;

  // Search
  document.getElementById('invoice-search')?.addEventListener('input', debounce((e) => {
    currentFilter.search = e.target.value;
    loadInvoices();
  }, 250));

  // Type filter
  document.getElementById('invoice-type-filter')?.addEventListener('change', (e) => {
    currentFilter.type = e.target.value;
    loadInvoices();
  });

  // Status filter
  document.getElementById('invoice-status-filter')?.addEventListener('change', (e) => {
    currentFilter.status = e.target.value;
    loadInvoices();
  });

  // Create invoice button
  document.getElementById('btn-create-invoice')?.addEventListener('click', () => {
    openInvoiceStudioModal();
  });

  // Table row click delegation
  document.getElementById('invoice-tbody')?.addEventListener('click', async (e) => {
    const viewBtn = e.target.closest('.view-invoice');
    const editBtn = e.target.closest('.edit-invoice');
    const deleteBtn = e.target.closest('.delete-invoice');
    const toOrderBtn = e.target.closest('.btn-invoice-to-order');

    if (toOrderBtn) {
      const id = normalizeId(toOrderBtn.dataset.id);
      const invoice = invoices.find(i => idsEqual(i.id, id));
      if (invoice) {
        await createComponentOrderFromInvoice(invoice, { triggerBtn: toOrderBtn });
      }
      return;
    }

    const matBadge = e.target.closest('.badge-jump-material');
    if (matBadge) {
      const orderId = normalizeId(matBadge.dataset.orderId);
      await navigate('materials');
      showToast(`Viewing Component Order #${orderId}`, 'info');
      return;
    }

    if (viewBtn) {
      const id = normalizeId(viewBtn.dataset.id);
      const invoice = invoices.find(i => idsEqual(i.id, id));
      if (invoice) showInvoicePreview(invoice, 'invoice');
    }

    if (editBtn) {
      const id = normalizeId(editBtn.dataset.id);
      const invoice = invoices.find(i => idsEqual(i.id, id));
      if (invoice) openInvoiceStudioModal(invoice);
    }

    if (deleteBtn) {
      const id = normalizeId(deleteBtn.dataset.id);
      const confirmed = await showConfirm('Delete Invoice', 'Are you sure you want to delete this invoice?');
      if (confirmed) {
        const invToDelete = invoices.find(i => idsEqual(i.id, id));
        const mappedId = invToDelete?.mappedComponentOrderId || invToDelete?.metadata?.component_order_id;
        if (mappedId) {
          const matOrder = (await getAll('materialOrders')).find(m => idsEqual(m.id, mappedId));
          if (matOrder) {
            await update('materialOrders', {
              ...matOrder,
              invoiceId: null,
              invoiceNo: null
            });
          }
        }
        await remove('invoices', id);
        showToast('Invoice deleted successfully', 'success');
        await loadInvoices();
      }
    }
  });

  // Back from preview
  document.getElementById('btn-back-to-list')?.addEventListener('click', () => {
    document.getElementById('invoice-list-container').style.display = 'block';
    document.getElementById('invoice-page-header').style.display = 'flex';
    document.getElementById('invoice-preview-wrapper').style.display = 'none';
  });

  // Preview tab switches
  document.querySelectorAll('.preview-tab').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.preview-tab').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      currentPreviewTab = btn.dataset.tab;
      if (currentViewingInvoice) renderActivePreview(currentViewingInvoice);
    });
  });

  // Print button in preview
  document.getElementById('btn-print-current-view')?.addEventListener('click', () => {
    triggerSafePrint('page');
  });

  // Export/Sync preview invoice items list to Component Order
  document.getElementById('btn-export-to-component-order')?.addEventListener('click', async (e) => {
    if (!currentViewingInvoice) return;
    const triggerBtn = /** @type {HTMLButtonElement | null} */ (
      document.getElementById('btn-export-to-component-order') || e.currentTarget
    );
    await createComponentOrderFromInvoice(currentViewingInvoice, { triggerBtn });
  });

  // WhatsApp button in preview
  document.getElementById('btn-copy-preview-whatsapp')?.addEventListener('click', async () => {
    if (!currentViewingInvoice) return;
    const text = generateInvoiceWhatsAppText(currentViewingInvoice);
    try {
      await navigator.clipboard.writeText(text);
      showToast('✓ WhatsApp message copied to clipboard!', 'success');
    } catch {
      showToast('Please copy text manually', 'error');
    }
  });
}

let isPushingComponentOrder = false;

/**
 * Format invoice items into Component Order bullet list and total unit count.
 */
function summarizeInvoiceOrderItems(items = []) {
  const safeItems = Array.isArray(items) ? items : [];
  const formattedItems = safeItems.map(item => {
    const qty = item.quantity || 1;
    const name = item.description || item.name || 'Component';
    return `• ${name} (${qty})`;
  }).join('\n');
  const totalQty = safeItems.reduce((sum, it) => sum + (parseFloat(it.quantity) || 1), 0);
  return { formattedItems, totalQty };
}

/**
 * Merge updated invoice totals into an existing linked Component Order while
 * preserving prior payment history and clamping outstanding balance >= 0.
 */
function buildComponentOrderSyncUpdate(existingOrder, {
  formattedItems,
  totalQty,
  custTotal,
  wholesaleTotal,
  netProfit,
  customerName,
  phone,
  invoiceId,
  invoiceNo,
  isPaid
}) {
  const safeTotal = Math.max(0, Number.isFinite(custTotal) ? custTotal : 0);
  const existingReceived = Math.max(0, parseFloat(existingOrder.received) || 0);
  const nextReceived = existingReceived > 0 ? existingReceived : (isPaid ? safeTotal : 0);
  const nextBalance = Math.max(0, parseFloat((safeTotal - nextReceived).toFixed(2)));
  const resolvedQty = totalQty || existingOrder.qty || 1;

  const updated = {
    ...existingOrder,
    materialItem: formattedItems || existingOrder.materialItem,
    qty: resolvedQty,
    unitPrice: resolvedQty > 0 ? parseFloat((safeTotal / resolvedQty).toFixed(2)) : safeTotal,
    totalPrice: safeTotal,
    received: nextReceived,
    balance: nextBalance,
    wholesaleTotal: wholesaleTotal,
    netProfit: netProfit,
    customerName: customerName || existingOrder.customerName,
    contactNo: phone || existingOrder.contactNo,
    invoiceNo: invoiceNo || existingOrder.invoiceNo || ''
  };
  if (invoiceId !== undefined) {
    updated.invoiceId = invoiceId;
  }
  return updated;
}

/**
 * Build a new Component Order record from an invoice without legacy GST wording.
 */
function buildNewComponentOrderRecord({
  customerName,
  orderDate,
  formattedItems,
  totalQty,
  custTotal,
  wholesaleTotal,
  netProfit,
  isPaid,
  phone,
  invoiceId,
  invoiceNo
}) {
  const safeTotal = Math.max(0, Number.isFinite(custTotal) ? custTotal : 0);
  const initialReceived = isPaid ? safeTotal : 0;
  const record = {
    customerName: customerName || 'Customer',
    orderType: 'Component Order',
    orderDate: orderDate || getLocalDateString(),
    materialItem: formattedItems,
    qty: totalQty || 1,
    unitPrice: totalQty > 0 ? parseFloat((safeTotal / totalQty).toFixed(2)) : safeTotal,
    totalPrice: safeTotal,
    received: initialReceived,
    balance: Math.max(0, parseFloat((safeTotal - initialReceived).toFixed(2))),
    wholesaleTotal: wholesaleTotal,
    wholesaler: 'Rajindra Electronics',
    porterCharge: 0,
    netProfit: netProfit,
    orderStatus: 'pending',
    wholesaleStatus: 'pending',
    contactNo: phone || '',
    notes: `From Customer Invoice ${invoiceNo || ''}`,
    invoiceNo: invoiceNo || ''
  };
  if (invoiceId !== undefined) {
    record.invoiceId = invoiceId;
  }
  return record;
}

/**
 * 1-Click: Create or Update Component Order from Invoice items list
 */
export async function createComponentOrderFromInvoice(invoice, { triggerBtn = null } = {}) {
  if (isPushingComponentOrder) return null;
  if (!invoice) return null;
  const items = invoice.items || [];
  if (items.length === 0) {
    showToast('This invoice has no items to export to a Component Order.', 'warning');
    return null;
  }

  isPushingComponentOrder = true;
  if (triggerBtn) triggerBtn.disabled = true;

  try {
    const { formattedItems, totalQty } = summarizeInvoiceOrderItems(items);
    const custTotal = Math.max(0, parseFloat(invoice.customer?.grand_total ?? invoice.customer_grand_total ?? invoice.total ?? 0) || 0);
    const wholesaleTotal = parseFloat(invoice.internal?.total_wholesale_cost ?? invoice.wholesaler_subtotal ?? 0) || 0;
    const netProfit = parseFloat(invoice.internal?.final_net_profit ?? invoice.net_profit ?? 0) || 0;
    const invoiceNo = invoice.metadata?.invoice_no || invoice.invoice_number || invoice.invoiceNumber || '';
    const paymentStatus = (invoice.metadata?.payment_status || invoice.paymentStatus || '').toLowerCase();
    const isPaid = paymentStatus === 'paid';
    const customerName = invoice.metadata?.customer_name || invoice.customerName || invoice.customer_name || 'Customer';
    const phone = invoice.metadata?.phone || invoice.customer_phone || invoice.customerPhone || '';
    const orderDate = invoice.metadata?.invoice_date || invoice.invoice_date || invoice.date || getLocalDateString();

    const mappedOrderId = invoice.mappedComponentOrderId || invoice.metadata?.component_order_id;

    if (mappedOrderId) {
      const materialOrders = await getAll('materialOrders');
      const existingOrder = materialOrders.find(m => idsEqual(m.id, mappedOrderId));
      if (existingOrder) {
        const ordDisp = getDisplayId(existingOrder);
        const confirmed = await showConfirm(
          'Update Linked Component Order',
          `Invoice ${invoiceNo} is linked to Component Order #${ordDisp}.\n\nDo you want to sync Component Order #${ordDisp} with these ${items.length} items (${totalQty} units, ₹${custTotal})?`
        );
        if (!confirmed) return mappedOrderId;

        const updatedOrder = buildComponentOrderSyncUpdate(existingOrder, {
          formattedItems,
          totalQty,
          custTotal,
          wholesaleTotal,
          netProfit,
          customerName,
          phone,
          invoiceId: invoice.id,
          invoiceNo,
          isPaid
        });

        await update('materialOrders', updatedOrder);
        showToast(`✓ Synced ${items.length} items to Component Order #${mappedOrderId}!`, 'success');
        await loadInvoices();
        return mappedOrderId;
      }
    }

    const newOrder = buildNewComponentOrderRecord({
      customerName,
      orderDate,
      formattedItems,
      totalQty,
      custTotal,
      wholesaleTotal,
      netProfit,
      isPaid,
      phone,
      invoiceId: invoice.id,
      invoiceNo
    });

    const newOrderId = await add('materialOrders', newOrder);
    invoice.mappedComponentOrderId = newOrderId;
    if (!invoice.metadata) invoice.metadata = {};
    invoice.metadata.component_order_id = newOrderId;
    await update('invoices', invoice);

    showToast(`✓ Created Component Order #${newOrderId} from invoice with ${items.length} items!`, 'success');
    await loadInvoices();

    const exportBtnText = document.getElementById('btn-export-to-component-order-text');
    if (exportBtnText) {
      exportBtnText.textContent = `Sync to Component Order #${newOrderId}`;
    }

    return newOrderId;
  } catch (err) {
    console.error('Error pushing invoice to Component Order:', err);
    showToast('Error pushing invoice to Component Order: ' + (err?.message || 'Unexpected error'), 'error');
    return null;
  } finally {
    isPushingComponentOrder = false;
    if (triggerBtn && document.body.contains(triggerBtn)) {
      triggerBtn.disabled = false;
    }
  }
}

/**
 * Open the Comprehensive Invoice Studio Modal (Matching C:\INVOICE)
 */
export async function openInvoiceStudioModal(existingInvoice = null, preselectedOrder = null) {
  if (!isAdmin()) {
    showToast('Unauthorized: Admin access required', 'error');
    return;
  }
  const overlay = document.getElementById('modal-overlay');
  const container = document.getElementById('modal-container');
  if (!overlay || !container) return;

  const isEdit = !!existingInvoice;
  const editingHistoricalGst = isEdit && isHistoricalGstInvoice(existingInvoice);

  // Load project orders and catalog
  const [projectOrders, initialMaterialOrders, catalog] = await Promise.all([
    getAll('projectOrders'),
    getAll('materialOrders'),
    getCatalog()
  ]);
  let materialOrders = initialMaterialOrders;

  let currentMappedComponentOrderId = existingInvoice?.mappedComponentOrderId ||
    existingInvoice?.metadata?.component_order_id ||
    (preselectedOrder?.type === 'material' ? preselectedOrder.id : null) || null;

  // Extract initial state cleanly (preserving historical GST values verbatim and explicit ₹0 manual overrides)
  let currentItems = [];
  if (existingInvoice && Array.isArray(existingInvoice.items)) {
    currentItems = JSON.parse(JSON.stringify(existingInvoice.items)).map(item => {
      if (editingHistoricalGst) {
        const legacy = resolveLegacyGstItemDisplay(item);
        return {
          name: item.name || item.description || 'Component',
          quantity: legacy.qty,
          wholesale_unit_cost: legacy.wholesaleUnit,
          selling_unit_price: legacy.inclUnit,
          _manualSellingRate: true,
          discount: legacy.hydratedDiscountIncl,
          discount_pct: legacy.hydratedDiscountPct
        };
      }

      const qty = parseFloat(item.quantity ?? item.qty ?? 1) || 1;
      const rawExplicitRate = item.selling_unit_price !== undefined
        ? item.selling_unit_price
        : (item.unit_price !== undefined ? item.unit_price : item.unit_price_excl_tax);
      const hasExplicitRate = !item.autoPrice &&
        rawExplicitRate !== undefined &&
        rawExplicitRate !== null &&
        String(rawExplicitRate).trim() !== '' &&
        Number.isFinite(Number(rawExplicitRate)) &&
        Number(rawExplicitRate) >= 0;
      const cleanRate = hasExplicitRate ? Math.max(0, Number(rawExplicitRate)) : 0;
      return {
        name: item.name || item.description || 'Component',
        quantity: qty,
        wholesale_unit_cost: Math.max(0, parseFloat(item.wholesale_unit_cost ?? item.wholesaleCost ?? 0) || 0),
        selling_unit_price: cleanRate,
        _manualSellingRate: hasExplicitRate,
        discount: item.discount || 0,
        discount_pct: item.discount_pct || 0
      };
    });
  } else if (currentMappedComponentOrderId) {
    const preOrder = materialOrders.find(m => idsEqual(m.id, currentMappedComponentOrderId));
    if (preOrder) {
      currentItems = parseComponentsFromText(preOrder.materialItem, catalog);
    }
  }

  const resolvedHydratedDiscount = pickFiniteNumber(
    existingInvoice?.delivery?.discount,
    existingInvoice?.customer?.discount,
    existingInvoice?.discount
  );
  const currentDelivery = {
    deliveryService: existingInvoice?.delivery?.deliveryService || "Direct Handover / Self Pickup",
    paidDeliveryFee: existingInvoice?.delivery?.paidDeliveryFee ?? existingInvoice?.porter_fee ?? 0,
    packagingMisc: existingInvoice?.delivery?.packagingMisc || 0,
    customerDeliveryFeeAmount: existingInvoice?.delivery?.customerDeliveryFeeAmount ?? existingInvoice?.customer_delivery_fee ?? 50,
    deliveryThreshold: existingInvoice?.delivery?.deliveryThreshold ?? 700,
    discount: resolvedHydratedDiscount !== undefined ? Math.max(0, resolvedHydratedDiscount) : 0
  };

  const preOrderObj = currentMappedComponentOrderId ? materialOrders.find(m => idsEqual(m.id, currentMappedComponentOrderId)) : null;

  const currentMeta = {
    customer_name: existingInvoice?.metadata?.customer_name || existingInvoice?.customerName || existingInvoice?.customer_name || preOrderObj?.customerName || "",
    phone: existingInvoice?.metadata?.phone || existingInvoice?.customerPhone || existingInvoice?.customer_phone || preOrderObj?.contactNo || "",
    delivery_address: existingInvoice?.metadata?.delivery_address || existingInvoice?.customerAddress || "",
    order_notes: existingInvoice?.metadata?.order_notes || existingInvoice?.notes || (currentMappedComponentOrderId ? `Component Order #${preOrderObj ? getDisplayId(preOrderObj) : currentMappedComponentOrderId}` : ""),
    internal_remarks: existingInvoice?.metadata?.internal_remarks ?? existingInvoice?.internal_remarks ?? existingInvoice?.remarks ?? "",
    invoice_no: existingInvoice?.metadata?.invoice_no || existingInvoice?.invoiceNumber || existingInvoice?.invoice_number || generateDefaultInvoiceNo(),
    invoice_date: existingInvoice?.metadata?.invoice_date || existingInvoice?.date || existingInvoice?.invoice_date || (preOrderObj?.orderDate || getLocalDateString()),
    order_type: existingInvoice?.metadata?.order_type || existingInvoice?.orderType || preOrderObj?.orderType || "Component Order",
    payment_status: existingInvoice?.metadata?.payment_status || existingInvoice?.paymentStatus || "Pending",
    component_order_id: currentMappedComponentOrderId
  };

  const archivedSnapshot = editingHistoricalGst ? normalizeInvoiceForDisplay(existingInvoice) : null;
  const roundNum2 = (v) => parseFloat((Number(v) || 0).toFixed(2));
  const serializeFinancialState = () => JSON.stringify({
    items: currentItems.map(it => ({
      quantity: roundNum2(it.quantity),
      wholesale_unit_cost: roundNum2(it.wholesale_unit_cost),
      selling_unit_price: roundNum2(it.selling_unit_price),
      _manualSellingRate: Boolean(it._manualSellingRate),
      discount: roundNum2(it.discount),
      discount_pct: roundNum2(it.discount_pct)
    })),
    delivery: {
      paidDeliveryFee: roundNum2(currentDelivery.paidDeliveryFee),
      packagingMisc: roundNum2(currentDelivery.packagingMisc),
      customerDeliveryFeeAmount: roundNum2(currentDelivery.customerDeliveryFeeAmount),
      deliveryThreshold: roundNum2(currentDelivery.deliveryThreshold),
      discount: roundNum2(currentDelivery.discount)
    }
  });
  const initialFinancialSignature = editingHistoricalGst ? serializeFinancialState() : '';
  const hasHistoricalFinancialChanges = () =>
    editingHistoricalGst && serializeFinancialState() !== initialFinancialSignature;

  function mergeHistoricalMetadata(prevMeta = {}, fallbackSource = {}) {
    return {
      ...prevMeta,
      customer_name: currentMeta.customer_name || 'Customer',
      phone: currentMeta.phone || 'N/A',
      delivery_address: currentMeta.delivery_address || 'N/A',
      order_notes: currentMeta.order_notes || '',
      internal_remarks: currentMeta.internal_remarks || '',
      invoice_no: currentMeta.invoice_no || prevMeta.invoice_no || fallbackSource.invoice_number || fallbackSource.invoiceNumber || 'N/A',
      invoice_date: currentMeta.invoice_date || prevMeta.invoice_date || fallbackSource.invoice_date || fallbackSource.date || getLocalDateString(),
      order_type: currentMeta.order_type || prevMeta.order_type || 'Component Order',
      payment_status: currentMeta.payment_status || prevMeta.payment_status || 'Pending',
      component_order_id: currentMappedComponentOrderId
    };
  }

  function buildPreservedHistoricalDraft() {
    if (!archivedSnapshot) return null;
    const preserved = JSON.parse(JSON.stringify(archivedSnapshot));
    preserved.pricingModel = existingInvoice?.pricingModel || 'gst_legacy';
    preserved.isHistoricalGst = true;
    preserved.mappedComponentOrderId = currentMappedComponentOrderId;
    if (Array.isArray(preserved.items) && preserved.items.length === currentItems.length) {
      preserved.items = preserved.items.map((origIt, idx) => ({
        ...origIt,
        name: currentItems[idx]?.name || origIt?.name || origIt?.description || 'Component'
      }));
    }
    preserved.delivery = {
      ...(preserved.delivery || {}),
      deliveryService: currentDelivery.deliveryService
    };
    preserved.metadata = mergeHistoricalMetadata(preserved.metadata || {}, existingInvoice || {});
    return preserved;
  }

  function buildPreservedHistoricalSaveRecord() {
    const saved = JSON.parse(JSON.stringify(existingInvoice));
    saved.pricingModel = existingInvoice.pricingModel || 'gst_legacy';
    saved.isHistoricalGst = true;
    saved.mappedComponentOrderId = currentMappedComponentOrderId;
    saved.updatedAt = new Date().toISOString();
    if (Array.isArray(saved.items) && saved.items.length === currentItems.length) {
      saved.items = saved.items.map((origIt, idx) => ({
        ...origIt,
        name: currentItems[idx]?.name || origIt?.name || origIt?.description || 'Component'
      }));
    }
    saved.delivery = {
      ...(saved.delivery && typeof saved.delivery === 'object' ? saved.delivery : {}),
      deliveryService: currentDelivery.deliveryService
    };
    saved.metadata = mergeHistoricalMetadata(
      (saved.metadata && typeof saved.metadata === 'object') ? saved.metadata : {},
      saved
    );
    if ('customer_name' in saved) saved.customer_name = saved.metadata.customer_name;
    if ('customerName' in saved) saved.customerName = saved.metadata.customer_name;
    if ('customer_phone' in saved) saved.customer_phone = saved.metadata.phone;
    if ('customerPhone' in saved) saved.customerPhone = saved.metadata.phone;
    if ('customerAddress' in saved) saved.customerAddress = saved.metadata.delivery_address;
    if ('notes' in saved) saved.notes = saved.metadata.order_notes;
    if ('internal_remarks' in saved) saved.internal_remarks = saved.metadata.internal_remarks;
    if ('remarks' in saved) saved.remarks = saved.metadata.internal_remarks;
    if ('invoice_number' in saved) saved.invoice_number = saved.metadata.invoice_no;
    if ('invoiceNumber' in saved) saved.invoiceNumber = saved.metadata.invoice_no;
    if ('invoice_date' in saved) saved.invoice_date = saved.metadata.invoice_date;
    if ('date' in saved) saved.date = saved.metadata.invoice_date;
    if ('orderType' in saved) saved.orderType = saved.metadata.order_type;
    if ('paymentStatus' in saved) saved.paymentStatus = saved.metadata.payment_status;
    return saved;
  }

  // Extract catalog categories
  const categories = Array.from(new Set(catalog.map(c => c.category || 'General'))).sort();

  container.innerHTML = `
    <div class="modal-header">
      <div>
        <h2 style="display:flex; align-items:center; gap:8px;">
          <span class="material-icons-round" style="color:var(--accent-primary-light); font-size:26px;">receipt_long</span>
          <span>${isEdit ? 'Edit Invoice & Markup Calculator' : 'New Customer Invoice & Markup Calculator'}</span>
        </h2>
        <p style="font-size:0.8rem; color:var(--text-secondary); margin-top:2px;">
          Auto-calculates customer selling prices at Wholesale Cost × 1.25 rounded to the nearest rupee (No GST)
        </p>
      </div>
      <button class="modal-close" id="modal-close">
        <span class="material-icons-round">close</span>
      </button>
    </div>

    <div class="modal-body" style="display:flex; flex-direction:column; gap:20px;">
      ${editingHistoricalGst ? `
        <div id="historical-gst-banner" style="background:rgba(245,158,11,0.12); border:1px solid rgba(245,158,11,0.35); color:#fbbf24; padding:10px 14px; border-radius:var(--radius-sm); font-size:0.8rem;">
          <strong>Archived GST Record:</strong> Financial figures and GST totals are preserved read-only. Metadata edits (notes, payment status, internal remarks) keep original GST data intact; editing financial values will prompt before converting to the non-GST model.
        </div>
      ` : ''}
      
      <!-- 1. COMPONENT ORDER MAPPING & 1-CLICK AUTO-POPULATE -->
      <div style="background:linear-gradient(135deg, rgba(99,102,241,0.08) 0%, rgba(139,92,246,0.08) 100%); padding:14px 16px; border-radius:var(--radius-md); border:1px solid rgba(99,102,241,0.25);">
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
          <label class="form-label" style="margin:0; font-weight:700; display:flex; align-items:center; gap:8px; font-size:0.88rem; color:var(--text-primary);">
            <span class="material-icons-round" style="color:var(--accent-primary-light); font-size:20px;">link</span>
            <span>Map to Component Order</span>
          </label>
          <span id="mapping-badge-status" class="status-badge ${currentMappedComponentOrderId ? 'completed' : 'pending'}" style="font-size:0.72rem;">
            ${currentMappedComponentOrderId ? `✓ Mapped to Order #${escapeHtml(currentMappedComponentOrderId)}` : 'No Component Order Linked'}
          </span>
        </div>

        <div style="display:grid; grid-template-columns:1fr auto; gap:10px; align-items:center;">
          <select class="form-select" id="inv-map-component-order" style="font-size:0.85rem;">
            <option value="">— Select a Component Order to Map & Auto-Fill —</option>
            ${materialOrders.map(m => {
    const isSelected = idsEqual(currentMappedComponentOrderId, m.id);
    const cleanItem = (m.materialItem || 'Components').replace(/[\r\n]+/g, ' ').substring(0, 42);
    return `<option value="${escapeHtml(m.id)}" ${isSelected ? 'selected' : ''}>
                #${escapeHtml(getDisplayId(m))} • ${escapeHtml(m.customerName || 'Customer')} — ${escapeHtml(cleanItem)} (${escapeHtml(formatCurrency(m.totalPrice || 0))})
              </option>`;
  }).join('')}
          </select>

          <button type="button" class="btn-secondary btn-sm" id="btn-unlink-component-order" title="Unlink Component Order" style="${currentMappedComponentOrderId ? 'display:flex;' : 'display:none;'} align-items:center; gap:4px; padding:6px 12px; font-size:0.8rem;">
            <span class="material-icons-round" style="font-size:16px;">link_off</span>
            <span>Unlink</span>
          </button>
        </div>

        <div style="margin-top:8px; display:flex; justify-content:space-between; align-items:center; font-size:0.75rem; color:var(--text-tertiary);">
          <span>Links this invoice directly to the Component Order and auto-parses catalog items.</span>
          ${projectOrders.length > 0 ? `
            <button type="button" id="btn-toggle-project-import" style="background:none; border:none; color:var(--accent-primary-light); cursor:pointer; font-size:0.75rem; text-decoration:underline; padding:0;">
              Or import from Project Order...
            </button>
          ` : ''}
        </div>

        <div id="project-order-import-row" style="display:none; margin-top:10px; padding-top:8px; border-top:1px dashed rgba(99,102,241,0.2);">
          <label class="form-label" style="font-size:0.75rem; margin-bottom:4px;">Import from Project Order:</label>
          <select class="form-select" id="inv-import-project-order" style="font-size:0.82rem;">
            <option value="">— Select Project Order to auto-fill —</option>
            ${projectOrders.map(p => `
              <option value="${escapeHtml(p.id)}">${escapeHtml(p.name)} — ${escapeHtml(p.projectName)} (${escapeHtml(formatCurrency(p.payment))})</option>
            `).join('')}
          </select>
        </div>

        <!-- 1-Click push invoice list to component order -->
        <div style="margin-top:12px; padding-top:10px; border-top:1px solid rgba(99,102,241,0.18); display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:8px;">
          <button type="button" class="btn-secondary btn-sm" id="btn-modal-push-to-order" style="display:inline-flex; align-items:center; gap:5px; padding:6px 12px; font-size:0.8rem; border-color:rgba(99,102,241,0.3); color:var(--accent-primary-light);" title="Immediately create or update a Component Order from this invoice list">
            <span class="material-icons-round" style="font-size:16px;">playlist_add</span>
            <span id="btn-modal-push-to-order-text">${currentMappedComponentOrderId ? 'Sync List to Order #' + escapeHtml(currentMappedComponentOrderId) : 'Push List to Component Order'}</span>
          </button>

          <label style="display:inline-flex; align-items:center; gap:6px; font-size:0.8rem; cursor:pointer; color:var(--text-secondary);">
            <input type="checkbox" id="chk-sync-to-component-order" ${currentMappedComponentOrderId ? 'checked' : ''} />
            <span>Sync invoice list to Component Orders on save</span>
          </label>
        </div>
      </div>

      <!-- 2. CUSTOMER & INVOICE DETAILS GRID -->
      <div class="form-grid">
        <div class="form-group">
          <label class="form-label">Customer Name *</label>
          <input class="form-input" type="text" id="inv-customer-name" value="${escapeHtml(currentMeta.customer_name)}" required placeholder="Customer name" />
        </div>
        <div class="form-group">
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:4px;">
            <label class="form-label" style="margin:0;">Invoice No *</label>
            <button type="button" class="btn-xs btn-secondary" id="btn-randomize-inv" style="padding:2px 8px; font-size:0.75rem;">
              🎲 Randomize
            </button>
          </div>
          <input class="form-input font-mono font-bold" type="text" id="inv-invoice-no" value="${escapeHtml(currentMeta.invoice_no)}" required />
        </div>
        <div class="form-group">
          <label class="form-label">Phone Number</label>
          <input class="form-input" type="text" id="inv-phone" value="${escapeHtml(currentMeta.phone)}" placeholder="10-digit phone" />
        </div>
        <div class="form-group">
          <label class="form-label">Invoice Date</label>
          <input class="form-input" type="date" id="inv-date" value="${escapeHtml(formatDateForInput(currentMeta.invoice_date))}" />
        </div>
        <div class="form-group">
          <label class="form-label">Order Type</label>
          <select class="form-select" id="inv-order-type">
            <option value="Component Order" ${currentMeta.order_type === 'Component Order' ? 'selected' : ''}>Component Order</option>
            <option value="Project Order" ${currentMeta.order_type === 'Project Order' ? 'selected' : ''}>Project Order</option>
            <option value="Kit Order" ${currentMeta.order_type === 'Kit Order' ? 'selected' : ''}>Kit Order</option>
            <option value="Bulk Order" ${currentMeta.order_type === 'Bulk Order' ? 'selected' : ''}>Bulk Order</option>
            <option value="Custom Order" ${currentMeta.order_type === 'Custom Order' ? 'selected' : ''}>Custom Order</option>
          </select>
        </div>
        <div class="form-group">
          <label class="form-label">Payment Status</label>
          <select class="form-select" id="inv-payment-status">
            <option value="Pending" ${currentMeta.payment_status === 'Pending' ? 'selected' : ''}>Pending</option>
            <option value="Paid" ${currentMeta.payment_status === 'Paid' ? 'selected' : ''}>Paid</option>
            <option value="Partial" ${currentMeta.payment_status === 'Partial' ? 'selected' : ''}>Partial</option>
            <option value="COD" ${currentMeta.payment_status === 'COD' ? 'selected' : ''}>COD</option>
          </select>
        </div>
        <div class="form-group full-width">
          <label class="form-label">Delivery Address</label>
          <input class="form-input" type="text" id="inv-address" value="${escapeHtml(currentMeta.delivery_address)}" placeholder="Shipping address or Pickup location" />
        </div>
      </div>

      <!-- 3. DELIVERY & LOGISTICS EXPENSE SETUP -->
      <div style="background:var(--bg-tertiary); padding:16px; border-radius:var(--radius-md); border:1px solid var(--border-primary);">
        <strong style="color:var(--text-primary); font-size:0.9rem; display:block; margin-bottom:12px;">
          🚚 Delivery & Logistics Engine (Free Delivery Threshold: ₹700)
        </strong>
        <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(170px, 1fr)); gap:12px;">
          <div>
            <label class="form-label" style="font-size:0.8rem;">Delivery Service</label>
            <select class="form-select" id="inv-delivery-service">
              <option value="Direct Handover / Self Pickup" ${currentDelivery.deliveryService === 'Direct Handover / Self Pickup' ? 'selected' : ''}>Direct Handover / Self Pickup</option>
              <option value="Porter" ${currentDelivery.deliveryService === 'Porter' ? 'selected' : ''}>Porter</option>
              <option value="Rapido" ${currentDelivery.deliveryService === 'Rapido' ? 'selected' : ''}>Rapido</option>
              <option value="India Post" ${currentDelivery.deliveryService === 'India Post' ? 'selected' : ''}>India Post</option>
              <option value="Courier" ${currentDelivery.deliveryService === 'Courier' ? 'selected' : ''}>Courier</option>
            </select>
          </div>
          <div>
            <label class="form-label" style="font-size:0.8rem;">Paid Delivery Fee (₹ Actual)</label>
            <input type="number" step="0.01" class="form-input" id="inv-paid-delivery" value="${currentDelivery.paidDeliveryFee}" placeholder="Porter expense paid" />
          </div>
          <div>
            <label class="form-label" style="font-size:0.8rem;">Packaging / Misc (₹)</label>
            <input type="number" step="0.01" class="form-input" id="inv-packaging-misc" value="${currentDelivery.packagingMisc}" placeholder="Box, tape, etc." />
          </div>
          <div>
            <label class="form-label" style="font-size:0.8rem;">Customer Fee to Charge (₹)</label>
            <input type="number" step="0.01" class="form-input" id="inv-customer-delivery-fee" value="${currentDelivery.customerDeliveryFeeAmount}" />
          </div>
          <div>
            <label class="form-label" style="font-size:0.8rem;">Free Delivery If Above (₹)</label>
            <input type="number" step="0.01" class="form-input" id="inv-delivery-threshold" value="${currentDelivery.deliveryThreshold}" />
          </div>
          <div>
            <label class="form-label" style="font-size:0.8rem;">Order Discount (₹)</label>
            <input type="number" step="0.01" min="0" class="form-input" id="inv-discount" value="${currentDelivery.discount}" placeholder="0" />
          </div>
        </div>
      </div>

      <!-- 4. ADD ITEMS & 518 CATALOG SEARCH SECTION -->
      <div>
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
          <strong style="color:var(--text-primary); font-size:0.95rem; display:flex; align-items:center; gap:6px;">
            <span class="material-icons-round" style="color:var(--accent-purple);">inventory</span>
            Invoice Items (<span id="inv-items-count">0</span> items)
          </strong>
          <label style="display:flex; align-items:center; gap:6px; font-size:0.8rem; color:var(--text-secondary); cursor:pointer;">
            <input type="checkbox" id="check-show-internal-profit" checked style="accent-color:var(--accent-primary);" />
            <span>Show Wholesale Cost & Margin Columns</span>
          </label>
        </div>

        <!-- Catalog Search Bar -->
        <div style="display:flex; gap:8px; margin-bottom:12px; position:relative;">
          <select id="inv-catalog-category" class="form-select" style="max-width:180px;">
            <option value="">All Categories</option>
            ${categories.map(cat => `<option value="${escapeHtml(cat)}">${escapeHtml(cat)}</option>`).join('')}
          </select>
          <div style="flex:1; position:relative;">
            <input type="text" id="inv-catalog-search-input" class="form-input" placeholder="Search 518 catalog components by name..." autocomplete="off" />
            <div id="inv-catalog-search-dropdown" class="bom-catalog-dropdown hidden"></div>
          </div>
          <button type="button" class="btn-secondary" id="btn-add-custom-inv-item">
            <span class="material-icons-round">edit_note</span>
            <span>+ Custom Item</span>
          </button>
        </div>

        <!-- Items Table Header -->
        <div id="inv-items-header" style="display:grid; grid-template-columns: 2.3fr 0.8fr 1fr 1fr 1fr 1fr auto; gap:6px; font-size:0.75rem; font-weight:700; color:var(--text-tertiary); text-transform:uppercase; padding:0 8px 6px;">
          <div>Item Name</div>
          <div style="text-align:center;">Qty</div>
          <div style="text-align:right;">Selling Rate (₹)</div>
          <div style="text-align:right;">Line Total</div>
          <div class="col-internal-header" style="text-align:right; color:#d97706;">Wholesale Cost</div>
          <div class="col-internal-header" style="text-align:center; color:#d97706;">Markup %</div>
          <div style="width:30px;"></div>
        </div>

        <!-- Dynamic Items Container -->
        <div id="inv-items-container" style="max-height:300px; overflow-y:auto;"></div>
      </div>

      <!-- 5. LIVE DUAL SUMMARY CARDS -->
      <div class="invoice-dual-summary">
        <!-- Customer Bill Summary -->
        <div class="invoice-summary-card">
          <strong style="color:var(--text-primary); font-size:0.95rem; border-bottom:1px solid var(--border-secondary); padding-bottom:6px; margin-bottom:6px;">
            🧾 Customer Bill Summary
          </strong>
          <div class="invoice-summary-row">
            <span id="sum-subtotal-label">${editingHistoricalGst ? 'Subtotal (Taxable):' : 'Subtotal:'}</span>
            <span id="sum-subtotal" class="font-mono">₹0.00</span>
          </div>
          ${editingHistoricalGst ? `
          <div class="invoice-summary-row" id="sum-archived-gst-row">
            <span>Total GST (Archived):</span>
            <span id="sum-archived-gst" class="font-mono">₹0.00</span>
          </div>
          ` : ''}
          <div class="invoice-summary-row" id="sum-discount-row" style="display:none; color:#10b981;">
            <span>Discount:</span>
            <span id="sum-discount" class="font-mono">- ₹0.00</span>
          </div>
          <div class="invoice-summary-row">
            <span id="label-delivery">Delivery Fee:</span>
            <span id="sum-delivery" class="font-mono">₹0.00</span>
          </div>
          <div class="invoice-summary-row">
            <span>Round Off Adjustment:</span>
            <span id="sum-roundoff" class="font-mono">₹0.00</span>
          </div>
          <div class="invoice-summary-row total-row">
            <span>GRAND TOTAL:</span>
            <span id="sum-grand-total" class="font-mono" style="color:var(--accent-primary-light);">₹0.00</span>
          </div>
        </div>

        <!-- Internal Profit Summary -->
        <div class="invoice-summary-card profit-card">
          <strong style="color:#d97706; font-size:0.95rem; border-bottom:1px solid rgba(245, 158, 11, 0.3); padding-bottom:6px; margin-bottom:6px; display:flex; align-items:center; gap:6px;">
            <span class="material-icons-round" style="font-size:18px;">trending_up</span>
            Internal Profit Summary (25% Markup)
          </strong>
          <div class="invoice-summary-row">
            <span>Total Wholesale Cost:</span>
            <span id="profit-wholesale" class="font-mono">₹0.00</span>
          </div>
          <div class="invoice-summary-row">
            <span>Gross Profit (Selling − Wholesale):</span>
            <span id="profit-gross" class="font-mono">₹0.00</span>
          </div>
          <div class="invoice-summary-row" id="profit-discount-row" style="display:none; color:#ef4444;">
            <span>Less: Order Discount:</span>
            <span id="profit-discount" class="font-mono">- ₹0.00</span>
          </div>
          <div class="invoice-summary-row" style="color:#ef4444;">
            <span>Less: Logistics &amp; Misc Expense:</span>
            <span id="profit-expense" class="font-mono">- ₹0.00</span>
          </div>
          <div class="invoice-summary-row" style="color:#10b981;">
            <span>Plus: Delivery Fee Charged:</span>
            <span id="profit-delivery-charged" class="font-mono">+ ₹0.00</span>
          </div>
          <div class="invoice-summary-row" id="profit-roundoff-row" style="display:none;">
            <span>Round Off Adjustment:</span>
            <span id="profit-roundoff" class="font-mono">₹0.00</span>
          </div>
          <div class="invoice-summary-row profit-total-row">
            <span>FINAL NET PROFIT:</span>
            <span id="profit-net" class="font-mono">₹0.00</span>
          </div>
          <div class="invoice-summary-row" style="margin-top:4px;">
            <span style="font-weight:600;">Net Markup on Wholesale (%):</span>
            <span id="profit-margin-badge" class="margin-pill high">0.0%</span>
          </div>
        </div>
      </div>

      <!-- Notes & Internal Remarks -->
      <div class="form-grid">
        <div class="form-group">
          <label class="form-label">Order Notes / Terms</label>
          <textarea class="form-textarea" id="inv-notes" placeholder="Special requirements, pickup timing, component details...">${escapeHtml(currentMeta.order_notes)}</textarea>
        </div>
        <div class="form-group">
          <label class="form-label">Internal Remarks (Private)</label>
          <textarea class="form-textarea" id="inv-internal-remarks" placeholder="Internal notes, payment reference, verification remarks...">${escapeHtml(currentMeta.internal_remarks)}</textarea>
        </div>
      </div>

    </div>

    <div class="modal-footer" style="display:flex; justify-content:space-between; align-items:center;">
      <button class="btn-secondary" id="modal-cancel">Cancel</button>
      <div style="display:flex; gap:8px;">
        <button class="btn-secondary" id="btn-inv-copy-whatsapp">
          <span class="material-icons-round" style="color:#25D366;">chat</span>
          <span>Copy WhatsApp List</span>
        </button>
        <button class="btn-primary" id="btn-save-invoice">
          <span class="material-icons-round">save</span>
          <span>${isEdit ? 'Save Changes' : 'Save Invoice'}</span>
        </button>
      </div>
    </div>
  `;

  overlay.classList.remove('hidden');

  const itemsContainer = document.getElementById('inv-items-container');
  const itemsCountEl = document.getElementById('inv-items-count');
  const showInternalCheck = document.getElementById('check-show-internal-profit');
  const searchInput = document.getElementById('inv-catalog-search-input');
  const searchDropdown = document.getElementById('inv-catalog-search-dropdown');
  const categorySelect = document.getElementById('inv-catalog-category');

  // Helper to re-render items and recalculate
  let calculatedData = null;

  function getActiveDisplayData() {
    if (editingHistoricalGst && !hasHistoricalFinancialChanges()) {
      return buildPreservedHistoricalDraft();
    }
    return calculatedData;
  }

  function syncRowCalculatedCells(displayData) {
    const activeItems = displayData?.items || calculatedData.items;
    const rows = itemsContainer.querySelectorAll('.invoice-item-calc-row');
    activeItems.forEach((item, idx) => {
      const row = rows[idx];
      if (!row) return;
      const sellingInput = /** @type {HTMLInputElement | null} */ (row.querySelector('.item-input-selling'));
      const lineTotalEl = row.querySelector('.item-line-total');
      const marginEl = row.querySelector('.item-margin-pill');
      const displaySellingRate = item.selling_unit_price !== undefined
        ? item.selling_unit_price
        : currentItems[idx]?.selling_unit_price;
      if (sellingInput && document.activeElement !== sellingInput && displaySellingRate !== undefined) {
        sellingInput.value = String(displaySellingRate);
      }
      const lineTotalNum = Number(item.line_total ?? 0);
      if (lineTotalEl) lineTotalEl.textContent = `₹${lineTotalNum.toFixed(2)}`;
      if (marginEl) {
        const marginPctNum = Number(item.net_margin_pct ?? 0);
        marginEl.textContent = `${marginPctNum > 0 ? '+' : ''}${marginPctNum.toFixed(0)}%`;
        marginEl.className = `margin-pill item-margin-pill ${marginPctNum >= 24 ? 'high' : marginPctNum >= 15 ? 'mid' : 'low'}`;
      }
    });
  }

  function recalculateAndRender({ rebuildRows = true } = {}) {
    // Read delivery inputs (clamped >= 0 so invalid/negative inputs cannot corrupt totals)
    currentDelivery.deliveryService = document.getElementById('inv-delivery-service').value;
    currentDelivery.paidDeliveryFee = Math.max(0, parseFloat(document.getElementById('inv-paid-delivery').value) || 0);
    currentDelivery.packagingMisc = Math.max(0, parseFloat(document.getElementById('inv-packaging-misc').value) || 0);
    const rawCustFee = parseFloat(document.getElementById('inv-customer-delivery-fee').value);
    currentDelivery.customerDeliveryFeeAmount = Number.isFinite(rawCustFee) ? Math.max(0, rawCustFee) : 0;
    const rawThreshold = parseFloat(document.getElementById('inv-delivery-threshold').value);
    currentDelivery.deliveryThreshold = Number.isFinite(rawThreshold) ? Math.max(0, rawThreshold) : 700;
    const rawDiscount = parseFloat(document.getElementById('inv-discount')?.value);
    currentDelivery.discount = Number.isFinite(rawDiscount) && rawDiscount > 0 ? rawDiscount : 0;

    // Read metadata
    currentMeta.customer_name = document.getElementById('inv-customer-name').value.trim();
    currentMeta.phone = document.getElementById('inv-phone').value.trim();
    currentMeta.delivery_address = document.getElementById('inv-address').value.trim();
    currentMeta.order_notes = document.getElementById('inv-notes').value.trim();
    const internalRemarksEl = /** @type {HTMLTextAreaElement | null} */ (document.getElementById('inv-internal-remarks'));
    if (internalRemarksEl) {
      currentMeta.internal_remarks = internalRemarksEl.value.trim();
    }
    currentMeta.invoice_no = document.getElementById('inv-invoice-no').value.trim();
    currentMeta.invoice_date = document.getElementById('inv-date').value;
    currentMeta.order_type = document.getElementById('inv-order-type').value;
    currentMeta.payment_status = document.getElementById('inv-payment-status').value;

    const safeCalculationItems = currentItems.map(it => ({
      name: it.name,
      quantity: it.quantity,
      wholesale_unit_cost: Math.max(0, parseFloat(it.wholesale_unit_cost) || 0),
      selling_unit_price: it._manualSellingRate ? Math.max(0, parseFloat(it.selling_unit_price) || 0) : undefined,
      autoPrice: !it._manualSellingRate,
      discount: it.discount || 0,
      discount_pct: it.discount_pct || 0
    }));
    calculatedData = calculateInvoice(safeCalculationItems, currentDelivery, currentMeta);

    const preservedHistoricalActive = editingHistoricalGst && !hasHistoricalFinancialChanges();
    const displayData = preservedHistoricalActive ? buildPreservedHistoricalDraft() : calculatedData;
    const displayItems = displayData?.items || calculatedData.items;

    const bannerEl = document.getElementById('historical-gst-banner');
    if (bannerEl) {
      bannerEl.innerHTML = preservedHistoricalActive
        ? '<strong>Archived GST Record:</strong> Financial figures and GST totals are preserved read-only. Metadata edits (notes, payment status, internal remarks) keep original GST data intact; editing financial values will prompt before converting to the non-GST model.'
        : '<strong>Pending Non-GST Conversion:</strong> Financial values were edited. Saving will ask for confirmation before converting this archived GST invoice to the GST-free 25% markup model.';
    }

    itemsCountEl.textContent = currentItems.length;

    const showInternal = showInternalCheck.checked;
    const headerRow = document.getElementById('inv-items-header');
    if (headerRow) {
      headerRow.style.gridTemplateColumns = showInternal
        ? '2.3fr 0.8fr 1fr 1fr 1fr 1fr auto'
        : '2.3fr 0.8fr 1fr 1fr auto';
    }
    document.querySelectorAll('.col-internal-header').forEach(el => {
      el.style.display = showInternal ? 'block' : 'none';
    });

    const existingRows = itemsContainer.querySelectorAll('.invoice-item-calc-row');
    const canPatchInPlace = !rebuildRows && existingRows.length === displayItems.length;

    if (canPatchInPlace) {
      syncRowCalculatedCells(displayData);
    } else if (currentItems.length === 0) {
      itemsContainer.innerHTML = `
        <div style="text-align:center; padding:24px; color:var(--text-tertiary); font-size:0.85rem;">
          No items added yet. Search components from the 518 catalog above or import from an existing order.
        </div>
      `;
    } else {
      itemsContainer.innerHTML = displayItems.map((item, idx) => {
        const displaySellingRate = item.selling_unit_price !== undefined
          ? item.selling_unit_price
          : (currentItems[idx]?.selling_unit_price ?? 0);
        const lineTotalNum = Number(item.line_total ?? 0);
        const wholesaleUnitNum = Number(item.wholesale_unit_cost ?? currentItems[idx]?.wholesale_unit_cost ?? 0);
        const marginPctNum = Number(item.net_margin_pct ?? 0);
        return `
        <div class="invoice-item-calc-row" style="grid-template-columns: 2.3fr 0.8fr 1fr 1fr ${showInternal ? '1fr 1fr' : ''} auto;">
          <div>
            <input type="text" class="form-input item-input-name" data-idx="${idx}" value="${escapeHtml(item.name)}" style="padding:4px 8px; font-size:0.82rem;" />
          </div>
          <div style="display:flex; align-items:center; justify-content:center; gap:2px;">
            <button type="button" class="btn-xs btn-secondary btn-qty-dec" data-idx="${idx}" style="padding:2px 5px;">−</button>
            <span style="font-weight:700; min-width:20px; text-align:center;">${item.quantity}</span>
            <button type="button" class="btn-xs btn-secondary btn-qty-inc" data-idx="${idx}" style="padding:2px 5px;">+</button>
          </div>
          <div>
            <input type="number" step="0.01" min="0" class="form-input item-input-selling" data-idx="${idx}" value="${displaySellingRate}" style="padding:4px 8px; font-size:0.82rem; text-align:right;" />
          </div>
          <div class="item-line-total" style="text-align:right; font-size:0.85rem; font-weight:700; color:var(--text-primary);">
            ₹${lineTotalNum.toFixed(2)}
          </div>
          ${showInternal ? `
            <div style="text-align:right; font-size:0.82rem; color:#d97706;">
              <input type="number" step="0.01" min="0" class="form-input item-input-wholesale" data-idx="${idx}" value="${wholesaleUnitNum}" style="padding:4px 6px; font-size:0.8rem; text-align:right; color:#d97706;" />
            </div>
            <div style="text-align:center; font-size:0.8rem;">
              <span class="margin-pill item-margin-pill ${marginPctNum >= 24 ? 'high' : marginPctNum >= 15 ? 'mid' : 'low'}">
                ${marginPctNum > 0 ? '+' : ''}${marginPctNum.toFixed(0)}%
              </span>
            </div>
          ` : ''}
          <div>
            <button type="button" class="btn-icon btn-del-item" data-idx="${idx}" style="color:var(--text-tertiary); padding:2px;" title="Remove Item">
              <span class="material-icons-round" style="font-size:16px;">close</span>
            </button>
          </div>
        </div>
      `;
      }).join('');
    }

    // Update Customer Summary (preserves archived GST figures when editing metadata only)
    const cust = displayData?.customer || calculatedData.customer;
    const subtotalLabel = document.getElementById('sum-subtotal-label');
    if (subtotalLabel) {
      subtotalLabel.textContent = preservedHistoricalActive ? 'Subtotal (Taxable):' : 'Subtotal:';
    }
    document.getElementById('sum-subtotal').textContent = formatCurrency(cust.subtotal);

    const archivedGstRow = document.getElementById('sum-archived-gst-row');
    const archivedGstVal = document.getElementById('sum-archived-gst');
    if (archivedGstRow && archivedGstVal) {
      if (preservedHistoricalActive) {
        archivedGstRow.style.display = 'flex';
        archivedGstVal.textContent = formatCurrency(cust.total_gst || 0);
      } else {
        archivedGstRow.style.display = 'none';
      }
    }

    const discRow = document.getElementById('sum-discount-row');
    const discVal = document.getElementById('sum-discount');
    if (discRow && discVal) {
      if ((cust.discount || 0) > 0) {
        discRow.style.display = 'flex';
        discVal.textContent = '- ' + formatCurrency(cust.discount);
      } else {
        discRow.style.display = 'none';
      }
    }
    const delLabel = document.getElementById('label-delivery');
    if (cust.is_free_delivery) {
      delLabel.innerHTML = `Delivery Fee: <span style="color:#10b981; font-weight:600; font-size:0.75rem;">(Free ≥ ₹${currentDelivery.deliveryThreshold})</span>`;
      document.getElementById('sum-delivery').textContent = '₹0.00';
    } else {
      delLabel.innerHTML = `Delivery Fee: <span style="color:#f59e0b; font-size:0.75rem;">(Order < ₹${currentDelivery.deliveryThreshold})</span>`;
      document.getElementById('sum-delivery').textContent = formatCurrency(cust.delivery_fee);
    }
    document.getElementById('sum-roundoff').textContent = (cust.round_off >= 0 ? '+' : '') + formatCurrency(cust.round_off);
    document.getElementById('sum-grand-total').textContent = formatCurrency(cust.grand_total);

    // Update Internal Profit Summary
    const intnl = displayData?.internal || calculatedData.internal;
    document.getElementById('profit-wholesale').textContent = formatCurrency(intnl.total_wholesale_cost);
    document.getElementById('profit-gross').textContent = formatCurrency(intnl.gross_profit_products);
    const profitDiscRow = document.getElementById('profit-discount-row');
    const profitDiscVal = document.getElementById('profit-discount');
    if (profitDiscRow && profitDiscVal) {
      if ((cust.discount || 0) > 0) {
        profitDiscRow.style.display = 'flex';
        profitDiscVal.textContent = '- ' + formatCurrency(cust.discount);
      } else {
        profitDiscRow.style.display = 'none';
      }
    }
    document.getElementById('profit-expense').textContent = '- ' + formatCurrency(intnl.delivery_expense);
    document.getElementById('profit-delivery-charged').textContent = '+ ' + formatCurrency(intnl.delivery_fee_charged);
    const profitRoundRow = document.getElementById('profit-roundoff-row');
    const profitRoundVal = document.getElementById('profit-roundoff');
    if (profitRoundRow && profitRoundVal) {
      const roundVal = Number(cust.round_off || 0);
      if (Math.abs(roundVal) >= 0.005) {
        profitRoundRow.style.display = 'flex';
        profitRoundVal.textContent = `${roundVal >= 0 ? '+ ' : '- '}${formatCurrency(Math.abs(roundVal))}`;
        profitRoundRow.style.color = roundVal >= 0 ? '#10b981' : '#ef4444';
      } else {
        profitRoundRow.style.display = 'none';
      }
    }
    document.getElementById('profit-net').textContent = formatCurrency(intnl.final_net_profit);

    const marginBadge = document.getElementById('profit-margin-badge');
    const margin = Number(intnl.final_net_margin_on_wholesale_pct || 0);
    marginBadge.textContent = `${margin > 0 ? '+' : ''}${margin.toFixed(1)}%`;
    marginBadge.className = `margin-pill ${margin >= 24 ? 'high' : margin >= 15 ? 'mid' : 'low'}`;
  }

  // Auto-import selector change
  // Map Component Order selector change
  const mapSelect = document.getElementById('inv-map-component-order');
  const unlinkBtn = document.getElementById('btn-unlink-component-order');
  const mapBadge = document.getElementById('mapping-badge-status');
  const toggleProjectBtn = document.getElementById('btn-toggle-project-import');
  const projectRow = document.getElementById('project-order-import-row');
  const projectSelect = document.getElementById('inv-import-project-order');

  toggleProjectBtn?.addEventListener('click', () => {
    if (projectRow) {
      projectRow.style.display = projectRow.style.display === 'none' ? 'block' : 'none';
    }
  });

  mapSelect?.addEventListener('change', () => {
    const val = mapSelect.value;
    if (!val) {
      currentMappedComponentOrderId = null;
      if (unlinkBtn) unlinkBtn.style.display = 'none';
      if (mapBadge) {
        mapBadge.className = 'status-badge pending';
        mapBadge.textContent = 'No Component Order Linked';
      }
      return;
    }

    const orderId = normalizeId(val);
    const mat = materialOrders.find(m => idsEqual(m.id, orderId));
    if (mat) {
      const dispId = getDisplayId(mat);
      currentMappedComponentOrderId = mat.id;
      if (unlinkBtn) unlinkBtn.style.display = 'flex';
      if (mapBadge) {
        mapBadge.className = 'status-badge completed';
        mapBadge.textContent = `✓ Mapped to Order #${dispId}`;
      }

      document.getElementById('inv-customer-name').value = mat.customerName || '';
      document.getElementById('inv-phone').value = mat.contactNo || '';
      document.getElementById('inv-order-type').value = mat.orderType || 'Component Order';
      document.getElementById('inv-notes').value = `Component Order #${dispId}`;

      currentItems = parseComponentsFromText(mat.materialItem, catalog);
      recalculateAndRender();
      showToast(`Mapped to Component Order #${dispId} (${mat.customerName})!`, 'success');
    }
  });

  unlinkBtn?.addEventListener('click', () => {
    currentMappedComponentOrderId = null;
    if (mapSelect) mapSelect.value = '';
    if (unlinkBtn) unlinkBtn.style.display = 'none';
    if (mapBadge) {
      mapBadge.className = 'status-badge pending';
      mapBadge.textContent = 'No Component Order Linked';
    }
    const pushBtnText = document.getElementById('btn-modal-push-to-order-text');
    if (pushBtnText) pushBtnText.textContent = 'Push List to Component Order';
    showToast('Unlinked from Component Order', 'info');
  });

  // Modal 1-click Push List to Component Order
  let isPushing = false;
  document.getElementById('btn-modal-push-to-order')?.addEventListener('click', async () => {
    if (isPushing) return;
    if (currentItems.length === 0) {
      showToast('Please add items to this invoice first', 'warning');
      return;
    }

    const pushBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById('btn-modal-push-to-order'));
    isPushing = true;
    if (pushBtn) pushBtn.disabled = true;

    try {
      recalculateAndRender({ rebuildRows: false });
      const activeData = getActiveDisplayData() || calculatedData;

      const { formattedItems, totalQty } = summarizeInvoiceOrderItems(currentItems);
      const custTotal = Math.max(0, parseFloat(activeData?.customer?.grand_total || 0) || 0);
      const wholesaleTotal = parseFloat(activeData?.internal?.total_wholesale_cost || 0) || 0;
      const netProfit = parseFloat(activeData?.internal?.final_net_profit || 0) || 0;
      const custName = document.getElementById('inv-customer-name')?.value.trim() || 'Customer';
      const phone = document.getElementById('inv-phone')?.value.trim() || '';
      const dateVal = document.getElementById('inv-date')?.value || getLocalDateString();
      const invNo = document.getElementById('inv-invoice-no')?.value.trim() || 'INV';
      const isPaid = (document.getElementById('inv-payment-status')?.value || '').toLowerCase() === 'paid';

      if (currentMappedComponentOrderId) {
        materialOrders = await getAll('materialOrders');
        const existingOrder = materialOrders.find(m => idsEqual(m.id, currentMappedComponentOrderId));
        if (existingOrder) {
          const updatedOrder = buildComponentOrderSyncUpdate(existingOrder, {
            formattedItems,
            totalQty,
            custTotal,
            wholesaleTotal,
            netProfit,
            customerName: custName,
            phone,
            invoiceId: existingInvoice?.id,
            invoiceNo: invNo,
            isPaid
          });
          await update('materialOrders', updatedOrder);
          materialOrders = await getAll('materialOrders');
          showToast(`✓ Updated Component Order #${currentMappedComponentOrderId} with ${currentItems.length} items!`, 'success');
          return;
        }
      }

      const newOrder = buildNewComponentOrderRecord({
        customerName: custName,
        orderDate: dateVal,
        formattedItems,
        totalQty,
        custTotal,
        wholesaleTotal,
        netProfit,
        isPaid,
        phone,
        invoiceId: existingInvoice?.id,
        invoiceNo: invNo
      });

      const newOrderId = await add('materialOrders', newOrder);
      currentMappedComponentOrderId = newOrderId;

      if (mapSelect) {
        const opt = document.createElement('option');
        opt.value = newOrderId;
        opt.textContent = `#${newOrderId} • ${custName} — ${formattedItems.replace(/[\r\n]+/g, ' ').substring(0, 40)} (${formatCurrency(custTotal)})`;
        mapSelect.appendChild(opt);
        mapSelect.value = newOrderId;
      }
      if (mapBadge) {
        mapBadge.className = 'status-badge completed';
        mapBadge.textContent = `✓ Mapped to Order #${newOrderId}`;
      }
      if (unlinkBtn) unlinkBtn.style.display = 'flex';
      const pushBtnText = document.getElementById('btn-modal-push-to-order-text');
      if (pushBtnText) pushBtnText.textContent = `Sync List to Order #${newOrderId}`;

      materialOrders = await getAll('materialOrders');
      showToast(`✓ Created Component Order #${newOrderId} from invoice list!`, 'success');
    } catch (err) {
      console.error('Error pushing list to Component Order:', err);
      showToast('Error pushing to Component Order: ' + (err?.message || 'Unexpected error'), 'error');
    } finally {
      isPushing = false;
      if (pushBtn && document.body.contains(pushBtn)) {
        pushBtn.disabled = false;
      }
    }
  });

  projectSelect?.addEventListener('change', () => {
    const val = projectSelect.value;
    if (!val) return;
    const id = normalizeId(val);
    const proj = projectOrders.find(p => idsEqual(p.id, id));
    if (proj) {
      currentMappedComponentOrderId = null;
      if (mapSelect) mapSelect.value = '';
      if (unlinkBtn) unlinkBtn.style.display = 'none';
      if (mapBadge) {
        mapBadge.className = 'status-badge pending';
        mapBadge.textContent = 'Imported from Project Order';
      }

      document.getElementById('inv-customer-name').value = proj.name || '';
      document.getElementById('inv-phone').value = proj.phone || '';
      document.getElementById('inv-order-type').value = 'Project Order';
      document.getElementById('inv-notes').value = `Project: ${proj.projectName}`;

      currentItems = parseComponentsFromText(proj.materialItem, catalog);
      if (currentItems.length === 0) {
        currentItems.push({
          name: proj.projectName,
          quantity: 1,
          wholesale_unit_cost: proj.materialCost || 0,
          selling_unit_price: Math.max(0, parseFloat(proj.payment) || 0),
          _manualSellingRate: (parseFloat(proj.payment) || 0) > 0
        });
      }
      recalculateAndRender();
      showToast(`Imported components for "${proj.projectName}"!`, 'info');
    }
  });

  // Randomize invoice number
  document.getElementById('btn-randomize-inv')?.addEventListener('click', () => {
    document.getElementById('inv-invoice-no').value = generateDefaultInvoiceNo();
  });

  // Toggle internal profit columns
  showInternalCheck.addEventListener('change', recalculateAndRender);

  // Search input live autocomplete
  searchInput.addEventListener('input', async () => {
    const q = searchInput.value.trim();
    if (q.length < 2) {
      searchDropdown.classList.add('hidden');
      return;
    }

    const catFilter = categorySelect.value;
    let matches = await searchCatalog(q, 15);
    if (catFilter) {
      matches = matches.filter(m => m.category === catFilter);
    }

    if (matches.length === 0) {
      searchDropdown.innerHTML = `<div style="padding:10px; color:var(--text-tertiary); font-size:0.8rem;">No catalog match. Use "+ Custom Item" to add custom.</div>`;
      searchDropdown.classList.remove('hidden');
      return;
    }

    searchDropdown.innerHTML = matches.map(m => {
      const wCost = m.wholesale_unit_cost || 0;
      const sellingSuggestion = calculateSellingUnitPrice(wCost);
      return `
      <div class="bom-catalog-item" data-name="${escapeHtml(m.name)}" data-cost="${escapeHtml(wCost)}">
        <div>
          <strong style="color:var(--text-primary); display:block;">${escapeHtml(m.name)}</strong>
          <span style="font-size:0.75rem; color:var(--text-tertiary);">${escapeHtml(m.category)}</span>
        </div>
        <div style="text-align:right;">
          <div style="font-size:0.8rem; font-weight:700; color:#d97706;">Wholesale: ₹${wCost.toFixed(2)}</div>
          <div style="font-size:0.75rem; color:#10b981;">Selling (25%): ₹${sellingSuggestion}</div>
        </div>
      </div>
    `;
    }).join('');

    searchDropdown.classList.remove('hidden');
  });

  // Catalog item click
  searchDropdown.addEventListener('click', (e) => {
    const row = e.target.closest('.bom-catalog-item');
    if (!row) return;
    const name = row.dataset.name;
    const cost = parseFloat(row.dataset.cost) || 0;

    const existing = currentItems.find(i => i.name.toLowerCase() === name.toLowerCase());
    if (existing) {
      existing.quantity = (existing.quantity || 1) + 1;
    } else {
      currentItems.push({
        name,
        quantity: 1,
        wholesale_unit_cost: cost,
        selling_unit_price: 0, // Will auto-calculate ROUND(wholesale × 1.25)
        _manualSellingRate: false
      });
    }

    searchInput.value = '';
    searchDropdown.classList.add('hidden');
    recalculateAndRender();
  });

  // Add custom item (No GST field)
  document.getElementById('btn-add-custom-inv-item')?.addEventListener('click', async () => {
    const result = await showMultiInputModal({
      title: 'Add Custom Invoice Item',
      confirmText: 'Add Item',
      fields: [
        { name: 'name', label: 'Item Description', placeholder: 'e.g. Custom 3D Enclosure', required: true, fullWidth: true },
        { name: 'wholesaleCost', label: 'Wholesale Cost (₹)', type: 'number', step: '0.01', defaultValue: '0' },
        { name: 'sellingPrice', label: 'Selling Rate Override (₹, 0 = Auto 25% Markup)', type: 'number', step: '0.01', defaultValue: '0' }
      ]
    });
    if (!result || !result.name) return;
    const customCost = Number(result.wholesaleCost === '' ? 0 : result.wholesaleCost);
    if (!Number.isFinite(customCost) || customCost < 0) {
      showToast('Wholesale cost must be 0 or greater', 'error');
      return;
    }
    const rawSelling = result.sellingPrice === '' || result.sellingPrice === undefined ? 0 : Number(result.sellingPrice);
    if (!Number.isFinite(rawSelling) || rawSelling < 0) {
      showToast('Selling rate cannot be negative', 'error');
      return;
    }
    currentItems.push({
      name: result.name,
      quantity: 1,
      wholesale_unit_cost: customCost,
      selling_unit_price: rawSelling > 0 ? rawSelling : 0,
      _manualSellingRate: rawSelling > 0
    });
    recalculateAndRender();
  });

  // Click outside search dropdown (scoped with AbortSignal so repeated opens never leak)
  const modalSignal = createModalAbortSignal();
  document.addEventListener('click', (e) => {
    if (!e.target.closest('#inv-catalog-search-input') && !e.target.closest('#inv-catalog-search-dropdown')) {
      searchDropdown.classList.add('hidden');
    }
  }, { signal: modalSignal });

  // Items table delegation (+, -, delete, manual price inputs)
  itemsContainer.addEventListener('click', (e) => {
    const incBtn = e.target.closest('.btn-qty-inc');
    const decBtn = e.target.closest('.btn-qty-dec');
    const delBtn = e.target.closest('.btn-del-item');

    if (incBtn) {
      const idx = parseInt(incBtn.dataset.idx, 10);
      if (currentItems[idx]) {
        currentItems[idx].quantity = (currentItems[idx].quantity || 1) + 1;
        recalculateAndRender();
      }
    }

    if (decBtn) {
      const idx = parseInt(decBtn.dataset.idx, 10);
      if (currentItems[idx]) {
        if ((currentItems[idx].quantity || 1) > 1) {
          currentItems[idx].quantity = (currentItems[idx].quantity || 1) - 1;
          recalculateAndRender();
        } else {
          currentItems.splice(idx, 1);
          recalculateAndRender();
        }
      }
    }

    if (delBtn) {
      const idx = parseInt(delBtn.dataset.idx, 10);
      if (currentItems[idx]) {
        currentItems.splice(idx, 1);
        recalculateAndRender();
      }
    }
  });

  itemsContainer.addEventListener('input', (e) => {
    const nameInput = e.target.closest('.item-input-name');
    const sellingInput = e.target.closest('.item-input-selling');
    const wholesaleInput = e.target.closest('.item-input-wholesale');

    if (nameInput) {
      const idx = parseInt(nameInput.dataset.idx, 10);
      if (currentItems[idx]) currentItems[idx].name = nameInput.value;
      recalculateAndRender({ rebuildRows: false });
    }
    if (sellingInput) {
      const idx = parseInt(sellingInput.dataset.idx, 10);
      if (currentItems[idx]) {
        const rawStr = sellingInput.value.trim();
        const val = parseFloat(rawStr);
        if (rawStr === '') {
          // Empty input clears manual override and reverts to Auto 25% Markup
          currentItems[idx]._invalidSelling = false;
          currentItems[idx].selling_unit_price = undefined;
          currentItems[idx]._manualSellingRate = false;
        } else if (Number.isFinite(val) && val < 0) {
          currentItems[idx]._invalidSelling = true;
          currentItems[idx].selling_unit_price = 0;
          currentItems[idx]._manualSellingRate = false;
        } else if (Number.isFinite(val) && val >= 0) {
          // Respect explicit ₹0 and positive manual overrides cleanly
          currentItems[idx]._invalidSelling = false;
          currentItems[idx].selling_unit_price = val;
          currentItems[idx]._manualSellingRate = true;
        }
      }
      recalculateAndRender({ rebuildRows: false });
    }
    if (wholesaleInput) {
      const idx = parseInt(wholesaleInput.dataset.idx, 10);
      if (currentItems[idx]) {
        const val = parseFloat(wholesaleInput.value);
        if (Number.isFinite(val) && val < 0) {
          currentItems[idx]._invalidWholesale = true;
          currentItems[idx].wholesale_unit_cost = 0;
        } else {
          currentItems[idx]._invalidWholesale = false;
          currentItems[idx].wholesale_unit_cost = Number.isFinite(val) && val >= 0 ? val : 0;
          if (!currentItems[idx]._manualSellingRate) {
            currentItems[idx].selling_unit_price = 0;
          }
        }
      }
      recalculateAndRender({ rebuildRows: false });
    }
  });

  // Delivery & discount inputs change listeners
  ['inv-delivery-service', 'inv-paid-delivery', 'inv-packaging-misc', 'inv-customer-delivery-fee', 'inv-delivery-threshold', 'inv-discount']
    .forEach(id => {
      document.getElementById(id)?.addEventListener('input', () => recalculateAndRender({ rebuildRows: false }));
    });

  // Initial calculation
  recalculateAndRender();

  // Close handlers
  document.getElementById('modal-close').onclick = () => closeModalOverlay();
  document.getElementById('modal-cancel').onclick = () => closeModalOverlay();
  overlay.onclick = (e) => { if (e.target === overlay) closeModalOverlay(); };

  // Copy WhatsApp from modal (uses preserved historical GST data unless financial edits were made)
  document.getElementById('btn-inv-copy-whatsapp')?.addEventListener('click', async () => {
    recalculateAndRender({ rebuildRows: false });
    const sourceInvoice = getActiveDisplayData();
    if (!sourceInvoice) return;
    const text = generateInvoiceWhatsAppText(sourceInvoice);
    try {
      await navigator.clipboard.writeText(text);
      showToast('✓ WhatsApp message copied to clipboard!', 'success');
    } catch {
      showToast('Failed to copy', 'error');
    }
  });

  // Save Invoice Handler
  let isSavingInvoice = false;
  document.getElementById('btn-save-invoice')?.addEventListener('click', async () => {
    if (isSavingInvoice) return;
    recalculateAndRender({ rebuildRows: false });
    if (!currentMeta.customer_name) {
      showToast('Please enter Customer Name', 'error');
      return;
    }
    if (currentItems.length === 0) {
      showToast('Please add at least one item to the invoice', 'error');
      return;
    }
    if (currentItems.some(it => it._invalidWholesale || it._invalidSelling)) {
      showToast('Please fix negative wholesale costs or selling prices before saving', 'error');
      return;
    }

    const financialChanged = hasHistoricalFinancialChanges();
    if (editingHistoricalGst && financialChanged) {
      const oldGst = formatCurrency(archivedSnapshot?.customer?.total_gst || 0);
      const oldGrand = formatCurrency(archivedSnapshot?.customer?.grand_total || 0);
      const newGrand = formatCurrency(calculatedData?.customer?.grand_total || 0);
      const confirmedConversion = await showConfirm(
        'Convert Historical GST Invoice?',
        `Archived invoice ${archivedSnapshot?.metadata?.invoice_no || ''} has stored GST totals (Total GST: ${oldGst}, Archived Total: ${oldGrand}).\n\nSaving financial edits will convert this invoice from gst_legacy to the GST-free 25% markup model (no_gst_v2) with New Grand Total ${newGrand} and no GST.\n\nConfirm to convert and save, or Cancel to keep the original GST record intact.`
      );
      if (!confirmedConversion) {
        showToast('Conversion cancelled — original GST invoice preserved', 'info');
        return;
      }
    }

    const saveBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById('btn-save-invoice'));
    isSavingInvoice = true;
    if (saveBtn) saveBtn.disabled = true;

    try {
      recalculateAndRender({ rebuildRows: false });
      const previousMappedOrderId = existingInvoice?.mappedComponentOrderId || existingInvoice?.metadata?.component_order_id || null;

      let invoiceRecord;
      if (editingHistoricalGst && !financialChanged) {
        invoiceRecord = buildPreservedHistoricalSaveRecord();
      } else {
        invoiceRecord = {
          ...(isEdit ? existingInvoice : {}),
          ...calculatedData,
          isHistoricalGst: false,
          mappedComponentOrderId: currentMappedComponentOrderId,
          createdAt: isEdit ? existingInvoice.createdAt : new Date().toISOString(),
          updatedAt: new Date().toISOString()
        };
        invoiceRecord.metadata.component_order_id = currentMappedComponentOrderId;
        if (isEdit && editingHistoricalGst) {
          // Remove archived flat GST mirrors once user explicitly confirmed conversion to no_gst_v2
          delete invoiceRecord.total_gst;
          delete invoiceRecord.customer_subtotal;
          delete invoiceRecord.customer_product_bill;
          delete invoiceRecord.customer_delivery_fee;
          delete invoiceRecord.customer_grand_total;
          delete invoiceRecord.wholesaler_subtotal;
          delete invoiceRecord.net_profit;
          delete invoiceRecord.profit_margin_percent;
          delete invoiceRecord.is_delivery_free;
          delete invoiceRecord.porter_fee;
          delete invoiceRecord.discount;
          delete invoiceRecord.round_off;
        }
      }

      let savedInvoiceId;
      if (isEdit) {
        invoiceRecord.id = existingInvoice.id;
        if (existingInvoice.displayId !== undefined) invoiceRecord.displayId = existingInvoice.displayId;
        savedInvoiceId = existingInvoice.id;
        await update('invoices', invoiceRecord);
        showToast('Invoice updated successfully', 'success');
      } else {
        savedInvoiceId = await add('invoices', invoiceRecord);
        if (savedInvoiceId === undefined || savedInvoiceId === null) {
          savedInvoiceId = invoiceRecord.id;
        }
        showToast('Invoice created successfully', 'success');
      }

      // Bi-directional link updates with materialOrders
      const syncToOrder = document.getElementById('chk-sync-to-component-order')?.checked;
      const { formattedItems, totalQty } = summarizeInvoiceOrderItems(invoiceRecord.items || []);
      const custTotal = Math.max(0, parseFloat(invoiceRecord.customer?.grand_total ?? invoiceRecord.customer_grand_total ?? 0) || 0);
      const wholesaleTotal = parseFloat(invoiceRecord.internal?.total_wholesale_cost ?? invoiceRecord.wholesaler_subtotal ?? 0) || 0;
      const netProfit = parseFloat(invoiceRecord.internal?.final_net_profit ?? invoiceRecord.net_profit ?? 0) || 0;
      const isPaid = (invoiceRecord.metadata?.payment_status || '').toLowerCase() === 'paid';

      if (previousMappedOrderId && !idsEqual(previousMappedOrderId, currentMappedComponentOrderId)) {
        const prevOrder = materialOrders.find(m => idsEqual(m.id, previousMappedOrderId));
        if (prevOrder) {
          await update('materialOrders', {
            ...prevOrder,
            invoiceId: null,
            invoiceNo: null
          });
        }
      }

      if (currentMappedComponentOrderId) {
        const newOrder = materialOrders.find(m => idsEqual(m.id, currentMappedComponentOrderId));
        if (newOrder) {
          const updatedOrder = syncToOrder
            ? buildComponentOrderSyncUpdate(newOrder, {
              formattedItems,
              totalQty,
              custTotal,
              wholesaleTotal,
              netProfit,
              customerName: newOrder.customerName,
              phone: newOrder.contactNo,
              invoiceId: savedInvoiceId,
              invoiceNo: invoiceRecord.metadata?.invoice_no,
              isPaid
            })
            : {
              ...newOrder,
              invoiceId: savedInvoiceId,
              invoiceNo: invoiceRecord.metadata?.invoice_no
            };
          await update('materialOrders', updatedOrder);
        }
      } else if (syncToOrder && (invoiceRecord.items || []).length > 0) {
        const newMaterial = buildNewComponentOrderRecord({
          customerName: invoiceRecord.metadata?.customer_name || 'Customer',
          orderDate: invoiceRecord.metadata?.invoice_date || getLocalDateString(),
          formattedItems,
          totalQty,
          custTotal,
          wholesaleTotal,
          netProfit,
          isPaid,
          phone: invoiceRecord.metadata?.phone || '',
          invoiceId: savedInvoiceId,
          invoiceNo: invoiceRecord.metadata?.invoice_no || ''
        });
        const createdOrderId = await add('materialOrders', newMaterial);
        invoiceRecord.mappedComponentOrderId = createdOrderId;
        invoiceRecord.metadata.component_order_id = createdOrderId;
        await update('invoices', invoiceRecord);
      }

      closeModalOverlay();
      await loadInvoices();
    } catch (err) {
      showToast('Error saving invoice: ' + (err?.message || 'Unexpected error'), 'error');
    } finally {
      isSavingInvoice = false;
      if (saveBtn && document.body.contains(saveBtn)) {
        saveBtn.disabled = false;
      }
    }
  });
}

/**
 * Identify pre-v1.1 archived invoices that contain stored GST amounts/tax rates.
 * Historical invoices are NEVER silently rewritten or recalculated under the non-GST pricing model.
 */
export function isHistoricalGstInvoice(invoice) {
  if (!invoice || typeof invoice !== 'object') return false;
  if (invoice.pricingModel === 'no_gst_v2') return false;
  if (invoice.pricingModel === 'gst_legacy' || invoice.isHistoricalGst === true) return true;
  if (
    invoice.customer?.total_gst !== undefined ||
    invoice.total_gst !== undefined ||
    invoice.customer_grand_total !== undefined ||
    invoice.customer_subtotal !== undefined
  ) {
    return true;
  }
  const items = Array.isArray(invoice.items) ? invoice.items : [];
  return items.some(it =>
    it?.line_gst !== undefined ||
    it?.line_total_excl_tax !== undefined ||
    it?.unit_price_incl_gst !== undefined ||
    (it?.unit_price_excl_tax !== undefined && ((parseFloat(it?.gst_rate) || 0) > 0 || (parseFloat(it?.gstPct) || 0) > 0))
  );
}

/**
 * Resolve a legacy GST item's effective tax-inclusive unit rate, line total, and discount.
 * Handles legacy pre-tax item discounts consistently across display, WhatsApp, and studio hydration.
 */
function resolveLegacyGstItemDisplay(it) {
  const qty = parseFloat(it?.quantity ?? it?.qty ?? 1) || 1;
  const excl = parseFloat(it?.unit_price_excl_tax ?? it?.unitPriceExclTax ?? 0) || 0;
  const normRate = normalizeGstRate(
    it?.gst_rate ?? (it?.gstPct !== undefined ? parseFloat(it.gstPct) / 100 : undefined),
    0.18
  );
  const inclUnit = it?.unit_price_incl_gst !== undefined
    ? (parseFloat(it.unit_price_incl_gst) || 0)
    : (excl > 0
      ? parseFloat((excl * (1 + normRate)).toFixed(2))
      : (parseFloat(it?.selling_unit_price ?? it?.unit_price ?? 0) || (qty > 0 && it?.line_total !== undefined ? parseFloat((parseFloat(it.line_total) / qty).toFixed(2)) : 0)));

  const rawFlatDisc = Math.max(0, parseFloat(it?.discount) || 0);
  const rawPctDisc = Math.max(0, Math.min(100, parseFloat(it?.discount_pct) || 0));

  let resolvedLineTotal = it?.line_total !== undefined ? parseFloat(it.line_total) : NaN;
  if (!Number.isFinite(resolvedLineTotal)) {
    const grossExcl = excl > 0 ? excl * qty : (inclUnit * qty) / (1 + normRate);
    const itemDiscExcl = Math.min(grossExcl, rawFlatDisc + (grossExcl * rawPctDisc) / 100);
    const netExcl = Math.max(0, grossExcl - itemDiscExcl);
    resolvedLineTotal = parseFloat((netExcl * (1 + normRate)).toFixed(2));
  }

  let hydratedDiscountIncl = 0;
  let hydratedDiscountPct = 0;
  if (it?.line_total !== undefined && inclUnit > 0) {
    const grossIncl = parseFloat((inclUnit * qty).toFixed(2));
    const impliedDisc = parseFloat(Math.max(0, grossIncl - resolvedLineTotal).toFixed(2));
    if (impliedDisc > 0 || rawFlatDisc > 0 || rawPctDisc > 0) {
      hydratedDiscountIncl = impliedDisc;
    }
  } else if (rawFlatDisc > 0 || rawPctDisc > 0) {
    hydratedDiscountIncl = rawFlatDisc > 0 ? parseFloat((rawFlatDisc * (1 + normRate)).toFixed(2)) : 0;
    hydratedDiscountPct = rawPctDisc;
  }

  const wholesaleUnit = Math.max(0, parseFloat(it?.wholesale_unit_cost ?? it?.wholesaleCost ?? 0) || 0);
  const wholesaleTotal = it?.wholesale_total !== undefined
    ? (parseFloat(it.wholesale_total) || 0)
    : parseFloat((wholesaleUnit * qty).toFixed(2));
  const grossProfit = it?.gross_profit !== undefined
    ? (parseFloat(it.gross_profit) || 0)
    : parseFloat((resolvedLineTotal - wholesaleTotal).toFixed(2));
  const netMarginPct = it?.net_margin_pct !== undefined
    ? (parseFloat(it.net_margin_pct) || 0)
    : (wholesaleTotal > 0 ? parseFloat(((grossProfit / wholesaleTotal) * 100).toFixed(2)) : 0);

  return {
    qty,
    exclUnit: excl,
    normRate,
    inclUnit,
    resolvedLineTotal,
    hydratedDiscountIncl,
    hydratedDiscountPct,
    wholesaleUnit,
    wholesaleTotal,
    grossProfit,
    netMarginPct
  };
}

/**
 * Pick the first explicitly provided finite numeric value (preserving valid 0 without truthiness confusion).
 */
function pickFiniteNumber(...candidates) {
  for (const val of candidates) {
    if (val === undefined || val === null || val === '') continue;
    const num = Number(val);
    if (Number.isFinite(num)) return num;
  }
  return undefined;
}

/**
 * Normalize an invoice for display/preview/WhatsApp.
 * - Preserves archived historical GST invoices verbatim without modifying stored figures.
 * - Reconciles all current/new non-GST invoices through calculateInvoice() as a single math source.
 */
export function normalizeInvoiceForDisplay(invoice) {
  if (!invoice || typeof invoice !== 'object') {
    return { ...calculateInvoice([], {}, {}), isHistoricalGst: false };
  }

  const rawItems = Array.isArray(invoice.items) ? invoice.items : [];
  const rawDel = (invoice.delivery && typeof invoice.delivery === 'object') ? invoice.delivery : {};
  const rawMeta = (invoice.metadata && typeof invoice.metadata === 'object') ? invoice.metadata : {};
  const rawCust = (invoice.customer && typeof invoice.customer === 'object') ? invoice.customer : {};
  const rawInternal = (invoice.internal && typeof invoice.internal === 'object') ? invoice.internal : {};
  const toNum = (v) => {
    const n = parseFloat(v);
    return Number.isFinite(n) ? (parseFloat(n.toFixed(2)) || 0) : 0;
  };
  const parsedThreshold = parseFloat(rawDel.deliveryThreshold);
  const threshold = Number.isFinite(parsedThreshold) ? Math.max(0, parsedThreshold) : 700;

  if (isHistoricalGstInvoice(invoice)) {
    const normalizedItems = rawItems.map(it => {
      const legacy = resolveLegacyGstItemDisplay(it);
      return {
        ...it,
        name: it?.name || it?.description || 'Component',
        quantity: legacy.qty,
        wholesale_unit_cost: legacy.wholesaleUnit,
        wholesale_total: legacy.wholesaleTotal,
        line_total: legacy.resolvedLineTotal,
        gross_profit: legacy.grossProfit,
        net_margin_pct: legacy.netMarginPct
      };
    });

    const legacySubtotal = rawCust.subtotal !== undefined
      ? toNum(rawCust.subtotal)
      : (invoice.customer_subtotal !== undefined
        ? toNum(invoice.customer_subtotal)
        : toNum(normalizedItems.reduce((s, it) => s + (parseFloat(it.line_total_excl_tax ?? it.line_subtotal ?? 0) || ((parseFloat(it.unit_price_excl_tax) || 0) * it.quantity)), 0)));
    const legacyGst = rawCust.total_gst !== undefined
      ? toNum(rawCust.total_gst)
      : (invoice.total_gst !== undefined
        ? toNum(invoice.total_gst)
        : toNum(normalizedItems.reduce((s, it) => s + (parseFloat(it.line_gst) || 0), 0)));
    const resolvedLegacyDiscount = pickFiniteNumber(rawDel.discount, rawCust.discount, invoice.discount);
    const legacyDiscount = resolvedLegacyDiscount !== undefined ? Math.max(0, toNum(resolvedLegacyDiscount)) : 0;
    const legacyDelivery = Math.max(0, toNum(rawCust.delivery_fee !== undefined ? rawCust.delivery_fee : invoice.customer_delivery_fee));
    const legacyGrand = rawCust.grand_total !== undefined
      ? toNum(rawCust.grand_total)
      : toNum(invoice.customer_grand_total ?? invoice.total);
    const legacyProductBill = rawCust.product_bill !== undefined
      ? toNum(rawCust.product_bill)
      : (invoice.customer_product_bill !== undefined
        ? toNum(invoice.customer_product_bill)
        : toNum((legacySubtotal + legacyGst) - legacyDiscount));
    const resolvedLegacyRound = pickFiniteNumber(rawCust.round_off, invoice.round_off);
    const legacyRound = resolvedLegacyRound !== undefined ? toNum(resolvedLegacyRound) : 0;
    const totalWholesale = rawInternal.total_wholesale_cost !== undefined
      ? toNum(rawInternal.total_wholesale_cost)
      : toNum(invoice.wholesaler_subtotal);
    const grossProfit = rawInternal.gross_profit_products !== undefined
      ? toNum(rawInternal.gross_profit_products)
      : toNum((legacySubtotal + legacyGst) - totalWholesale);
    const netProfit = rawInternal.final_net_profit !== undefined
      ? toNum(rawInternal.final_net_profit)
      : toNum(invoice.net_profit);
    const netMarginPct = rawInternal.final_net_margin_on_wholesale_pct !== undefined
      ? toNum(rawInternal.final_net_margin_on_wholesale_pct)
      : toNum(invoice.profit_margin_percent ?? (totalWholesale > 0 ? (netProfit / totalWholesale) * 100 : 0));

    return {
      ...invoice,
      pricingModel: invoice.pricingModel || 'gst_legacy',
      isHistoricalGst: true,
      items: normalizedItems,
      delivery: {
        ...rawDel,
        deliveryService: rawDel.deliveryService || 'Direct Handover / Self Pickup',
        paidDeliveryFee: toNum(rawDel.paidDeliveryFee ?? invoice.porter_fee),
        packagingMisc: toNum(rawDel.packagingMisc),
        customerDeliveryFeeAmount: toNum(rawDel.customerDeliveryFeeAmount ?? legacyDelivery),
        deliveryThreshold: threshold,
        discount: legacyDiscount
      },
      customer: {
        ...rawCust,
        subtotal: legacySubtotal,
        total_gst: legacyGst,
        discount: legacyDiscount,
        delivery_fee: legacyDelivery,
        is_free_delivery: rawCust.is_free_delivery !== undefined ? Boolean(rawCust.is_free_delivery) : Boolean(invoice.is_delivery_free),
        product_bill: legacyProductBill,
        round_off: legacyRound,
        grand_total: legacyGrand
      },
      internal: {
        ...rawInternal,
        total_wholesale_cost: totalWholesale,
        gross_profit_products: grossProfit,
        delivery_expense: toNum(rawInternal.delivery_expense ?? invoice.porter_fee),
        delivery_fee_charged: toNum(rawInternal.delivery_fee_charged ?? legacyDelivery),
        final_net_profit: netProfit,
        final_net_margin_on_wholesale_pct: netMarginPct
      },
      metadata: {
        ...rawMeta,
        customer_name: rawMeta.customer_name || invoice.customer_name || invoice.customerName || 'Customer',
        phone: rawMeta.phone || invoice.customer_phone || invoice.customerPhone || 'N/A',
        delivery_address: rawMeta.delivery_address || invoice.customerAddress || 'N/A',
        order_notes: rawMeta.order_notes || invoice.notes || '',
        internal_remarks: rawMeta.internal_remarks ?? invoice.internal_remarks ?? invoice.remarks ?? '',
        invoice_no: rawMeta.invoice_no || invoice.invoice_number || invoice.invoiceNumber || 'N/A',
        invoice_date: rawMeta.invoice_date || invoice.invoice_date || invoice.date || getLocalDateString(),
        order_type: rawMeta.order_type || invoice.orderType || 'Component Order',
        payment_status: rawMeta.payment_status || invoice.paymentStatus || 'Pending',
        component_order_id: rawMeta.component_order_id ?? invoice.mappedComponentOrderId ?? null
      }
    };
  }

  const discountFallback = pickFiniteNumber(rawDel.discount, rawCust.discount, invoice.discount);
  if (rawItems.length === 0 && rawCust.grand_total !== undefined) {
    const emptyCalc = calculateInvoice([], { ...rawDel, discount: discountFallback }, rawMeta);
    const resolvedRound = pickFiniteNumber(rawCust.round_off, invoice.round_off);
    return {
      ...invoice,
      isHistoricalGst: false,
      pricingModel: 'no_gst_v2',
      items: [],
      delivery: { ...emptyCalc.delivery, deliveryThreshold: threshold },
      customer: {
        ...emptyCalc.customer,
        subtotal: toNum(rawCust.subtotal),
        discount: discountFallback !== undefined ? Math.max(0, toNum(discountFallback)) : 0,
        delivery_fee: Math.max(0, toNum(rawCust.delivery_fee)),
        is_free_delivery: Boolean(rawCust.is_free_delivery),
        round_off: resolvedRound !== undefined ? toNum(resolvedRound) : 0,
        grand_total: toNum(rawCust.grand_total)
      },
      internal: (invoice.internal && typeof invoice.internal === 'object') ? invoice.internal : emptyCalc.internal,
      metadata: { ...emptyCalc.metadata, ...rawMeta }
    };
  }

  const recalculated = calculateInvoice(rawItems, { ...rawDel, discount: discountFallback }, rawMeta);
  return {
    ...invoice,
    ...recalculated,
    isHistoricalGst: false,
    id: invoice.id,
    displayId: invoice.displayId,
    mappedComponentOrderId: invoice.mappedComponentOrderId,
    createdAt: invoice.createdAt,
    updatedAt: invoice.updatedAt
  };
}

/**
 * Show Modern Invoice Preview Studio
 */
export function showInvoicePreview(invoice, defaultTab = 'invoice') {
  const normalizedInvoice = normalizeInvoiceForDisplay(invoice);
  currentViewingInvoice = normalizedInvoice;
  currentPreviewTab = defaultTab;

  const listContainer = document.getElementById('invoice-list-container');
  const pageHeader = document.getElementById('invoice-page-header');
  const previewWrapper = document.getElementById('invoice-preview-wrapper');

  if (listContainer) listContainer.style.display = 'none';
  if (pageHeader) pageHeader.style.display = 'none';
  if (previewWrapper) previewWrapper.style.display = 'block';

  document.querySelectorAll('.preview-tab').forEach(b => {
    b.classList.toggle('active', b.dataset.tab === currentPreviewTab);
  });

  const exportBtnText = document.getElementById('btn-export-to-component-order-text');
  if (exportBtnText) {
    const mappedId = normalizedInvoice.mappedComponentOrderId || normalizedInvoice.metadata?.component_order_id;
    exportBtnText.textContent = mappedId ? `Sync to Component Order #${mappedId}` : 'Add List to Component Order';
  }

  renderActivePreview(normalizedInvoice);
}

function renderActivePreview(invoice) {
  const previewContent = document.getElementById('invoice-preview-content');
  if (!previewContent) return;

  if (currentPreviewTab === 'invoice') {
    renderCustomerTaxInvoice(previewContent, invoice);
  } else if (currentPreviewTab === 'profit') {
    renderInternalProfitReport(previewContent, invoice);
  } else if (currentPreviewTab === 'wholesaler') {
    renderWholesalerDispatchSheet(previewContent, invoice);
  }
}

/**
 * 1. Customer-Facing Invoice / Bill of Supply (Non-GST for all current/new documents;
 *    preserves archived historical GST breakdown read-only when viewing legacy records)
 */
function renderCustomerTaxInvoice(container, invoice) {
  const normalized = normalizeInvoiceForDisplay(invoice);
  const meta = normalized.metadata || {};
  const cust = normalized.customer || {};
  const del = normalized.delivery || {};
  const threshold = del.deliveryThreshold !== undefined ? del.deliveryThreshold : 700;
  const items = normalized.items || [];
  const words = numberToWords(cust.grand_total || 0);
  const safeQrSrc = sanitizeUrl('./payment-qr.jpg', { allowRelative: true });
  const isLegacyGst = Boolean(normalized.isHistoricalGst);

  container.innerHTML = `
    <div class="invoice-preview-card" id="printable-customer-invoice">
      
      <!-- INVOICE HEADER -->
      <div style="display:flex; justify-content:space-between; align-items:flex-start; border-bottom:3px solid #1e3a5f; padding-bottom:18px; margin-bottom:20px;">
        <div>
          <h1 style="font-size:24px; font-weight:800; color:#1e3a5f; letter-spacing:0.5px; margin:0 0 4px 0;">
            PROJECT MAFIA
          </h1>
          <div style="font-size:12px; color:#475569; font-weight:600;">
            Ready-Made Projects &amp; Electronic Components Procurement
          </div>
          <div style="font-size:11px; color:#64748b; margin-top:2px;">
            Tech Solutions • Microcontrollers • Sensors • Hardware Prototyping
          </div>
        </div>
        <div style="text-align:right;">
          <div style="display:inline-block; background:#1e3a5f; color:white; font-size:11px; font-weight:700; padding:4px 10px; border-radius:4px; text-transform:uppercase; letter-spacing:0.5px; margin-bottom:6px;">
            ${isLegacyGst ? 'ARCHIVED TAX INVOICE / BILL OF SUPPLY' : 'CUSTOMER INVOICE / BILL OF SUPPLY'}
          </div>
          <div style="font-family:monospace; font-weight:800; font-size:15px; color:#1e3a5f;">${escapeHtml(meta.invoice_no || 'INV-001')}</div>
          <div style="font-size:12px; color:#64748b; margin-top:2px;">Date: ${escapeHtml(formatDate(meta.invoice_date))}</div>
        </div>
      </div>

      <!-- BILLED TO & ORDER DETAILS -->
      <div style="display:grid; grid-template-columns:1.5fr 1fr; gap:24px; margin-bottom:24px; font-size:12px; line-height:1.5;">
        <div style="background:#f8fafc; padding:14px; border-radius:6px; border:1px solid #e2e8f0;">
          <div style="font-size:10px; text-transform:uppercase; font-weight:700; color:#64748b; margin-bottom:6px;">BILLED TO</div>
          <div style="font-size:15px; font-weight:800; color:#0f172a; margin-bottom:2px;">${escapeHtml(meta.customer_name || 'Valued Customer')}</div>
          ${meta.phone && meta.phone !== 'N/A' ? `<div style="color:#334155;"><strong>Phone:</strong> +91 ${escapeHtml(meta.phone)}</div>` : ''}
          ${meta.delivery_address && meta.delivery_address !== 'N/A' ? `<div style="color:#334155; margin-top:2px;"><strong>Address:</strong> ${escapeHtml(meta.delivery_address)}</div>` : ''}
          ${meta.order_notes ? `<div style="color:#64748b; font-style:italic; margin-top:4px;"><strong>Note:</strong> ${escapeHtml(meta.order_notes)}</div>` : ''}
        </div>
        <div style="background:#f8fafc; padding:14px; border-radius:6px; border:1px solid #e2e8f0; font-size:12px;">
          <div style="font-size:10px; text-transform:uppercase; font-weight:700; color:#64748b; margin-bottom:6px;">ORDER METADATA</div>
          <div><strong>Order Type:</strong> ${escapeHtml(meta.order_type || 'Component Order')}</div>
          ${(meta.component_order_id || invoice.mappedComponentOrderId) ? `
            <div style="margin-top:2px;"><strong>Component Order Ref:</strong> #${escapeHtml(meta.component_order_id || invoice.mappedComponentOrderId)}</div>
          ` : ''}
          <div style="margin-top:2px;"><strong>Payment Status:</strong> <span style="font-weight:700; color:${meta.payment_status === 'Paid' ? '#10b981' : '#f59e0b'};">${escapeHtml(meta.payment_status || 'Pending')}</span></div>
          <div style="margin-top:2px;"><strong>Delivery Mode:</strong> ${escapeHtml(del.deliveryService || 'Direct Handover')}</div>
          <div style="margin-top:2px;"><strong>Place of Supply:</strong> Punjab, India</div>
        </div>
      </div>

      <!-- ITEMS TABLE -->
      <table style="width:100%; border-collapse:collapse; font-size:11.5px; margin-bottom:20px;">
        <thead>
          <tr style="background:#1e3a5f; color:white; font-size:11px; text-transform:uppercase;">
            <th style="padding:8px 6px; text-align:center; width:35px;">#</th>
            <th style="padding:8px 10px; text-align:left;">Item Description</th>
            <th style="padding:8px 6px; text-align:center; width:55px;">Qty</th>
            ${isLegacyGst ? `
              <th style="padding:8px 8px; text-align:right; width:85px;">Unit Price<br><span style="font-size:9px; font-weight:normal;">(Excl. Tax)</span></th>
              <th style="padding:8px 6px; text-align:center; width:45px;">GST</th>
              <th style="padding:8px 8px; text-align:right; width:95px;">Unit Price<br><span style="font-size:9px; font-weight:normal;">(Incl. GST)</span></th>
            ` : `
              <th style="padding:8px 8px; text-align:right; width:110px;">Unit Price (₹)</th>
            `}
            <th style="padding:8px 10px; text-align:right; width:105px;">Total Amount</th>
          </tr>
        </thead>
        <tbody>
          ${items.map((item, idx) => {
    const qty = parseFloat(item.quantity) || 1;
    const excl = parseFloat(item.unit_price_excl_tax) || 0;
    const normRate = normalizeGstRate(item.gst_rate, 0.18);
    if (isLegacyGst) {
      const legacyItem = resolveLegacyGstItemDisplay(item);
      const hasItemDisc = (parseFloat(item.discount) || 0) > 0 || (parseFloat(item.discount_pct) || 0) > 0;
      return `
            <tr style="border-bottom:1px solid #e2e8f0; background:${idx % 2 === 0 ? '#fff' : '#f8fafc'};">
              <td style="padding:8px 6px; text-align:center; color:#64748b;">${idx + 1}</td>
              <td style="padding:8px 10px; font-weight:600; color:#0f172a;">
                ${escapeHtml(item.name)}
                ${hasItemDisc ? `<div style="font-size:10px; font-weight:500; color:#059669;">Legacy item discount applied</div>` : ''}
              </td>
              <td style="padding:8px 6px; text-align:center; font-weight:700;">${escapeHtml(qty)}</td>
              <td style="padding:8px 8px; text-align:right; font-family:monospace;">₹${excl.toFixed(2)}</td>
              <td style="padding:8px 6px; text-align:center; color:#64748b;">${parseFloat((normRate * 100).toFixed(2))}%</td>
              <td style="padding:8px 8px; text-align:right; font-family:monospace; color:#334155;">₹${legacyItem.inclUnit.toFixed(2)}</td>
              <td style="padding:8px 10px; text-align:right; font-family:monospace; font-weight:700; color:#0f172a;">₹${legacyItem.resolvedLineTotal.toFixed(2)}</td>
            </tr>
          `;
    }
    const sellingRate = parseFloat(item.selling_unit_price ?? item.unit_price ?? 0) || 0;
    const lineTotal = item.line_total !== undefined ? (parseFloat(item.line_total) || 0) : sellingRate * qty;
    return `
            <tr style="border-bottom:1px solid #e2e8f0; background:${idx % 2 === 0 ? '#fff' : '#f8fafc'};">
              <td style="padding:8px 6px; text-align:center; color:#64748b;">${idx + 1}</td>
              <td style="padding:8px 10px; font-weight:600; color:#0f172a;">${escapeHtml(item.name)}</td>
              <td style="padding:8px 6px; text-align:center; font-weight:700;">${escapeHtml(qty)}</td>
              <td style="padding:8px 8px; text-align:right; font-family:monospace; color:#334155;">₹${sellingRate.toFixed(2)}</td>
              <td style="padding:8px 10px; text-align:right; font-family:monospace; font-weight:700; color:#0f172a;">₹${lineTotal.toFixed(2)}</td>
            </tr>
          `;
  }).join('')}
        </tbody>
      </table>

      <!-- FINANCIAL TOTALS & AMOUNT IN WORDS -->
      <div style="display:grid; grid-template-columns:1.3fr 1fr; gap:20px; margin-bottom:24px;">
        <div style="font-size:11px; color:#475569;">
          <div style="font-weight:700; color:#0f172a; margin-bottom:4px;">Amount in Words:</div>
          <div style="font-style:italic; font-size:12px; font-weight:600; color:#1e3a5f; margin-bottom:14px;">${escapeHtml(words)}</div>

          <div style="border-top:1px dashed #cbd5e1; padding-top:10px;">
            <div style="font-weight:700; color:#0f172a; margin-bottom:6px; font-size:11px; text-transform:uppercase; letter-spacing:0.5px;">Scan to Pay:</div>
            <div style="display:inline-block; padding:6px; background:#fff; border:1px solid #cbd5e1; border-radius:8px; box-shadow:0 1px 3px rgba(0,0,0,0.05);">
              ${safeQrSrc ? `<img src="${escapeHtml(safeQrSrc)}" alt="UPI Payment QR Code" style="width:125px; height:auto; display:block; border-radius:4px;" />` : ''}
            </div>
          </div>
        </div>

        <div style="font-size:12px;">
          <div style="display:flex; justify-content:space-between; padding:4px 0;">
            <span style="color:#64748b;">${isLegacyGst ? 'Subtotal (Taxable Value):' : 'Subtotal:'}</span>
            <span style="font-family:monospace; font-weight:600;">₹${Number(cust.subtotal || 0).toFixed(2)}</span>
          </div>
          ${isLegacyGst ? `
          <div style="display:flex; justify-content:space-between; padding:4px 0;">
            <span style="color:#64748b;">Total GST (Archived):</span>
            <span style="font-family:monospace; font-weight:600;">₹${Number(cust.total_gst || 0).toFixed(2)}</span>
          </div>
          ` : ''}
          ${(cust.discount || 0) > 0 ? `
          <div style="display:flex; justify-content:space-between; padding:4px 0; color:#10b981;">
            <span>Discount:</span>
            <span style="font-family:monospace; font-weight:600;">- ₹${Number(cust.discount).toFixed(2)}</span>
          </div>
          ` : ''}
          <div style="display:flex; justify-content:space-between; padding:4px 0;">
            <span style="color:#64748b;">
              Delivery Fee ${cust.is_free_delivery ? `<span style="color:#10b981; font-weight:bold;">(Free ≥ ₹${escapeHtml(threshold)})</span>` : ''}:
            </span>
            <span style="font-family:monospace; font-weight:600;">₹${Number(cust.delivery_fee || 0).toFixed(2)}</span>
          </div>
          ${Math.abs(cust.round_off || 0) >= 0.005 ? `
          <div style="display:flex; justify-content:space-between; padding:4px 0;">
            <span style="color:#64748b;">Round Off Adjustment:</span>
            <span style="font-family:monospace; color:#64748b;">${(cust.round_off >= 0 ? '+' : '')}₹${Number(cust.round_off || 0).toFixed(2)}</span>
          </div>
          ` : ''}
          <div style="display:flex; justify-content:space-between; border-top:2px solid #1e3a5f; padding-top:8px; margin-top:4px; font-size:15px; font-weight:800; color:#1e3a5f;">
            <span>INVOICE GRAND TOTAL:</span>
            <span style="font-family:monospace;">₹${Number(cust.grand_total || 0).toFixed(2)}</span>
          </div>
        </div>
      </div>

      <!-- TERMS AND SIGNATURE -->
      <div style="display:grid; grid-template-columns:1.6fr 1fr; gap:20px; border-top:1px solid #e2e8f0; padding-top:16px; font-size:10px; color:#64748b; line-height:1.4;">
        <div>
          <strong style="color:#0f172a; display:block; margin-bottom:4px;">Terms &amp; Conditions:</strong>
          1. Goods once sold will be replaced only if verified defective upon delivery.<br/>
          2. All microcontrollers, sensors, and development boards are tested prior to dispatch.<br/>
          3. This is a computer generated invoice and requires no physical signature.<br/>
          4. Thank you for choosing Project Mafia for your hardware and engineering projects!
        </div>
        <div style="text-align:right;">
          <div style="margin-top:24px; font-weight:700; color:#0f172a;">For PROJECT MAFIA</div>
          <div style="font-size:9px; color:#94a3b8; margin-top:2px;">Authorized Signatory</div>
        </div>
      </div>

    </div>
  `;
}

/**
 * 2. Internal Procurement & Profit Report (matching C:\INVOICE)
 */
function renderInternalProfitReport(container, invoice) {
  const normalized = normalizeInvoiceForDisplay(invoice);
  const meta = normalized.metadata || {};
  const cust = normalized.customer || {};
  const intnl = normalized.internal || {};
  const del = normalized.delivery || {};
  const items = normalized.items || [];

  container.innerHTML = `
    <div class="invoice-preview-card" id="printable-profit-report" style="background:#fffbeb; border:1px solid #fde68a;">
      
      <div style="display:flex; justify-content:space-between; align-items:center; border-bottom:2px solid #b45309; padding-bottom:12px; margin-bottom:16px;">
        <div>
          <h1 style="font-size:20px; font-weight:800; color:#b45309; margin:0;">
            INTERNAL PROCUREMENT & PROFIT MARGIN REPORT
          </h1>
          <div style="font-size:11px; color:#92400e; margin-top:2px;">
            Fixed 25% Markup over Wholesale Cost • Gross Profit = Selling Revenue − Wholesale Cost (Confidential)
          </div>
        </div>
        <div style="text-align:right; font-size:12px; color:#92400e;">
          <div><strong>Invoice Ref:</strong> ${escapeHtml(meta.invoice_no || 'N/A')}</div>
          <div><strong>Customer:</strong> ${escapeHtml(meta.customer_name || 'N/A')}</div>
          <div><strong>Date:</strong> ${escapeHtml(formatDate(meta.invoice_date))}</div>
        </div>
      </div>

      <!-- KEY METRICS ROW -->
      <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(130px, 1fr)); gap:10px; margin-bottom:16px;">
        <div style="background:#fff; border:1px solid #fcd34d; padding:10px; border-radius:6px; text-align:center;">
          <div style="font-size:10px; color:#92400e; font-weight:700; text-transform:uppercase;">Wholesale Cost</div>
          <div style="font-size:16px; font-weight:800; color:#b45309; margin-top:2px;">${formatCurrency(intnl.total_wholesale_cost)}</div>
        </div>
        <div style="background:#fff; border:1px solid #fcd34d; padding:10px; border-radius:6px; text-align:center;">
          <div style="font-size:10px; color:#92400e; font-weight:700; text-transform:uppercase;">Customer Total</div>
          <div style="font-size:16px; font-weight:800; color:#0f172a; margin-top:2px;">${formatCurrency(cust.grand_total)}</div>
        </div>
        <div style="background:#fff; border:1px solid #fcd34d; padding:10px; border-radius:6px; text-align:center;">
          <div style="font-size:10px; color:#92400e; font-weight:700; text-transform:uppercase;">Gross Profit</div>
          <div style="font-size:16px; font-weight:800; color:#10b981; margin-top:2px;">${formatCurrency(intnl.gross_profit_products)}</div>
        </div>
        ${(cust.discount || 0) > 0 ? `
        <div style="background:#fff; border:1px solid #fcd34d; padding:10px; border-radius:6px; text-align:center;">
          <div style="font-size:10px; color:#92400e; font-weight:700; text-transform:uppercase;">Order Discount</div>
          <div style="font-size:16px; font-weight:800; color:#ef4444; margin-top:2px;">- ${formatCurrency(cust.discount)}</div>
        </div>
        ` : ''}
        <div style="background:#fff; border:1px solid #fcd34d; padding:10px; border-radius:6px; text-align:center;">
          <div style="font-size:10px; color:#92400e; font-weight:700; text-transform:uppercase;">Logistics Cost</div>
          <div style="font-size:16px; font-weight:800; color:#ef4444; margin-top:2px;">${formatCurrency(intnl.delivery_expense)}</div>
        </div>
        <div style="background:#fff; border:1px solid #fcd34d; padding:10px; border-radius:6px; text-align:center;">
          <div style="font-size:10px; color:#92400e; font-weight:700; text-transform:uppercase;">Net Profit</div>
          <div style="font-size:16px; font-weight:800; color:#059669; margin-top:2px;">${formatCurrency(intnl.final_net_profit)}</div>
        </div>
        <div style="background:#fff; border:1px solid #fcd34d; padding:10px; border-radius:6px; text-align:center;">
          <div style="font-size:10px; color:#92400e; font-weight:700; text-transform:uppercase;">Margin %</div>
          <div style="font-size:16px; font-weight:800; color:#d97706; margin-top:2px;">${(intnl.final_net_margin_on_wholesale_pct || 0).toFixed(1)}%</div>
        </div>
      </div>

      <!-- ITEM BY ITEM PROFIT TABLE -->
      <table style="width:100%; border-collapse:collapse; font-size:11px; margin-bottom:16px;">
        <thead>
          <tr style="background:#fef3c7; color:#92400e; text-transform:uppercase; border-bottom:1px solid #fcd34d;">
            <th style="padding:6px; text-align:center; width:30px;">#</th>
            <th style="padding:6px; text-align:left;">Component Description</th>
            <th style="padding:6px; text-align:center; width:40px;">Qty</th>
            <th style="padding:6px; text-align:right; width:75px;">Wholesale Unit</th>
            <th style="padding:6px; text-align:right; width:75px;">Wholesale Total</th>
            <th style="padding:6px; text-align:right; width:75px;">Customer Total</th>
            <th style="padding:6px; text-align:right; width:75px;">Gross Profit</th>
            <th style="padding:6px; text-align:center; width:65px;">Margin %</th>
          </tr>
        </thead>
        <tbody>
          ${items.map((item, idx) => {
    const qty = parseFloat(item.quantity) || 1;
    const wUnit = parseFloat(item.wholesale_unit_cost) || 0;
    const wTotal = item.wholesale_total !== undefined ? (parseFloat(item.wholesale_total) || 0) : wUnit * qty;
    const rate = parseFloat(item.selling_unit_price ?? item.unit_price ?? item.unit_price_excl_tax ?? 0) || 0;
    const lineTotal = item.line_total !== undefined ? (parseFloat(item.line_total) || 0) : (rate * qty);
    const grossProfit = item.gross_profit !== undefined ? (parseFloat(item.gross_profit) || 0) : (lineTotal - wTotal);
    const netMarginPct = item.net_margin_pct !== undefined ? (parseFloat(item.net_margin_pct) || 0) : (wTotal > 0 ? (grossProfit / wTotal) * 100 : 0);
    return `
            <tr style="border-bottom:1px solid #fef3c7; background:${idx % 2 === 0 ? '#fff' : '#fffdf5'};">
              <td style="padding:6px; text-align:center; color:#92400e;">${idx + 1}</td>
              <td style="padding:6px; font-weight:600;">${escapeHtml(item.name)}</td>
              <td style="padding:6px; text-align:center; font-weight:bold;">${escapeHtml(qty)}</td>
              <td style="padding:6px; text-align:right; font-family:monospace;">₹${wUnit.toFixed(2)}</td>
              <td style="padding:6px; text-align:right; font-family:monospace; color:#b45309;">₹${wTotal.toFixed(2)}</td>
              <td style="padding:6px; text-align:right; font-family:monospace;">₹${lineTotal.toFixed(2)}</td>
              <td style="padding:6px; text-align:right; font-family:monospace; font-weight:bold; color:#059669;">₹${grossProfit.toFixed(2)}</td>
              <td style="padding:6px; text-align:center;">
                <span class="margin-pill ${netMarginPct >= 24 ? 'high' : netMarginPct >= 15 ? 'mid' : 'low'}">
                  ${netMarginPct > 0 ? '+' : ''}${netMarginPct.toFixed(1)}%
                </span>
              </td>
            </tr>
          `;
  }).join('')}
        </tbody>
      </table>

      <!-- LOGISTICS BREAKDOWN -->
      <div style="background:#fff; border:1px solid #fde68a; padding:12px; border-radius:6px; font-size:12px; color:#92400e;">
        <strong style="display:block; margin-bottom:6px;">Logistics Reconciliation:</strong>
        <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(200px, 1fr)); gap:8px;">
          <div>• Service: <strong>${escapeHtml(del.deliveryService || 'Direct')}</strong></div>
          <div>• Actual Delivery Fee Paid: <strong>₹${escapeHtml(del.paidDeliveryFee || 0)}</strong></div>
          <div>• Packaging & Misc Cost: <strong>₹${escapeHtml(del.packagingMisc || 0)}</strong></div>
          <div>• Charged to Customer: <strong>₹${escapeHtml(cust.delivery_fee || 0)}</strong></div>
        </div>
      </div>

    </div>
  `;
}

/**
 * 3. Wholesaler Dispatch Sheet (Matching C:\INVOICE)
 */
function renderWholesalerDispatchSheet(container, invoice) {
  const meta = invoice.metadata || {};
  const items = invoice.items || [];
  const totalQty = items.reduce((sum, i) => sum + (i.quantity || 1), 0);

  container.innerHTML = `
    <div class="invoice-preview-card" id="printable-procurement-sheet">
      <div style="border-bottom:2px solid #000; padding-bottom:12px; margin-bottom:16px; display:flex; justify-content:space-between; align-items:center;">
        <div>
          <h1 style="margin:0; font-size:20px; font-weight:800; color:#000;">
            WHOLESALER DISPATCH SHEET — RAJINDRA ELECTRONICS
          </h1>
          <div style="font-size:12px; color:#555; margin-top:2px;">
            Order Ref: ${escapeHtml(meta.invoice_no || 'N/A')} • Customer: ${escapeHtml(meta.customer_name || 'N/A')} • Date: ${escapeHtml(formatDate(meta.invoice_date))}
          </div>
        </div>
        <div style="text-align:right;">
          <span style="display:inline-block; border:1px solid #000; padding:4px 8px; font-weight:bold; font-size:13px;">
            TOTAL: ${items.length} Items / ${totalQty} Units
          </span>
        </div>
      </div>

      <table style="width:100%; border-collapse:collapse; font-size:12px; margin-bottom:20px;">
        <thead>
          <tr style="border-bottom:2px solid #000; text-align:left;">
            <th style="padding:6px; width:40px;">#</th>
            <th style="padding:6px;">Item Description</th>
            <th style="padding:6px; text-align:center; width:80px;">Dispatch Qty</th>
            <th style="padding:6px; text-align:right; width:100px;">Wholesale Unit</th>
            <th style="padding:6px; text-align:center; width:80px;">Checked (✓)</th>
          </tr>
        </thead>
        <tbody>
          ${items.map((item, idx) => `
            <tr style="border-bottom:1px solid #ddd;">
              <td style="padding:6px; color:#666;">${idx + 1}</td>
              <td style="padding:6px; font-weight:bold; color:#000;">${escapeHtml(item.name)}</td>
              <td style="padding:6px; text-align:center; font-weight:bold; font-size:14px;">${escapeHtml(item.quantity || 1)}</td>
              <td style="padding:6px; text-align:right; font-family:monospace;">₹${(parseFloat(item.wholesale_unit_cost) || 0).toFixed(2)}</td>
              <td style="padding:6px; text-align:center; color:#ccc;">[ &nbsp;&nbsp;&nbsp;&nbsp; ]</td>
            </tr>
          `).join('')}
        </tbody>
      </table>

      <div style="font-size:11px; color:#555; border-top:1px dashed #999; padding-top:10px;">
        Please pack with care and dispatch via Porter. Contact Project Mafia upon dispatch.
      </div>
    </div>
  `;
}

/**
 * Generate formatted WhatsApp quotation / invoice summary (Zero GST on new documents;
 * preserves historical totals verbatim on archived GST records).
 */
export function generateInvoiceWhatsAppText(invoice) {
  const normalized = normalizeInvoiceForDisplay(invoice);
  const meta = normalized.metadata || {};
  const cust = normalized.customer || {};
  const del = normalized.delivery || {};
  const items = normalized.items || [];
  const threshold = del.deliveryThreshold !== undefined ? del.deliveryThreshold : 700;
  const isLegacyGst = Boolean(normalized.isHistoricalGst);

  let text = `🧾 *INVOICE — PROJECT MAFIA*\n`;
  text += `📄 *Invoice No:* ${meta.invoice_no || 'N/A'}\n`;
  text += `👤 *Customer:* ${meta.customer_name || 'Customer'}\n`;
  if (meta.component_order_id || normalized.mappedComponentOrderId) {
    text += `📦 *Component Order Ref:* #${meta.component_order_id || normalized.mappedComponentOrderId}\n`;
  }
  text += `📅 *Date:* ${meta.invoice_date || getLocalDateString()}\n`;
  text += `━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n\n`;

  items.forEach((item, idx) => {
    const qty = Number(item.quantity || 0);
    const lineTotal = Number(item.line_total || 0);
    text += `${idx + 1}. *${item.name || 'Component'}* (x${qty}) — ₹${lineTotal.toFixed(2)}\n`;
  });

  text += `\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n`;
  if (isLegacyGst) {
    text += `Subtotal (Taxable): ₹${Number(cust.subtotal || 0).toFixed(2)}\n`;
    text += `Total GST (Archived): ₹${Number(cust.total_gst || 0).toFixed(2)}\n`;
  } else {
    text += `Subtotal: ₹${Number(cust.subtotal || 0).toFixed(2)}\n`;
  }
  if ((cust.discount || 0) > 0) {
    text += `Discount: - ₹${Number(cust.discount).toFixed(2)}\n`;
  }
  if (cust.is_free_delivery) {
    text += `Delivery Fee: *FREE (Order ≥ ₹${threshold})*\n`;
  } else {
    text += `Delivery Fee: ₹${Number(cust.delivery_fee || 0).toFixed(2)}\n`;
  }
  if (Math.abs(cust.round_off || 0) >= 0.005) {
    const ro = Number(cust.round_off || 0);
    text += `Round Off: ${ro >= 0 ? '+' : '-'}₹${Math.abs(ro).toFixed(2)}\n`;
  }
  text += `*GRAND TOTAL: ₹${Number(cust.grand_total || 0).toFixed(2)}*\n`;
  text += `Payment Status: *${meta.payment_status || 'Pending'}*\n`;
  text += `━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n`;
  text += `⚡ Thank you for choosing Project Mafia!`;

  return text;
}

// Backward compatibility alias for main.js Quick Add
export const openCreateInvoiceModal = openInvoiceStudioModal;

