import { execSync } from 'node:child_process';

let raw;
try {
  raw = execSync('npm audit --omit=dev --json', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
} catch (err) {
  raw = err.stdout || '';
}

if (!raw.trim()) {
  console.error('Dependency audit failed: empty npm audit output');
  process.exit(1);
}

const report = JSON.parse(raw);
const vulns = report.vulnerabilities || {};
const criticals = [];
const nonGrpcHighs = [];
const knownUnusedGrpc = [];

for (const [pkg, info] of Object.entries(vulns)) {
  const sev = info.severity || 'unknown';
  if (sev === 'critical') {
    criticals.push(pkg);
  } else if (sev === 'high') {
    const isUnusedFirestoreGrpc =
      pkg === '@grpc/grpc-js' ||
      pkg === '@firebase/firestore' ||
      pkg === '@firebase/firestore-compat' ||
      pkg === 'firebase';
    if (isUnusedFirestoreGrpc) {
      knownUnusedGrpc.push(pkg);
    } else {
      nonGrpcHighs.push(pkg);
    }
  }
}

console.log('Runtime dependency audit summary:', report.metadata?.vulnerabilities || {});
if (knownUnusedGrpc.length > 0) {
  console.warn('Known upstream unused Firestore/gRPC transitive advisory packages:', knownUnusedGrpc.join(', '));
}
if (criticals.length > 0 || nonGrpcHighs.length > 0) {
  console.error('Blocked due to critical or new high vulnerabilities:', { criticals, nonGrpcHighs });
  process.exit(1);
}
console.log('Dependency audit check passed: 0 critical and 0 unallowlisted high runtime vulnerabilities.');
