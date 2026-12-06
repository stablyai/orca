"""Opt-in native dispatch regression probes; never use a running Rex server."""
import argparse
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time


def run_case(root, rex, wasm, name, mode, creates):
    with tempfile.TemporaryDirectory(prefix="rx-core.") as temporary:
        directory = Path(temporary)
        socket = directory / "s"
        home = directory / "home"
        home.mkdir()
        config = directory / "config.lua"
        config.write_text("")
        server_log = directory / "server.log"
        probe_env = dict(os.environ, ORCA_BACKGROUND_LAUNCH="1")
        server_env = dict(
            probe_env, HOME=str(home),
            XDG_CONFIG_HOME=str(home / "config"),
            XDG_STATE_HOME=str(home / "state"),
            XDG_CACHE_HOME=str(home / "cache"),
            XDG_DATA_HOME=str(home / "data"),
        )
        with server_log.open("w") as log:
            server = subprocess.Popen(
                [rex, "server", "run", "--listen", f"unix://{socket}",
                 "--state-dir", str(directory / "state"), "--config", str(config),
                 "--restore=false", "--socket-mode", "0600"],
                env=server_env, stdout=log, stderr=subprocess.STDOUT,
            )
            try:
                deadline = time.monotonic() + 10
                while not socket.is_socket():
                    if server.poll() is not None or time.monotonic() >= deadline:
                        raise RuntimeError("Disposable Rex server did not start")
                    time.sleep(0.05)
                command = [
                    "node", "--import", "tsx",
                    str(root / f"tests/tools/spikes/rex-core-{name}-smoke.ts"),
                    str(socket), str(wasm),
                    str(root / "out/main/rex-snapshot-worker-entry.js"),
                    str(root / "out/main/rex-launch-worker-entry.js"),
                ]
                if mode:
                    command.append(mode)
                subprocess.run(command, cwd=root, env=probe_env, check=True, timeout=120)
                # Native receipts, not merely controller-side method counts.
                lines = [
                    line for line in server_log.read_text().splitlines()
                    if "netapi_method=session.create" in line
                ]
                if len(lines) != creates or any("rpc_status=200" not in line for line in lines):
                    raise AssertionError(f"Expected {creates} successful native creates, got {len(lines)} receipts")
                print(f"PASS {name} {mode}: {creates} native creates", flush=True)
            finally:
                if server.poll() is None:
                    server.terminate()
                    try:
                        server.wait(timeout=8)
                    except subprocess.TimeoutExpired:
                        server.kill()
                        server.wait()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--wasm", required=True, type=Path, help="Verified Ghostty 1.0.2 small WASM")
    parser.add_argument("--rex", default="rex", help="Pinned Rex Server 1.0.1 executable")
    args = parser.parse_args()
    rex = shutil.which(args.rex)
    if not rex:
        parser.error("Rex executable not found")
    root = Path(__file__).resolve().parents[3]
    wasm = args.wasm.resolve(strict=True)
    for mode in ("rpc-budget", "send-budget", "cancel", "post-create"):
        run_case(root, rex, wasm, "create-not-sent", mode, 1)
    run_case(root, rex, wasm, "retirement-release", "", 2)
    run_case(root, rex, wasm, "cancel-after-save", "confirmed", 2)
    run_case(root, rex, wasm, "cancel-after-save", "uncertain", 1)
    run_case(root, rex, wasm, "cancel-after-save", "gate-cleanup", 2)
    if Path("/bin/zsh").is_file():
        run_case(root, rex, wasm, "configured-zsh", "", 3)


if __name__ == "__main__":
    main()
