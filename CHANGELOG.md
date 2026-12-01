# @livekit/react-native

## 3.2.1

### Patch Changes

- Add `setLocalParticipantCryptorEnabled` to `RNE2EEManager`, deprecate `setParticipantCryptorEnabled`, and set up the sender cryptor from the local E2EE setting - [#485](https://github.com/livekit/client-sdk-react-native/pull/485) ([@lukasIO](https://github.com/lukasIO))
- Report the OS version in client info. React Native sessions previously sent no `os_version` at all, unlike every other mobile SDK, which left React Native traffic unattributable by OS version in server-side telemetry. - [#504](https://github.com/livekit/client-sdk-react-native/pull/504) ([@xianshijing-lk](https://github.com/xianshijing-lk))
  
  Require `livekit-client` ^2.26.1, the first release carrying `LiveKitReactNativeInfo.osVersion`. Earlier versions reject the field, so the OS version never reaches the server.

## 3.2.0

### Minor Changes

- Update `@livekit/react-native-webrtc` to 150.2.0, which renames its native classes so it can be installed in the same app as other react-native-webrtc forks. - [#488](https://github.com/livekit/client-sdk-react-native/pull/488) ([@davidliu](https://github.com/davidliu))

  Update both packages together: this release doesn't build against earlier `@livekit/react-native-webrtc` versions, and earlier releases of this package don't build against 150.2.0. Expo users also need to update the [Expo plugin](https://github.com/livekit/client-sdk-react-native-expo-plugin).

  If your app uses any of these native names, switch to the new ones:
  - iOS: classes and their headers gain an `LKRN` prefix. The Objective-C setup imports `WebRTCModuleOptions.h` in `AppDelegate`; change it to `#import "LKRNWebRTCModuleOptions.h"`. Use `LKRNWebRTCModuleOptions` in place of `WebRTCModuleOptions`, in Swift too.
  - iOS screen sharing: open the broadcast picker with `NativeModules.LKRNScreenCapturePickerViewManager.show(reactTag)` instead of `NativeModules.ScreenCapturePickerViewManager.show(reactTag)`.
  - Android: `com.oney.WebRTCModule.*` becomes `io.livekit.reactnative.webrtc.*`. Class names are unchanged, so `WebRTCModuleOptions` is now `io.livekit.reactnative.webrtc.WebRTCModuleOptions`.

## 3.1.1

### Patch Changes

- Update `@livekit/react-native-webrtc` to 150.1.1 - [#483](https://github.com/livekit/client-sdk-react-native/pull/483) ([@davidliu](https://github.com/davidliu))

- Fix `MediaRecorder` duplicating audio data after it is stopped and started again - [#478](https://github.com/livekit/client-sdk-react-native/pull/478) ([@RaphaelFakhri](https://github.com/RaphaelFakhri))

## 3.1.0

### Minor Changes

- Update @livekit/react-native-webrtc to 150.1.0. - [#461](https://github.com/livekit/client-sdk-react-native/pull/461) ([@cloudwebrtc](https://github.com/cloudwebrtc))

  iOS: the `LiveKitWebRTC` pod is published to the [livekit/podspecs](https://github.com/livekit/podspecs) spec repo and the CocoaPods trunk. The CocoaPods trunk stops accepting new pods on December 2, 2026, so later `LiveKitWebRTC` versions will only be available from livekit/podspecs. Add both sources to the top of your `ios/Podfile`:

  ```ruby
  source 'https://github.com/livekit/podspecs.git'
  source 'https://cdn.cocoapods.org/'
  ```

  Keep the `cdn.cocoapods.org` line: once a `Podfile` lists any `source`, CocoaPods stops using trunk by default, and your other pods still come from there.

  Expo users don't need to edit the `Podfile` by hand: version 1.1.0 and later of the [Expo plugin](https://github.com/livekit/client-sdk-react-native-expo-plugin) adds these sources during prebuild.

  If `pod install` then reports that it could not find compatible versions for `LiveKitWebRTC`, run `cd ios && pod update LiveKitWebRTC`.

### Patch Changes

- android: Fix build failure on Android Gradle Plugin 9+ for Expo 58+ - [#454](https://github.com/livekit/client-sdk-react-native/pull/454) ([@gabrieldonadel](https://github.com/gabrieldonadel))

- android: Fix useTrackVolume reading audio samples in the wrong byte order - [#466](https://github.com/livekit/client-sdk-react-native/pull/466) ([@darrenabridge](https://github.com/darrenabridge))

- Require `livekit-client` ^2.20.0. Earlier 2.19.x releases pre-allocate media sections in single peer connection mode, which React Native's libwebrtc doesn't support, causing remote tracks to never be subscribed or render black (livekit/client-sdk-js#1977, livekit/client-sdk-js#2113). - [#463](https://github.com/livekit/client-sdk-react-native/pull/463) ([@davidliu](https://github.com/davidliu))

- Fix `useTrackVolume` staying at the last non-zero value when the audio track goes silent - [#473](https://github.com/livekit/client-sdk-react-native/pull/473) ([@RaphaelFakhri](https://github.com/RaphaelFakhri))

- Fix `useRoom` disconnecting the room on every render when `sortParticipants` is passed as an inline function - [#472](https://github.com/livekit/client-sdk-react-native/pull/472) ([@cpruijsen](https://github.com/cpruijsen))

## 3.0.0

### Major Changes

- Move to the LiveKit prefixed WebRTC builds: `io.github.webrtc-sdk:android-prefixed` on Android and the `LiveKitWebRTC` pod on iOS. This prevents collisions against any other WebRTC implementations. - [#455](https://github.com/livekit/client-sdk-react-native/pull/455) ([@davidliu](https://github.com/davidliu))

  Apps that only use the JavaScript API need no changes.

  Native integrations must migrate to the prefixed symbols:
  - Android: `org.webrtc.*` becomes `livekit.org.webrtc.*`.
    Custom `-keep class org.webrtc.**` ProGuard rules must be updated to `livekit.org.webrtc.**`.
  - iOS: types gain an `LK` prefix (`RTCAudioRenderer` becomes `LKRTCAudioRenderer`, `RTCAudioBuffer` becomes `LKRTCAudioBuffer`, and so on).

### Minor Changes

- iOS: align the default `playAndRecord` presets with the LiveKit Swift SDK. - [#455](https://github.com/livekit/client-sdk-react-native/pull/455) ([@davidliu](https://github.com/davidliu))

  The duplex (recording) presets now request `mixWithOthers`, `allowBluetooth`,
  `allowBluetoothA2DP` and `allowAirPlay`, matching `playAndRecordOptions` in the
  Swift SDK. Previously only `allowBluetooth` and `mixWithOthers` were requested,
  so A2DP output devices and AirPlay routes were unavailable during a call on this
  platform but available on others.

  When `preferSpeakerOutput` is set, `defaultToSpeaker` is now requested as well.
  The `videoChat` mode implies a speaker route, but iOS may rewrite the mode when
  Voice Processing I/O is instantiated - the Swift SDK observed it switching to
  `voiceChat`, which routes to the receiver. Requesting the option explicitly
  keeps the speaker route across that rewrite.

  This affects the defaults used by `setupIOSAudioManagement` and the deprecated
  `getDefaultAppleAudioConfigurationForMode`. A custom `IOSAudioSessionPolicy` or
  `AppleAudioConfiguration` is unaffected - those supply their own options.

- iOS: pick the audio session mode based on Apple Voice Processing I/O state. - [#455](https://github.com/livekit/client-sdk-react-native/pull/455) ([@davidliu](https://github.com/davidliu))

  iOS applies a reduced, call-tuned speaker gain while capture is active under the
  `voiceChat`/`videoChat` session modes. Apple Voice Processing I/O compensates
  with its own loudness stage, so with VPIO off remote audio played back
  noticeably quieter.

  `LiveKitWebRTC` 144.7559.15 reports the resolved VPIO state to the audio device
  module's `willEnableEngine` hook. The default recording configuration now uses
  that: with VPIO running it keeps `voiceChat`/`videoChat` as before, and with VPIO
  off (for example after `AudioDeviceModule.setVoiceProcessingEnabled(false)`) it
  switches to the `default` mode, which keeps media gain. That mode routes to the
  receiver, so `preferSpeakerOutput` is expressed through the `defaultToSpeaker`
  category option instead of the implicit routing the chat modes provide. This
  matches what the LiveKit Swift SDK already does.

  `IOSAudioSessionPolicy` gains an optional `recordingWithoutVoiceProcessing`
  configuration for the VPIO-off case. Policies that omit it keep using their
  `recording` configuration for both, so existing setups are unaffected.
  `AudioEngineConfigurationState`, passed to the deprecated
  `setupIOSAudioManagement` callback form, gains a matching
  `isVoiceProcessingEnabled` field.

  Requires `@livekit/react-native-webrtc` with the five-argument `willEnableEngine`
  delegate method. Older versions crash with an unrecognized selector when the
  audio engine first enables.

## 2.12.0

### Minor Changes

- Configure the iOS audio session natively in the default path, removing the audio engine's JS round trip and its deadlock window. Deprecate the unsafe `onConfigureNativeAudio` callback form of `setupIOSAudioManagement`. Developers can instead pass in a static `IOSAudioSessionPolicy`. - [#434](https://github.com/livekit/client-sdk-react-native/pull/434) ([@hiroshihorie](https://github.com/hiroshihorie))

### Patch Changes

- Update @livekit/react-native-webrtc to 144.1.2 - [#434](https://github.com/livekit/client-sdk-react-native/pull/434) ([@hiroshihorie](https://github.com/hiroshihorie))

## 2.11.1

### Patch Changes

- Update @livekit/react-native-webrtc to 144.1.1 - [#423](https://github.com/livekit/client-sdk-react-native/pull/423) ([@davidliu](https://github.com/davidliu))

  144.1.0 had an issue which could cause deadlocks when the audio state had changed.

## 2.11.0

### Minor Changes

- Migrate Apple platforms to AVAudioEngine-based audio device module - [#317](https://github.com/livekit/client-sdk-react-native/pull/317) ([@hiroshihorie](https://github.com/hiroshihorie))

### Patch Changes

- Update `@livekit/react-native-webrtc` to 144.1.0 - [#393](https://github.com/livekit/client-sdk-react-native/pull/393) ([@davidliu](https://github.com/davidliu))

- Update `livekit-client` to 2.19.0 - [#391](https://github.com/livekit/client-sdk-react-native/pull/391) ([@davidliu](https://github.com/davidliu))

- Fix incomplete exports map in package.json, causing a dual-instance of @livekit/components and breaking RoomContext - [#351](https://github.com/livekit/client-sdk-react-native/pull/351) ([@davidliu](https://github.com/davidliu))

- Update `web-streams-polyfill` to 4.3.0 - [#391](https://github.com/livekit/client-sdk-react-native/pull/391) ([@davidliu](https://github.com/davidliu))

- Add polyfills for `CountQueuingStrategy` and `TransformStream` for compatibility with livekit-client - [#391](https://github.com/livekit/client-sdk-react-native/pull/391) ([@davidliu](https://github.com/davidliu))

## 2.11.0-beta.1

### Patch Changes

- Fix incomplete exports map in package.json, causing a dual-instance of @livekit/components and breaking RoomContext - [#351](https://github.com/livekit/client-sdk-react-native/pull/351) ([@davidliu](https://github.com/davidliu))

## 2.11.0-beta.0

### Minor Changes

- Migrate Apple platforms to AVAudioEngine-based audio device module - [#317](https://github.com/livekit/client-sdk-react-native/pull/317) ([@hiroshihorie](https://github.com/hiroshihorie))

## 2.10.2

### Patch Changes

- Additional fix for DOMException polyfil - [#346](https://github.com/livekit/client-sdk-react-native/pull/346) ([@davidliu](https://github.com/davidliu))

## 2.10.1

### Patch Changes

- Fix metro warning on invalid path configuration in package.json - [#343](https://github.com/livekit/client-sdk-react-native/pull/343) ([@davidliu](https://github.com/davidliu))

- Polyfill for DOMException to handle usage in livekit-client - [#341](https://github.com/livekit/client-sdk-react-native/pull/341) ([@davidliu](https://github.com/davidliu))

## 2.10.0

### Minor Changes

- Update @livekit/react-native-webrtc to 144.0.0 - [#335](https://github.com/livekit/client-sdk-react-native/pull/335) ([@davidliu](https://github.com/davidliu))
