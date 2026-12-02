// @ts-check
/**
 * Utility functions
 */

// Escape untrusted text for safe HTML body and quoted attribute interpolation
export function escapeHtml(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Validate external/user-supplied URLs to block javascript:, data:text/html, vbscript:, etc.
export function sanitizeUrl(rawUrl, options = {}) {
  const { allowDataImage = false, allowRelative = false } = options;
  if (rawUrl === null || rawUrl === undefined) return '';
  const cleaned = String(rawUrl).replace(/[\u0000-\u001F\u007F]/g, '').trim();
  if (!cleaned) return '';

  if (allowDataImage && /^data:image\/(?:png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/i.test(cleaned)) {
    return cleaned;
  }

  if (allowRelative && /^(?:\.\/|\/(?!\/))[A-Za-z0-9._\-/?=&%#]+$/.test(cleaned)) {
    return cleaned;
  }

  try {
    const parsed = new URL(cleaned);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.href;
    }
  } catch {
    return '';
  }
  return '';
}

// Restrict CSS color strings to strict hex codes to block style attribute injection
export function sanitizeCssColor(color, fallback = '#6366f1') {
  if (!color) return fallback;
  const trimmed = String(color).trim();
  return /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(trimmed) ? trimmed : fallback;
}

// Normalize ID across legacy integers (e.g. "14" -> 14) and collision-resistant string keys ("pm_...")
export function normalizeId(rawId) {
  if (rawId === null || rawId === undefined || rawId === '') return null;
  const str = String(rawId).trim();
  if (/^\d+$/.test(str)) {
    const num = Number(str);
    return Number.isSafeInteger(num) ? num : str;
  }
  return str;
}

// Type-tolerant ID comparison so integer 14 and string "14" or UUID strings match reliably
export function idsEqual(a, b) {
  if (a === null || a === undefined || b === null || b === undefined) return false;
  return String(a).trim() === String(b).trim();
}

// Return clean sequential display number for UI badges/slips (falling back to id for legacy records)
export function getDisplayId(record) {
  if (!record || typeof record !== 'object') return record ?? '';
  return record.displayId !== undefined && record.displayId !== null ? record.displayId : (record.id ?? '');
}

// Round currency/totals to 2 decimal places cleanly
export function round2(val) {
  return Math.round((Number(val) + Number.EPSILON) * 100) / 100;
}

// Format currency in INR
export function formatCurrency(amount) {
  const num = parseFloat(amount) || 0;
  return '₹' + num.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

// Format compact currency
export function formatCurrencyCompact(amount) {
  const num = parseFloat(amount) || 0;
  if (num >= 100000) return '₹' + (num / 100000).toFixed(1) + 'L';
  if (num >= 1000) return '₹' + (num / 1000).toFixed(1) + 'K';
  return '₹' + num.toFixed(0);
}

// Return local YYYY-MM-DD calendar date without UTC timezone shift around midnight
export function getLocalDateString(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  if (isNaN(d.getTime())) return '';
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function parseDateValueLocal(dateStr) {
  if (!dateStr) return null;
  if (dateStr instanceof Date) return isNaN(dateStr.getTime()) ? null : dateStr;
  const s = String(dateStr).trim();
  const ymd = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (ymd) {
    return new Date(Number(ymd[1]), Number(ymd[2]) - 1, Number(ymd[3]));
  }
  const dmy = /^(\d{2})[-/](\d{2})[-/](\d{4})$/.exec(s);
  if (dmy) {
    return new Date(Number(dmy[3]), Number(dmy[2]) - 1, Number(dmy[1]));
  }
  const parsed = new Date(s);
  return isNaN(parsed.getTime()) ? null : parsed;
}

// Format date safely without shifting YYYY-MM-DD backward in negative/positive UTC offsets
export function formatDate(dateStr) {
  if (!dateStr) return '—';
  const date = parseDateValueLocal(dateStr);
  if (!date) return String(dateStr);
  return date.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

// Format date for <input type="date"> preserving local calendar day
export function formatDateForInput(dateStr) {
  if (!dateStr) return '';
  const s = String(dateStr).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const dmy = /^(\d{2})[-/](\d{2})[-/](\d{4})$/.exec(s);
  if (dmy) return `${dmy[3]}-${dmy[2]}-${dmy[1]}`;
  const date = new Date(s);
  if (isNaN(date.getTime())) return '';
  return getLocalDateString(date);
}

// Get relative time
export function timeAgo(dateStr) {
  if (!dateStr) return '';
  const date = new Date(dateStr);
  const now = new Date();
  const diff = now.getTime() - date.getTime();
  const minutes = Math.floor(diff / 60000);
  const hours = Math.floor(diff / 3600000);
  const days = Math.floor(diff / 86400000);

  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${minutes}m ago`;
  if (hours < 24) return `${hours}h ago`;
  if (days < 7) return `${days}d ago`;
  return formatDate(dateStr);
}

// Normalize status string across Project, Material, Creative Assignment, and Task workflows
export function normalizeStatus(status) {
  if (!status) return 'pending';
  const s = String(status).toLowerCase().trim();
  if (s.includes('deliver')) return 'delivered';
  if (s.includes('complet')) return 'completed';
  if (s === 'in_progress' || s === 'in-progress' || s.includes('writing') || s.includes('design')) return 'in-progress';
  if (s.includes('print') || s.includes('bind')) return 'printing';
  if (s.includes('review')) return 'review';
  if (s.includes('assembl')) return 'in-assembly';
  if (s.includes('wait')) return 'waiting';
  if (s.includes('pend')) return 'pending';
  return s.replace(/[\s_]+/g, '-');
}

// Clean customer name from legacy spreadsheet deduplication suffixes (e.g. "Aryaman 2" -> "Aryaman")
export function cleanCustomerName(name) {
  if (!name) return '';
  const trimmed = name.trim();
  // Preserve pure phone numbers like "78589 97375" or "74949 99350"
  if (/^\d{5}\s+\d{5}$/.test(trimmed) || /^\d{10}$/.test(trimmed)) {
    return trimmed;
  }
  // Strip trailing numbers or arbitrary single letters added for excel vlookup
  return trimmed.replace(/\s+\d+$|\s+[A-Za-z]$/, '').trim();
}

// Sanitize phone number for direct WhatsApp E.164 links (strip leading trunk 0 / 00, handle +91/91, keep valid non-IN international numbers)
export function sanitizePhoneForWhatsApp(phone) {
  if (!phone) return '';
  const raw = String(phone).trim();
  let digits = raw.replace(/\D/g, '');
  if (!digits) return '';

  // Convert IDD 00 prefix (e.g. 00919888284126 -> 919888284126)
  if (digits.startsWith('00')) {
    digits = digits.slice(2);
  }

  // Handle +91 098882 84126 (13 digits starting with 910)
  if (digits.length === 13 && digits.startsWith('910')) {
    digits = '91' + digits.slice(3);
  }

  // Handle trunk-zero local mobile 09888284126 (11 digits starting with 0)
  if (digits.length === 11 && digits.startsWith('0')) {
    digits = '91' + digits.slice(1);
  }

  // Standard 10-digit Indian mobile/landline without country code
  if (digits.length === 10) {
    return '91' + digits;
  }

  // Valid 12-digit India E.164 (91 + 10 digits)
  if (digits.length === 12 && digits.startsWith('91')) {
    return digits;
  }

  // Fallback for valid international E.164 numbers (7..15 digits) without leading zeros
  digits = digits.replace(/^0+/, '');
  return digits.length >= 7 && digits.length <= 15 ? digits : '';
}

// Safe Catalog Component Matcher (exact normalized match + verified unambiguous aliases, never blind substrings)
const CATALOG_ALIAS_MAP = {
  'arduino uno 328 smd': 'arduino uno smd board',
  'hc-sr04 ultrasonic distance sensor': 'hc-sr04 ultrasonic',
  'towerpro sg90 9g servo motor': 'servo motor sg90 180 degree',
  'jumper cable 1m-1m (pack)': 'jumper cable 1m-1m',
  'jumper cable 1m-1f (pack)': 'jumper cable 1m-1f',
  'jumper cable 1f-1f (pack)': 'jumper cable 1f-1f',
  'capacitive / soil moisture sensor': 'capacitive soil moisture',
  '9v battery hw': '9v battery',
  'battery snapper with dc jack': 'uno 9v dc cable',
  'usb ab cable 0.5m': 'usb a-b cable 12 inch',
  'led 05mm white/blue': 'led 5mm white/blue',
  '12v dc fan': '80x25 12v cooling fan',
  '12v 2a power adapter': '12v 2a smps adapter',
  'pir sensor sr501': 'pir sr501',
  'speaker 2.5 inch / amplifier': 'speaker 2.5 inch',
  'hall effect magnetic sensor module': 'hall sensor 3pin',
  'ldr 05mm / ldr module': 'ldr 05mm',
  '0.1uf ceramic capacitor': '0.1/100kpf disc capacitor',
  '1000uf capacitor': '1000/25',
  'ab cable': 'usb a-b cable 12 inch',
  'ultrasonic sensor': 'hc-sr04 ultrasonic',
  'servo': 'servo motor sg90 180 degree',
  'arduino uno': 'arduino uno smd board'
};

function normalizeCatalogKey(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/×/g, 'x')
    .replace(/\s+/g, ' ')
    .trim();
}

export function findCatalogMatch(rawName, catalog = []) {
  if (!rawName || !Array.isArray(catalog) || catalog.length === 0) return null;
  const norm = normalizeCatalogKey(rawName);
  if (!norm) return null;

  // 1. Exact normalized match
  let match = catalog.find(c => normalizeCatalogKey(c.name) === norm);
  if (match) return match;

  // 2. Strip packaging suffixes like (pack), (set) safely
  const stripped = norm.replace(/\s*\((?:pack|set|pcs?|pair)\)\s*$/i, '').trim();
  if (stripped && stripped !== norm) {
    match = catalog.find(c => normalizeCatalogKey(c.name) === stripped);
    if (match) return match;
  }

  // 3. Curated alias lookup (verified against catalog.json to guarantee zero wrong price matches)
  const aliased = CATALOG_ALIAS_MAP[norm] || CATALOG_ALIAS_MAP[stripped];
  if (aliased) {
    match = catalog.find(c => normalizeCatalogKey(c.name) === aliased);
    if (match) return match;
  }

  return null;
}

// Calculate payment aging (>7 days warning, >14 days critical) using local calendar dates
export function getPaymentAging(order) {
  const pending = parseFloat(order.pending !== undefined ? order.pending : order.balance) || 0;
  if (pending <= 0) return null;
  const dateStr = order.orderDate || order.createdAt;
  if (!dateStr) return null;
  const orderDate = parseDateValueLocal(dateStr);
  if (!orderDate) return null;
  const today = parseDateValueLocal(getLocalDateString());
  const diffDays = Math.floor((today.getTime() - orderDate.getTime()) / (1000 * 60 * 60 * 24));
  if (diffDays >= 14) return { days: diffDays, level: 'critical', label: `>${diffDays}d Overdue` };
  if (diffDays >= 7) return { days: diffDays, level: 'warning', label: `>${diffDays}d Due` };
  return null;
}


// Get status label
export function getStatusLabel(status) {
  const map = {
    'delivered': 'Delivered',
    'completed': 'Completed',
    'in-assembly': 'In Assembly',
    'in-progress': 'Writing / Designing',
    'in_progress': 'Writing / Designing',
    'printing': 'Printing / Binding',
    'review': 'Ready for Review',
    'waiting': 'Waiting for Material',
    'pending': 'Pending',
  };
  return map[status] || status;
}

// Generate a unique invoice number
export function generateInvoiceNumber() {
  const date = new Date();
  const prefix = 'PM';
  const year = date.getFullYear().toString().slice(-2);
  const month = (date.getMonth() + 1).toString().padStart(2, '0');
  const random = Math.floor(Math.random() * 1000).toString().padStart(3, '0');
  return `${prefix}-${year}${month}-${random}`;
}

// Parse RFC-4180 CSV text into array of objects (supports multiline quoted fields, escaped quotes "", CRLF/LF, BOM, Unicode)
export function parseCSV(text) {
  if (!text || typeof text !== 'string') return [];
  const cleanText = text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text;

  const rows = [];
  let currentRow = [];
  let currentField = '';
  let inQuotes = false;

  for (let i = 0; i < cleanText.length; i++) {
    const char = cleanText[i];
    const next = cleanText[i + 1];

    if (inQuotes) {
      if (char === '"') {
        if (next === '"') {
          currentField += '"';
          i++; // Skip escaped quote
        } else {
          inQuotes = false;
        }
      } else {
        currentField += char;
      }
    } else {
      if (char === '"' && currentField === '') {
        inQuotes = true;
      } else if (char === ',') {
        currentRow.push(currentField);
        currentField = '';
      } else if (char === '\r' && next === '\n') {
        currentRow.push(currentField);
        rows.push(currentRow);
        currentRow = [];
        currentField = '';
        i++;
      } else if (char === '\n' || char === '\r') {
        currentRow.push(currentField);
        rows.push(currentRow);
        currentRow = [];
        currentField = '';
      } else {
        currentField += char;
      }
    }
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField);
    rows.push(currentRow);
  }

  // Filter blank separator rows while keeping real data rows (including rows where some columns are empty)
  const nonEmptyRows = rows.filter(r => r.some(cell => String(cell).trim() !== ''));
  if (nonEmptyRows.length < 2) return [];

  const headers = nonEmptyRows[0].map(h => String(h).trim());
  const data = [];

  for (let r = 1; r < nonEmptyRows.length; r++) {
    const values = nonEmptyRows[r];
    const row = {};
    headers.forEach((header, idx) => {
      if (!header) return;
      row[header] = (values[idx] !== undefined ? String(values[idx]) : '').trim();
    });
    data.push(row);
  }

  return data;
}

// Convert array of objects to CSV
export function toCSV(data) {
  if (!data.length) return '';
  const headers = Object.keys(data[0]);
  const lines = [headers.join(',')];

  data.forEach(row => {
    const values = headers.map(h => {
      const val = row[h] ?? '';
      const str = String(val);
      // Escape commas and quotes
      if (str.includes(',') || str.includes('"') || str.includes('\n')) {
        return '"' + str.replace(/"/g, '""') + '"';
      }
      return str;
    });
    lines.push(values.join(','));
  });

  return lines.join('\n');
}

// Download file
export function downloadFile(content, filename, type = 'text/csv') {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

// Debounce function
export function debounce(fn, delay = 300) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), delay);
  };
}

// Get initials from name
export function getInitials(name) {
  if (!name) return '?';
  return name
    .split(' ')
    .map(w => w[0])
    .join('')
    .toUpperCase()
    .slice(0, 2);
}

// Parse currency string to number
export function parseCurrency(str) {
  if (typeof str === 'number') return str;
  if (!str) return 0;
  return parseFloat(String(str).replace(/[₹,\s]/g, '')) || 0;
}

// Show toast notification
export function showToast(message, type = 'success') {
  const container = document.getElementById('toast-container');
  if (!container) return;
  const icons = {
    success: 'check_circle',
    error: 'error',
    info: 'info',
    warning: 'warning',
  };
  const safeType = icons[type] ? type : 'info';

  const toast = document.createElement('div');
  toast.className = `toast ${safeType}`;
  toast.innerHTML = `
    <span class="material-icons-round">${icons[safeType]}</span>
    <span class="toast-message">${escapeHtml(message)}</span>
  `;

  container.appendChild(toast);
  setTimeout(() => {
    if (toast.parentElement) toast.remove();
  }, 3500);
}

// Show persistent toast with an UNDO action button
export function showUndoToast(message, onUndo, duration = 8000) {
  const container = document.getElementById('toast-container');
  if (!container) return;

  const toast = document.createElement('div');
  toast.className = 'toast warning';
  toast.style.display = 'flex';
  toast.style.alignItems = 'center';
  toast.style.gap = '10px';
  toast.style.border = '1px solid rgba(245, 158, 11, 0.4)';
  toast.style.background = 'var(--bg-card)';
  toast.style.boxShadow = '0 8px 24px rgba(0,0,0,0.4)';

  toast.innerHTML = `
    <span class="material-icons-round" style="color:var(--text-warning); font-size:20px;">delete_outline</span>
    <span class="toast-message" style="flex:1; font-size:0.88rem; color:var(--text-primary);">${escapeHtml(message)}</span>
    <button class="btn-undo-action" style="background:var(--accent-purple); color:white; border:none; padding:4px 12px; border-radius:6px; font-weight:700; font-size:0.78rem; cursor:pointer; letter-spacing:0.5px;">
      UNDO
    </button>
  `;

  const undoBtn = /** @type {HTMLButtonElement | null} */ (toast.querySelector('.btn-undo-action'));
  if (undoBtn) {
    undoBtn.onclick = async () => {
      undoBtn.disabled = true;
      undoBtn.textContent = 'Restoring...';
      if (typeof onUndo === 'function') {
        await onUndo();
      }
      toast.remove();
    };
  }

  container.appendChild(toast);
  setTimeout(() => {
    if (toast.parentElement) toast.remove();
  }, duration);
}

// Confirm dialog (stacks safely over an already-open primary modal)
export function showConfirm(title, message) {
  return new Promise((resolve) => {
    if (typeof document === 'undefined') {
      resolve(false);
      return;
    }

    const overlay = document.getElementById('modal-overlay');
    const container = document.getElementById('modal-container');
    const hasOpenPrimaryModal = Boolean(overlay && container && !overlay.classList.contains('hidden'));
    const safeTitle = escapeHtml(title);
    const safeMessage = escapeHtml(message).replace(/\n/g, '<br/>');

    const markup = `
      <div class="modal-header">
        <h2>${safeTitle}</h2>
        <button class="modal-close" id="confirm-cancel-x" type="button">
          <span class="material-icons-round">close</span>
        </button>
      </div>
      <div class="modal-body">
        <div class="confirm-content">
          <span class="material-icons-round">warning</span>
          <h3>${safeTitle}</h3>
          <p>${safeMessage}</p>
        </div>
      </div>
      <div class="modal-footer">
        <button type="button" class="btn-secondary" id="confirm-cancel">Cancel</button>
        <button type="button" class="btn-danger" id="confirm-ok">
          <span class="material-icons-round">delete</span>
          <span>Confirm</span>
        </button>
      </div>
    `;

    const controller = new AbortController();

    if (hasOpenPrimaryModal) {
      document.getElementById('submodal-overlay')?.remove();
      const subOverlay = document.createElement('div');
      subOverlay.id = 'submodal-overlay';
      subOverlay.className = 'modal-overlay';
      subOverlay.style.zIndex = '10050';
      subOverlay.innerHTML = `<div class="modal-container" style="max-width:460px;">${markup}</div>`;
      document.body.appendChild(subOverlay);

      let settled = false;
      const cleanup = (result) => {
        if (settled) return;
        settled = true;
        controller.abort();
        subOverlay.remove();
        resolve(result);
      };

      const closeX = /** @type {HTMLElement | null} */ (subOverlay.querySelector('#confirm-cancel-x'));
      const cancelBtn = /** @type {HTMLElement | null} */ (subOverlay.querySelector('#confirm-cancel'));
      const okBtn = /** @type {HTMLElement | null} */ (subOverlay.querySelector('#confirm-ok'));
      if (closeX) closeX.onclick = () => cleanup(false);
      if (cancelBtn) cancelBtn.onclick = () => cleanup(false);
      if (okBtn) okBtn.onclick = () => cleanup(true);
      subOverlay.onclick = (e) => {
        if (e.target === subOverlay) cleanup(false);
      };
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          e.stopImmediatePropagation();
          cleanup(false);
        }
      }, { signal: controller.signal, capture: true });
      return;
    }

    if (!overlay || !container) {
      resolve(false);
      return;
    }

    container.innerHTML = markup;
    overlay.classList.remove('hidden');

    let settled = false;
    const cleanup = (result) => {
      if (settled) return;
      settled = true;
      controller.abort();
      overlay.onclick = null;
      overlay.classList.add('hidden');
      resolve(result);
    };

    const closeX = /** @type {HTMLElement | null} */ (container.querySelector('#confirm-cancel-x'));
    const cancelBtn = /** @type {HTMLElement | null} */ (container.querySelector('#confirm-cancel'));
    const okBtn = /** @type {HTMLElement | null} */ (container.querySelector('#confirm-ok'));
    if (closeX) closeX.onclick = () => cleanup(false);
    if (cancelBtn) cancelBtn.onclick = () => cleanup(false);
    if (okBtn) okBtn.onclick = () => cleanup(true);
    overlay.onclick = (e) => {
      if (e.target === overlay) cleanup(false);
    };
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        cleanup(false);
      }
    }, { signal: controller.signal });
  });
}

// Single-input secondary modal (non-blocking replacement for window.prompt; stacks safely over existing modals)
export function showPrompt({
  title = 'Enter Details',
  label = 'Value',
  placeholder = '',
  defaultValue = '',
  inputType = 'text',
  confirmText = 'Confirm'
} = {}) {
  return new Promise((resolve) => {
    if (typeof document === 'undefined') {
      resolve(null);
      return;
    }

    document.getElementById('submodal-overlay')?.remove();
    const subOverlay = document.createElement('div');
    subOverlay.id = 'submodal-overlay';
    subOverlay.className = 'modal-overlay';
    subOverlay.style.zIndex = '10050';

    const controller = new AbortController();
    subOverlay.innerHTML = `
      <div class="modal-container" style="max-width:460px;">
        <div class="modal-header no-print">
          <h2>${escapeHtml(title)}</h2>
          <button class="modal-close" id="prompt-cancel-x" type="button">
            <span class="material-icons-round">close</span>
          </button>
        </div>
        <form id="prompt-modal-form">
          <div class="modal-body">
            <div class="form-group full-width">
              <label class="form-label">${escapeHtml(label)}</label>
              <input class="form-input" type="${escapeHtml(inputType)}" id="prompt-modal-input" value="${escapeHtml(defaultValue)}" placeholder="${escapeHtml(placeholder)}" autofocus />
            </div>
          </div>
          <div class="modal-footer no-print">
            <button type="button" class="btn-secondary" id="prompt-cancel">Cancel</button>
            <button type="submit" class="btn-primary" id="prompt-ok">${escapeHtml(confirmText)}</button>
          </div>
        </form>
      </div>
    `;

    document.body.appendChild(subOverlay);
    const inputEl = /** @type {HTMLInputElement | null} */ (subOverlay.querySelector('#prompt-modal-input'));
    setTimeout(() => inputEl?.focus(), 0);

    const finish = (val) => {
      controller.abort();
      subOverlay.remove();
      resolve(val);
    };

    const closeX = /** @type {HTMLElement | null} */ (subOverlay.querySelector('#prompt-cancel-x'));
    const cancelBtn = /** @type {HTMLElement | null} */ (subOverlay.querySelector('#prompt-cancel'));
    const formEl = /** @type {HTMLFormElement | null} */ (subOverlay.querySelector('#prompt-modal-form'));
    if (closeX) closeX.onclick = () => finish(null);
    if (cancelBtn) cancelBtn.onclick = () => finish(null);
    subOverlay.onclick = (e) => {
      if (e.target === subOverlay) finish(null);
    };
    if (formEl) {
      formEl.onsubmit = (e) => {
        e.preventDefault();
        const val = inputEl?.value?.trim() || '';
        finish(val || null);
      };
    }
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        e.stopImmediatePropagation();
        finish(null);
      }
    }, { signal: controller.signal, capture: true });
  });
}

/**
 * Multi-field secondary input modal (non-blocking replacement for stacked prompts; stacks safely over existing modals)
 * @param {{ title?: string, fields?: Array<{ name: string, label: string, type?: string, step?: string, defaultValue?: string, placeholder?: string, required?: boolean, fullWidth?: boolean }>, confirmText?: string }} [options]
 * @returns {Promise<Record<string, any> | null>}
 */
export function showMultiInputModal({
  title = 'Enter Details',
  fields = [],
  confirmText = 'Add'
} = {}) {
  return new Promise((resolve) => {
    if (typeof document === 'undefined') {
      resolve(null);
      return;
    }

    document.getElementById('submodal-overlay')?.remove();
    const subOverlay = document.createElement('div');
    subOverlay.id = 'submodal-overlay';
    subOverlay.className = 'modal-overlay';
    subOverlay.style.zIndex = '10050';

    const controller = new AbortController();
    subOverlay.innerHTML = `
      <div class="modal-container" style="max-width:480px;">
        <div class="modal-header no-print">
          <h2>${escapeHtml(title)}</h2>
          <button class="modal-close" id="multi-prompt-cancel-x" type="button">
            <span class="material-icons-round">close</span>
          </button>
        </div>
        <form id="multi-prompt-form">
          <div class="modal-body">
            <div class="form-grid">
              ${fields.map((f, idx) => `
                <div class="form-group ${f.fullWidth ? 'full-width' : ''}">
                  <label class="form-label">${escapeHtml(f.label)}${f.required ? ' *' : ''}</label>
                  <input
                    class="form-input"
                    name="${escapeHtml(f.name)}"
                    type="${escapeHtml(f.type || 'text')}"
                    ${f.step ? `step="${escapeHtml(f.step)}"` : ''}
                    value="${escapeHtml(f.defaultValue ?? '')}"
                    placeholder="${escapeHtml(f.placeholder || '')}"
                    ${f.required ? 'required' : ''}
                    ${idx === 0 ? 'autofocus' : ''}
                  />
                </div>
              `).join('')}
            </div>
          </div>
          <div class="modal-footer no-print">
            <button type="button" class="btn-secondary" id="multi-prompt-cancel">Cancel</button>
            <button type="submit" class="btn-primary" id="multi-prompt-ok">${escapeHtml(confirmText)}</button>
          </div>
        </form>
      </div>
    `;

    document.body.appendChild(subOverlay);
    const firstInput = subOverlay.querySelector('input');
    setTimeout(() => firstInput?.focus(), 0);

    const finish = (val) => {
      controller.abort();
      subOverlay.remove();
      resolve(val);
    };

    const closeX = /** @type {HTMLElement | null} */ (subOverlay.querySelector('#multi-prompt-cancel-x'));
    const cancelBtn = /** @type {HTMLElement | null} */ (subOverlay.querySelector('#multi-prompt-cancel'));
    const formEl = /** @type {HTMLFormElement | null} */ (subOverlay.querySelector('#multi-prompt-form'));
    if (closeX) closeX.onclick = () => finish(null);
    if (cancelBtn) cancelBtn.onclick = () => finish(null);
    subOverlay.onclick = (e) => {
      if (e.target === subOverlay) finish(null);
    };
    if (formEl) {
      formEl.onsubmit = (e) => {
        e.preventDefault();
        const formData = new FormData(formEl);
        finish(Object.fromEntries(formData));
      };
    }
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        e.stopImmediatePropagation();
        finish(null);
      }
    }, { signal: controller.signal, capture: true });
  });
}

// One-time DOM event binding guard for idempotent page init across sync refreshes
export function isAlreadyBound(el, key = 'eventsBound') {
  if (!el) return true;
  if (el.dataset[key] === '1') return true;
  el.dataset[key] = '1';
  return false;
}

// Track active modal document-level listeners so repeated opens/closes never leak
let activeModalAbortController = null;

export function createModalAbortSignal() {
  if (activeModalAbortController) {
    activeModalAbortController.abort();
  }
  activeModalAbortController = new AbortController();
  return activeModalAbortController.signal;
}

export function closeModalOverlay() {
  if (activeModalAbortController) {
    activeModalAbortController.abort();
    activeModalAbortController = null;
  }
  if (typeof document !== 'undefined') {
    const overlay = document.getElementById('modal-overlay');
    if (overlay) overlay.classList.add('hidden');
  }
}

// Print helper handling modal vs page isolation and afterprint cleanup
export function triggerSafePrint(mode = 'page') {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  document.body.classList.remove('printing-modal', 'printing-page');
  const cls = mode === 'modal' ? 'printing-modal' : 'printing-page';
  document.body.classList.add(cls);

  const cleanup = () => {
    document.body.classList.remove('printing-modal', 'printing-page');
  };

  window.addEventListener('afterprint', cleanup, { once: true });
  setTimeout(cleanup, 1000);
  if (typeof window.print === 'function') {
    window.print();
  }
}

/**
 * Render windowed pagination controls so large datasets stay compact on desktop and mobile.
 * Displays first/last pages plus a sliding window around currentPage with ellipsis gaps.
 */
export function renderWindowedPagination(container, {
  currentPage,
  totalItems,
  pageSize = 15,
  itemLabel = 'orders',
  windowRadius = 2,
  onPageChange
}) {
  if (!container) return;
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const safePage = Math.min(Math.max(1, currentPage || 1), totalPages);
  const start = totalItems > 0 ? (safePage - 1) * pageSize + 1 : 0;
  const end = Math.min(safePage * pageSize, totalItems);

  const visiblePages = new Set([1, totalPages]);
  for (let p = safePage - windowRadius; p <= safePage + windowRadius; p++) {
    if (p >= 1 && p <= totalPages) visiblePages.add(p);
  }
  const sortedPages = Array.from(visiblePages).sort((a, b) => a - b);

  const pageTokens = [];
  for (let i = 0; i < sortedPages.length; i++) {
    const p = sortedPages[i];
    if (i > 0 && p - sortedPages[i - 1] > 1) {
      pageTokens.push('<span class="pagination-ellipsis" aria-hidden="true" style="padding:0 4px; color:var(--text-tertiary); user-select:none;">...</span>');
    }
    pageTokens.push(`<button type="button" class="${p === safePage ? 'active' : ''}" data-page="${p}">${p}</button>`);
  }

  container.innerHTML = `
    <div class="pagination-info">
      Showing ${start}–${end} of ${totalItems} ${escapeHtml(itemLabel)}
    </div>
    <div class="pagination-controls">
      <button type="button" ${safePage <= 1 ? 'disabled' : ''} data-page="${safePage - 1}" aria-label="Previous page">
        <span class="material-icons-round">chevron_left</span>
      </button>
      ${totalItems > 0 ? pageTokens.join('') : '<button type="button" class="active" data-page="1">1</button>'}
      <button type="button" ${safePage >= totalPages || totalItems === 0 ? 'disabled' : ''} data-page="${safePage + 1}" aria-label="Next page">
        <span class="material-icons-round">chevron_right</span>
      </button>
    </div>
  `;

  container.querySelectorAll('.pagination-controls button[data-page]').forEach(btn => {
    btn.addEventListener('click', () => {
      const targetPage = parseInt(btn.dataset.page, 10);
      if (targetPage && targetPage >= 1 && targetPage <= totalPages && targetPage !== safePage && typeof onPageChange === 'function') {
        onPageChange(targetPage);
      }
    });
  });
}
