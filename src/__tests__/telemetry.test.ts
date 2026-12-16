import type { TelemetryHost } from 'livekit-client';

/** What a `livekit-client` with the host seam exports, as far as this package reads it. */
const currentClient = () => ({
  configureTelemetryHost: jest.fn(),
  disableTelemetry: jest.fn(),
  getLogger: jest.fn((name: string) => require('loglevel').getLogger(name)),
  setLogLevel: jest.fn(),
});

/** A fresh module registry per test: `registerTelemetry` wires once per process. */
function load(client: object = currentClient()) {
  jest.resetModules();
  jest.doMock('livekit-client', () => client);
  const {
    AppState,
    DeviceEventEmitter,
    NativeModules,
  } = require('react-native');
  const { Platform } = require('react-native');
  const { configureTelemetryHost, getLogger } = require('livekit-client');
  const { registerTelemetry, disableTelemetry } = require('../telemetry');
  const { log } = require('../logger');
  AppState.currentState = 'active';
  jest.spyOn(log, 'warn').mockImplementation(() => {});
  jest.spyOn(log, 'debug').mockImplementation(() => {});
  jest.spyOn(log, 'error').mockImplementation(() => {});
  return {
    AppState,
    DeviceEventEmitter,
    NativeModules,
    Platform,
    configureTelemetryHost,
    getLogger,
    registerTelemetry,
    disableTelemetry,
    log,
  };
}

describe('the package logger', () => {
  it('keeps unscoped application and native audio diagnostics on the local logger', () => {
    const { log, getLogger } = load();
    expect(getLogger).not.toHaveBeenCalledWith('lk-react-native');
    expect(log).toBe(require('loglevel').getLogger('lk-react-native'));
    expect(log.getLevel()).toBe(log.levels.WARN);
    const warn = jest.spyOn(log, 'warn').mockImplementation(() => {});
    log.warn('audio session', { reason: 'busy' }, 3);
    expect(warn).toHaveBeenCalledWith('audio session', { reason: 'busy' }, 3);
  });
});

/** The native module as the bridge presents it, with every answer under the test's control. */
function mockNative(NativeModules: any) {
  const native = {
    addListener: jest.fn(),
    removeListeners: jest.fn(),
    startDeviceStateUpdates: jest.fn().mockResolvedValue({
      thermal: 'nominal',
      lowPower: false,
    }),
    stopDeviceStateUpdates: jest.fn(),
    batchStorePut: jest.fn().mockReturnValue([]),
    batchStoreReplace: jest.fn().mockReturnValue(true),
    batchStorePending: jest.fn().mockReturnValue([]),
    batchStoreRead: jest.fn().mockReturnValue(null),
    batchStoreRemove: jest.fn().mockReturnValue(true),
    batchStoreClear: jest.fn().mockReturnValue(true),
  };
  NativeModules.LivekitReactNativeModule = native;
  return native;
}

const hostOf = (configureTelemetryHost: jest.Mock): TelemetryHost =>
  configureTelemetryHost.mock.calls[0][0];

describe('registerTelemetry', () => {
  it('wires the host once, naming this platform', () => {
    const { registerTelemetry, configureTelemetryHost, NativeModules } = load();
    mockNative(NativeModules);
    registerTelemetry();
    registerTelemetry();
    expect(configureTelemetryHost).toHaveBeenCalledTimes(1);
    const host = hostOf(configureTelemetryHost);
    expect(host.sdk).toMatchObject({
      name: 'react-native',
      version: require('../../package.json').version,
      os: 'ios',
    });
    expect(host.storage).toBeDefined();
    expect(host.observeDevice).toBeDefined();
    expect(host.endpoint).toBeUndefined();
  });

  it('identifies Android by OS release and model', () => {
    const { registerTelemetry, configureTelemetryHost, Platform } = load();
    jest.replaceProperty(Platform, 'OS', 'android');
    jest
      .spyOn(Platform, 'constants', 'get')
      .mockReturnValue({ Release: '16', Model: 'Pixel' });
    registerTelemetry();
    expect(hostOf(configureTelemetryHost).sdk).toMatchObject({
      os: 'android',
      osVersion: '16',
      deviceModel: 'Pixel',
    });
  });

  it('still configures without native modules: no cache, app state only', () => {
    const { registerTelemetry, configureTelemetryHost, NativeModules } = load();
    delete NativeModules.LivekitReactNativeModule;
    registerTelemetry();
    const host = hostOf(configureTelemetryHost);
    expect(host.storage).toBeUndefined();
    const report = jest.fn();
    const stop = host.observeDevice!(report);
    expect(report).toHaveBeenCalledWith({ appState: 'foreground' });
    expect(() => stop?.()).not.toThrow();
  });

  it('degrades to no telemetry on a livekit-client without the host seam', () => {
    const { registerTelemetry, disableTelemetry, log } = load({
      getLogger: currentClient().getLogger,
      setLogLevel: jest.fn(),
    });
    expect(() => registerTelemetry()).not.toThrow();
    expect(() => disableTelemetry()).not.toThrow();
    expect(log.warn).not.toHaveBeenCalled();
  });

  it('purges native batches on an opted-out launch with an older client', () => {
    const { registerTelemetry, disableTelemetry, NativeModules } = load({
      getLogger: currentClient().getLogger,
    });
    const native = mockNative(NativeModules);
    native.batchStoreClear.mockReturnValueOnce(false);
    disableTelemetry();
    registerTelemetry();
    expect(native.batchStoreClear).toHaveBeenCalledTimes(1);
  });

  it('forwards disableTelemetry to livekit-client', () => {
    const client = currentClient();
    const { NativeModules, disableTelemetry } = load(client);
    const native = mockNative(NativeModules);
    disableTelemetry();
    expect(native.batchStoreClear).not.toHaveBeenCalled();
    expect(client.disableTelemetry).toHaveBeenCalledTimes(1);
  });

  it('contains a failing hook without logging telemetry about itself', () => {
    const { registerTelemetry, configureTelemetryHost, log } = load();
    configureTelemetryHost.mockImplementation(() => {
      throw new Error('boom');
    });
    expect(() => registerTelemetry()).not.toThrow();
    registerTelemetry();
    expect(configureTelemetryHost).toHaveBeenCalledTimes(1);
    expect(log.debug).not.toHaveBeenCalled();
    expect(log.warn).not.toHaveBeenCalled();
    expect(log.error).not.toHaveBeenCalled();
  });
});

describe('the host storage', () => {
  it('carries bytes as base64 and evicted ids back', () => {
    const { registerTelemetry, configureTelemetryHost, NativeModules } = load();
    const native = mockNative(NativeModules);
    native.batchStorePut.mockReturnValue(['000-old']);
    native.batchStorePending.mockReturnValue(['000-old', '001-new']);
    native.batchStoreRead.mockImplementation((id: string) =>
      id === '001-new' ? 'AQID' : null
    );
    registerTelemetry();
    const store = hostOf(configureTelemetryHost).storage!;

    expect(store.put('001-new', new Uint8Array([1, 2, 3]))).toEqual([
      '000-old',
    ]);
    expect(native.batchStorePut).toHaveBeenCalledWith('001-new', 'AQID');
    expect(store.pending()).toEqual(['000-old', '001-new']);
    expect(store.read('001-new')).toEqual(new Uint8Array([1, 2, 3]));
    expect(store.read('nope')).toBeUndefined();
    native.batchStoreRead.mockReturnValueOnce('');
    expect(store.read('empty')).toEqual(new Uint8Array());
    store.remove('000-old');
    store.clear();
    expect(native.batchStoreRemove).toHaveBeenCalledWith('000-old');
    expect(native.batchStoreClear).toHaveBeenCalled();
    native.batchStoreClear.mockReturnValueOnce(false);
    expect(() => store.clear()).toThrow('telemetry cache purge incomplete');
  });

  it('offers both split parts as one native operation and returns the admission result', () => {
    const { registerTelemetry, configureTelemetryHost, NativeModules } = load();
    const native = mockNative(NativeModules);
    registerTelemetry();
    const store = hostOf(configureTelemetryHost).storage!;
    const parts: Array<[string, Uint8Array]> = [
      ['left', new Uint8Array([1])],
      ['right', new Uint8Array([2])],
    ];
    expect(store.replace?.('parent', parts)).toBe(true);
    expect(native.batchStoreReplace).toHaveBeenCalledWith('parent', {
      left: 'AQ==',
      right: 'Ag==',
    });
    expect(store.replace?.('parent', [parts[0]!, parts[0]!])).toBe(false);
    expect(native.batchStoreReplace).toHaveBeenCalledTimes(1);
    native.batchStoreReplace.mockReturnValue(false);
    expect(store.replace?.('parent', parts)).toBe(false);
    expect(native.batchStorePut).not.toHaveBeenCalled();
    expect(native.batchStoreRemove).not.toHaveBeenCalled();
  });

  it('distinguishes unavailable storage, a failed deletion and an absent batch', () => {
    const { registerTelemetry, configureTelemetryHost, NativeModules } = load();
    const native = mockNative(NativeModules);
    registerTelemetry();
    const store = hostOf(configureTelemetryHost).storage!;
    native.batchStorePending.mockReturnValueOnce(null);
    expect(() => store.pending()).toThrow('telemetry cache list failed');
    native.batchStoreRead.mockReturnValueOnce('!');
    expect(() => store.read('batch')).toThrow('telemetry cache read failed');
    native.batchStoreRemove.mockReturnValueOnce(false);
    expect(() => store.remove('batch')).toThrow(
      'telemetry cache remove failed'
    );
    native.batchStorePending.mockReturnValue(['batch']);
    expect(() => store.read('batch')).toThrow('telemetry cache read failed');
    native.batchStoreRemove.mockReturnValueOnce(null);
    expect(() => store.remove('batch')).toThrow(
      'telemetry cache remove failed'
    );
    native.batchStoreRead.mockReturnValueOnce('AQ==');
    expect(store.read('batch')).toEqual(new Uint8Array([1]));
    expect(store.read('missing')).toBeUndefined();
  });

  it('omits replace on an older native binary and requires a confirmed purge', () => {
    const { registerTelemetry, configureTelemetryHost, NativeModules } = load();
    const native = mockNative(NativeModules);
    Reflect.deleteProperty(native, 'batchStoreReplace');
    registerTelemetry();
    const store = hostOf(configureTelemetryHost).storage!;
    expect(store).not.toHaveProperty('replace');
    expect(store.put('batch', new Uint8Array([1]))).toEqual([]);
    native.batchStoreClear.mockReturnValueOnce(undefined);
    expect(() => store.clear()).toThrow('telemetry cache purge incomplete');
  });

  it('turns a native write failure into a throw, so the pipeline counts the loss', () => {
    const { registerTelemetry, configureTelemetryHost, NativeModules } = load();
    mockNative(NativeModules).batchStorePut.mockReturnValue(null);
    registerTelemetry();
    const store = hostOf(configureTelemetryHost).storage!;
    // What the pipeline does: a put that throws is a counted loss; one that returns is stored.
    let lost = 0;
    try {
      store.put('001', new Uint8Array([1]));
    } catch {
      lost += 1;
    }
    expect(lost).toBe(1);
  });
});

describe('the host device observer', () => {
  it('reports app state, the native snapshot, then each change, until stopped', async () => {
    const {
      registerTelemetry,
      configureTelemetryHost,
      NativeModules,
      AppState,
      DeviceEventEmitter,
    } = load();
    mockNative(NativeModules);
    registerTelemetry();
    const report = jest.fn();
    const stop = hostOf(configureTelemetryHost).observeDevice!(report);
    await Promise.resolve();
    expect(report.mock.calls.map((c) => c[0])).toEqual([
      { appState: 'foreground' },
      { thermal: 'nominal', lowPower: false },
    ]);

    DeviceEventEmitter.emit('LK_DEVICE_STATE', {
      id: 1,
      state: { memory: 'critical' },
    });
    const onAppState = AppState.addEventListener.mock.calls[0][1];
    onAppState('background');
    onAppState('inactive');
    expect(report.mock.calls.slice(2).map((c) => c[0])).toEqual([
      { memory: 'critical' },
      { appState: 'background' },
      { appState: 'foreground' },
    ]);

    stop?.();
    DeviceEventEmitter.emit('LK_DEVICE_STATE', {
      id: 1,
      state: { thermal: 'serious' },
    });
    expect(report).toHaveBeenCalledTimes(5);
    expect(
      AppState.addEventListener.mock.results[0].value.remove
    ).toHaveBeenCalled();
  });

  it('waits for a known app state on a cold launch', () => {
    const { AppState, registerTelemetry, configureTelemetryHost } = load();
    AppState.currentState = null;
    registerTelemetry();
    const report = jest.fn();
    hostOf(configureTelemetryHost).observeDevice!(report);
    expect(report).not.toHaveBeenCalled();
    AppState.addEventListener.mock.calls[0][1]('background');
    expect(report).toHaveBeenLastCalledWith({ appState: 'background' });
  });

  it('counts Android memory as normal again when the app returns to the foreground', () => {
    const {
      registerTelemetry,
      configureTelemetryHost,
      NativeModules,
      AppState,
      DeviceEventEmitter,
      Platform,
    } = load();
    mockNative(NativeModules);
    registerTelemetry();
    jest.replaceProperty(Platform, 'OS', 'android');
    const report = jest.fn();
    hostOf(configureTelemetryHost).observeDevice!(report);
    const onAppState = AppState.addEventListener.mock.calls[0][1];
    DeviceEventEmitter.emit('LK_DEVICE_STATE', {
      id: 1,
      state: { memory: 'critical' },
    });
    expect(report).toHaveBeenLastCalledWith({ memory: 'critical' });
    onAppState('active');
    expect(report).toHaveBeenLastCalledWith({ appState: 'foreground' });
    onAppState('background');
    expect(report).toHaveBeenLastCalledWith({ appState: 'background' });
    onAppState('active');
    expect(report).toHaveBeenLastCalledWith({
      appState: 'foreground',
      memory: 'normal',
    });
  });

  it('preserves a newer delta while filling missing fields from the startup snapshot', async () => {
    const {
      registerTelemetry,
      configureTelemetryHost,
      NativeModules,
      DeviceEventEmitter,
    } = load();
    mockNative(NativeModules);
    registerTelemetry();
    const report = jest.fn();
    hostOf(configureTelemetryHost).observeDevice!(report);
    DeviceEventEmitter.emit('LK_DEVICE_STATE', {
      id: 1,
      state: { lowPower: true },
    });
    await Promise.resolve();
    expect(report).toHaveBeenLastCalledWith({
      thermal: 'nominal',
      lowPower: true,
    });
    expect(report).not.toHaveBeenCalledWith(
      expect.objectContaining({ lowPower: false })
    );
  });

  it('stops native observation once and ignores queued updates from the previous observer', async () => {
    const {
      registerTelemetry,
      configureTelemetryHost,
      NativeModules,
      DeviceEventEmitter,
    } = load();
    const native = mockNative(NativeModules);
    registerTelemetry();
    const observe = hostOf(configureTelemetryHost).observeDevice!;
    const old = jest.fn();
    const stop = observe(old);
    stop?.();
    stop?.();
    expect(native.stopDeviceStateUpdates.mock.calls).toEqual([[1]]);
    const current = jest.fn();
    observe(current);
    DeviceEventEmitter.emit('LK_DEVICE_STATE', {
      id: 1,
      state: { memory: 'critical' },
    });
    await Promise.resolve();
    expect(old.mock.calls).toEqual([[{ appState: 'foreground' }]]);
    expect(current.mock.calls).toEqual([
      [{ appState: 'foreground' }],
      [{ thermal: 'nominal', lowPower: false }],
    ]);
  });

  it('drops a native snapshot that lands after stop', async () => {
    const { registerTelemetry, configureTelemetryHost, NativeModules } = load();
    mockNative(NativeModules);
    registerTelemetry();
    const report = jest.fn();
    hostOf(configureTelemetryHost).observeDevice!(report)?.();
    await Promise.resolve();
    expect(report).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledWith({ appState: 'foreground' });
  });
});
