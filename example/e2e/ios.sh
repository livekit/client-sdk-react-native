#!/usr/bin/env bash
# Run from the repo root. Optional arguments select a simulator and a prebuilt telemetry Release app.
set -euo pipefail

work=$(mktemp -d)
export CAPTURE="$work/collector.json"
export LIVEKIT_URL=ws://127.0.0.1:7880 LIVEKIT_API_KEY=devkey LIVEKIT_API_SECRET=secret
device=${1:-$(xcrun simctl list devices available --json | python3 -c '
import json,sys
print(next(d["udid"] for runtime,devices in json.load(sys.stdin)["devices"].items()
           if ".iOS-" in runtime for d in devices if "iPhone" in d["deviceTypeIdentifier"]))')}
xcrun simctl bootstatus "$device" -b
product=${2:-"$work/build/Build/Products/Release-iphonesimulator/LivekitReactNativeExample.app"}
if [[ $# -lt 2 ]]; then
  (cd example/ios && RCT_USE_PREBUILT_RNCORE=1 RCT_USE_RN_DEP=1 pod install)
  xcodebuild -workspace example/ios/LivekitReactNativeExample.xcworkspace -scheme LivekitReactNativeExample \
    -configuration Release -destination "id=$device" -derivedDataPath "$work/build" \
    CODE_SIGNING_ALLOWED=NO ONLY_ACTIVE_ARCH=YES IPHONEOS_DEPLOYMENT_TARGET=15.1 ENTRY_FILE=e2e/telemetry.js build
fi
app=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$product/Info.plist")
xcrun simctl install "$device" "$product"
xcrun simctl privacy "$device" grant microphone "$app"

livekit-server --dev --bind 127.0.0.1 > "$work/server.log" 2>&1 &
server=$!
otelcol-contrib --config example/e2e/collector.yaml > "$work/collector.log" 2>&1 &
collector=$!
trap 'kill "$server" "$collector" 2>/dev/null || true' EXIT
for port in 7880 19460; do
  for _ in {1..60}; do
    kill -0 "$server"
    kill -0 "$collector"
    if nc -z 127.0.0.1 "$port"; then break; fi
    sleep 1
  done
  nc -z 127.0.0.1 "$port"
done
for args in positive disabled; do
  options=()
  if [[ "$args" == disabled ]]; then options+=(--disable before); else options+=(--publisher-leave); fi
  python3 example/e2e/telemetry_runner.py ios --collector http://127.0.0.1:19460 \
    --receipt "$work/$args.json" ${options[@]+"${options[@]}"} > "$work/$args.log" &
  runner=$!
  for _ in {1..60}; do
    if grep -q '^ready$' "$work/$args.log"; then break; fi
    kill -0 "$runner"
    sleep 1
  done
  xcrun simctl launch "$device" "$app"
  wait "$runner"
  # Give disconnect and the final scheduled export the same ingestion window on each launch.
  sleep 65
  xcrun simctl terminate "$device" "$app"
done
python3 example/e2e/verify_collector.py "$CAPTURE" "$work/positive.json" "$work/disabled.json"
