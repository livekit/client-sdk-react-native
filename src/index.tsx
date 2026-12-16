// Automatic polyfills, keep these at the top.
import 'well-known-symbols/Symbol.asyncIterator/auto';
import 'well-known-symbols/Symbol.iterator/auto';
import './polyfills/DOMException';
// Caution: This has a transitive import of livekit-client, keep last.
import './polyfills/MediaRecorderShim';

import {
  registerGlobals as webrtcRegisterGlobals,
  RTCPeerConnection,
  AudioDeviceModule,
  AudioEngineMuteMode,
  AudioEngineAvailability,
  audioDeviceModuleEvents,
} from '@livekit/react-native-webrtc';
import { setupURLPolyfill } from 'react-native-url-polyfill';
import './polyfills/EncoderDecoderTogether.min.js';
import AudioSession, {
  AndroidAudioTypePresets,
  type AndroidAudioTypeOptions,
  type AppleAudioCategory,
  type AppleAudioCategoryOption,
  type AppleAudioConfiguration,
  type AppleAudioMode,
  type AudioTrackState,
} from './audio/AudioSession';
import type { AudioConfiguration } from './audio/AudioSession';
import { PixelRatio, Platform } from 'react-native';
import { setupIOSAudioManagement } from './audio/AudioManager';
import * as client from 'livekit-client';
import type { LiveKitReactNativeInfo } from 'livekit-client';
import { version } from './version';
import type { LogLevel, SetLogLevelOptions } from './logger';
import RNE2EEManager from './e2ee/RNE2EEManager';
import RNKeyProvider, { type RNKeyProviderOptions } from './e2ee/RNKeyProvider';
import { setupNativeEvents } from './events/EventEmitter';
import { registerTelemetry } from './telemetry';
import {
  ReadableStream,
  WritableStream,
  CountQueuingStrategy,
  TransformStream,
} from 'web-streams-polyfill';

export interface RegisterGlobalsOptions {
  /**
   * Automatically configure and activate the iOS audio session
   * based on audio engine lifecycle events.
   * Has no effect on non-Apple platforms.
   *
   * @default true
   */
  autoConfigureAudioSession?: boolean;
}

/**
 * Registers the required globals needed for LiveKit to work.
 *
 * Call before using LiveKit. Signaling identifies this wrapper by its own version
 * and reports the underlying JS SDK separately. This also installs the native telemetry host.
 * To opt out, call {@link disableTelemetry} on each launch before creating the first Room.
 *
 * @param options Optional configuration for global registration
 */
export function registerGlobals(options?: RegisterGlobalsOptions) {
  const opts = {
    autoConfigureAudioSession: true,
    ...options,
  };

  webrtcRegisterGlobals();
  shimSctpSnap();
  if (opts.autoConfigureAudioSession) {
    setupIOSAudioManagement();
  }
  livekitRegisterGlobals();
  setupURLPolyfill();
  fixWebrtcAdapter();
  shimPromiseAllSettled();
  shimArrayAt();
  shimCryptoUuid();
  shimWebstreams();
  setupNativeEvents();
  registerTelemetry();
}

function shimSctpSnap() {
  // The SCTP half of WARP. livekit-client owns the RTCConfiguration it hands to
  // `new RTCPeerConnection`, so there's no way to reach it from here. Default the
  // flag on in the global constructor instead; an explicit `enableSctpSnap` in
  // the app's rtcConfig still wins.
  class SctpSnapPeerConnection extends RTCPeerConnection {
    constructor(
      configuration?: ConstructorParameters<typeof RTCPeerConnection>[0]
    ) {
      super({ enableSctpSnap: true, ...configuration });
    }
  }

  // Cast rather than `declare global`, which would ship in the .d.ts and clash
  // with whatever DOM types the consuming app has.
  (globalThis as unknown as { RTCPeerConnection: unknown }).RTCPeerConnection =
    SctpSnapPeerConnection;
}

function livekitRegisterGlobals() {
  let lkGlobal: LiveKitReactNativeInfo = {
    platform: Platform.OS,
    devicePixelRatio: PixelRatio.get(),
    // Platform.Version is an API level (number) on Android and an OS version
    // (string) on iOS, so normalize to a string. livekit-client forwards this as
    // ClientInfo.os_version; without it React Native sessions report no OS
    // version at all, unlike every other mobile SDK.
    osVersion: String(Platform.Version),
  };

  // @ts-ignore
  global.LiveKitReactNativeGlobal = lkGlobal;
  client.setWrapperSdkInfo?.({ sdk: 'REACT_NATIVE', version });
}

function fixWebrtcAdapter() {
  // @ts-ignore
  if (window?.navigator !== undefined) {
    // @ts-ignore
    const { navigator } = window;
    if (navigator.userAgent === undefined) {
      navigator.userAgent = navigator.product ?? 'Unknown';
    }
  }
}

function shimPromiseAllSettled() {
  var allSettled = require('promise.allsettled');
  allSettled.shim();
}

function shimArrayAt() {
  // Some versions of RN don't have Array.prototype.at, which is used by sdp-transform
  if (!Array.prototype.at) {
    var at = require('array.prototype.at');
    at.shim();
  }
}

function shimCryptoUuid() {
  let crypto = global.crypto;
  if (typeof global.crypto?.randomUUID !== 'function') {
    let createRandomUUID = () => {
      return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(
        /[xy]/g,
        function (c) {
          /* eslint-disable no-bitwise */
          const r = (Math.random() * 16) | 0;
          const v = c === 'x' ? r : (r & 0x3) | 0x8;
          return v.toString(16);
        }
      ) as `${string}-${string}-${string}-${string}-${string}`;
    };

    if (!crypto) {
      crypto = {} as typeof global.crypto;
      global.crypto = crypto;
    }
    crypto.randomUUID = createRandomUUID;
  }
}

function shimWebstreams() {
  // @ts-expect-error: global.WritableStream isn't typed here.
  if (typeof global.WritableStream === 'undefined') {
    // @ts-expect-error
    global.WritableStream = WritableStream;
  }

  // @ts-expect-error: global.ReadableStream isn't typed here.
  if (typeof global.ReadableStream === 'undefined') {
    // @ts-expect-error
    global.ReadableStream = ReadableStream;
  }
  // @ts-expect-error: global.CountQueuingStrategy isn't typed here.
  if (typeof global.CountQueuingStrategy === 'undefined') {
    // @ts-expect-error
    global.CountQueuingStrategy = CountQueuingStrategy;
  }
  // @ts-expect-error: global.TransformStream isn't typed here.
  if (typeof global.TransformStream === 'undefined') {
    // @ts-expect-error
    global.TransformStream = TransformStream;
  }
}

export * from './hooks';
export * from './components/BarVisualizer';
export * from './components/LiveKitRoom';
export * from './components/VideoTrack';
export * from './components/VideoView'; // deprecated
export * from './useParticipant'; // deprecated
export * from './useRoom'; // deprecated
export * from './logger';
export * from './audio/AudioManager';
export * from './audio/AudioManagerLegacy';
export * from './audio/MediaRecorder';
export { disableTelemetry } from './telemetry';

export {
  AudioSession,
  AudioDeviceModule,
  AudioEngineMuteMode,
  AudioEngineAvailability,
  audioDeviceModuleEvents,
  RNE2EEManager,
  RNKeyProvider,
  AndroidAudioTypePresets,
};
export type {
  AudioConfiguration,
  AndroidAudioTypeOptions,
  AppleAudioCategory,
  AppleAudioCategoryOption,
  AppleAudioConfiguration,
  AppleAudioMode,
  AudioTrackState,
  LogLevel,
  SetLogLevelOptions,
  RNKeyProviderOptions,
};
