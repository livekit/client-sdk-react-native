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
  const store: TelemetryStorage = {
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
    pending: () => {
      const ids: string[] | null = native.batchStorePending();
      if (!ids) throw new Error('telemetry cache list failed');
      return ids;
    },
    read: (id) => {
      const body = native.batchStoreRead(id);
      if (body === '!' || (body == null && store.pending().includes(id))) {
        throw new Error('telemetry cache read failed');
      }
      return body == null ? undefined : toByteArray(body);
    },
    remove: (id) => {
      const removed = native.batchStoreRemove(id);
      // Older iOS binaries returned null even on success.
      if (
        removed === false ||
        (removed == null && store.pending().includes(id))
      ) {
        throw new Error('telemetry cache remove failed');
      }
    },
    clear: () => {
      if (native.batchStoreClear() !== true) {
        throw new Error('telemetry cache purge incomplete');
      }
    },
  };
  if (typeof native.batchStoreReplace === 'function') {
    store.replace = (id, parts) => {
      const bodies = Object.fromEntries(
        parts.map(([key, body]) => [key, fromByteArray(body)])
      );
      if (Object.keys(bodies).length !== parts.length) return false;
      return native.batchStoreReplace(id, bodies) === true;
    };
  }
  return store;
}
