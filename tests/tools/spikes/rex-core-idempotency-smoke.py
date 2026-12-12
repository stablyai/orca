"""Characterize native create deduplication on a disposable Rex 1.0.1 server."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time
import uuid


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--rex", required=True, type=Path)
    args = parser.parse_args()
    rex = str(args.rex.resolve(strict=True))
    with tempfile.TemporaryDirectory(prefix="rx-core.") as temporary:
        root = Path(temporary)
        home = root / "home"
        home.mkdir()
        config = root / "config.lua"
        config.write_text("")
        socket = root / "s"
        env = dict(os.environ, ORCA_BACKGROUND_LAUNCH="1", HOME=str(home), XDG_CONFIG_HOME=str(home / "config"),
                   XDG_STATE_HOME=str(home / "state"), XDG_CACHE_HOME=str(home / "cache"),
                   XDG_DATA_HOME=str(home / "data"))

        def call(method, payload=None):
            result = subprocess.run(
                [rex, "--server", f"unix://{socket}", "--autostart=false", "api", "call",
                 method, json.dumps(payload or {})],
                env=env, check=True, capture_output=True, text=True, timeout=10)
            return json.loads(result.stdout)

        def start(log):
            server = subprocess.Popen(
                [rex, "server", "run", "--listen", f"unix://{socket}", "--state-dir",
                 str(root / "state"), "--config", str(config), "--restore=true",
                 "--socket-mode", "0600"],
                env=env, stdout=log, stderr=subprocess.STDOUT)
            deadline = time.monotonic() + 10
            try:
                while time.monotonic() < deadline:
                    if server.poll() is not None:
                        raise RuntimeError("Disposable server exited")
                    if socket.is_socket():
                        try:
                            return server, call("server.status")
                        except subprocess.CalledProcessError:
                            pass
                    time.sleep(0.05)
                raise RuntimeError("Disposable server did not start")
            except BaseException:
                stop(server)
                raise

        def stop(server):
            if server.poll() is None:
                server.terminate()
                try:
                    server.wait(timeout=8)
                except subprocess.TimeoutExpired:
                    server.kill()
                    server.wait()

        with (root / "server.log").open("w") as log:
            server, before = start(log)
            key = "orca-ga-" + str(uuid.uuid4())
            payload = {"label": key, "idempotency_key": key}
            try:
                require(before["api_revision"] == 31, "Unexpected API revision")
                with ThreadPoolExecutor(max_workers=4) as pool:
                    responses = list(pool.map(lambda _: call("session.create", payload), range(4)))
                require(all(response == responses[0] for response in responses), "Concurrent responses differ")
                require(call("server.status")["session_count"] == before["session_count"] + 1, "Expected exactly one created session")
                sequential = call("session.create", payload)
                require(sequential == responses[0], "Sequential replay changed receipt")
                print("PASS four concurrent and one sequential same-principal requests create one session")
                other = dict(payload, label=key + "-different")
                try:
                    changed = call("session.create", other)
                except subprocess.CalledProcessError:
                    print("OBSERVED changed payload with same key rejected")
                else:
                    require(changed == responses[0], "Changed payload returned a different receipt")
                    print("OBSERVED changed payload with same key returns cached response")
                require(call("server.status")["session_count"] == before["session_count"] + 1, "Expected exactly one created session")
                original_id = responses[0]["session_id"]
            finally:
                stop(server)
            server, restarted = start(log)
            try:
                require(restarted["instance_id"] != before["instance_id"], "Server instance did not change")
                require(restarted["session_count"] == before["session_count"] + 1, "Restored session count differs")
                restored = call("session.list")["sessions"] or []
                require(any(item["session_id"] == original_id for item in restored), "Original session did not survive restart")
                response = call("session.create", payload)
                count = call("server.status")["session_count"]
                require(response["session_id"] != original_id and count == restarted["session_count"] + 1, "Expected a new session after restart")
                print("PASS negative boundary: restored session survives; same key after server restart creates another session")
            finally:
                stop(server)


if __name__ == "__main__":
    main()
