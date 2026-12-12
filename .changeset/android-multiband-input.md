---
'@livekit/react-native': patch
---

Fix `useMultibandTrackVolume` on Android analyzing misaligned samples: the FFT analyzer copied the whole backing array of its buffer instead of the bytes written for the frame.
