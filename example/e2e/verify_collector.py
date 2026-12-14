"""Verify collector file-exporter output for a positive and an opted-out device call."""

import json
from pathlib import Path
import sys


def attributes(obj):
    return {entry["key"]: next(iter(entry["value"].values()), None)
            for entry in obj.get("attributes", [])}


def records(capture, marker):
    logs, spans = [], []
    for line in capture.read_text().splitlines():
        batch = json.loads(line)
        for resource_type, scope_type, record_type, result in [
            ("resourceLogs", "scopeLogs", "logRecords", logs),
            ("resourceSpans", "scopeSpans", "spans", spans),
        ]:
            for resource in batch.get(resource_type, []):
                if attributes(resource["resource"]).get("service.name") != "livekit-client-react-native":
                    continue
                for scope in resource[scope_type]:
                    result.extend(record for record in scope[record_type]
                                  if attributes(record).get("app.call_id") == marker)
    return logs, spans


def verify(capture, positive, disabled):
    for receipt in [positive, disabled]:
        finish = receipt["events"][-1]
        assert finish["stage"] == "finished" and finish["receivedAfterReconnect"] > 0 and finish["reconnects"] > 0
        assert next(e for e in receipt["events"] if e["stage"] == "startup")["hermes"]

    left = next(e for e in positive["events"] if e["stage"] == "publisher left")
    logs, spans = records(capture, positive["marker"])
    leave_ns = next(e["timeMs"] for e in positive["events"] if e["stage"] == "release publisher") * 1_000_000
    assert not any(s["name"] == "lk.subscribe" and attributes(s).get("lk.outcome") == "cancelled"
                   and int(s["endTimeUnixNano"]) >= leave_ns for s in spans), "publisher departure created a cancelled subscription"
    probes = [r["body"]["stringValue"] for r in logs
              if r.get("body", {}).get("stringValue", "").startswith("rn privacy probe ")]
    expected = ["rn privacy probe https://<redacted>@example.invalid/?access_token=<redacted>"]
    assert probes == expected or (not left["weakRef"] and not probes), "unexpected SDK warning capture"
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
    assert records(capture, disabled["marker"]) == ([], []), "opted-out call reached collector"
    print(f"Positive call: {len(spans)} spans, {len(logs)} logs. Opted-out call: 0 spans, 0 logs.")


if __name__ == "__main__":
    capture, positive, disabled = map(Path, sys.argv[1:])
    verify(capture, json.loads(positive.read_text()), json.loads(disabled.read_text()))
