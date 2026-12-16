#!/usr/bin/env bash
# Run from the repository root. Every operation opens the actual store in a fresh process.
set -euo pipefail

work=$(mktemp -d)
trap 'chmod -R u+w "$work"; rm -rf "$work"' EXIT
mkdir "$work/state"
case "$1" in
  ios)
    xcrun swiftc ios/LKBatchStore.swift example/e2e/cache/main.swift -o "$work/cache"
    cache=("$work/cache" "$work/state")
    ;;
  android)
    kotlinc android/src/main/java/com/livekit/reactnative/BatchStore.kt example/e2e/cache/CacheTest.kt \
      -include-runtime -d "$work/cache.jar"
    cache=(java -jar "$work/cache.jar" "$work/state")
    ;;
  *) exit 2 ;;
esac
run() { "${cache[@]}" "$@"; }

# Over budget by one byte: account for the incoming id without displacing a durable neighbor.
[[ $(run put oversized 01234567890123456) == oversized && $(run list) == "" ]] || exit 1
[[ $(run put boundary 0123456789012345) == "" ]] || exit 1
[[ $(run put oversized 01234567890123456) == oversized && $(run list) == boundary ]] || exit 1
[[ $(run read boundary) == 0123456789012345 && $(run remove boundary) == ok ]] || exit 1

run put parent ab
run put neighbor c
[[ $(run replace parent neighbor a right b) == false ]]
[[ $(run replace parent left 0123456789012345 right b) == false ]]
[[ $(run list) == neighbor,parent && $(run read parent) == ab ]]
[[ $(run replace parent left a right b) == true ]]
[[ $(run list) == left,neighbor,right ]]

# Reconstruct a process death after the first child moved out of the committed journal.
queue="$work/state/queue"
mkdir "$queue/.split"
printf left > "$queue/.split/.parent"
printf a > "$queue/first"
printf b > "$queue/.split/second"
[[ $(run list) == first,neighbor,right,second ]]
[[ $(run read first) == a && $(run read second) == b && $(run read neighbor) == c ]]
[[ $(run replace right x a y b) == false ]]

# An unreadable batch remains present. Restore access and read its original bytes.
chmod 000 "$queue/neighbor"
[[ $(run read neighbor) == unavailable && $(run list) == first,neighbor,right,second ]]
chmod 600 "$queue/neighbor"
[[ $(run read neighbor) == c && $(run read absent) == "-" ]]
chmod 000 "$queue"
[[ $(run list) == unavailable && $(run read neighbor) == unavailable ]]
chmod 500 "$queue"
[[ $(run remove neighbor) == unavailable && $(run read neighbor) == c ]]
chmod 700 "$queue"
[[ $(run remove first) == ok && $(run remove first) == ok ]]
# An evicted journal manifest is recoverable after the cache age limit; unrelated batches survive.
mkdir "$queue/.split"
printf z > "$queue/.split/orphan"
[[ $(run list) == unavailable ]]
touch -t 200001010000 "$queue/.split"
[[ $(run list) == neighbor,right,second && $(run read neighbor) == c ]]

# The marker can be written while the queue cannot be deleted. Relaunches must see no batches.
chmod 500 "$queue"
[[ $(run clear) == false && -f "$work/state/purge" ]]
[[ -f "$queue/neighbor" && $(run list) == unavailable && $(run read neighbor) == unavailable ]]
chmod 700 "$queue"
[[ $(run list) == "" && ! -e "$work/state/purge" && ! -e "$queue/neighbor" ]]
run put fresh ok
[[ $(run list) == fresh && $(run read fresh) == ok ]]
[[ $(run clear) == true && $(run list) == "" && $(run clear) == true ]]
# When the OS also forbids recording intent, the next enabled launch can still find the old file.
run put retained z
chmod 500 "$work/state/queue" "$work/state"
[[ $(run clear) == false && ! -e "$work/state/purge" ]]
chmod 700 "$work/state" "$work/state/queue"
[[ $(run read retained) == z ]]
[[ $(run clear) == true && $(run list) == "" ]]
echo "Native $1 cache passed split, interruption, failed purge and relaunch checks."
