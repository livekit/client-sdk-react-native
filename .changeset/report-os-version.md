---
'@livekit/react-native': patch
---

Report the OS version in client info. React Native sessions previously sent no `os_version` at all, unlike every other mobile SDK, which left React Native traffic unattributable by OS version in server-side telemetry. Requires a `livekit-client` that forwards `LiveKitReactNativeInfo.osVersion`.
