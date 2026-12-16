---
'@livekit/react-native': minor
---

Send FlexFEC for published video, on by default with adaptive protection: the native `setup` call takes an `enableFlexFec` option on Android and iOS to turn it off for the whole process, the room-level `RoomOptions.flexFec` of `livekit-client` turns it off for one room, and `setPublishFecProtection` and `getPublishFecProtection` set and read the protection of a published video track.
