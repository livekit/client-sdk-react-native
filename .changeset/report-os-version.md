---
'@livekit/react-native': patch
---

Report the OS version in client info. React Native sessions previously sent no `os_version` at all, unlike every other mobile SDK, which left React Native traffic unattributable by OS version in server-side telemetry.

Require `livekit-client` ^2.26.1, the first release carrying `LiveKitReactNativeInfo.osVersion`. Earlier versions reject the field, so the OS version never reaches the server.
