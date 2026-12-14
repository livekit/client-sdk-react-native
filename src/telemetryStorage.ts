import type { TelemetryStorage } from 'livekit-client';
import { fromByteArray, toByteArray } from 'base64-js';
import { NativeModules } from 'react-native';

/**
 * The native file cache, or `undefined` on a native build that predates it — such an app simply
 * keeps its batches in memory.
 *
 * The calls are synchronous blocking bridge calls because the pipeline's queue path has no await
 * in it, and base64 because the bridge does not carry bytes. That is also why this is native code
 * in this package rather than one of the filesystem packages on npm — all of those are async.
 */
export function nativeBatchStore(): TelemetryStorage | undefined {
  const native = NativeModules.LivekitReactNativeModule;
  if (!native?.batchStorePut) {
    return undefined;
  }
  return {
    put: (id, body) => {
      // The native store answers null, never an empty list, when it could not write the batch.
      const evicted: string[] | null = native.batchStorePut(
        id,
        fromByteArray(body)
      );
      if (!evicted) {
        throw new Error('telemetry cache write failed');
      }
      return evicted;
    },
    replace: (id, parts) => {
      if (!native.batchStoreReplace) return false;
      const bodies = Object.fromEntries(
        parts.map(([key, body]) => [key, fromByteArray(body)])
      );
      if (Object.keys(bodies).length !== parts.length) return false;
      return native.batchStoreReplace(id, bodies) === true;
    },
    pending: () => native.batchStorePending() ?? [],
    read: (id) => {
      const body = native.batchStoreRead(id);
      return body == null ? undefined : toByteArray(body);
    },
    remove: (id) => {
      native.batchStoreRemove(id);
    },
    clear: () => {
      if (native.batchStoreClear() === false) {
        throw new Error('telemetry cache purge incomplete');
      }
    },
  };
}
