import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

function readPngDimensions(filePath) {
  const buf = fs.readFileSync(filePath);
  const pngMagic = '89504e470d0a1a0a';
  expect(buf.subarray(0, 8).toString('hex')).toBe(pngMagic);
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
    bytes: buf.length
  };
}

describe('Phase 4 — PWA Manifest, Image Formats & Asset Cleanup', () => {
  it('uses genuine optimized PNG icons matching manifest dimensions and genuine JPEG payment QR', () => {
    const manifest = JSON.parse(fs.readFileSync(path.resolve('public/manifest.json'), 'utf8'));
    expect(Array.isArray(manifest.icons)).toBe(true);
    expect(manifest.icons.length).toBeGreaterThanOrEqual(2);

    const logo = readPngDimensions(path.resolve('public/logo.png'));
    const maskableLogo = readPngDimensions(path.resolve('public/logo-maskable.png'));
    const favicon = readPngDimensions(path.resolve('public/favicon.png'));
    const appleIcon = readPngDimensions(path.resolve('public/apple-touch-icon.png'));

    expect(logo.width).toBe(512);
    expect(logo.height).toBe(512);
    expect(logo.bytes).toBeLessThan(250_000);

    expect(maskableLogo.width).toBe(512);
    expect(maskableLogo.height).toBe(512);

    expect(favicon.width).toBe(192);
    expect(favicon.height).toBe(192);
    expect(favicon.bytes).toBeLessThan(60_000);

    expect(appleIcon.width).toBe(180);
    expect(appleIcon.height).toBe(180);
    expect(appleIcon.bytes).toBeLessThan(60_000);

    expect(manifest.name).toBe('Project Mafia');
    expect(manifest.short_name).toBe('Project Mafia');
    expect(manifest.start_url).toBe('/project-mafia/');
    expect(manifest.scope).toBe('/project-mafia/');
    expect(manifest.display).toBe('standalone');
    expect(manifest.orientation).toBe('portrait');
    expect(manifest.theme_color).toBe('#0a0e1a');
    expect(manifest.background_color).toBe('#0a0e1a');

    const logoManifest = manifest.icons.find(i => i.src === './logo.png');
    const maskableManifest = manifest.icons.find(i => i.src === './logo-maskable.png');
    const favManifest = manifest.icons.find(i => i.src === './favicon.png');
    expect(logoManifest?.sizes).toBe('512x512');
    expect(logoManifest?.type).toBe('image/png');
    expect(logoManifest?.purpose).toBe('any');
    expect(maskableManifest?.sizes).toBe('512x512');
    expect(maskableManifest?.type).toBe('image/png');
    expect(maskableManifest?.purpose).toBe('maskable');
    expect(favManifest?.sizes).toBe('192x192');
    expect(favManifest?.type).toBe('image/png');
    expect(favManifest?.purpose).toBe('any');

    // Genuine JPEG QR in public/ and zero unused template files
    const qrBuf = fs.readFileSync(path.resolve('public/payment-qr.jpg'));
    expect(qrBuf.subarray(0, 3).toString('hex')).toBe('ffd8ff');
    expect(fs.existsSync(path.resolve('public/favicon.svg'))).toBe(false);
    expect(fs.existsSync(path.resolve('public/icons.svg'))).toBe(false);
    expect(fs.existsSync(path.resolve('src/assets'))).toBe(false);

    // Zero inline base64 QR image bundled inside src/pages/invoices.js
    const invSrc = fs.readFileSync(path.resolve('src/pages/invoices.js'), 'utf8');
    expect(invSrc).not.toContain('data:image/jpeg;base64');
    expect(invSrc).toContain('./payment-qr.jpg');
  });
});

describe('Phase 4 — Service Worker Offline Navigation, Cache Invalidation & Reconnection', () => {
  function createSwRuntime({ buildVersion = 'vtest1234', precacheAssets, networkImpl }) {
    const cacheStorage = new Map();
    const handlers = {};
    const skipWaitingSpy = vi.fn(async () => {});
    const claimSpy = vi.fn(async () => {});

    const cachesMock = {
      open: async (name) => {
        if (!cacheStorage.has(name)) cacheStorage.set(name, new Map());
        const map = cacheStorage.get(name);
        return {
          addAll: async (reqs) => {
            for (const req of reqs) {
              const rawUrl = typeof req === 'string' ? req : req.url;
              const norm = new URL(rawUrl, 'https://example.github.io/pm/').href;
              const res = await networkImpl(req);
              if (!res || !res.ok) throw new Error(`Failed precache: ${norm}`);
              map.set(norm, res.clone());
            }
          },
          put: async (req, res) => {
            const rawUrl = typeof req === 'string' ? req : req.url;
            const norm = new URL(rawUrl, 'https://example.github.io/pm/').href;
            map.set(norm, res);
          },
          match: async (req, opts = {}) => {
            const rawUrl = typeof req === 'string' ? req : req.url;
            const u = new URL(rawUrl, 'https://example.github.io/pm/');
            if (opts.ignoreSearch) u.search = '';
            const exact = map.get(u.href);
            if (exact) return exact.clone();
            if (opts.ignoreSearch) {
              for (const [k, v] of map.entries()) {
                const ku = new URL(k);
                ku.search = '';
                if (ku.href === u.href) return v.clone();
              }
            }
            return undefined;
          }
        };
      },
      keys: async () => Array.from(cacheStorage.keys()),
      delete: async (name) => cacheStorage.delete(name),
      match: async (req) => {
        const rawUrl = typeof req === 'string' ? req : req.url;
        const norm = new URL(rawUrl, 'https://example.github.io/pm/').href;
        for (const map of cacheStorage.values()) {
          if (map.has(norm)) return map.get(norm).clone();
        }
        return undefined;
      }
    };

    class MockRequest {
      constructor(input, init = {}) {
        const raw = typeof input === 'string' ? input : input.url;
        this.url = new URL(raw, 'https://example.github.io/pm/').href;
        this.method = init.method || 'GET';
        this.mode = init.mode || 'cors';
        this.destination = init.destination || '';
        this.cache = init.cache || 'default';
      }
    }

    class MockResponse {
      constructor(body = '', init = {}) {
        this._body = String(body);
        this.status = init.status ?? 200;
        this.ok = this.status >= 200 && this.status < 300;
        this.type = init.type || 'basic';
        this.headers = new Map(Object.entries(init.headers || {}));
      }
      clone() {
        return new MockResponse(this._body, { status: this.status, type: this.type, headers: Object.fromEntries(this.headers) });
      }
      async text() {
        return this._body;
      }
    }

    const selfMock = {
      location: { origin: 'https://example.github.io', href: 'https://example.github.io/pm/sw.js' },
      skipWaiting: skipWaitingSpy,
      clients: { claim: claimSpy },
      addEventListener: (type, cb) => {
        handlers[type] = cb;
      }
    };

    let swSrc = fs.readFileSync(path.resolve('public/sw.js'), 'utf8');
    swSrc = swSrc
      .replace(/const BUILD_VERSION = '[^']*';/, `const BUILD_VERSION = '${buildVersion}';`)
      .replace(/const PRECACHE_ASSETS = \[[\s\S]*?\];/, `const PRECACHE_ASSETS = ${JSON.stringify(precacheAssets)};`);

    const context = {
      self: selfMock,
      caches: cachesMock,
      fetch: (req) => networkImpl(req),
      Request: MockRequest,
      Response: MockResponse,
      URL
    };
    vm.runInNewContext(swSrc, context);

    return { cacheStorage, handlers, skipWaitingSpy, claimSpy, MockRequest, MockResponse };
  }

  it('precaches all chunks cleanly, serves offline SPA navigation & lazy chunks, purges old caches, and refreshes on reconnect', async () => {
    let online = true;
    let htmlVersion = 'v1-html';
    const assetsMap = {
      'https://example.github.io/pm/': () => `<html>${htmlVersion}</html>`,
      'https://example.github.io/pm/index.html': () => `<html>${htmlVersion}</html>`,
      'https://example.github.io/pm/manifest.json': () => '{"name":"Project Mafia"}',
      'https://example.github.io/pm/logo.png': () => 'PNG',
      'https://example.github.io/pm/payment-qr.jpg': () => 'JPG',
      'https://example.github.io/pm/assets/index-aa11bb22.js': () => 'console.log("entry")',
      'https://example.github.io/pm/assets/projects-cc33dd44.js': () => 'export function renderProjectOrders(){}'
    };

    const { cacheStorage, handlers, skipWaitingSpy, claimSpy, MockRequest, MockResponse } = createSwRuntime({
      buildVersion: 'build2026a',
      precacheAssets: ['./', './index.html', './manifest.json', './logo.png', './payment-qr.jpg', './assets/index-aa11bb22.js', './assets/projects-cc33dd44.js'],
      networkImpl: async (req) => {
        if (!online) throw new TypeError('Failed to fetch (offline)');
        const url = new URL(typeof req === 'string' ? req : req.url, 'https://example.github.io/pm/');
        url.search = '';
        const gen = assetsMap[url.href];
        if (!gen) return new MockResponse('Not found', { status: 404 });
        return new MockResponse(gen(), { status: 200, type: 'basic' });
      }
    });

    // Seed stale cache from an older deployment
    cacheStorage.set('project-mafia-cache-v1', new Map([['https://example.github.io/pm/assets/index-oldchunk1.js', new MockResponse('old', { status: 200 })]]));

    // 1. Install caches everything with reload
    let installWait;
    handlers.install({ waitUntil: (p) => { installWait = p; } });
    await installWait;
    expect(skipWaitingSpy).toHaveBeenCalledTimes(1);
    expect(cacheStorage.has('project-mafia-build2026a')).toBe(true);
    expect(cacheStorage.get('project-mafia-build2026a').size).toBe(7);

    // 2. Activate deletes outdated deployment cache and preserves font/current caches
    cacheStorage.set('project-mafia-fonts-v1', new Map());
    let activateWait;
    handlers.activate({ waitUntil: (p) => { activateWait = p; } });
    await activateWait;
    expect(cacheStorage.has('project-mafia-cache-v1')).toBe(false);
    expect(cacheStorage.has('project-mafia-fonts-v1')).toBe(true);
    expect(claimSpy).toHaveBeenCalledTimes(1);

    // 3. Go offline -> navigation & lazy chunk & QR must resolve cleanly (never return Promise/error!)
    online = false;
    let navPromise;
    handlers.fetch({
      request: new MockRequest('https://example.github.io/pm/?source=pwa#projects', { mode: 'navigate', destination: 'document' }),
      respondWith: (p) => { navPromise = p; },
      waitUntil: () => {}
    });
    const navRes = await navPromise;
    expect(navRes.ok).toBe(true);
    expect(await navRes.text()).toContain('v1-html');

    let chunkPromise;
    handlers.fetch({
      request: new MockRequest('https://example.github.io/pm/assets/projects-cc33dd44.js'),
      respondWith: (p) => { chunkPromise = p; },
      waitUntil: () => {}
    });
    const chunkRes = await chunkPromise;
    expect(chunkRes.ok).toBe(true);
    expect(await chunkRes.text()).toContain('renderProjectOrders');

    let qrPromise;
    handlers.fetch({
      request: new MockRequest('https://example.github.io/pm/payment-qr.jpg'),
      respondWith: (p) => { qrPromise = p; },
      waitUntil: () => {}
    });
    const qrRes = await qrPromise;
    expect(qrRes.ok).toBe(true);

    // 4. Firebase & Identity APIs MUST NOT be intercepted
    let respondedToFirebase = false;
    handlers.fetch({
      request: new MockRequest('https://project-mafia-d940c-default-rtdb.asia-southeast1.firebasedatabase.app/projectOrders.json'),
      respondWith: () => { respondedToFirebase = true; },
      waitUntil: () => {}
    });
    expect(respondedToFirebase).toBe(false);

    // 5. Reconnect online -> navigation gets updated HTML and refreshes cache
    online = true;
    htmlVersion = 'v2-html';
    let reconnectNavPromise;
    handlers.fetch({
      request: new MockRequest('https://example.github.io/pm/', { mode: 'navigate', destination: 'document' }),
      respondWith: (p) => { reconnectNavPromise = p; },
      waitUntil: () => {}
    });
    const reconnectRes = await reconnectNavPromise;
    expect(await reconnectRes.text()).toContain('v2-html');
    // Offline again right after reconnect should serve updated v2-html
    online = false;
    let offlineV2Promise;
    handlers.fetch({
      request: new MockRequest('https://example.github.io/pm/', { mode: 'navigate', destination: 'document' }),
      respondWith: (p) => { offlineV2Promise = p; },
      waitUntil: () => {}
    });
    expect(await (await offlineV2Promise).text()).toContain('v2-html');
  });
});

describe('Phase 4 — Code Splitting, Lazy Catalog & CI Pipeline Integrity', () => {
  it('uses dynamic imports in main.js & lazy-loads catalog/recipes in db.js without static entry bloat', () => {
    const mainSrc = fs.readFileSync(path.resolve('src/main.js'), 'utf8');
    expect(mainSrc).not.toMatch(/^import .*from '\.\/pages\//m);
    expect(mainSrc).not.toMatch(/^import .*from '\.\/seedData\.js'/m);
    expect(mainSrc).toContain("import('./pages/dashboard.js')");
    expect(mainSrc).toContain("import('./pages/projects.js')");
    expect(mainSrc).toContain("import('./pages/login.js')");

    const dbSrc = fs.readFileSync(path.resolve('src/db.js'), 'utf8');
    expect(dbSrc).not.toMatch(/^import .*from '\.\/data\/catalog\.json'/m);
    expect(dbSrc).not.toMatch(/^import .*from '\.\/data\/projectRecipes\.js'/m);
    expect(dbSrc).toContain("import('./data/catalog.json')");
    expect(dbSrc).toContain("import('./data/projectRecipes.js')");

    // Built dist checks when production build is present
    if (fs.existsSync(path.resolve('dist/index.html')) && fs.existsSync(path.resolve('dist/sw.js'))) {
      const distAssets = fs.readdirSync(path.resolve('dist/assets'));
      const entryJs = distAssets.find(f => /^index-.*\.js$/.test(f));
      expect(entryJs).toBeTruthy();
      const entrySizeBytes = fs.statSync(path.resolve('dist/assets', entryJs)).size;
      expect(entrySizeBytes).toBeLessThan(150_000); // Down from 606,160 B

      const distHtml = fs.readFileSync(path.resolve('dist/index.html'), 'utf8');
      expect(distHtml).not.toContain('vendor-chart');
      expect(distHtml).not.toContain('catalog-data');
      expect(distHtml).not.toContain('seed-data');
    }
  });

  it('enforces lint, typecheck, tests, dependency audit, build verification & non-PR deploy guard in GitHub Actions', () => {
    const yml = fs.readFileSync(path.resolve('.github/workflows/deploy.yml'), 'utf8');
    expect(yml).toContain('npm ci');
    expect(yml).toContain('npm run lint');
    expect(yml).toContain('npm run typecheck');
    expect(yml).toContain('npm test');
    expect(yml).toContain('npm run audit:ci');
    expect(yml).toContain('npm run build');
    expect(yml).toContain('npm run verify:build');
    expect(yml).toContain('needs: [quality-and-security, build-and-verify]');
    expect(yml).toContain("github.event_name != 'pull_request'");
    expect(yml).toContain('cancel-in-progress: false');

    // Zero @ts-nocheck suppressions across src/
    const walk = (dir) => {
      let out = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out = out.concat(walk(full));
        else if (entry.name.endsWith('.js')) out.push(full);
      }
      return out;
    };
    for (const file of walk(path.resolve('src'))) {
      const txt = fs.readFileSync(file, 'utf8');
      expect(txt).not.toContain('@ts-nocheck');
    }
  });
});
