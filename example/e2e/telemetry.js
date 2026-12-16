// Alternate Release entry for the example. The device reads short-lived test inputs from
// the runner over loopback (adb reverse on Android). No credentials go in the bundle.
import { AppRegistry, NativeModules, Platform } from 'react-native';
import { toByteArray } from 'base64-js';
import {
  AudioSession,
  disableTelemetry,
  registerGlobals,
  setLogLevel,
} from '@livekit/react-native';
import { Room, RoomEvent } from 'livekit-client';
import { registerTelemetry } from '../../src/telemetry';
import { version } from '../../src/version';
import { name as appName } from '../app.json';

let runner = 'http://127.0.0.1:19458';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const report = (stage, details = {}) =>
  fetch(runner + '/result', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ platform: Platform.OS, stage, ...details }),
  });

function clientWrite(token) {
  const part = token.split('.')[1];
  const bytes = toByteArray(part.padEnd(Math.ceil(part.length / 4) * 4, '='));
  return (
    JSON.parse(String.fromCharCode(...bytes)).observability?.clientWrite ===
    true
  );
}

// Exercise the real synchronous bridge in the isolated local-collector example.
function verifyBatchSplit(marker) {
  const store = NativeModules.LivekitReactNativeModule;
  const parent = marker + '-parent';
  const neighbor = marker + '-neighbor';
  const left = marker + '-left';
  const right = marker + '-right';
  try {
    store.batchStorePut(parent, 'AQI=');
    store.batchStorePut(neighbor, 'Aw==');
    if (
      store.batchStoreReplace(parent, {
        [neighbor]: 'AQ==',
        [right]: 'Ag==',
      }) ||
      store.batchStoreRead(parent) !== 'AQI=' ||
      store.batchStoreRead(right) != null
    ) {
      throw new Error('partial native batch replacement');
    }
    if (
      !store.batchStoreReplace(parent, { [left]: 'AQ==', [right]: 'Ag==' }) ||
      store.batchStoreRead(left) !== 'AQ==' ||
      store.batchStoreRead(right) !== 'Ag==' ||
      store.batchStoreRead(neighbor) !== 'Aw==' ||
      store.batchStoreRead(parent) != null
    ) {
      throw new Error('native batch replacement failed');
    }
  } finally {
    for (const key of [parent, neighbor, left, right])
      store.batchStoreRemove(key);
  }
}

async function run() {
  let stage = 'configuration';
  let room;
  let sibling;
  const siblingRefresh = [];
  const routes = {};
  const requestCount = () =>
    Object.values(routes).reduce((sum, route) => sum + route.requests, 0);
  let requestsAtDisable;
  try {
    const readConfig = () => fetch(runner + '/config/' + Platform.OS);
    let response;
    try {
      response = await readConfig();
    } catch (error) {
      if (Platform.OS !== 'android') throw error;
      // The Android emulator exposes its host's loopback at 10.0.2.2.
      runner = 'http://10.0.2.2:19459';
      response = await readConfig();
    }
    if (!response.ok) throw new Error('runner configuration rejected');
    const config = await response.json();
    if (config.withoutWeakRef) global.WeakRef = undefined;
    if (config.collector && !config.disabled) verifyBatchSplit(config.marker);
    const pending = () =>
      config.inspectCache
        ? (NativeModules.LivekitReactNativeModule.batchStorePending()?.length ??
          null)
        : undefined;
    let disableMs;
    const optOut = () => {
      const before = global.performance.now();
      disableTelemetry();
      disableMs = global.performance.now() - before;
    };
    if (config.disabled === 'before') optOut();
    const start = global.performance.now();
    registerGlobals();
    const registered = global.performance.now();
    if (config.collector) registerTelemetry({ endpoint: config.collector });
    if (config.disabled === 'after') optOut();
    setLogLevel('silent');
    let offlineRequests = 0;
    if (!config.collector) {
      // Inspect native HTTP sends after the platform globals have been installed. Record only
      // the filter labels; request headers and bodies contain private data.
      const xhr = global.XMLHttpRequest.prototype;
      const open = xhr.open;
      const send = xhr.send;
      const requests = new WeakMap();
      xhr.open = function (method, url, ...args) {
        requests.delete(this);
        if (typeof url === 'string' && url.includes('/observability/client/')) {
          const endpoint = new URL(url);
          const kind =
            /^\/observability\/client\/(logs|traces)\/otlp\/v0$/.exec(
              endpoint.pathname
            )?.[1];
          if (
            kind &&
            endpoint.protocol === 'https:' &&
            endpoint.hostname.endsWith('.livekit.cloud')
          ) {
            requests.set(this, {
              kind,
              matches:
                endpoint.searchParams.get('sdk') === 'reactnative' &&
                endpoint.searchParams.get('version') === version,
            });
          }
        }
        return open.call(this, method, url, ...args);
      };
      xhr.send = function (...args) {
        const request = requests.get(this);
        if (request) {
          const previous = routes[request.kind];
          routes[request.kind] = {
            requests: (previous?.requests ?? 0) + 1,
            allLabelsMatch:
              request.matches && (previous?.allLabelsMatch ?? true),
          };
          if (config.offlineTelemetry) {
            offlineRequests++;
            throw new TypeError('simulated offline ingest');
          }
        }
        return send.apply(this, args);
      };
    }
    stage = 'room';
    const beforeRoom = global.performance.now();
    room = new Room({ singlePeerConnection: config.singlePC });
    const firstRoomMs = global.performance.now() - beforeRoom;
    room.setTelemetryAttribute('app.call_id', config.marker);
    await report('startup', {
      registerMs: registered - start,
      firstRoomMs,
      disableMs,
      pendingBatches: pending(),
      hermes: Boolean(global.HermesInternal),
    });
    let reconnects = 0;
    room.on(RoomEvent.Reconnected, () => {
      reconnects += 1;
    });
    stage = 'connect';
    await AudioSession.startAudioSession();
    await room.connect(config.url, config.token);
    await report('connected', {
      roomId: await room.getSid(),
      participantId: room.localParticipant.sid,
    });
    if (config.siblingToken) {
      stage = 'grantless sibling';
      sibling = new Room({ singlePeerConnection: config.singlePC });
      sibling.setTelemetryAttribute('app.call_id', config.siblingMarker);
      const signal = sibling.engine.client;
      const emit = signal.emit;
      const joinedAt = global.performance.now();
      if (clientWrite(config.siblingToken))
        throw new Error('unexpected initial grant');
      // Observe the server's refresh in both controls. The held control keeps the original
      // signed token on this test Room so staging cannot upgrade it during the measurement.
      signal.emit = function (event, ...args) {
        if (event === 'tokenRefresh') {
          siblingRefresh.push({
            elapsedMs: global.performance.now() - joinedAt,
            clientWrite: clientWrite(args[0]),
          });
          if (config.holdSiblingGrant) return false;
        }
        return emit.call(this, event, ...args);
      };
      await sibling.connect(config.url, config.siblingToken);
      sibling.emitTelemetryEvent('sibling_probe');
      if (config.holdSiblingGrant)
        sibling.log.warn('rn grantless diagnostic probe');
      await report('sibling connected');
    }
    stage = 'publish';
    await room.localParticipant.setMicrophoneEnabled(true);
    room.emitTelemetryEvent('rn_probe');
    await report('published');
    stage = 'subscribe';
    const deadline = Date.now() + 45000;
    let video;
    while (!video && Date.now() < deadline) {
      for (const peer of room.remoteParticipants.values()) {
        video = Array.from(peer.videoTrackPublications.values()).find(
          (pub) => pub.track
        )?.track;
        if (video) break;
      }
      if (!video) await sleep(250);
    }
    if (!video) throw new Error(stage);
    await report('subscribed', { trackId: video.sid });
    await sleep(45000);
    if (config.disabled === 'active') {
      stage = 'active opt-out';
      if (!config.collector) {
        const uploadDeadline = Date.now() + 90000;
        while ((!routes.logs || !routes.traces) && Date.now() < uploadDeadline)
          await sleep(250);
        if (!routes.logs || !routes.traces)
          throw new Error('missing enabled upload before active opt-out');
      }
      requestsAtDisable = requestCount();
      optOut();
      room.setTelemetryAttribute('app.call_id', config.afterDisableMarker);
      room.emitTelemetryEvent('after_disable');
      await report('disabled while connected', { requestsAtDisable });
    }
    stage = 'reconnect';
    await room.simulateScenario(config.reconnect);
    await sleep(45000);
    stage = 'media';
    const received = async () => {
      let total = 0;
      for (const peer of room.remoteParticipants.values()) {
        const track = Array.from(peer.videoTrackPublications.values()).find(
          (pub) => pub.track
        )?.track;
        const stats = await track?.getRTCStatsReport();
        stats?.forEach((row) => {
          if (row.type === 'inbound-rtp') total += row.bytesReceived || 0;
        });
      }
      return total;
    };
    const expectedPCs = config.singlePC ? 1 : 2;
    const mediaDeadline = Date.now() + 30000;
    let bytes = await received();
    let receivedAfterReconnect;
    let peerConnections;
    do {
      const previousBytes = bytes;
      await sleep(2000);
      bytes = await received();
      receivedAfterReconnect = bytes - previousBytes;
      const transport = room.engine.pcManager;
      peerConnections = [transport?.publisher, transport?.subscriber].filter(
        (pc) => pc?.getConnectionState() === 'connected'
      ).length;
    } while (
      Date.now() < mediaDeadline &&
      (receivedAfterReconnect <= 0 ||
        !reconnects ||
        peerConnections !== expectedPCs)
    );
    await report('media', {
      bytes,
      receivedAfterReconnect,
      reconnects,
      peerConnections,
      connectionState: room.state,
    });
    if (receivedAfterReconnect <= 0 || !reconnects) throw new Error(stage);
    stage = 'peer connections';
    if (peerConnections !== expectedPCs) throw new Error(stage);
    if (sibling) {
      stage = 'sibling grant';
      const originalToken = sibling.engine.token === config.siblingToken;
      await report('sibling permission', { originalToken, siblingRefresh });
      if (
        config.holdSiblingGrant &&
        (!originalToken || !siblingRefresh.some((grant) => grant.clientWrite))
      ) {
        throw new Error(stage);
      }
    }
    if (config.publisherLeave) {
      stage = 'publisher leave';
      const peer = Array.from(room.remoteParticipants.values()).find(
        (participant) => participant.videoTrackPublications.size > 0
      );
      // Use synthetic values to exercise SDK warning scrubbing before export.
      room.log.warn(
        'rn privacy probe https://fixture-user:fixture-pass@example.invalid/?access_token=fixture-token'
      );
      await report('release publisher', { timeMs: Date.now() });
      const expires = Date.now() + 20000;
      while (
        peer &&
        room.remoteParticipants.has(peer.identity) &&
        Date.now() < expires
      )
        await sleep(100);
      if (!peer || room.remoteParticipants.has(peer.identity))
        throw new Error(stage);
      await report('publisher left', {
        weakRef: typeof WeakRef !== 'undefined',
      });
    }
    await room.disconnect();
    if (config.reuseToken) {
      stage = 'reuse room';
      await room.connect(config.url, config.reuseToken);
      room.emitTelemetryEvent('reuse_before_attribute');
      room.setTelemetryAttribute('app.call_id', config.reuseMarker);
      room.emitTelemetryEvent('reuse_after_attribute');
      await report('room reused', {
        roomId: await room.getSid(),
        participantId: room.localParticipant.sid,
      });
      await room.disconnect();
    }
    stage = 'offline cache';
    const pendingBatches = pending();
    if (config.offlineTelemetry)
      await report('offline cache', {
        offlineRequests,
        pendingBatches,
        routes,
      });
    if (config.offlineTelemetry && !(offlineRequests && pendingBatches)) {
      throw new Error('offline cache');
    }
    const requestsAfterDisable =
      requestsAtDisable === undefined
        ? undefined
        : requestCount() - requestsAtDisable;
    if (requestsAfterDisable > 0)
      throw new Error('upload after active opt-out');
    await report('finished', {
      requestsAfterDisable,
      bytes,
      receivedAfterReconnect,
      reconnects,
      peerConnections,
      pendingBatches,
      offlineRequests,
      routes,
    });
  } catch (error) {
    // Keep a local breadcrumb if the controller itself is unreachable.
    console.error('Telemetry example failed at', stage, error?.name);
    await report('failed', {
      at: stage,
      kind: error?.name,
      reason: typeof error?.reason === 'number' ? error.reason : undefined,
      status: typeof error?.status === 'number' ? error.status : undefined,
      routes,
    });
  } finally {
    await sibling?.disconnect();
    await room?.disconnect();
    await AudioSession.stopAudioSession();
  }
}

AppRegistry.registerComponent(appName, () => () => null);
run();
