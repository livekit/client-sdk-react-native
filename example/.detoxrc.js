/**
 * Detox configuration for the end-to-end tests in `e2e/`.
 *
 * The tests need a local LiveKit server, see `e2e/README.md`.
 *
 * @type {Detox.DetoxConfig}
 */
module.exports = {
  testRunner: {
    args: {
      $0: 'jest',
      config: 'e2e/jest.config.js',
    },
    jest: {
      setupTimeout: 300000,
    },
  },
  apps: {
    'ios.debug': {
      type: 'ios.app',
      binaryPath:
        'ios/build/Build/Products/Debug-iphonesimulator/LivekitReactNativeExample.app',
      // Newer Xcode versions reject the 13.4/14.0 deployment targets of some
      // pods and of the broadcast extension, so they are raised for this build.
      build:
        'xcodebuild -workspace ios/LivekitReactNativeExample.xcworkspace -scheme LivekitReactNativeExample -configuration Debug -sdk iphonesimulator -derivedDataPath ios/build IPHONEOS_DEPLOYMENT_TARGET=15.1',
    },
    'android.debug': {
      type: 'android.apk',
      binaryPath: 'android/app/build/outputs/apk/debug/app-debug.apk',
      testBinaryPath:
        'android/app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk',
      build:
        'cd android && ./gradlew assembleDebug assembleAndroidTest -DtestBuildType=debug && cd ..',
      reversePorts: [8081, 7880, 7881],
    },
  },
  devices: {
    simulator: {
      type: 'ios.simulator',
      device: {
        type: process.env.DETOX_IOS_DEVICE ?? 'iPhone 17e',
      },
    },
    attached: {
      type: 'android.attached',
      device: {
        adbName: process.env.DETOX_ANDROID_DEVICE ?? '.*',
      },
    },
  },
  configurations: {
    'ios.sim.debug': {
      device: 'simulator',
      app: 'ios.debug',
    },
    'android.att.debug': {
      device: 'attached',
      app: 'android.debug',
    },
  },
};
