import { afterAll, beforeAll, describe, it } from '@jest/globals';
import { by, device, element, expect, waitFor } from 'detox';
import { AccessToken, RoomServiceClient, TrackType } from 'livekit-server-sdk';

// A local `livekit-server --dev` by default, see e2e/README.md.
const serverUrl = process.env.LIVEKIT_URL ?? 'ws://localhost:7880';
const apiKey = process.env.LIVEKIT_API_KEY ?? 'devkey';
const apiSecret = process.env.LIVEKIT_API_SECRET ?? 'secret';
// `unsupported` while @livekit/react-native-webrtc has no
// RTCRtpSendParameters.fecProtection: the request is dropped and the track
// keeps reporting WebRTC's adaptive default. `supported` once it has.
const expectFec = process.env.E2E_EXPECT_FEC ?? 'unsupported';

const roomName = `rn-e2e-${Date.now()}`;
const identity = `rn-${device.getPlatform()}`;

const createToken = async () => {
  const token = new AccessToken(apiKey, apiSecret, { identity });
  token.addGrant({ roomJoin: true, room: roomName });
  return token.toJwt();
};

const roomService = () =>
  new RoomServiceClient(serverUrl.replace(/^ws/, 'http'), apiKey, apiSecret);

// The iOS simulator has no camera: its video track sends no media, so the
// server never completes the publication. There only the participant is
// checked; on Android the published video track is.
const expectServerVideo = device.getPlatform() === 'android';

const waitForServer = async () => {
  const deadline = Date.now() + 30000;
  for (;;) {
    const participants = await roomService().listParticipants(roomName);
    const participant = participants.find((p) => p.identity === identity);
    const video = participant?.tracks.find((t) => t.type === TrackType.VIDEO);
    if (participant && (video || !expectServerVideo)) {
      return { participant, video };
    }
    if (Date.now() > deadline) {
      throw new Error(
        participant
          ? `${identity} published no video to ${roomName}`
          : `${identity} did not join ${roomName}`
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
};

describe('FlexFEC publish protection', () => {
  beforeAll(async () => {
    await device.launchApp({
      newInstance: true,
      delete: true,
      permissions: { camera: 'YES', microphone: 'YES' },
    });
    await device.setOrientation('portrait');
  });

  afterAll(async () => {
    await roomService()
      .deleteRoom(roomName)
      .catch(() => {});
  });

  it('joins the local server and publishes the camera', async () => {
    await waitFor(element(by.id('connect-button')))
      .toBeVisible()
      .withTimeout(60000);
    await element(by.id('url-input')).replaceText(serverUrl);
    await element(by.id('token-input')).replaceText(await createToken());
    // The keyboard would cover the connect button.
    await element(by.id('token-input')).tapReturnKey();

    await element(by.id('connect-button')).tap();
    // The room keeps timers and sockets busy, which Detox would wait for.
    await device.disableSynchronization();

    await waitFor(element(by.id('room-state')))
      .toHaveText('connected')
      .withTimeout(30000);
    await waitFor(element(by.id('camera-published')))
      .toHaveText('camera-published')
      .withTimeout(30000);

    const { participant, video } = await waitForServer();
    console.log(
      video
        ? `server sees ${identity} video ${video.sid} (${video.mimeType}, simulcast ${video.simulcast})`
        : `server sees ${identity} (${participant.sid}) without completed video`
    );
  });

  it('applies or reports the requested protection', async () => {
    await element(by.id('fec-set-minimum-medium')).tap();
    const expected = expectFec === 'supported' ? 'minimum/medium' : 'adaptive';
    await waitFor(element(by.id('fec-applied')))
      .toHaveText(expected)
      .withTimeout(10000);
    await expect(element(by.id('room-state'))).toHaveText('connected');
  });
});
