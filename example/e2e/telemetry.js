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

async function run() {
  let stage = 'configuration';
  let room;
  let sibling;
  const siblingRefresh = [];
  const routes = {};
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
    let offlineRequests = 0;
    if (!config.collector) {
      // Only record the two filter labels; request headers and payloads contain private data.
      const fetchOnline = global.fetch;
      const ingest =
        'https://' + new URL(config.url).host + '/observability/client/';
      global.fetch = (url, options) => {
        if (typeof url === 'string' && url.startsWith(ingest)) {
          const endpoint = new URL(url);
          const kind = /\/(logs|traces)\/otlp\/v0$/.exec(
            endpoint.pathname
          )?.[1];
          if (kind) {
            const matches =
              endpoint.searchParams.get('sdk') === 'reactnative' &&
              endpoint.searchParams.get('version') === version;
            routes[kind] = {
              requests: (routes[kind]?.requests ?? 0) + 1,
              allLabelsMatch: matches && (routes[kind]?.allLabelsMatch ?? true),
            };
          }
          if (config.offlineTelemetry) {
            offlineRequests++;
            return Promise.reject(new TypeError('simulated offline ingest'));
          }
        }
        return fetchOnline(url, options);
      };
    }
    const pending = () =>
      config.inspectCache
        ? NativeModules.LivekitReactNativeModule.batchStorePending().length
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
    stage = 'reconnect';
    await room.simulateScenario(config.reconnect);
    await sleep(45000);
    stage = 'media';
    let bytes = 0;
    for (const peer of room.remoteParticipants.values()) {
      const track = Array.from(peer.videoTrackPublications.values()).find(
        (pub) => pub.track
      )?.track;
      const stats = await track?.getRTCStatsReport();
      stats?.forEach((row) => {
        if (row.type === 'inbound-rtp') bytes += row.bytesReceived || 0;
      });
    }
    const transport = room.engine.pcManager;
    const peerConnections = [
      transport?.publisher,
      transport?.subscriber,
    ].filter((pc) => pc?.getConnectionState() === 'connected').length;
    await report('media', {
      bytes,
      reconnects,
      peerConnections,
      connectionState: room.state,
    });
    if (!bytes || !reconnects) throw new Error(stage);
    stage = 'peer connections';
    if (peerConnections !== (config.singlePC ? 1 : 2)) throw new Error(stage);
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
    await room.disconnect();
    stage = 'offline cache';
    const pendingBatches = pending();
    if (config.offlineTelemetry && !(offlineRequests && pendingBatches)) {
      throw new Error('offline cache');
    }
    await report('finished', {
      bytes,
      reconnects,
      peerConnections,
      pendingBatches,
      offlineRequests,
      routes,
    });
  } catch (error) {
    // Keep a local breadcrumb if the controller itself is unreachable.
    console.error('Telemetry example failed at', stage, error?.name);
    await report('failed', { at: stage, kind: error?.name, routes });
  } finally {
    await sibling?.disconnect();
    await room?.disconnect();
    await AudioSession.stopAudioSession();
  }
}

AppRegistry.registerComponent(appName, () => () => null);
run();
