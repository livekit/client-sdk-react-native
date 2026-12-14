"""Verify collector file-exporter output for a positive and an opted-out device call."""

import json
from pathlib import Path
import sys


def attributes(obj):
    return {entry["key"]: next(iter(entry["value"].values()), None)
            for entry in obj.get("attributes", [])}


def records(capture, marker=None, all_services=False):
    logs, spans = [], []
    for line in capture.read_text().splitlines():
        batch = json.loads(line)
        for resource_type, scope_type, record_type, result in [
            ("resourceLogs", "scopeLogs", "logRecords", logs),
            ("resourceSpans", "scopeSpans", "spans", spans),
        ]:
            for resource in batch.get(resource_type, []):
                if not all_services and attributes(resource["resource"]).get("service.name") != "livekit-client-react-native":
                    continue
                for scope in resource[scope_type]:
                    result.extend(record for record in scope[record_type]
                                  if marker is None or attributes(record).get("app.call_id") == marker)
    return logs, spans


def verify(capture, positive, disabled, disabled_capture):
    for receipt in [positive, disabled]:
        finish = receipt["events"][-1]
        assert finish["stage"] == "finished" and finish["receivedAfterReconnect"] > 0 and finish["reconnects"] > 0
        assert next(e for e in receipt["events"] if e["stage"] == "startup")["hermes"]

    assert any(e["stage"] == "publisher left" for e in positive["events"]), "publisher stayed connected"
    logs, spans = records(capture, positive["marker"])
    leave_ns = next(e["timeMs"] for e in positive["events"] if e["stage"] == "release publisher") * 1_000_000
    assert not any(s["name"] == "lk.subscribe" and attributes(s).get("lk.outcome") == "cancelled"
                   and int(s["endTimeUnixNano"]) >= leave_ns for s in spans), "publisher departure created a cancelled subscription"
    probes = [r["body"]["stringValue"] for r in logs
              if r.get("body", {}).get("stringValue", "").startswith("rn privacy probe ")]
    expected = ["rn privacy probe https://<redacted>@example.invalid/?access_token=<redacted>"]
    assert probes == expected, "missing attributed and scrubbed SDK warning"
    assert {"lk.connect", "lk.publish", "lk.subscribe", "lk.reconnect"} <= {
        s["name"] for s in spans if attributes(s).get("lk.outcome") == "ok"
    }, "missing successful call span"
    connected = next(e for e in positive["events"] if e["stage"] == "connected")
    track = next(e["trackId"] for e in positive["events"] if e["stage"] == "subscribed")
    assert any(attributes(s).get("lk.room_id") == connected["roomId"]
               and attributes(s).get("lk.participant_id") == connected["participantId"]
               and attributes(s).get("lk.pii.room_name") == positive["marker"]
               and attributes(s).get("lk.pii.participant_identity") == "rn-device" for s in spans), "missing room identity"
    assert any(s["name"] == "lk.connect" and {"join_recv", "pc_created", "pc_connected", "room_connected"}
               <= {e["name"] for e in s.get("events", [])} for s in spans), "missing connect checkpoint"
    assert any(s["name"] == "lk.subscribe" and attributes(s).get("lk.track_id") == track
               and attributes(s).get("lk.track_source") == "SOURCE_CAMERA"
               and any(e["name"] == "first_media" for e in s.get("events", []))
               for s in spans), "missing first_media on the received track"
    assert {"lk.room.disconnected", "custom.rn_probe"} <= {r.get("eventName") for r in logs}
    assert any(r.get("eventName") == "lk.rtc.stats.sample"
               and attributes(r).get("lk.track.direction") == "inbound"
               and attributes(r).get("lk.track_id") == track
               and float(attributes(r).get("lk.rtc.bytes", 0)) > 0 for r in logs), "missing inbound track bytes"
    if positive.get("reuseMarker"):
        prior, _ = records(capture)
        new_room = [r for r in prior if attributes(r).get("lk.pii.room_name") == positive["reuseMarker"]]
        assert any(r.get("eventName") == "custom.reuse_before_attribute" and
                   "app.call_id" not in attributes(r) for r in new_room), "reconnected Room retained an attribute"
        assert any(r.get("eventName") == "custom.reuse_after_attribute" and
                   attributes(r).get("app.call_id") == positive["reuseMarker"] for r in new_room), "missing reapplied attribute"
    negative_logs, negative_spans = records(disabled_capture, all_services=True)
    assert not negative_logs and not negative_spans, f"opted-out process exported {len(negative_logs)} logs and {len(negative_spans)} spans"
    print(f"Positive call: {len(spans)} spans, {len(logs)} logs. Opted-out call: 0 spans, 0 logs.")


def diagnostics(work):
    # Receipts and tool logs can contain call identifiers or credentials. Emit only known fields.
    stages = {"startup", "connected", "published", "subscribed", "media", "release publisher",
              "publisher left", "room reused", "finished", "failed"}
    for mode in ("positive", "disabled"):
        receipt = work / (mode + ".json")
        if receipt.exists():
            events = json.loads(receipt.read_text()).get("events", [])
            print(mode, "stages", [e["stage"] for e in events if e.get("stage") in stages])
            for event in events:
                if event.get("stage") == "failed":
                    where = event.get("at")
                    safe = stages | {"configuration", "room", "connect", "publish", "subscribe", "reconnect",
                                     "peer connections", "active opt-out", "publisher leave", "offline cache", "reuse room", "sibling grant"}
                    print(mode, "failed at", where if where in safe else "device check")
                if event.get("stage") == "media":
                    print(mode, "connected PCs", int(event["peerConnections"]),
                          "reconnects", int(event["reconnects"]), "received bytes", int(event["receivedAfterReconnect"]))
        capture = work / (mode + "-collector.json")
        if capture.exists():
            logs, spans = records(capture)
            print(mode, "collector counts", len(logs), "logs", len(spans), "spans")


if __name__ == "__main__":
    if sys.argv[1] == "--diagnostics":
        diagnostics(Path(sys.argv[2]))
    else:
        capture, positive, disabled, disabled_capture = map(Path, sys.argv[1:])
        verify(capture, json.loads(positive.read_text()), json.loads(disabled.read_text()), disabled_capture)
