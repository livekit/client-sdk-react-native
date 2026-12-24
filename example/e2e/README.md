# End-to-end tests

[Detox](https://wix.github.io/Detox/) tests that drive the example app against a
local LiveKit server. They join a room through the pre-join page, check on the
server that the camera is published, and set the FlexFEC protection of the
camera track with `setPublishFecProtection`.

## Prerequisites

- `yarn bootstrap` from the repository root.
- A local LiveKit server, for example from Homebrew:

  ```sh
  brew install livekit
  yarn example e2e:server   # livekit-server --dev --bind 0.0.0.0
  ```

  `--dev` uses the API key `devkey` and secret `secret`, which the tests use by
  default.

- iOS: Xcode, a simulator (`DETOX_IOS_DEVICE`, default `iPhone 17e`) and
  [applesimutils](https://github.com/wix/AppleSimulatorUtils)
  (`brew tap wix/brew && brew install applesimutils`). The simulator has no
  camera, so its video track sends no media and the server never completes the
  publication: on iOS the test only checks that the participant joined.
- Android: an attached device or a running emulator. Detox forwards ports 8081,
  7880 and 7881 with `adb reverse`, so the app reaches the server at
  `ws://localhost:7880` on Android too. Set `DETOX_ANDROID_DEVICE` to an adb
  serial when several devices are attached.

## Running

```sh
yarn example e2e:build:ios && yarn example e2e:test:ios
yarn example e2e:build:android && yarn example e2e:test:android
```

The Metro packager must be running (`yarn example start`) for debug builds.

| Variable             | Default               | Meaning                                                       |
| -------------------- | --------------------- | ------------------------------------------------------------- |
| `LIVEKIT_URL`        | `ws://localhost:7880` | Server the app joins, as seen from the device and the test.   |
| `LIVEKIT_API_KEY`    | `devkey`              | Key used to create tokens and to query the server.            |
| `LIVEKIT_API_SECRET` | `secret`              | Secret for the key above.                                     |
| `E2E_EXPECT_FEC`     | `unsupported`         | `supported` once `@livekit/react-native-webrtc` has FlexFEC. |

With an `@livekit/react-native-webrtc` that has no
`RTCRtpSendParameters.fecProtection`, the native module drops the request and
the track keeps reporting `adaptive`; that is what the test expects by default.
With a version that has it, run with `E2E_EXPECT_FEC=supported` to expect the
requested `minimum/medium`.
