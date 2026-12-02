import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

vi.mock('../src/firebase.js', () => ({
  initFirebase: vi.fn(),
  initFirebaseAuth: vi.fn(),
  ensureAuthPersistence: vi.fn(async () => ({})),
  waitForInitialAuthUser: vi.fn(async () => null),
  getCurrentFirebaseAuthUser: vi.fn(() => null),
  subscribeAuthState: vi.fn(() => () => {}),
  firebaseRegisterEmailPassword: vi.fn(),
  firebaseSignInEmailPassword: vi.fn(),
  firebaseSignInWithGoogle: vi.fn(),
  firebaseConsumeRedirectResult: vi.fn(async () => ({ user: null, error: null, hadPendingRedirect: false })),
  firebaseSignOut: vi.fn(async () => {}),
  firebaseSendEmailVerification: vi.fn(async () => true),
  firebaseSendPasswordReset: vi.fn(async () => {}),
  firebaseDeleteCurrentAuthUser: vi.fn(async () => {}),
  hasUsernameResolverEndpoint: vi.fn(() => false),
  resolveUsernameEmailViaBackend: vi.fn(async () => ({ configured: false, email: '' })),
  cloudGetPath: vi.fn(async () => null),
  cloudSetPath: vi.fn(async () => {}),
  cloudUpdatePaths: vi.fn(async () => ({})),
  subscribeToPath: vi.fn(() => () => {}),
  unsubscribeAllPaths: vi.fn(),
  unsubscribeAllStores: vi.fn(),
  isCloudConnected: vi.fn(() => true),
  cloudSave: vi.fn(async () => {}),
  cloudDelete: vi.fn(async () => {}),
  cloudBulkSave: vi.fn(async () => {}),
  cloudGetAll: vi.fn(async () => []),
  cloudGetById: vi.fn(async () => null),
  cloudClear: vi.fn(async () => {}),
  subscribeToStore: vi.fn(() => () => {}),
  CLOUD_STORES: [
    'projectOrders', 'materialOrders', 'porterBatches', 'customers',
    'invoices', 'projectTemplates', 'catalog', 'teamMembers',
    'workTasks', 'assignmentOrders', 'staffExpenses'
  ]
}));

import {
  initPwaInstall,
  syncPwaInstallUi,
  triggerPwaInstall,
  dismissPwaInstallBanner,
  isStandaloneMode,
  detectInstallPlatform,
  getInstallUiState,
  resetPwaInstallStateForTests,
  CHROME_INSTALL_HINT,
  IOS_INSTALL_HINT
} from '../src/pwaInstall.js';
import { renderLoginPage, initLoginPage } from '../src/pages/login.js';

function mountAppShellDom() {
  document.body.innerHTML = `
    <div id="login-overlay-root" class="hidden"></div>
    <div id="app">
      <div class="sidebar-footer">
        <button type="button" id="btn-sidebar-install-app" class="btn-install-sidebar hidden">
          <span class="material-icons-round">install_mobile</span>
          <span id="btn-sidebar-install-label">Install App</span>
        </button>
      </div>
      <div class="topbar-actions">
        <button type="button" class="btn-install-topbar hidden" id="btn-topbar-install-app">Install App</button>
      </div>
      <div id="pwa-install-banner" class="pwa-install-banner hidden">
        <strong id="pwa-banner-title"></strong>
        <span id="pwa-banner-text"></span>
        <button type="button" id="pwa-banner-install-btn">Install App</button>
        <button type="button" id="pwa-banner-dismiss-btn">Close</button>
      </div>
    </div>
    <div id="toast-container"></div>
  `;
}

function stubBrowserEnv({ userAgent = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36', maxTouchPoints = 5, standaloneMedia = false, iosStandalone = false } = {}) {
  Object.defineProperty(window.navigator, 'userAgent', { value: userAgent, configurable: true });
  Object.defineProperty(window.navigator, 'maxTouchPoints', { value: maxTouchPoints, configurable: true });
  Object.defineProperty(window.navigator, 'standalone', { value: iosStandalone, configurable: true });
  window.matchMedia = vi.fn((query) => ({
    matches: query.includes('standalone') ? standaloneMedia : false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn()
  }));
}

describe('Phase 8 — Android & iOS PWA Installation Support', () => {
  beforeEach(() => {
    localStorage.clear();
    resetPwaInstallStateForTests();
    stubBrowserEnv();
    mountAppShellDom();
    initPwaInstall();
  });

  afterEach(() => {
    resetPwaInstallStateForTests();
    vi.restoreAllMocks();
  });

  it('configures index.html Apple/Android meta tags, maskable icon, manifest subpath, and 404 redirect cleanly', () => {
    const html = fs.readFileSync(path.resolve('index.html'), 'utf8');
    expect(html).toContain('<link rel="manifest" type="application/manifest+json" href="./manifest.json" />');
    expect(html).toContain('<meta name="apple-mobile-web-app-capable" content="yes" />');
    expect(html).toContain('<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />');
    expect(html).toContain('<meta name="apple-mobile-web-app-title" content="Project Mafia" />');
    expect(html).toContain('<link rel="apple-touch-icon" sizes="180x180" href="./apple-touch-icon.png" />');
    expect(html).toContain('<meta name="mobile-web-app-capable" content="yes" />');

    const fallbackHtml = fs.readFileSync(path.resolve('public/404.html'), 'utf8');
    expect(fallbackHtml).toContain('/project-mafia/');
  });

  it('captures beforeinstallprompt without auto-prompting, prompts only on tap, and hides install UI after appinstalled', async () => {
    const promptSpy = vi.fn(async () => {});
    const evt = new Event('beforeinstallprompt', { cancelable: true });
    Object.defineProperty(evt, 'prompt', { value: promptSpy });
    Object.defineProperty(evt, 'userChoice', { value: Promise.resolve({ outcome: 'dismissed', platform: 'web' }) });

    window.dispatchEvent(evt);
    expect(evt.defaultPrevented).toBe(true);
    // Must NEVER auto-call prompt without user gesture
    expect(promptSpy).not.toHaveBeenCalled();

    const sidebarBtn = document.getElementById('btn-sidebar-install-app');
    const topbarBtn = document.getElementById('btn-topbar-install-app');
    const banner = document.getElementById('pwa-install-banner');
    expect(sidebarBtn.classList.contains('hidden')).toBe(false);
    expect(topbarBtn.classList.contains('hidden')).toBe(false);
    expect(banner.classList.contains('hidden')).toBe(false);

    // Clicking banner dismiss hides banner while keeping sidebar install button unobtrusively available
    document.getElementById('pwa-banner-dismiss-btn').click();
    expect(banner.classList.contains('hidden')).toBe(true);
    expect(sidebarBtn.classList.contains('hidden')).toBe(false);

    // Direct dismiss helper persists cleanly and resets on next fresh beforeinstallprompt
    localStorage.clear();
    syncPwaInstallUi();
    expect(banner.classList.contains('hidden')).toBe(false);
    dismissPwaInstallBanner();
    expect(banner.classList.contains('hidden')).toBe(true);

    // Triggering on tap invokes the deferred native prompt once
    const tapRes = await triggerPwaInstall();
    expect(promptSpy).toHaveBeenCalledTimes(1);
    expect(tapRes.outcome).toBe('dismissed');

    // Re-capture and test appinstalled hiding everything cleanly
    const evt2 = new Event('beforeinstallprompt', { cancelable: true });
    Object.defineProperty(evt2, 'prompt', { value: vi.fn(async () => {}) });
    Object.defineProperty(evt2, 'userChoice', { value: Promise.resolve({ outcome: 'accepted', platform: 'web' }) });
    window.dispatchEvent(evt2);
    expect(banner.classList.contains('hidden')).toBe(false);

    window.dispatchEvent(new Event('appinstalled'));
    expect(sidebarBtn.classList.contains('hidden')).toBe(true);
    expect(topbarBtn.classList.contains('hidden')).toBe(true);
    expect(banner.classList.contains('hidden')).toBe(true);
    expect(document.documentElement.dataset.pwaInstalled).toBe('true');
  });

  it('shows exact Chrome manual install instructions when beforeinstallprompt is unavailable and renders Login install control', async () => {
    const loginRoot = document.getElementById('login-overlay-root');
    loginRoot.classList.remove('hidden');
    loginRoot.innerHTML = renderLoginPage(null);
    initLoginPage();

    const loginBtn = document.getElementById('btn-login-install-app');
    expect(document.getElementById('pwa-login-install-slot').classList.contains('hidden')).toBe(false);
    loginBtn.click();

    const guide = document.getElementById('pwa-install-guide-overlay');
    expect(guide).toBeTruthy();
    expect(guide.textContent).toContain(CHROME_INSTALL_HINT);
    document.getElementById('pwa-guide-done-btn').click();
    expect(document.getElementById('pwa-install-guide-overlay')).toBeNull();
  });

  it('detects iPhone/iPad Safari cleanly, provides Share -> Add to Home Screen guide, and suppresses install prompts in standalone mode', async () => {
    stubBrowserEnv({
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Mobile/15E148 Safari/604.1',
      maxTouchPoints: 5,
      iosStandalone: false,
      standaloneMedia: false
    });
    expect(detectInstallPlatform()).toEqual({ isIos: true, isIosSafari: true, isAndroid: false, isMobile: true });

    const iosState = syncPwaInstallUi();
    expect(iosState.mode).toBe('ios');
    expect(iosState.showBanner).toBe(true);
    expect(iosState.bannerText).toContain(IOS_INSTALL_HINT);

    // iPadOS desktop-class Safari detection
    stubBrowserEnv({
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Safari/605.1.15',
      maxTouchPoints: 5,
      iosStandalone: false
    });
    expect(detectInstallPlatform().isIos).toBe(true);
    expect(detectInstallPlatform().isIosSafari).toBe(true);

    await triggerPwaInstall();
    const guide = document.getElementById('pwa-install-guide-overlay');
    expect(guide?.textContent).toContain(IOS_INSTALL_HINT);

    // Once launched from iOS Home Screen (`navigator.standalone === true`), hide ALL install prompts & banner
    stubBrowserEnv({
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1',
      iosStandalone: true
    });
    expect(isStandaloneMode()).toBe(true);
    const standaloneState = syncPwaInstallUi();
    expect(standaloneState.visible).toBe(false);
    expect(standaloneState.showBanner).toBe(false);
    expect(document.getElementById('pwa-install-banner').classList.contains('hidden')).toBe(true);
    expect(document.getElementById('btn-sidebar-install-app').classList.contains('hidden')).toBe(true);

    // Android/Desktop standalone media query detection also suppresses install UI
    stubBrowserEnv({ standaloneMedia: true, iosStandalone: false });
    expect(isStandaloneMode()).toBe(true);
    expect(getInstallUiState().visible).toBe(false);
  });

  it('preserves GitHub Pages /project-mafia/ offline standalone navigation and bypasses Firebase/Auth endpoints in sw.js', async () => {
    const cacheStorage = new Map();
    const handlers = {};
    const cachesMock = {
      open: async (name) => {
        if (!cacheStorage.has(name)) cacheStorage.set(name, new Map());
        const map = cacheStorage.get(name);
        return {
          addAll: async (reqs) => {
            for (const req of reqs) {
              const norm = new URL(typeof req === 'string' ? req : req.url, 'https://jagjeetjani.github.io/project-mafia/').href;
              map.set(norm, { status: 200, ok: true, type: 'basic', text: async () => '<html>shell</html>', clone() { return this; } });
            }
          },
          put: async (req, res) => {
            const norm = new URL(typeof req === 'string' ? req : req.url, 'https://jagjeetjani.github.io/project-mafia/').href;
            map.set(norm, res);
          },
          match: async (req, opts = {}) => {
            const u = new URL(typeof req === 'string' ? req : req.url, 'https://jagjeetjani.github.io/project-mafia/');
            if (opts.ignoreSearch) u.search = '';
            return map.get(u.href)?.clone?.();
          }
        };
      },
      keys: async () => Array.from(cacheStorage.keys()),
      delete: async (k) => cacheStorage.delete(k)
    };

    const swSrc = fs.readFileSync(path.resolve('public/sw.js'), 'utf8')
      .replace(/const BUILD_VERSION = '[^']*';/, "const BUILD_VERSION = 'pwa-v8';")
      .replace(/const PRECACHE_ASSETS = \[[\s\S]*?\];/, "const PRECACHE_ASSETS = ['./', './index.html', './manifest.json', './logo-maskable.png'];");

    vm.runInNewContext(swSrc, {
      self: {
        location: { origin: 'https://jagjeetjani.github.io', href: 'https://jagjeetjani.github.io/project-mafia/sw.js' },
        skipWaiting: async () => {},
        clients: { claim: async () => {} },
        addEventListener: (t, cb) => { handlers[t] = cb; }
      },
      caches: cachesMock,
      fetch: async () => { throw new TypeError('offline'); },
      Request: class { constructor(input) { this.url = new URL(String(input), 'https://jagjeetjani.github.io/project-mafia/').href; } },
      Response: class { constructor(b, i) { this.body = b; this.status = i.status; this.ok = i.status === 200; } async text() { return this.body; } },
      URL
    });

    let waitP;
    handlers.install({ waitUntil: (p) => { waitP = p; } });
    await waitP;

    // Offline standalone start URL `/project-mafia/` resolves cached shell cleanly
    let navRespP;
    handlers.fetch({
      request: { method: 'GET', mode: 'navigate', destination: 'document', url: 'https://jagjeetjani.github.io/project-mafia/?source=pwa' },
      respondWith: (p) => { navRespP = p; },
      waitUntil: () => {}
    });
    const navResp = await navRespP;
    expect(navResp.ok).toBe(true);
    expect(await navResp.text()).toContain('shell');

    // Sensitive Firebase Auth / OAuth / App Check / RTDB / /__/auth endpoints are never intercepted
    for (const bypassUrl of [
      'https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword',
      'https://project-mafia-d940c-default-rtdb.asia-southeast1.firebasedatabase.app/users.json',
      'https://project-mafia-d940c.firebaseapp.com/__/auth/handler',
      'https://jagjeetjani.github.io/__/auth/iframe'
    ]) {
      let intercepted = false;
      handlers.fetch({
        request: { method: 'GET', mode: 'cors', destination: '', url: bypassUrl },
        respondWith: () => { intercepted = true; },
        waitUntil: () => {}
      });
      expect(intercepted).toBe(false);
    }
  });
});
