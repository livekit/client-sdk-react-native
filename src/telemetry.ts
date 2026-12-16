// A namespace import read at call time: a `livekit-client` older than the host seam then loads
// without a missing-export error and simply has no telemetry.
import * as client from 'livekit-client';
import type { TelemetryDeviceState, TelemetryHost } from 'livekit-client';
import {
  AppState,
  type AppStateStatus,
  NativeEventEmitter,
  NativeModules,
  Platform,
} from 'react-native';
import { version } from './version';
import { nativeBatchStore } from './telemetryStorage';

type NativeDeviceState = Pick<
  TelemetryDeviceState,
  'thermal' | 'lowPower' | 'memory'
>;

let nextObserverId = 0;
const DEVICE_STATE_EVENT = 'LK_DEVICE_STATE';

/** Observes native device changes until the pipeline releases its subscription. */
function startDeviceState(
  onChange: (change: NativeDeviceState) => void
): () => void {
  const native = NativeModules.LivekitReactNativeModule;
  if (!native?.startDeviceStateUpdates || !native.stopDeviceStateUpdates) {
    return () => {};
  }

  const id = ++nextObserverId;
  let active = true;
  let earlyChanges: NativeDeviceState | undefined = {};
  const subscription = new NativeEventEmitter(native).addListener(
    DEVICE_STATE_EVENT,
    (event: { id: number; state: NativeDeviceState }) => {
      if (!active || event.id !== id) return;
      if (earlyChanges) Object.assign(earlyChanges, event.state);
      onChange(event.state);
    }
  );
  native
    .startDeviceStateUpdates(id)
    .then((snapshot: NativeDeviceState) => {
      if (active) onChange({ ...snapshot, ...earlyChanges });
      earlyChanges = undefined;
    })
    .catch(() => {
      earlyChanges = undefined;
    });
  return () => {
    if (!active) return;
    active = false;
    subscription.remove();
    native.stopDeviceStateUpdates(id);
  };
}

/**
 * Everything this platform can tell the pipeline about the device: the app leaving and entering the
 * foreground (the pipeline flushes on background itself), plus the native thermal, low power and
 * memory state. iOS reports `inactive` for a pulled-down notification shade, which is not the
 * background. Network, battery and audio route are not observed — nothing in this package's
 * dependencies exposes them.
 */
function observeDevice(
  report: (state: TelemetryDeviceState) => void
): () => void {
  let previousState: AppStateStatus | null = null;
  const reportAppState = (status: AppStateStatus | null) => {
    if (status !== 'background' && status !== 'active' && status !== 'inactive')
      return;
    const resumed = previousState === 'background' && status === 'active';
    previousState = status;
    report({
      appState: status === 'background' ? 'background' : 'foreground',
      // Android never signals the end of memory pressure.
      ...(Platform.OS === 'android' && resumed
        ? { memory: 'normal' as const }
        : {}),
    });
  };
  const app = AppState.addEventListener('change', reportAppState);
  const stopNative = startDeviceState(report);
  reportAppState(AppState.currentState);
  return () => {
    app.remove();
    stopNative();
  };
}

let configured = false;

/**
 * Hands `livekit-client`'s telemetry pipeline this platform's resource names, file cache and device
 * state. Called by {@link registerGlobals}; wired once, and a failure is ignored so
 * telemetry never stops an app from starting. `endpoint` is for local runs against a collector
 * and re-applies the host.
 */
export function registerTelemetry(options: { endpoint?: string } = {}) {
  if (configured && options.endpoint === undefined) {
    return;
  }
  configured = true;
  if (!client.configureTelemetryHost) {
    return;
  }
  try {
    const host: TelemetryHost = {
      sdk: {
        name: 'react-native',
        version,
        os: Platform.OS,
        osVersion:
          Platform.OS === 'android'
            ? Platform.constants.Release
            : String(Platform.Version),
        // iOS has no model identifier in `Platform.constants`; left to the resource's defaults.
        deviceModel:
          Platform.OS === 'android' ? Platform.constants.Model : undefined,
      },
      storage: nativeBatchStore(),
      observeDevice,
      endpoint: options.endpoint,
    };
    client.configureTelemetryHost(host);
  } catch {
    // The host is optional. Diagnostics about telemetry must never enter its own queue.
  }
}

/**
 * Stops client telemetry for every Room in this process and clears cached batches best effort.
 * An upload already in flight may finish. Native storage retries recorded purges on later launches.
 * Call on each opted-out launch before creating the first Room.
 * @public
 */
export function disableTelemetry(): void {
  if (client.disableTelemetry) {
    client.disableTelemetry();
    return;
  }
  // An older JS client can still be running against a populated native cache.
  try {
    nativeBatchStore()?.clear();
  } catch {
    // Native storage can retry only if it recorded the purge intent. Call disableTelemetry()
    // on every opted-out launch.
  }
}
