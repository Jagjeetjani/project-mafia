import { describe, it, expect, vi } from 'vitest';

const mockSnapshots = {
  projectOrders: {
    '14': { name: 'Legacy Order', projectName: 'Relay' },
    '123abc': { name: 'Prefixed Digit Key', projectName: 'Drone' },
    'prj_m1abc_09ff': { name: 'Collision Proof', projectName: 'Rover' }
  }
};

let onValueCallback = null;

vi.mock('firebase/app', () => ({
  initializeApp: vi.fn(() => ({ name: '[DEFAULT]' }))
}));

vi.mock('firebase/database', () => ({
  getDatabase: vi.fn(() => ({})),
  ref: vi.fn((_db, path) => ({ path })),
  get: vi.fn(async (refObj) => {
    const parts = refObj.path.split('/');
    if (parts.length === 1) {
      const store = mockSnapshots[parts[0]];
      return { exists: () => Boolean(store), val: () => store };
    }
    const item = mockSnapshots[parts[0]]?.[parts[1]];
    return { exists: () => Boolean(item), val: () => item };
  }),
  set: vi.fn(async () => {}),
  remove: vi.fn(async () => {}),
  update: vi.fn(async () => {}),
  onValue: vi.fn((refObj, cb) => {
    if (!refObj.path.includes('.info')) onValueCallback = cb;
    return () => {};
  }),
  off: vi.fn(),
  goOffline: vi.fn(),
  goOnline: vi.fn()
}));

import { cloudGetAll, cloudGetById, subscribeToStore } from '../src/firebase.js';

describe('Phase 2 — Firebase Key Parsing Without Partial parseInt Truncation (HIGH-01)', () => {
  it('preserves full string keys starting with digits and collision-proof IDs in cloudGetAll, cloudGetById & subscribeToStore', async () => {
    const all = await cloudGetAll('projectOrders');
    const ids = all.map(x => x.id);
    expect(ids).toContain(14);
    expect(ids).toContain('123abc');
    expect(ids).toContain('prj_m1abc_09ff');
    expect(ids).not.toContain(123); // must NOT truncate "123abc" via parseInt!

    const single = await cloudGetById('projectOrders', '123abc');
    expect(single.id).toBe('123abc');

    let emitted = [];
    subscribeToStore('projectOrders', (items) => { emitted = items; });
    onValueCallback?.({ val: () => mockSnapshots.projectOrders });
    expect(emitted.map(x => x.id)).toContain('123abc');
    expect(emitted.map(x => x.id)).toContain('prj_m1abc_09ff');
  });
});
