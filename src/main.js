/**
 * Project Mafia — Main Application Entry Point
 * Routing, Quick Add, Global Search, Notifications, Database Seeding
 * Enhanced with Role-Based Access Control (RBAC), Work Portal & Delegation
 */
import {
  initDB, getAll, bulkAdd, count, clearStore, update,
  resetProjectOrdersToSeed, resetMaterialOrdersToSeed,
  clearSensitiveSessionData, isStoreCloudVerified
} from './db.js';
import { isCloudConnected, cloudGetPath } from './firebase.js';
import {
  initAuthSession, recheckCurrentAccountStatus,
  getCurrentUser, getCurrentAccountState, logout, isAdmin,
  loadAdminAccountManagementData
} from './auth.js';
import { showToast, formatCurrency, cleanCustomerName, escapeHtml, sanitizeCssColor, idsEqual, isAlreadyBound, closeModalOverlay } from './utils.js';
import { initPwaInstall, syncPwaInstallUi } from './pwaInstall.js';

// Register PWA Service Worker externally (CSP script-src 'self' compliant)
if (
  typeof window !== 'undefined' &&
  'serviceWorker' in navigator &&
  (window.location.protocol === 'https:' || window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')
) {
  let swRefreshing = false;
  let expectSwUpdateReload = !!navigator.serviceWorker.controller;

  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').then((reg) => {
      if (reg.waiting && navigator.serviceWorker.controller) {
        expectSwUpdateReload = true;
        reg.waiting.postMessage({ type: 'SKIP_WAITING' });
      }
      reg.addEventListener('updatefound', () => {
        const newWorker = reg.installing;
        if (!newWorker) return;
        newWorker.addEventListener('statechange', () => {
          if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
            expectSwUpdateReload = true;
            // Activate updated cache on next navigation or reload cleanly
            newWorker.postMessage({ type: 'SKIP_WAITING' });
          }
        });
      });

      const checkForSwUpdate = () => {
        if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
        reg.update().catch(() => {});
      };
      window.addEventListener('online', checkForSwUpdate);
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') checkForSwUpdate();
      });
    }).catch((err) => {
      console.warn('PWA SW registration failed:', err);
    });
  });

  // Reload once ONLY when upgrading from a pre-existing SW controller;
  // cold first-time activation (clients.claim) must never trigger an unexpected reload.
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!expectSwUpdateReload || swRefreshing) return;
    swRefreshing = true;
    window.location.reload();
  });
}

// Lazy-loaded Route Definitions with Role Guards
const routes = {
  dashboard: { load: () => import('./pages/dashboard.js'), render: 'renderDashboard', init: 'initDashboard', title: 'Dashboard', adminOnly: true },
  projects: { load: () => import('./pages/projects.js'), render: 'renderProjectOrders', init: 'initProjectOrders', title: 'Project Orders', adminOnly: true },
  assignments: { load: () => import('./pages/assignments.js'), render: 'renderAssignments', init: 'initAssignments', title: 'Assignment & Creative Orders', adminOnly: true },
  materials: { load: () => import('./pages/materials.js'), render: 'renderMaterialOrders', init: 'initMaterialOrders', title: 'Material Orders', adminOnly: true },
  batches: { load: () => import('./pages/porterBatches.js'), render: 'renderPorterBatches', init: 'initPorterBatches', title: 'Porter Delivery Batches', adminOnly: true },
  customers: { load: () => import('./pages/customers.js'), render: 'renderCustomers', init: 'initCustomers', title: 'Customers', adminOnly: true },
  tasks: { load: () => import('./pages/workPortal.js'), render: 'renderWorkPortal', init: 'initWorkPortal', title: 'Work Portal' },
  team: { load: () => import('./pages/team.js'), render: 'renderTeamPage', init: 'initTeamPage', title: 'Team & Staff', adminOnly: true },
  invoices: { load: () => import('./pages/invoices.js'), render: 'renderInvoices', init: 'initInvoices', title: 'Invoices', adminOnly: true },
  import: { load: () => import('./pages/importExport.js'), render: 'renderImportExport', init: 'initImportExport', title: 'Import / Export', adminOnly: true },
};

const routeModuleCache = new Map();
async function loadRouteModule(pageId) {
  const route = routes[pageId];
  if (!route) return null;
  if (!routeModuleCache.has(pageId)) {
    routeModuleCache.set(pageId, route.load());
  }
  return await routeModuleCache.get(pageId);
}

let currentPage = 'dashboard';

// Initialize Application
document.addEventListener('DOMContentLoaded', async () => {
  try {
    // Attach PWA install listeners early so `beforeinstallprompt` is never missed during async auth startup
    initPwaInstall();

    // Restore persisted Firebase Auth session and verify authoritative RTDB /users/{uid} status + role BEFORE loading stores
    await initAuthSession();
    const bootUser = getCurrentUser();

    if (bootUser && bootUser.status === 'approved') {
      await initDB();
      if (bootUser.role === 'admin') {
        await checkAndSeedDatabase();
      }
      await updateSidebarBadges();
    }

    setupNavigation();
    setupGlobalSearch();
    setupQuickAdd();
    setupNotifications();
    setupSidebarToggle();
    setupKeyboardShortcuts();
    setupCloudSyncPill();
    setupAuthListeners();

    if (typeof window !== 'undefined' && !isAlreadyBound(document.body, 'badgesListenerBound')) {
      window.addEventListener('pm-badges-dirty', () => {
        updateSidebarBadges();
      });
    }

    // Cross-device real-time sync listener:
    // When any device modifies data, instantly refresh badges and active view without scroll jumping or wiping inputs!
    window.addEventListener('cloud-data-changed', async (e) => {
      const { storeName } = e.detail || {};
      const activeUser = getCurrentUser();
      if (!activeUser || activeUser.status !== 'approved') return;

      await updateSidebarBadges();

      const appEl = document.getElementById('app');
      if (!appEl || appEl.style.display === 'none') return;

      const storeToRouteMap = {
        projectOrders: 'projects',
        assignmentOrders: 'assignments',
        materialOrders: 'materials',
        porterBatches: 'batches',
        customers: 'customers',
        invoices: 'invoices',
        workTasks: 'tasks',
        teamMembers: 'team',
      };

      if (routes[currentPage]?.adminOnly && !isAdmin()) return;

      if (currentPage === 'dashboard' || (storeToRouteMap[storeName] && currentPage === storeToRouteMap[storeName])) {
        if (currentPage === 'dashboard' && !document.getElementById('dashboard-stats')) return;
        const overlay = document.getElementById('modal-overlay');
        if (!overlay || overlay.classList.contains('hidden')) {
          // If the user is actively typing in a search box or input, do not interrupt them!
          const activeEl = document.activeElement;
          const isUserTyping = activeEl && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA' || activeEl.tagName === 'SELECT');
          if (isUserTyping) return;

          // Preserve scroll position
          const scrollY = window.scrollY;

          // Surgical refresh: re-run the active page's init() via cached dynamic module without destroying outer DOM
          try {
            if (routes[currentPage]?.init) {
              const mod = await loadRouteModule(currentPage);
              const initFn = mod?.[routes[currentPage].init];
              if (typeof initFn === 'function') {
                await initFn();
              }
            }
          } catch (err) {
            console.error(`Error surgically refreshing page ${currentPage}:`, err);
          }

          // Restore scroll position instantly
          window.scrollTo({ top: scrollY, behavior: 'instant' });
        }
      }
    });

    // Initialize UI for verified approved user or show Sign-In / Account Status portal
    setupAppForRole(bootUser);

    // Update storage status indicator in sidebar footer cleanly based on actual cloud state
    updateCloudStatusIndicators({
      connected: isCloudConnected() && (typeof navigator === 'undefined' || navigator.onLine !== false),
      syncing: false
    });
  } catch (err) {
    console.error('Initialization error:', err);
    showToast('Failed to initialize database: ' + err.message, 'error');
  }
});

/**
 * Seed database if completely empty in cloud
 */
async function checkAndSeedDatabase() {
  // Never seed business stores offline if cloud verification failed — prevents corrupting/duplicating data
  if (!isStoreCloudVerified('projectOrders') || !isStoreCloudVerified('materialOrders')) {
    console.warn('Skipping automatic business DB seeding because Firebase cloud verification did not succeed.');
    return;
  }

  // Never seed sample orders automatically after fresh-start cleanup or if catalog is already initialized
  const [freshStartFlag, catalogCount] = await Promise.all([
    cloudGetPath('system/freshStart', { allowNull: true }).catch(() => null),
    count('catalog').catch(() => 0)
  ]);
  if (freshStartFlag === true || catalogCount > 0) {
    return;
  }

  const pCount = await count('projectOrders');
  const mCount = await count('materialOrders');
  const bCount = await count('porterBatches');

  // Only seed if cloud database is completely empty
  if (pCount === 0 && mCount === 0) {
    console.log('Seeding initial business records to Firebase Cloud...');
    const { seedProjectOrders, seedMaterialOrders } = await import('./seedData.js');
    await bulkAdd('projectOrders', JSON.parse(JSON.stringify(seedProjectOrders)));
    await bulkAdd('materialOrders', JSON.parse(JSON.stringify(seedMaterialOrders)));
    await syncCustomerDirectory(true);
  }

  // Seed Porter Batches if empty and cloud-verified
  if (bCount === 0 && isStoreCloudVerified('porterBatches')) {
    const { seedPorterBatches } = await import('./seedData.js');
    if (seedPorterBatches && seedPorterBatches.length > 0) {
      console.log('Seeding initial Porter Batches to Firebase Cloud...');
      await bulkAdd('porterBatches', JSON.parse(JSON.stringify(seedPorterBatches)));
    }
  }

  // Ensure project orders carry batchId & lotListNumber if linked material order has it
  try {
    const projects = await getAll('projectOrders');
    const materials = await getAll('materialOrders');
    for (const p of projects) {
      if (p.materialOrderId) {
        const m = materials.find(mat => idsEqual(mat.id, p.materialOrderId));
        if (m && m.batchId && (!p.batchId || !p.lotListNumber)) {
          p.batchId = m.batchId;
          p.lotListNumber = m.lotListNumber || 1;
          await update('projectOrders', p);
        }
      }
    }
  } catch (e) {
    console.warn('Sync existing project batch info:', e);
  }
}

function updateCloudStatusIndicators({ connected = isCloudConnected(), syncing = false, text = '' } = {}) {
  const pill = document.getElementById('cloud-sync-pill');
  const label = document.getElementById('cloud-sync-label');
  if (pill && label) {
    pill.classList.remove('syncing', 'offline');
    if (syncing) {
      pill.classList.add('syncing');
    } else if (!connected) {
      pill.classList.add('offline');
    }
    label.textContent = text || (connected ? 'Firebase Cloud Live' : 'Offline');
  }

  const storageEl = document.getElementById('storage-status');
  if (storageEl) {
    if (syncing) {
      storageEl.innerHTML = '<span style="color:var(--accent-blue, #3b82f6);font-weight:600">↻ Syncing Cloud...</span>';
    } else if (connected) {
      storageEl.innerHTML = '<span style="color:var(--text-success);font-weight:600">● Firebase Cloud Live</span>';
    } else {
      storageEl.innerHTML = '<span style="color:var(--text-warning);font-weight:600">● Offline (Local Cache Active)</span>';
    }
  }
}

function setupCloudSyncPill() {
  window.addEventListener('cloud-sync-status', (e) => {
    updateCloudStatusIndicators(e.detail || {});
  });
}

/**
 * Ensure customer directory contains all contacts from project and material orders
 */
export async function syncCustomerDirectory(forceReset = false) {
  if (forceReset) {
    await clearStore('customers');
  }
  const existingCustomers = await getAll('customers');
  const customerMap = new Map();
  existingCustomers.forEach(c => customerMap.set(c.name?.toLowerCase(), c));

  const { seedProjectOrders, seedMaterialOrders } = await import('./seedData.js');
  const newCustomers = [];

  seedProjectOrders.forEach(order => {
    const cleanName = cleanCustomerName(order.name);
    if (cleanName && !customerMap.has(cleanName.toLowerCase())) {
      const c = {
        name: cleanName,
        phone: order.phone || '',
        email: '',
        address: '',
        notes: `Project: ${order.projectName}`,
      };
      customerMap.set(cleanName.toLowerCase(), c);
      newCustomers.push(c);
    }
  });

  seedMaterialOrders.forEach(order => {
    const cleanName = cleanCustomerName(order.customerName);
    if (cleanName && !customerMap.has(cleanName.toLowerCase())) {
      const c = {
        name: cleanName,
        phone: order.contactNo || '',
        email: '',
        address: '',
        notes: `Material: ${order.materialItem}`,
      };
      customerMap.set(cleanName.toLowerCase(), c);
      newCustomers.push(c);
    }
  });

  if (newCustomers.length > 0) {
    await bulkAdd('customers', newCustomers);
  }
}

/**
 * 1-Click Complete Force Sync from Verified Seed Data
 */
export async function forceSyncPreloadedData() {
  const { seedProjectOrders, seedMaterialOrders } = await import('./seedData.js');
  await resetProjectOrdersToSeed(seedProjectOrders);
  await resetMaterialOrdersToSeed(seedMaterialOrders);
  await syncCustomerDirectory();
  localStorage.setItem('pm_verified_33_orders', 'true');
  localStorage.setItem('pm_verified_40_materials', 'true');
  await updateSidebarBadges();
  showToast('Verified all 33 Projects & 40 Material Orders from spreadsheets!', 'success');
}

/**
 * Update Sidebar Badges for total counts
 */
export async function updateSidebarBadges() {
  try {
    const user = getCurrentUser();
    if (!user) return;

    if (user.role !== 'admin') {
      const tCount = await count('workTasks');
      const badgeT = document.getElementById('badge-tasks');
      const bottomT = document.getElementById('bottom-badge-tasks');
      if (badgeT) badgeT.textContent = tCount;
      if (bottomT) bottomT.textContent = tCount;
      return;
    }

    const [pCount, aCount, mCount, bCount, tCount] = await Promise.all([
      count('projectOrders'),
      count('assignmentOrders'),
      count('materialOrders'),
      count('porterBatches'),
      count('workTasks')
    ]);

    const badgeP = document.getElementById('badge-projects');
    const badgeA = document.getElementById('badge-assignments');
    const badgeM = document.getElementById('badge-materials');
    const badgeB = document.getElementById('badge-batches');
    const badgeT = document.getElementById('badge-tasks');

    if (badgeP) badgeP.textContent = pCount;
    if (badgeA) badgeA.textContent = aCount;
    if (badgeM) badgeM.textContent = mCount;
    if (badgeB) badgeB.textContent = bCount;
    if (badgeT) badgeT.textContent = tCount;

    // Mobile Bottom Navigation Badges
    const bottomP = document.getElementById('bottom-badge-projects');
    const bottomM = document.getElementById('bottom-badge-materials');
    const bottomB = document.getElementById('bottom-badge-batches');
    const bottomT = document.getElementById('bottom-badge-tasks');
    if (bottomP) bottomP.textContent = pCount;
    if (bottomM) bottomM.textContent = mCount;
    if (bottomB) bottomB.textContent = bCount;
    if (bottomT) bottomT.textContent = tCount;

    const badgeTeam = document.getElementById('badge-team');
    if (badgeTeam && isAdmin()) {
      loadAdminAccountManagementData().then(({ accounts }) => {
        const pendingCount = accounts.filter(a => a.status === 'pending').length;
        badgeTeam.textContent = String(pendingCount);
        badgeTeam.style.display = pendingCount > 0 ? '' : 'none';
      }).catch(() => {});
    }
  } catch (e) {
    console.warn('Could not update badges', e);
  }
}

/**
 * Setup Role-Based Access Control and Auth Listeners
 */
function setupAuthListeners() {
  if (!isAlreadyBound(document.body, 'pmAuthListenersBound')) {
    let authTransitionChain = Promise.resolve();
    window.addEventListener('pm-auth-changed', (e) => {
      authTransitionChain = authTransitionChain.then(async () => {
        const status = e.detail?.status || 'unauthenticated';
        const user = getCurrentUser();
        if (status !== 'approved' || !user) {
          await clearSensitiveSessionData().catch(() => {});
          setupAppForRole(null, getCurrentAccountState());
          return;
        }

        await initDB();
        if (user.role === 'admin') {
          await checkAndSeedDatabase();
        }
        await updateSidebarBadges();
        setupAppForRole(user, getCurrentAccountState());
      }).catch((err) => {
        console.warn('Auth transition error:', err);
      });
    });

    window.addEventListener('online', () => {
      recheckCurrentAccountStatus().catch(() => {});
    });
  }

  const logoutBtn = document.getElementById('btn-logout');
  if (logoutBtn && !isAlreadyBound(logoutBtn, 'logoutClickBound')) {
    logoutBtn.addEventListener('click', async () => {
      logoutBtn.disabled = true;
      try {
        await logout();
      } finally {
        logoutBtn.disabled = false;
      }
    });
  }
}

export function setupAppForRole(user, accountState = getCurrentAccountState()) {
  const loginOverlay = document.getElementById('login-overlay-root');
  const appContainer = document.getElementById('app');
  const searchBar = document.querySelector('.topbar-search');
  const searchInput = document.getElementById('global-search');
  const searchDropdown = document.getElementById('global-search-results');
  const notifBtn = document.getElementById('btn-notifications');
  const notifDropdown = document.getElementById('notifications-dropdown');
  const quickAddBtn = document.getElementById('btn-quick-add');

  const approvedUser = user && user.status === 'approved' && (user.role === 'admin' || user.role === 'worker')
    ? user
    : null;

  if (!approvedUser) {
    if (searchBar) searchBar.style.display = 'none';
    if (notifBtn) notifBtn.style.display = 'none';
    if (quickAddBtn) quickAddBtn.style.display = 'none';
    if (searchDropdown) searchDropdown.classList.add('hidden');
    if (notifDropdown) notifDropdown.classList.add('hidden');
    if (searchInput) searchInput.value = '';

    if (loginOverlay) {
      loginOverlay.classList.remove('hidden');
      import('./pages/login.js').then(({ renderLoginPage, initLoginPage }) => {
        if (getCurrentUser()) return;
        loginOverlay.innerHTML = renderLoginPage(accountState || getCurrentAccountState());
        initLoginPage();
      });
    }
    if (appContainer) appContainer.style.display = 'none';
    return;
  }

  // User is authenticated and approved
  if (loginOverlay) {
    loginOverlay.classList.add('hidden');
    loginOverlay.innerHTML = '';
  }
  if (appContainer) appContainer.style.display = 'flex';
  syncPwaInstallUi();

  // Update topbar user pill
  const displayName = approvedUser.fullName || approvedUser.name || approvedUser.username || 'User';
  const nameEl = document.getElementById('auth-user-name');
  const roleEl = document.getElementById('auth-user-role');
  const avatarEl = document.getElementById('auth-avatar');
  if (nameEl) nameEl.textContent = displayName;
  if (roleEl) {
    roleEl.textContent = approvedUser.role === 'admin' ? 'Admin' : 'Staff';
    roleEl.className = `auth-role-chip ${approvedUser.role === 'admin' ? 'admin' : 'worker'}`;
  }
  if (avatarEl) {
    avatarEl.textContent = displayName.charAt(0).toUpperCase();
    avatarEl.style.background = sanitizeCssColor(approvedUser.avatarColor);
  }

  const isUserAdmin = approvedUser.role === 'admin';

  // Restrict global financial search, financial notifications & quick-add strictly to Admins
  if (searchBar) searchBar.style.display = isUserAdmin ? '' : 'none';
  if (notifBtn) notifBtn.style.display = isUserAdmin ? '' : 'none';
  if (quickAddBtn) quickAddBtn.style.display = isUserAdmin ? '' : 'none';
  if (!isUserAdmin) {
    if (searchDropdown) searchDropdown.classList.add('hidden');
    if (notifDropdown) notifDropdown.classList.add('hidden');
    if (searchInput) searchInput.value = '';
  } else {
    refreshNotifications(document.getElementById('notification-dot'), notifDropdown);
  }

  // Toggle admin-only navigation links
  document.querySelectorAll('.admin-only-nav').forEach(el => {
    el.style.display = isUserAdmin ? '' : 'none';
  });

  // Adjust work portal navigation label
  const tasksLabel = document.getElementById('nav-label-tasks');
  if (tasksLabel) {
    tasksLabel.textContent = isUserAdmin ? 'Team Tasks' : 'My Work Portal';
  }

  // Adjust bottom navigation on mobile
  const bottomProjects = document.querySelector('.bottom-nav-item[data-page="projects"]');
  const bottomMaterials = document.querySelector('.bottom-nav-item[data-page="materials"]');
  const bottomBatches = document.querySelector('.bottom-nav-item[data-page="batches"]');
  const bottomDashboard = document.querySelector('.bottom-nav-item[data-page="dashboard"]');

  if (!isUserAdmin) {
    if (bottomProjects) bottomProjects.style.display = 'none';
    if (bottomMaterials) bottomMaterials.style.display = 'none';
    if (bottomBatches) bottomBatches.style.display = 'none';
    if (bottomDashboard) bottomDashboard.style.display = 'none';
  } else {
    if (bottomProjects) bottomProjects.style.display = '';
    if (bottomMaterials) bottomMaterials.style.display = '';
    if (bottomBatches) bottomBatches.style.display = '';
    if (bottomDashboard) bottomDashboard.style.display = '';
  }

  // Navigate according to role
  const hash = window.location.hash.replace('#', '').trim();
  if (!isUserAdmin) {
    navigate('tasks');
  } else if (routes[hash]) {
    navigate(hash);
  } else {
    navigate('dashboard');
  }
}

/**
 * Navigate to a Page
 */
export async function navigate(pageId) {
  const user = getCurrentUser();
  if (!user) return;
  const isUserWorker = user.role !== 'admin';

  // Role guard: Workers cannot access admin-only pages
  if (isUserWorker && routes[pageId]?.adminOnly) {
    pageId = 'tasks';
  } else if (!routes[pageId]) {
    pageId = isUserWorker ? 'tasks' : 'dashboard';
  }
  currentPage = pageId;

  // Close any open popups on navigation
  document.getElementById('global-search-results')?.classList.add('hidden');
  document.getElementById('notifications-dropdown')?.classList.add('hidden');

  // Update URL hash without scroll
  history.replaceState(null, '', `#${pageId}`);

  // Update active sidebar state
  document.querySelectorAll('.sidebar-nav .nav-item').forEach(el => {
    if (el.dataset.page === pageId) {
      el.classList.add('active');
    } else {
      el.classList.remove('active');
    }
  });

  // Update active bottom navigation state (iOS)
  document.querySelectorAll('.bottom-nav-item').forEach(el => {
    if (el.dataset.page === pageId) {
      el.classList.add('active');
    } else {
      el.classList.remove('active');
    }
  });

  // Render & Initialize Page Content via Dynamic Chunk Loader
  const container = document.getElementById('page-container');
  if (!container) return;

  try {
    const mod = await loadRouteModule(pageId);
    // Abort stale render if user navigated to another route while chunk was loading
    if (currentPage !== pageId) return;
    const route = routes[pageId];
    if (!mod || typeof mod[route.render] !== 'function') return;

    container.innerHTML = mod[route.render]();
    if (typeof mod[route.init] === 'function') {
      await mod[route.init]();
    }
  } catch (err) {
    console.error(`Error loading/initializing page ${pageId}:`, err);
  }

  // Refresh badges in sidebar & bottom nav
  updateSidebarBadges();
}

/**
 * Setup Sidebar Navigation & Mobile Bottom Nav Clicks
 */
function setupNavigation() {
  document.querySelectorAll('.sidebar-nav .nav-item').forEach(item => {
    item.addEventListener('click', (e) => {
      e.preventDefault();
      const page = item.dataset.page;
      if (page) {
        navigate(page);
        // On mobile, close sidebar & backdrop after navigation
        document.getElementById('sidebar')?.classList.remove('open');
        document.getElementById('sidebar-backdrop')?.classList.remove('active');
      }
    });
  });

  // Mobile Bottom Navigation clicks (iOS)
  document.querySelectorAll('.bottom-nav-item[data-page]').forEach(item => {
    item.addEventListener('click', (e) => {
      e.preventDefault();
      const page = item.dataset.page;
      if (page) {
        navigate(page);
        document.getElementById('sidebar')?.classList.remove('open');
        document.getElementById('sidebar-backdrop')?.classList.remove('active');
      }
    });
  });

  // Mobile "More" button toggles sidebar drawer
  const bottomMenuBtn = document.getElementById('bottom-nav-menu');
  if (bottomMenuBtn) {
    bottomMenuBtn.addEventListener('click', (e) => {
      e.preventDefault();
      const sidebar = document.getElementById('sidebar');
      const backdrop = document.getElementById('sidebar-backdrop');
      const isOpen = sidebar?.classList.toggle('open');
      backdrop?.classList.toggle('active', !!isOpen);
    });
  }

  window.addEventListener('hashchange', () => {
    const hash = window.location.hash.replace('#', '').trim();
    if (routes[hash] && hash !== currentPage) {
      navigate(hash);
    }
  });
}

/**
 * Setup Quick Add Modal Button
 */
function setupQuickAdd() {
  const quickAddBtn = document.getElementById('btn-quick-add');
  if (!quickAddBtn) return;

  quickAddBtn.addEventListener('click', () => {
    openQuickAddMenu();
  });
}

function openQuickAddMenu() {
  if (!isAdmin()) {
    showToast('Unauthorized: Admin access required', 'error');
    return;
  }
  const overlay = document.getElementById('modal-overlay');
  const container = document.getElementById('modal-container');
  if (!overlay || !container) return;

  container.innerHTML = `
    <div class="modal-header">
      <h2>Quick Actions</h2>
      <button class="modal-close" id="modal-close">
        <span class="material-icons-round">close</span>
      </button>
    </div>
    <div class="modal-body">
      <p style="color:var(--text-secondary); margin-bottom: 20px;">Choose what you would like to create:</p>
      <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 16px;">
        <button id="qa-project" class="quick-add-card" style="display:flex; flex-direction:column; align-items:flex-start; gap:8px; padding:20px; background:var(--bg-tertiary); border:1px solid var(--border-primary); border-radius:var(--radius-md); text-align:left; cursor:pointer; transition:var(--transition-fast);">
          <div style="width:40px; height:40px; border-radius:10px; background:rgba(124,58,237,0.15); color:var(--accent-purple); display:flex; align-items:center; justify-content:center;">
            <span class="material-icons-round">inventory_2</span>
          </div>
          <strong style="color:var(--text-primary); font-size:1.05rem;">Project Order</strong>
          <span style="color:var(--text-tertiary); font-size:0.85rem;">Track readymade project order, milestones & student details</span>
        </button>

        <button id="qa-assignment" class="quick-add-card" style="display:flex; flex-direction:column; align-items:flex-start; gap:8px; padding:20px; background:var(--bg-tertiary); border:1px solid var(--border-primary); border-radius:var(--radius-md); text-align:left; cursor:pointer; transition:var(--transition-fast);">
          <div style="width:40px; height:40px; border-radius:10px; background:rgba(236,72,153,0.15); color:#ec4899; display:flex; align-items:center; justify-content:center;">
            <span class="material-icons-round">draw</span>
          </div>
          <strong style="color:var(--text-primary); font-size:1.05rem;">Creative / Assignment Order</strong>
          <span style="color:var(--text-tertiary); font-size:0.85rem;">Reports, black books, posters, and handwritten files</span>
        </button>

        <button id="qa-material" class="quick-add-card" style="display:flex; flex-direction:column; align-items:flex-start; gap:8px; padding:20px; background:var(--bg-tertiary); border:1px solid var(--border-primary); border-radius:var(--radius-md); text-align:left; cursor:pointer; transition:var(--transition-fast);">
          <div style="width:40px; height:40px; border-radius:10px; background:rgba(16,185,129,0.15); color:var(--accent-green); display:flex; align-items:center; justify-content:center;">
            <span class="material-icons-round">shopping_cart</span>
          </div>
          <strong style="color:var(--text-primary); font-size:1.05rem;">Material Order</strong>
          <span style="color:var(--text-tertiary); font-size:0.85rem;">Log component procurement, wholesale cost & porter charges</span>
        </button>

        <button id="qa-batch" class="quick-add-card" style="display:flex; flex-direction:column; align-items:flex-start; gap:8px; padding:20px; background:var(--bg-tertiary); border:1px solid var(--border-primary); border-radius:var(--radius-md); text-align:left; cursor:pointer; transition:var(--transition-fast);">
          <div style="width:40px; height:40px; border-radius:10px; background:rgba(245,158,11,0.15); color:var(--accent-orange); display:flex; align-items:center; justify-content:center;">
            <span class="material-icons-round">local_shipping</span>
          </div>
          <strong style="color:var(--text-primary); font-size:1.05rem;">Porter Delivery Batch</strong>
          <span style="color:var(--text-tertiary); font-size:0.85rem;">Group wholesale delivery & auto-split charges equally</span>
        </button>

        <button id="qa-customer" class="quick-add-card" style="display:flex; flex-direction:column; align-items:flex-start; gap:8px; padding:20px; background:var(--bg-tertiary); border:1px solid var(--border-primary); border-radius:var(--radius-md); text-align:left; cursor:pointer; transition:var(--transition-fast);">
          <div style="width:40px; height:40px; border-radius:10px; background:rgba(59,130,246,0.15); color:var(--accent-blue); display:flex; align-items:center; justify-content:center;">
            <span class="material-icons-round">person_add</span>
          </div>
          <strong style="color:var(--text-primary); font-size:1.05rem;">New Customer</strong>
          <span style="color:var(--text-tertiary); font-size:0.85rem;">Add a new client contact with phone and requirements</span>
        </button>
      </div>
    </div>
  `;

  overlay.classList.remove('hidden');

  document.getElementById('modal-close').onclick = () => overlay.classList.add('hidden');
  overlay.onclick = (e) => { if (e.target === overlay) overlay.classList.add('hidden'); };

  document.getElementById('qa-project').onclick = async () => {
    overlay.classList.add('hidden');
    await navigate('projects');
    const { openProjectModal } = await import('./pages/projects.js');
    openProjectModal();
  };

  document.getElementById('qa-assignment').onclick = async () => {
    overlay.classList.add('hidden');
    await navigate('assignments');
    const { openAssignmentModal } = await import('./pages/assignments.js');
    openAssignmentModal();
  };

  document.getElementById('qa-material').onclick = async () => {
    overlay.classList.add('hidden');
    await navigate('materials');
    const { openMaterialModal } = await import('./pages/materials.js');
    openMaterialModal();
  };

  document.getElementById('qa-batch').onclick = async () => {
    overlay.classList.add('hidden');
    await navigate('batches');
    const { openBatchModal } = await import('./pages/porterBatches.js');
    openBatchModal();
  };

  document.getElementById('qa-customer').onclick = async () => {
    overlay.classList.add('hidden');
    await navigate('customers');
    const { openCustomerModal } = await import('./pages/customers.js');
    openCustomerModal();
  };
}

/**
 * Setup Global Search across all entities with Mutual Closing
 */
function setupGlobalSearch() {
  const searchInput = document.getElementById('global-search');
  const clearBtn = document.getElementById('btn-clear-search');
  const kbd = document.getElementById('search-kbd');
  if (!searchInput) return;

  let resultsContainer = document.getElementById('global-search-results');
  if (!resultsContainer) {
    resultsContainer = document.createElement('div');
    resultsContainer.id = 'global-search-results';
    resultsContainer.className = 'global-search-dropdown hidden';
    searchInput.parentElement.appendChild(resultsContainer);
  }

  let debounceTimer;

  function updateClearBtnVisibility() {
    if (searchInput.value.trim()) {
      clearBtn?.classList.remove('hidden');
      kbd?.classList.add('hidden');
    } else {
      clearBtn?.classList.add('hidden');
      kbd?.classList.remove('hidden');
    }
  }

  clearBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    searchInput.value = '';
    resultsContainer.classList.add('hidden');
    updateClearBtnVisibility();
    searchInput.focus();
  });

  searchInput.addEventListener('input', (e) => {
    if (!isAdmin()) return;
    // Close notifications immediately when searching
    document.getElementById('notifications-dropdown')?.classList.add('hidden');
    updateClearBtnVisibility();

    clearTimeout(debounceTimer);
    const query = e.target.value.trim().toLowerCase();
    if (!query) {
      resultsContainer.classList.add('hidden');
      return;
    }

    debounceTimer = setTimeout(async () => {
      await performGlobalSearch(query, resultsContainer);
    }, 200);
  });

  searchInput.addEventListener('focus', () => {
    if (!isAdmin()) return;
    // Close notifications immediately
    document.getElementById('notifications-dropdown')?.classList.add('hidden');

    if (searchInput.value.trim()) {
      resultsContainer.classList.remove('hidden');
    }
  });
}

async function performGlobalSearch(query, resultsContainer) {
  if (!isAdmin()) return;
  const [projects, materials, customers] = await Promise.all([
    getAll('projectOrders'),
    getAll('materialOrders'),
    getAll('customers'),
  ]);

  const matchedProjects = projects.filter(p =>
    p.name?.toLowerCase().includes(query) ||
    p.projectName?.toLowerCase().includes(query) ||
    p.phone?.toLowerCase().includes(query)
  ).slice(0, 5);

  const matchedMaterials = materials.filter(m =>
    m.customerName?.toLowerCase().includes(query) ||
    m.materialItem?.toLowerCase().includes(query) ||
    m.contactNo?.toLowerCase().includes(query)
  ).slice(0, 5);

  const matchedCustomers = customers.filter(c =>
    c.name?.toLowerCase().includes(query) ||
    c.phone?.toLowerCase().includes(query)
  ).slice(0, 5);

  const totalMatches = matchedProjects.length + matchedMaterials.length + matchedCustomers.length;

  if (totalMatches === 0) {
    resultsContainer.innerHTML = `
      <div style="padding: 16px; text-align: center; color: var(--text-tertiary); font-size: 0.85rem;">
        No results found for "${escapeHtml(query)}"
      </div>
    `;
    resultsContainer.classList.remove('hidden');
    return;
  }

  let html = '';

  if (matchedProjects.length > 0) {
    html += `<div class="search-section-title">Project Orders (${matchedProjects.length})</div>`;
    matchedProjects.forEach(p => {
      html += `
        <div class="search-result-item" data-type="project" data-id="${escapeHtml(p.id)}">
          <span class="material-icons-round" style="color:var(--accent-purple)">inventory_2</span>
          <div style="flex:1; min-width:0;">
            <div style="font-weight:600; color:var(--text-primary);">${escapeHtml(p.projectName)}</div>
            <div style="font-size:0.75rem; color:var(--text-secondary);">${escapeHtml(p.name)} • ${escapeHtml(formatCurrency(p.payment))} • ${escapeHtml(p.status)}</div>
          </div>
        </div>
      `;
    });
  }

  if (matchedMaterials.length > 0) {
    html += `<div class="search-section-title">Material Orders (${matchedMaterials.length})</div>`;
    matchedMaterials.forEach(m => {
      html += `
        <div class="search-result-item" data-type="material" data-id="${escapeHtml(m.id)}">
          <span class="material-icons-round" style="color:var(--accent-green)">shopping_cart</span>
          <div style="flex:1; min-width:0;">
            <div style="font-weight:600; color:var(--text-primary);">${escapeHtml(m.materialItem)}</div>
            <div style="font-size:0.75rem; color:var(--text-secondary);">${escapeHtml(m.customerName)} • ${escapeHtml(formatCurrency(m.totalPrice))} • ${escapeHtml(m.orderStatus)}</div>
          </div>
        </div>
      `;
    });
  }

  if (matchedCustomers.length > 0) {
    html += `<div class="search-section-title">Customers (${matchedCustomers.length})</div>`;
    matchedCustomers.forEach(c => {
      html += `
        <div class="search-result-item" data-type="customer" data-id="${escapeHtml(c.id)}">
          <span class="material-icons-round" style="color:var(--accent-blue)">person</span>
          <div style="flex:1; min-width:0;">
            <div style="font-weight:600; color:var(--text-primary);">${escapeHtml(c.name)}</div>
            <div style="font-size:0.75rem; color:var(--text-secondary);">${escapeHtml(c.phone || 'No phone')}</div>
          </div>
        </div>
      `;
    });
  }

  resultsContainer.innerHTML = html;
  resultsContainer.classList.remove('hidden');

  resultsContainer.querySelectorAll('.search-result-item').forEach(item => {
    item.addEventListener('click', () => {
      const type = item.dataset.type;
      resultsContainer.classList.add('hidden');
      document.getElementById('global-search').value = '';

      if (type === 'project') navigate('projects');
      else if (type === 'material') navigate('materials');
      else if (type === 'customer') navigate('customers');
    });
  });
}

/**
 * Setup Notifications & Pending Deadlines with Mutual Closing
 */
function setupNotifications() {
  const notifBtn = document.getElementById('btn-notifications');
  const notifDot = document.getElementById('notification-dot');
  if (!notifBtn) return;

  let notifDropdown = document.getElementById('notifications-dropdown');
  if (!notifDropdown) {
    notifDropdown = document.createElement('div');
    notifDropdown.id = 'notifications-dropdown';
    notifDropdown.className = 'notifications-dropdown hidden';
    notifBtn.parentElement.appendChild(notifDropdown);
  }

  refreshNotifications(notifDot, notifDropdown);

  if (isAlreadyBound(notifBtn, 'notifBound')) return;

  notifBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!isAdmin()) return;

    // Close search dropdown immediately
    document.getElementById('global-search-results')?.classList.add('hidden');

    const isHidden = notifDropdown.classList.contains('hidden');
    if (isHidden) {
      notifDropdown.classList.remove('hidden');
      refreshNotifications(notifDot, notifDropdown);
    } else {
      notifDropdown.classList.add('hidden');
    }
  });

  // Universal outside-click dismiss for notifications and search
  document.addEventListener('click', (e) => {
    const notif = document.getElementById('notifications-dropdown');
    const btn = document.getElementById('btn-notifications');
    const searchDropdown = document.getElementById('global-search-results');
    const searchContainer = document.querySelector('.topbar-search');

    if (notif && !notif.classList.contains('hidden')) {
      if (!btn?.contains(e.target) && !notif.contains(e.target)) {
        notif.classList.add('hidden');
      }
    }

    if (searchDropdown && !searchDropdown.classList.contains('hidden')) {
      if (!searchContainer?.contains(e.target)) {
        searchDropdown.classList.add('hidden');
      }
    }
  });
}

async function refreshNotifications(dot, dropdown) {
  if (!isAdmin()) {
    if (dot) dot.style.display = 'none';
    if (dropdown) dropdown.innerHTML = '';
    return;
  }
  if (!dropdown) return;
  try {
    const projects = await getAll('projectOrders');

    const waitingForMaterial = projects.filter(p => p.status === 'waiting');
    const pendingPayment = projects.filter(p => parseFloat(p.pending) > 0);
    const inAssembly = projects.filter(p => p.status === 'in-assembly');

    const totalNotifications = waitingForMaterial.length + (pendingPayment.length > 0 ? 1 : 0);

    if (dot) {
      dot.style.display = totalNotifications > 0 ? 'block' : 'none';
    }

    let itemsHtml = `
      <div class="notifications-header">
        <div style="display:flex; align-items:center; gap:8px;">
          <h3>Notifications & Alerts</h3>
          <span class="badge" style="background:var(--accent-purple); color:white; font-size:0.75rem; padding:2px 8px; border-radius:12px;">${totalNotifications} alerts</span>
        </div>
        <button id="btn-close-notif-panel" title="Close Panel" style="background:none; border:none; color:var(--text-secondary); cursor:pointer; padding:4px; display:flex; align-items:center; border-radius:var(--radius-sm);">
          <span class="material-icons-round" style="font-size:20px;">close</span>
        </button>
      </div>
      <div class="notifications-list">
    `;

    if (waitingForMaterial.length > 0) {
      itemsHtml += `
        <div class="notification-item warning" id="notif-waiting-materials" style="cursor:pointer">
          <span class="material-icons-round" style="color:var(--accent-orange)">pending_actions</span>
          <div>
            <div style="font-weight:600; font-size:0.85rem;">${waitingForMaterial.length} Orders Waiting for Materials</div>
            <div style="font-size:0.75rem; color:var(--text-secondary);">Needs procurement from Rajindra Electronics</div>
          </div>
        </div>
      `;
    }

    if (pendingPayment.length > 0) {
      const totalPendingSum = pendingPayment.reduce((sum, p) => sum + (parseFloat(p.pending) || 0), 0);
      itemsHtml += `
        <div class="notification-item info" id="notif-pending-payments" style="cursor:pointer">
          <span class="material-icons-round" style="color:var(--accent-blue)">account_balance_wallet</span>
          <div>
            <div style="font-weight:600; font-size:0.85rem;">Pending Payments: ${formatCurrency(totalPendingSum)}</div>
            <div style="font-size:0.75rem; color:var(--text-secondary);">${pendingPayment.length} clients have balance remaining</div>
          </div>
        </div>
      `;
    }

    if (inAssembly.length > 0) {
      itemsHtml += `
        <div class="notification-item success" id="notif-in-assembly" style="cursor:pointer">
          <span class="material-icons-round" style="color:var(--accent-green)">build</span>
          <div>
            <div style="font-weight:600; font-size:0.85rem;">${inAssembly.length} Orders in Assembly</div>
            <div style="font-size:0.75rem; color:var(--text-secondary);">Currently being built and tested</div>
          </div>
        </div>
      `;
    }

    if (totalNotifications === 0 && inAssembly.length === 0) {
      itemsHtml += `
        <div style="padding: 24px; text-align: center; color: var(--text-tertiary); font-size: 0.85rem;">
          <span class="material-icons-round" style="font-size: 32px; display:block; margin-bottom: 8px; opacity:0.5;">check_circle</span>
          All caught up! No urgent alerts.
        </div>
      `;
    }

    itemsHtml += `</div>`;
    dropdown.innerHTML = itemsHtml;

    document.getElementById('btn-close-notif-panel')?.addEventListener('click', (e) => {
      e.stopPropagation();
      dropdown.classList.add('hidden');
    });

    document.getElementById('notif-waiting-materials')?.addEventListener('click', () => {
      dropdown.classList.add('hidden');
      navigate('projects');
    });

    document.getElementById('notif-pending-payments')?.addEventListener('click', () => {
      dropdown.classList.add('hidden');
      navigate('projects');
    });

    document.getElementById('notif-in-assembly')?.addEventListener('click', () => {
      dropdown.classList.add('hidden');
      navigate('projects');
    });

  } catch (err) {
    console.warn('Error refreshing notifications:', err);
  }
}

/**
 * Setup Sidebar Mobile Toggle
 */
function setupSidebarToggle() {
  const toggleBtn = document.getElementById('sidebar-toggle');
  const sidebar = document.getElementById('sidebar');
  const backdrop = document.getElementById('sidebar-backdrop');

  if (backdrop) {
    backdrop.addEventListener('click', () => {
      sidebar?.classList.remove('open');
      backdrop.classList.remove('active');
    });
  }

  const closeBtn = document.getElementById('sidebar-close-btn');
  if (closeBtn) {
    closeBtn.addEventListener('click', () => {
      sidebar?.classList.remove('open');
      backdrop?.classList.remove('active');
    });
  }

  if (toggleBtn && sidebar) {
    toggleBtn.addEventListener('click', () => {
      const isOpen = sidebar.classList.toggle('open');
      backdrop?.classList.toggle('active', isOpen);
    });
  }
}

/**
 * Setup Global Keyboard Shortcuts
 */
function setupKeyboardShortcuts() {
  if (isAlreadyBound(document.body, 'kbdBound')) return;
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'k') {
      e.preventDefault();
      if (!isAdmin()) return;
      const search = document.getElementById('global-search');
      if (search) {
        search.focus();
        search.select();
      }
    }

    if (e.key === 'Escape') {
      const search = document.getElementById('global-search');
      if (search) search.blur();

      const overlay = document.getElementById('modal-overlay');
      if (overlay && !overlay.classList.contains('hidden')) {
        closeModalOverlay();
      }

      const searchDropdown = document.getElementById('global-search-results');
      if (searchDropdown) searchDropdown.classList.add('hidden');

      const notifDropdown = document.getElementById('notifications-dropdown');
      if (notifDropdown) notifDropdown.classList.add('hidden');
    }
  });
}
