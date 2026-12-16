"""Run one example-app call. Start before launching the telemetry entry on the device."""

import argparse
import base64
import hashlib
import hmac
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import os
from pathlib import Path
import signal
import subprocess
import time
import uuid


def encode(data):
    return base64.urlsafe_b64encode(data).rstrip(b"=")


def join_token(room, granted, subject="rn-device"):
    now = int(time.time())
    claims = {
        "iss": os.environ["LIVEKIT_API_KEY"],
        "sub": subject,
        "nbf": now - 5,
        "exp": now + 600,
        "video": {"roomJoin": True, "room": room},
    }
    if granted:
        claims["observability"] = {"clientWrite": True}
    parts = [encode(json.dumps(v).encode()) for v in ({"alg": "HS256", "typ": "JWT"}, claims)]
    signature = hmac.new(os.environ["LIVEKIT_API_SECRET"].encode(), b".".join(parts), hashlib.sha256)
    return b".".join([*parts, encode(signature.digest())]).decode()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("platform", choices=["ios", "android"])
    parser.add_argument("--port", type=int, default=19458, help="Host port forwarded to device loopback:19458")
    parser.add_argument("--single-pc", action="store_true")
    parser.add_argument("--disable", choices=["before", "after", "active"])
    parser.add_argument("--inspect-cache", action="store_true", help="Record native cache counts")
    parser.add_argument("--offline-telemetry", action="store_true", help="Fail ingest requests in the test app to exercise durable replay")
    parser.add_argument("--publisher-leave", action="store_true", help="Have the remote media publisher leave before the receiving Room disconnects")
    parser.add_argument("--reuse-room", action="store_true", help="Connect the same Room to another call after disconnect")
    parser.add_argument("--without-weak-ref", action="store_true", help="Exercise a Hermes runtime with WeakRef unavailable during the call")
    parser.add_argument("--grantless", action="store_true")
    parser.add_argument("--grantless-sibling", action="store_true")
    parser.add_argument("--hold-sibling-grant", action="store_true", help="Hold the sibling Room on its initially grantless token and record when staging offers refresh")
    parser.add_argument("--reconnect", choices=["signal-reconnect", "resume-reconnect", "full-reconnect"], default="full-reconnect")
    parser.add_argument("--collector", help="Local collector URL for self-hosted CI")
    parser.add_argument("--receipt", required=True, type=Path)
    args = parser.parse_args()
    marker = "rn458-" + uuid.uuid4().hex
    room = marker
    config = {
        "marker": marker, "singlePC": args.single_pc, "reconnect": args.reconnect,
        "disabled": args.disable, "url": os.environ["LIVEKIT_URL"], "publisherLeave": args.publisher_leave,
        "withoutWeakRef": args.without_weak_ref, "inspectCache": args.inspect_cache or args.offline_telemetry, "offlineTelemetry": args.offline_telemetry,
    }
    if args.collector:
        config["collector"] = args.collector
    receipt = {
        "platform": args.platform, "singlePC": args.single_pc, "disable": args.disable,
        "clientWrite": not args.grantless, "collectorOverride": bool(args.collector),
        "reconnect": args.reconnect, "offlineTelemetry": args.offline_telemetry, "marker": marker, "started": int(time.time()), "events": [],
    }
    if args.reuse_room:
        config["reuseMarker"] = marker + "-reuse"
        receipt["reuseMarker"] = config["reuseMarker"]
    if args.disable == "active":
        config["afterDisableMarker"] = marker + "-after-disable"
        receipt["afterDisableMarker"] = config["afterDisableMarker"]
    if args.grantless_sibling or args.hold_sibling_grant:
        config["holdSiblingGrant"] = args.hold_sibling_grant
        receipt["holdSiblingGrant"] = args.hold_sibling_grant
        config["siblingMarker"] = marker + "-sibling"
        receipt["siblingMarker"] = config["siblingMarker"]
    finished = False
    publisher_left = False

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_GET(self):
            hosts = {"127.0.0.1:19458"}
            if args.platform == "android":
                hosts.add(f"10.0.2.2:{args.port}")
            if self.path != "/config/" + args.platform or self.headers.get("Host") not in hosts:
                self.send_error(404)
                return
            launch = {**config, "token": join_token(room, not args.grantless)}
            if args.reuse_room:
                launch["reuseToken"] = join_token(config["reuseMarker"], True, "rn-reused")
            if args.grantless_sibling or args.hold_sibling_grant:
                launch["siblingToken"] = join_token(room, False, "rn-grantless")
            body = json.dumps(launch).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)
            print("configuration served", flush=True)

        def do_POST(self):
            nonlocal finished, publisher_left
            if self.path != "/result":
                self.send_error(404)
                return
            result = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            receipt["events"].append(result)
            args.receipt.write_text(json.dumps(receipt, indent=2))
            if args.publisher_leave and result["stage"] == "release publisher":
                publisher_left = True
                peer.terminate()
            finished = result["stage"] in ("failed", "finished")
            print(result["stage"], flush=True)
            self.send_response(204)
            self.end_headers()

    def terminate(signum, frame):
        raise SystemExit(1)

    signal.signal(signal.SIGTERM, terminate)
    with HTTPServer(("127.0.0.1", args.port), Handler) as server:
        server.timeout = 1
        with subprocess.Popen(["lk", "room", "join", "--identity", "rn-peer", "--publish-demo", "--auto-subscribe", room],
                              stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) as peer:
            try:
                print("ready", flush=True)
                deadline = time.monotonic() + 300
                while not finished and time.monotonic() < deadline and (publisher_left or peer.poll() is None):
                    server.handle_request()
            finally:
                peer.terminate()
                try:
                    peer.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    peer.kill()
                    peer.wait()
    if not finished or receipt["events"][-1]["stage"] != "finished":
        raise SystemExit("Device call did not complete")


if __name__ == "__main__":
    main()
