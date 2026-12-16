import { NativeModules } from 'react-native';

jest.mock('@livekit/react-native-webrtc', () => ({
  EventTarget: class {},
  Event: class {},
  registerGlobals: jest.fn(),
  RTCPeerConnection: class {},
}));
jest.mock('livekit-client', () => ({
  ...jest.requireActual('livekit-client'),
  setWrapperSdkInfo: undefined,
  disableTelemetry: undefined,
  configureTelemetryHost: undefined,
}));
jest.mock('react-native-url-polyfill', () => ({ setupURLPolyfill: jest.fn() }));

it('installs globals when a client lacks wrapper identity and telemetry hooks', () => {
  NativeModules.LivekitReactNativeModule = {
    addListener: jest.fn(),
    removeListeners: jest.fn(),
  };
  const { registerGlobals } = require('../index');
  registerGlobals({ autoConfigureAudioSession: false });
  expect(
    require('@livekit/react-native-webrtc').registerGlobals
  ).toHaveBeenCalled();
  expect(
    require('react-native-url-polyfill').setupURLPolyfill
  ).toHaveBeenCalled();
  expect(globalThis).toHaveProperty('LiveKitReactNativeGlobal.platform');
});
