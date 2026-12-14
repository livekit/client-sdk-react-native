#!/usr/bin/env bash
# Run from the repo root. Optional arguments select a simulator and a prebuilt telemetry Release app.
set -euo pipefail

work=$(mktemp -d)
umask 077
server=
collector=
runner=
cleanup() {
  result=$?
  trap - EXIT
  for child in "$runner" "$collector" "$server"; do
    if [[ -n "$child" ]]; then kill "$child" 2>/dev/null || true; wait "$child" 2>/dev/null || true; fi
  done
  if [[ $result -ne 0 ]]; then
    python3 example/e2e/verify_collector.py --diagnostics "$work" || true
  fi
  exit "$result"
}
trap cleanup EXIT
export LIVEKIT_URL=ws://127.0.0.1:7880 LIVEKIT_API_KEY=devkey LIVEKIT_API_SECRET=secret
device=${1:-$(xcrun simctl list devices available --json | python3 -c '
import json,sys
print(next(d["udid"] for runtime,devices in json.load(sys.stdin)["devices"].items()
           if ".iOS-" in runtime for d in devices if "iPhone" in d["deviceTypeIdentifier"]))')}
xcrun simctl bootstatus "$device" -b
product=${2:-"$work/build/Build/Products/Release-iphonesimulator/LivekitReactNativeExample.app"}
if [[ $# -lt 2 ]]; then
  export BUNDLE_GEMFILE="$PWD/ci/Gemfile"
  (cd example/ios && RCT_USE_PREBUILT_RNCORE=1 RCT_USE_RN_DEP=1 bundle exec pod install)
  xcodebuild -workspace example/ios/LivekitReactNativeExample.xcworkspace -scheme LivekitReactNativeExample \
    -configuration Release -destination "id=$device" -derivedDataPath "$work/build" \
    CODE_SIGNING_ALLOWED=NO ONLY_ACTIVE_ARCH=YES IPHONEOS_DEPLOYMENT_TARGET=15.1 ENTRY_FILE=e2e/telemetry.js build
fi
app=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$product/Info.plist")
xcrun simctl install "$device" "$product"
xcrun simctl privacy "$device" grant microphone "$app"

livekit-server --dev --bind 127.0.0.1 > "$work/server.log" 2>&1 &
server=$!
wait_port() {
  for _ in {1..60}; do
    kill -0 "$2"
    if nc -z 127.0.0.1 "$1" 2>/dev/null; then return; fi
    sleep 1
  done
  return 1
}
wait_port 7880 "$server"
for args in positive disabled; do
  # A separate capture for each app process also catches replay or unmarked SDK records.
  export CAPTURE="$work/$args-collector.json"
  touch "$CAPTURE"
  otelcol-contrib --config example/e2e/collector.yaml > "$work/$args-collector.log" 2>&1 &
  collector=$!
  wait_port 19460 "$collector"
  options=()
  if [[ "$args" == disabled ]]; then options+=(--disable before); else options+=(--publisher-leave --without-weak-ref --reuse-room); fi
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
  runner=
  # Give disconnect and the final scheduled export the same ingestion window on each launch.
  sleep 65
  xcrun simctl terminate "$device" "$app"
  kill "$collector"
  wait "$collector"
  collector=
done
python3 example/e2e/verify_collector.py "$work/positive-collector.json" "$work/positive.json" "$work/disabled.json" "$work/disabled-collector.json"
