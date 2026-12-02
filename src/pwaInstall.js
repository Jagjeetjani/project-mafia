// @ts-check
/**
 * Project Mafia PWA Installation & Standalone Experience Controller
 * Supports Android Chromium (`beforeinstallprompt` / `appinstalled` / Chrome menu fallback),
 * iOS Safari (`Share -> Add to Home Screen` & standalone detection), and Desktop browsers.
 */
import { showToast, escapeHtml, isAlreadyBound } from './utils.js';

export const PWA_BANNER_DISMISSED_KEY = 'pm_pwa_install_banner_dismissed';
export const PWA_APP_BASE_PATH = '/project-mafia/';
export const CHROME_INSTALL_HINT = 'Chrome menu → Install app / Add to Home screen';
export const IOS_INSTALL_HINT = 'Share → Add to Home Screen';

/** @type {any} */
let deferredInstallPrompt = null;
let appInstalled = false;
let initialized = false;
let standaloneChangeBound = false;

function readBannerDismissed() {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(PWA_BANNER_DISMISSED_KEY) === '1';
  } catch {
    return false;
  }
}

function writeBannerDismissed(dismissed) {
  try {
    if (typeof localStorage !== 'undefined') {
      if (dismissed) {
        localStorage.setItem(PWA_BANNER_DISMISSED_KEY, '1');
      } else {
        localStorage.removeItem(PWA_BANNER_DISMISSED_KEY);
      }
    }
  } catch {
    // Ignore restricted private-mode storage
  }
}

/**
 * Detect whether the app is currently running as an installed standalone PWA.
 * @param {any} [win]
 * @returns {boolean}
 */
export function isStandaloneMode(win = typeof window !== 'undefined' ? window : null) {
  if (!win) return false;
  try {
    if (typeof win.matchMedia === 'function') {
      if (win.matchMedia('(display-mode: standalone)').matches) return true;
      if (win.matchMedia('(display-mode: fullscreen)').matches) return true;
    }
    if (win.navigator && win.navigator.standalone === true) return true;
    if (win.document && typeof win.document.referrer === 'string' && win.document.referrer.startsWith('android-app://')) {
      return true;
    }
  } catch {
    // Ignore restricted media/referrer access
  }
  return false;
}

/**
 * Detect iOS / Android / Desktop browser capabilities for tailored unobtrusive install guidance.
 * Handles iPhone, iPad, iPod, and iPadOS desktop-class Safari (`Macintosh` + `maxTouchPoints > 1`).
 * @param {any} [nav]
 * @returns {{ isIos: boolean, isIosSafari: boolean, isAndroid: boolean, isMobile: boolean }}
 */
export function detectInstallPlatform(nav = typeof navigator !== 'undefined' ? navigator : null) {
  if (!nav) {
    return { isIos: false, isIosSafari: false, isAndroid: false, isMobile: false };
  }
  const ua = String(nav.userAgent || '');
  const platform = String(nav.platform || '');
  const maxTouchPoints = Number(nav.maxTouchPoints || 0);

  const isIos =
    /(iphone|ipad|ipod)/i.test(ua) ||
    (/macintosh/i.test(ua) && maxTouchPoints > 1) ||
    (/macintel/i.test(platform) && maxTouchPoints > 1);
  const isIosAltBrowser = /(crios|fxios|edgios|opios)/i.test(ua);
  const isIosSafari = isIos && !isIosAltBrowser;
  const isAndroid = /android/i.test(ua);
  const isMobile = isIos || isAndroid || /mobile/i.test(ua);

  return { isIos, isIosSafari, isAndroid, isMobile };
}

/**
 * Resolve current PWA installation UI state cleanly without triggering automatic native prompts.
 * @param {{ win?: any, nav?: any }} [opts]
 */
export function getInstallUiState(opts = {}) {
  const win = opts.win ?? (typeof window !== 'undefined' ? window : null);
  const nav = opts.nav ?? (win?.navigator || (typeof navigator !== 'undefined' ? navigator : null));
  const standalone = isStandaloneMode(win);
  const platform = detectInstallPlatform(nav);
  const hasDeferredPrompt = Boolean(deferredInstallPrompt);
  const bannerDismissed = readBannerDismissed();

  if (standalone || appInstalled) {
    return {
      standalone,
      installed: true,
      hasDeferredPrompt: false,
      platform,
      visible: false,
      showBanner: false,
      showTopbarButton: false,
      mode: /** @type {'installed'|'prompt'|'ios'|'manual'} */ ('installed'),
      buttonLabel: 'Installed',
      bannerTitle: 'Project Mafia Installed',
      bannerText: '',
      loginHint: ''
    };
  }

  if (hasDeferredPrompt) {
    return {
      standalone: false,
      installed: false,
      hasDeferredPrompt: true,
      platform,
      visible: true,
      showBanner: !bannerDismissed,
      showTopbarButton: true,
      mode: /** @type {'installed'|'prompt'|'ios'|'manual'} */ ('prompt'),
      buttonLabel: 'Install App',
      bannerTitle: 'Install Project Mafia',
      bannerText: 'Install for fast standalone launch and offline workshop access.',
      loginHint: 'Ready for one-tap app installation on this device.'
    };
  }

  if (platform.isIos) {
    const iosText = platform.isIosSafari
      ? `Tap ${IOS_INSTALL_HINT} in Safari to install.`
      : `Open in Safari, then tap ${IOS_INSTALL_HINT}.`;
    return {
      standalone: false,
      installed: false,
      hasDeferredPrompt: false,
      platform,
      visible: true,
      showBanner: !bannerDismissed,
      showTopbarButton: false,
      mode: /** @type {'installed'|'prompt'|'ios'|'manual'} */ ('ios'),
      buttonLabel: 'Add to Home Screen',
      bannerTitle: 'Install on iPhone / iPad',
      bannerText: iosText,
      loginHint: iosText
    };
  }

  return {
    standalone: false,
    installed: false,
    hasDeferredPrompt: false,
    platform,
    visible: true,
    showBanner: false,
    showTopbarButton: false,
    mode: /** @type {'installed'|'prompt'|'ios'|'manual'} */ ('manual'),
    buttonLabel: 'Install App',
    bannerTitle: 'Install Project Mafia',
    bannerText: CHROME_INSTALL_HINT,
    loginHint: ''
  };
}

export function closePwaInstallGuideModal() {
  const existing = document.getElementById('pwa-install-guide-overlay');
  if (existing) existing.remove();
}

/**
 * Display a dedicated unobtrusive install guide modal above both Login and App shells.
 * @param {'ios' | 'manual'} mode
 * @param {{ isIosSafari?: boolean }} [platform]
 */
export function openPwaInstallGuideModal(mode = 'manual', platform = detectInstallPlatform()) {
  if (typeof document === 'undefined' || isStandaloneMode()) return;
  closePwaInstallGuideModal();

  const isIos = mode === 'ios';
  const title = isIos ? 'Install on iPhone / iPad' : 'Install Project Mafia App';
  const stepsHtml = isIos
    ? `
      <p class="pwa-guide-lead">
        ${platform.isIosSafari
          ? `Use Safari: <strong>${escapeHtml(IOS_INSTALL_HINT)}</strong>`
          : `Open this page in <strong>Safari</strong>, then tap <strong>${escapeHtml(IOS_INSTALL_HINT)}</strong>.`}
      </p>
      <ol class="pwa-guide-steps">
        <li>Tap the <strong>Share</strong> icon <span class="material-icons-round pwa-inline-icon">ios_share</span> in Safari's toolbar.</li>
        <li>Scroll down and tap <strong>Add to Home Screen</strong> <span class="material-icons-round pwa-inline-icon">add_box</span>.</li>
        <li>Tap <strong>Add</strong> in the top-right corner to launch Project Mafia in standalone full-screen mode.</li>
      </ol>
    `
    : `
      <p class="pwa-guide-lead">
        Use your browser menu: <strong>${escapeHtml(CHROME_INSTALL_HINT)}</strong>
      </p>
      <ol class="pwa-guide-steps">
        <li>Open <strong>Chrome menu</strong> <span class="material-icons-round pwa-inline-icon">more_vert</span> in the top-right corner (or address bar install icon on desktop).</li>
        <li>Tap <strong>Install app</strong> or <strong>Add to Home screen</strong>.</li>
        <li>Confirm <strong>Install</strong> to open Project Mafia in standalone mode with offline access.</li>
      </ol>
    `;

  const overlay = document.createElement('div');
  overlay.id = 'pwa-install-guide-overlay';
  overlay.className = 'pwa-guide-overlay';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-labelledby', 'pwa-guide-title');
  overlay.innerHTML = `
    <div class="pwa-guide-card">
      <div class="pwa-guide-header">
        <div class="pwa-guide-brand">
          <img src="./favicon.png" alt="Project Mafia" class="pwa-guide-icon" />
          <div>
            <h3 id="pwa-guide-title">${escapeHtml(title)}</h3>
            <span class="pwa-guide-sub">Project Mafia Standalone PWA</span>
          </div>
        </div>
        <button type="button" class="btn-icon pwa-guide-close" id="pwa-guide-close-btn" aria-label="Close install instructions">
          <span class="material-icons-round">close</span>
        </button>
      </div>
      <div class="pwa-guide-body">${stepsHtml}</div>
      <div class="pwa-guide-footer">
        <button type="button" class="btn-primary pwa-guide-done" id="pwa-guide-done-btn">Got it</button>
      </div>
    </div>
  `;

  document.body.appendChild(overlay);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) closePwaInstallGuideModal();
  });
  document.getElementById('pwa-guide-close-btn')?.addEventListener('click', closePwaInstallGuideModal);
  document.getElementById('pwa-guide-done-btn')?.addEventListener('click', closePwaInstallGuideModal);
}

/**
 * Synchronize DOM install controls across Login screen, Sidebar, Topbar, and Mobile Banner.
 */
export function syncPwaInstallUi() {
  if (typeof document === 'undefined') return getInstallUiState();
  const state = getInstallUiState();

  document.documentElement.dataset.pwaStandalone = String(state.standalone);
  document.documentElement.dataset.pwaInstalled = String(state.installed);

  const sidebarBtn = document.getElementById('btn-sidebar-install-app');
  const sidebarLabel = document.getElementById('btn-sidebar-install-label');
  if (sidebarBtn) {
    sidebarBtn.classList.toggle('hidden', !state.visible);
    if (sidebarLabel) sidebarLabel.textContent = state.buttonLabel;
  }

  const topbarBtn = document.getElementById('btn-topbar-install-app');
  if (topbarBtn) {
    topbarBtn.classList.toggle('hidden', !(state.visible && state.showTopbarButton));
  }

  const loginSlot = document.getElementById('pwa-login-install-slot');
  const loginBtn = document.getElementById('btn-login-install-app');
  const loginLabel = document.getElementById('btn-login-install-label');
  const loginHint = document.getElementById('pwa-login-install-hint');
  if (loginSlot) {
    loginSlot.classList.toggle('hidden', !state.visible);
    if (loginLabel) loginLabel.textContent = state.buttonLabel;
    if (loginHint) {
      loginHint.textContent = state.loginHint;
      loginHint.classList.toggle('hidden', !state.loginHint);
    }
    if (loginBtn && !isAlreadyBound(loginBtn, 'pwaInstallClickBound')) {
      loginBtn.addEventListener('click', () => {
        triggerPwaInstall();
      });
    }
  }

  const banner = document.getElementById('pwa-install-banner');
  const bannerTitle = document.getElementById('pwa-banner-title');
  const bannerText = document.getElementById('pwa-banner-text');
  const bannerActionBtn = document.getElementById('pwa-banner-install-btn');
  if (banner) {
    banner.classList.toggle('hidden', !state.showBanner);
    if (bannerTitle) bannerTitle.textContent = state.bannerTitle;
    if (bannerText) bannerText.textContent = state.bannerText;
    if (bannerActionBtn) {
      bannerActionBtn.textContent = state.mode === 'ios' ? 'How to Install' : 'Install App';
    }
  }

  return state;
}

/**
 * Handle an explicit user click on any Install App control.
 * Never prompts automatically without a user gesture.
 */
export async function triggerPwaInstall() {
  const state = getInstallUiState();
  if (!state.visible) {
    syncPwaInstallUi();
    return { outcome: 'already_installed', mode: state.mode };
  }

  if (deferredInstallPrompt) {
    const promptEvent = deferredInstallPrompt;
    deferredInstallPrompt = null;
    try {
      const promptFn = promptEvent?.['prompt'];
      if (typeof promptFn !== 'function') {
        throw new Error('Deferred install prompt missing callable prompt method');
      }
      await promptFn.call(promptEvent);
      const choice = await promptEvent.userChoice;
      const outcome = choice?.outcome === 'accepted' ? 'accepted' : 'dismissed';
      if (outcome === 'accepted') {
        appInstalled = true;
      }
      syncPwaInstallUi();
      return { outcome, mode: 'prompt' };
    } catch (err) {
      console.warn('PWA native install prompt failed:', /** @type {any} */ (err)?.message || err);
      syncPwaInstallUi();
      openPwaInstallGuideModal('manual', state.platform);
      return { outcome: 'instructions_shown', mode: 'manual' };
    }
  }

  const fallbackMode = state.mode === 'ios' ? 'ios' : 'manual';
  openPwaInstallGuideModal(fallbackMode, state.platform);
  return { outcome: 'instructions_shown', mode: fallbackMode };
}

export function dismissPwaInstallBanner() {
  writeBannerDismissed(true);
  syncPwaInstallUi();
}

/**
 * Initialize PWA installation event listeners (`beforeinstallprompt`, `appinstalled`, standalone mode)
 * and bind interactive shell buttons safely once per session.
 */
export function initPwaInstall() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  if (!initialized) {
    initialized = true;

    window.addEventListener('beforeinstallprompt', (event) => {
      event.preventDefault();
      deferredInstallPrompt = event;
      appInstalled = false;
      writeBannerDismissed(false);
      syncPwaInstallUi();
    });

    window.addEventListener('appinstalled', () => {
      deferredInstallPrompt = null;
      appInstalled = true;
      closePwaInstallGuideModal();
      syncPwaInstallUi();
      if (document.getElementById('toast-container')) {
        showToast('Project Mafia installed! Open anytime from your Home Screen.', 'success');
      }
    });

    if (!standaloneChangeBound && typeof window.matchMedia === 'function') {
      standaloneChangeBound = true;
      const mql = window.matchMedia('(display-mode: standalone)');
      mql.addEventListener?.('change', () => {
        if (isStandaloneMode()) {
          closePwaInstallGuideModal();
        }
        syncPwaInstallUi();
      });
    }

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closePwaInstallGuideModal();
    });
  }

  const sidebarBtn = document.getElementById('btn-sidebar-install-app');
  if (sidebarBtn && !isAlreadyBound(sidebarBtn, 'pwaInstallClickBound')) {
    sidebarBtn.addEventListener('click', () => {
      triggerPwaInstall();
    });
  }

  const topbarBtn = document.getElementById('btn-topbar-install-app');
  if (topbarBtn && !isAlreadyBound(topbarBtn, 'pwaInstallClickBound')) {
    topbarBtn.addEventListener('click', () => {
      triggerPwaInstall();
    });
  }

  const bannerActionBtn = document.getElementById('pwa-banner-install-btn');
  if (bannerActionBtn && !isAlreadyBound(bannerActionBtn, 'pwaInstallClickBound')) {
    bannerActionBtn.addEventListener('click', () => {
      triggerPwaInstall();
    });
  }

  const bannerDismissBtn = document.getElementById('pwa-banner-dismiss-btn');
  if (bannerDismissBtn && !isAlreadyBound(bannerDismissBtn, 'pwaInstallClickBound')) {
    bannerDismissBtn.addEventListener('click', () => {
      dismissPwaInstallBanner();
    });
  }

  syncPwaInstallUi();
}

export function resetPwaInstallStateForTests() {
  deferredInstallPrompt = null;
  appInstalled = false;
  closePwaInstallGuideModal();
  writeBannerDismissed(false);
}
