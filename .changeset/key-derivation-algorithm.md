---
'@livekit/react-native': minor
---

Add `keyDerivationAlgorithm` to `RNKeyProviderOptions`. It defaults to PBKDF2, as before; set `RTCKeyDerivationAlgorithm.HKDF` to decrypt media from `livekit-client` peers that set raw `Uint8Array` keys, which livekit-client derives with HKDF.
