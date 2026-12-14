// Alternate Release entry for the example. The device reads short-lived test inputs from
// the runner over loopback (adb reverse on Android). No credentials go in the bundle.
import { AppRegistry, Platform } from 'react-native';
import {
  AudioSession,
  disableTelemetry,
  registerGlobals,
  setLogLevel,
} from '@livekit/react-native';
import { Room, RoomEvent } from 'livekit-client';
import { registerTelemetry } from '../../src/telemetry';
import { name as appName } from '../app.json';

const runner = 'http://127.0.0.1:19458';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const report = (stage, details = {}) =>
  fetch(runner + '/result', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ platform: Platform.OS, stage, ...details }),
  });

async function run() {
  let stage = 'configuration';
  let room;
  let sibling;
  try {
    const config = await (
      await fetch(runner + '/config/' + Platform.OS)
    ).json();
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
    if (!bytes || !reconnects) throw new Error(stage);
    stage = 'peer connections';
    if (peerConnections !== (config.singlePC ? 1 : 2)) throw new Error(stage);
    await room.disconnect();
    await report('finished', { bytes, reconnects, peerConnections });
  } catch (error) {
    await report('failed', { at: stage, kind: error?.name });
  } finally {
    await sibling?.disconnect();
    await room?.disconnect();
    await AudioSession.stopAudioSession();
  }
}

AppRegistry.registerComponent(appName, () => () => null);
run();
