import { defineConfig } from 'vite';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/**
 * Generates a build-stamped dist/sw.js containing the exact hashed JS/CSS chunks
 * and PWA assets so offline navigation works across all lazy routes and old caches purge automatically.
 */
function serviceWorkerManifestPlugin() {
  let outDir = 'dist';
  return {
    name: 'pm-sw-manifest',
    apply: 'build',
    configResolved(config) {
      outDir = config.build.outDir || 'dist';
    },
    closeBundle() {
      const absOutDir = path.resolve(outDir);
      const swPath = path.join(absOutDir, 'sw.js');
      if (!fs.existsSync(swPath)) return;

      const files = [];
      const walk = (dir) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            walk(full);
          } else {
            const rel = './' + path.relative(absOutDir, full).replace(/\\/g, '/');
            if (rel !== './sw.js' && !rel.endsWith('.map')) {
              files.push({ rel, full });
            }
          }
        }
      };
      walk(absOutDir);
      files.sort((a, b) => a.rel.localeCompare(b.rel));

      const hasher = crypto.createHash('sha256');
      for (const f of files) {
        hasher.update(f.rel);
        hasher.update(fs.readFileSync(f.full));
      }
      const buildHash = hasher.digest('hex').slice(0, 10);
      const precacheList = ['./', ...files.map((f) => f.rel)];

      let swSource = fs.readFileSync(swPath, 'utf8');
      swSource = swSource
        .replace(/const BUILD_VERSION = '[^']*';/, `const BUILD_VERSION = '${buildHash}';`)
        .replace(/const PRECACHE_ASSETS = \[[\s\S]*?\];/, `const PRECACHE_ASSETS = ${JSON.stringify(precacheList, null, 2)};`);
      fs.writeFileSync(swPath, swSource, 'utf8');
    }
  };
}

// https://vitejs.dev/config/
export default defineConfig({
  base: './',
  plugins: [serviceWorkerManifestPlugin()],
  server: {
    host: true,
    port: 5173,
  },
  build: {
    chunkSizeWarningLimit: 500,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('firebase')) {
            return 'vendor-firebase';
          }
          if (id.includes('chart.js') || id.includes('@kurkle')) {
            return 'vendor-chart';
          }
          if (id.includes('idb')) {
            return 'vendor-idb';
          }
          if (id.includes('catalog.json')) {
            return 'catalog-data';
          }
          if (id.includes('projectRecipes')) {
            return 'recipe-data';
          }
          if (id.includes('seedData')) {
            return 'seed-data';
          }
        },
      },
    },
  },
});
