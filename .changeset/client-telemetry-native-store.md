---
'@livekit/react-native': minor
---

Add LiveKit Cloud client diagnostics on iOS and Android, including device state and an app-private cache for pending uploads. Call `disableTelemetry()` before creating a Room on each launch to opt out. See the README for collected data and app store disclosures. Signaling now reports the React Native wrapper version as its primary SDK version and includes the underlying JavaScript SDK version where the signaling protocol supports it.
