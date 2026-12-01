import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

let onValueHandlers = [];
let mockGetImpl = () => new Promise(() => {}); // Hung by default
let mockSetImpl = () => new Promise(() => {}); // Hung by default
let mockRemoveImpl = () => new Promise(() => {});
let mockUpdateImpl = () => new Promise(() => {});

vi.mock('firebase/app', () => ({
  initializeApp: vi.fn(() => ({ name: '[DEFAULT]' }))
}));

vi.mock('firebase/database', () => ({
  getDatabase: vi.fn(() => ({ type: 'database' })),
  ref: vi.fn((_db, pathStr) => ({ key: pathStr })),
  get: vi.fn((...args) => mockGetImpl(...args)),
  set: vi.fn((...args) => mockSetImpl(...args)),
  remove: vi.fn((...args) => mockRemoveImpl(...args)),
  update: vi.fn((...args) => mockUpdateImpl(...args)),
  onValue: vi.fn((refObj, cb) => {
    onValueHandlers.push({ path: refObj.key, cb });
    return () => {};
  }),
  goOffline: vi.fn(),
  goOnline: vi.fn()
}));

import {
  goOffline,
  goOnline
} from 'firebase/database';
import {
  withCloudTimeout,
  initFirebase,
  cloudSave,
  cloudDelete,
  cloudBulkSave,
  cloudGetAll,
  cloudGetById,
  isCloudConnected,
  resetFirebaseStateForTests
} from '../src/firebase.js';

describe('Phase 5 (PRA-CRIT-02) — Firebase Timeout & Offline Fast-Reject Guards', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    onValueHandlers = [];
    mockGetImpl = () => new Promise(() => {});
    mockSetImpl = () => new Promise(() => {});
    mockRemoveImpl = () => new Promise(() => {});
    mockUpdateImpl = () => new Promise(() => {});
    Object.defineProperty(globalThis.navigator, 'onLine', { configurable: true, value: true });
    resetFirebaseStateForTests();
  });

  afterEach(() => {
    vi.useRealTimers();
    Object.defineProperty(globalThis.navigator, 'onLine', { configurable: true, value: true });
  });

  it('fast-rejects cloud writes/reads immediately when navigator.onLine is false without calling Firebase set/get', async () => {
    initFirebase();
    Object.defineProperty(globalThis.navigator, 'onLine', { configurable: true, value: false });

    await expect(cloudSave('projectOrders', { id: 'p1', name: 'Offline Order' })).rejects.toThrow(/Network offline/i);
    await expect(cloudDelete('projectOrders', 'p1')).rejects.toThrow(/Network offline/i);
    await expect(cloudBulkSave('projectOrders', [{ id: 'p1' }])).rejects.toThrow(/Network offline/i);
    await expect(cloudGetAll('projectOrders')).rejects.toThrow(/Network offline/i);
    await expect(cloudGetById('projectOrders', 'p1')).rejects.toThrow(/Network offline/i);
  });

  it('fast-rejects after .info/connected drops following an active connection, and recovers on reconnect', async () => {
    initFirebase();
    const infoHandler = onValueHandlers.find(h => h.path === '.info/connected');
    expect(infoHandler).toBeTruthy();

    infoHandler.cb({ val: () => true });
    expect(isCloudConnected()).toBe(true);

    infoHandler.cb({ val: () => false });
    expect(isCloudConnected()).toBe(false);
    await expect(cloudSave('projectOrders', { id: 'p2' })).rejects.toThrow(/Cloud disconnected/i);

    // Restoring .info/connected clears the knownOfflineAfterConnect latch
    mockSetImpl = async () => undefined;
    infoHandler.cb({ val: () => true });
    expect(isCloudConnected()).toBe(true);
    await expect(cloudSave('projectOrders', { id: 'p2', ok: true })).resolves.toMatchObject({ id: 'p2' });
  });

  it('bounds hung Firebase SDK get/set promises with withCloudTimeout', async () => {
    initFirebase();
    const neverEnding = new Promise(() => {});
    const p = expect(withCloudTimeout(neverEnding, 250, 'unit-hang')).rejects.toThrow(/Cloud timeout \(250ms\)/i);
    await vi.advanceTimersByTimeAsync(260);
    await p;

    const savePromise = expect(cloudSave('projectOrders', { id: 'p3' })).rejects.toThrow(/Cloud timeout/i);
    await vi.advanceTimersByTimeAsync(2600);
    await savePromise;

    const readPromise = expect(cloudGetAll('projectOrders')).rejects.toThrow(/Cloud timeout/i);
    await vi.advanceTimersByTimeAsync(3600);
    await readPromise;
  });

  it('clears stale firebase:previous_websocket_failure on online boot/reconnect and cycles goOffline/goOnline', () => {
    localStorage.setItem('firebase:previous_websocket_failure', 'true');
    Object.defineProperty(globalThis.navigator, 'onLine', { configurable: true, value: true });
    initFirebase();
    expect(localStorage.getItem('firebase:previous_websocket_failure')).toBeNull();

    // Simulate drop offline -> SDK sets flag -> online transition clears flag & nudges RTDB
    window.dispatchEvent(new Event('offline'));
    localStorage.setItem('firebase:previous_websocket_failure', 'true');
    window.dispatchEvent(new Event('online'));
    expect(localStorage.getItem('firebase:previous_websocket_failure')).toBeNull();
    expect(goOffline).toHaveBeenCalled();
    expect(goOnline).toHaveBeenCalled();
  });
});
