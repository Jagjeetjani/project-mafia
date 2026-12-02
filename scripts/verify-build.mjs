import fs from 'node:fs';
import path from 'node:path';

const distDir = path.resolve('dist');
const requiredFiles = [
  'index.html',
  'sw.js',
  'manifest.json',
  'logo.png',
  'logo-maskable.png',
  'favicon.png',
  'apple-touch-icon.png',
  'payment-qr.jpg',
  '404.html'
];

for (const rel of requiredFiles) {
  const full = path.join(distDir, rel);
  if (!fs.existsSync(full) || fs.statSync(full).size === 0) {
    console.error(`Build verification failed: missing or empty dist/${rel}`);
    process.exit(1);
  }
}

const swText = fs.readFileSync(path.join(distDir, 'sw.js'), 'utf8');
if (swText.includes("const BUILD_VERSION = 'dev-v1'")) {
  console.error('Build verification failed: dist/sw.js was not stamped with a production build hash');
  process.exit(1);
}

const assetsDir = path.join(distDir, 'assets');
const assetFiles = fs.readdirSync(assetsDir);
const entryChunks = assetFiles.filter((f) => /^index-.*\.js$/.test(f));
if (entryChunks.length !== 1) {
  console.error(`Build verification failed: expected 1 entry chunk index-*.js, found ${entryChunks.length}`);
  process.exit(1);
}

const entrySizeKB = fs.statSync(path.join(assetsDir, entryChunks[0])).size / 1024;
if (entrySizeKB > 250) {
  console.error(`Build verification failed: entry chunk ${entryChunks[0]} is ${entrySizeKB.toFixed(1)} kB (> 250 kB threshold)`);
  process.exit(1);
}

// Verify every built asset in dist/assets/ is listed in dist/sw.js PRECACHE_ASSETS
for (const asset of assetFiles) {
  if (asset.endsWith('.map')) continue;
  if (!swText.includes(`./assets/${asset}`)) {
    console.error(`Build verification failed: dist/assets/${asset} missing from sw.js PRECACHE_ASSETS`);
    process.exit(1);
  }
}

console.log(`Build verification passed: ${assetFiles.length} assets precached in dist/sw.js; entry chunk ${entryChunks[0]} = ${entrySizeKB.toFixed(2)} kB`);
