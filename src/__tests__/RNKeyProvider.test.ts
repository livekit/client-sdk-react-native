import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
  RTCFrameCryptorFactory,
  RTCKeyDerivationAlgorithm,
} from '@livekit/react-native-webrtc';
import RNKeyProvider from '../e2ee/RNKeyProvider';

// The real package loads native WebRTC modules, so the enum values are copied from it.
jest.mock('@livekit/react-native-webrtc', () => ({
  RTCKeyDerivationAlgorithm: { PBKDF2: 0, HKDF: 1 },
  RTCFrameCryptorFactory: { createDefaultKeyProvider: jest.fn(() => ({})) },
}));

const createDefaultKeyProvider = jest.mocked(
  RTCFrameCryptorFactory.createDefaultKeyProvider
);

describe('RNKeyProvider', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('derives keys with PBKDF2 by default', () => {
    const provider = new RNKeyProvider({});

    expect(createDefaultKeyProvider).toHaveBeenCalledWith(
      expect.objectContaining({
        keyDerivationAlgorithm: RTCKeyDerivationAlgorithm.PBKDF2,
      })
    );
    expect(provider.rtcKeyProvider).toBe(
      createDefaultKeyProvider.mock.results[0]?.value
    );
  });

  it('passes the key derivation algorithm to the native key provider', () => {
    const provider = new RNKeyProvider({
      keyDerivationAlgorithm: RTCKeyDerivationAlgorithm.HKDF,
    });

    expect(createDefaultKeyProvider).toHaveBeenCalledWith(
      expect.objectContaining({
        keyDerivationAlgorithm: RTCKeyDerivationAlgorithm.HKDF,
      })
    );
    expect(provider.rtcKeyProvider).toBe(
      createDefaultKeyProvider.mock.results[0]?.value
    );
  });
});
