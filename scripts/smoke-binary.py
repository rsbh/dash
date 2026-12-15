#!/usr/bin/env python3
"""Smoke test for a release archive (dash-<target>.tar.gz), on the machine it is for.

    python3 -I scripts/smoke-binary.py dist-bin/dash-linux-x64.tar.gz 0.1.0

Unpacks the archive, then checks the launcher (bin/dash, as installed) and the
binary on its own (libexec/dash/dash):
  - `--version` prints the expected version
  - `-c 'echo ok'` prints ok through the system dash, when there is one
  - in a pseudo-terminal, dash draws its first frame and quits with `q`, exit 0
Exits non-zero, saying what failed. Needs only the Python standard library.
"""
from __future__ import annotations

import os
import pty
import re
import select
import shutil
import struct
import subprocess
import sys
import tarfile
import tempfile
import time

COLUMNS, ROWS = 100, 30


def read_for(fd: int, seconds: float, until: bytes | None = None) -> bytes:
    """Reads what the pty prints for `seconds`, or until EOF or `until` shows up."""
    out = b""
    end = time.time() + seconds
    while time.time() < end:
        ready, _, _ = select.select([fd], [], [], 0.2)
        if not ready:
            continue
        try:
            chunk = os.read(fd, 65536)
        except OSError:
            break
        if not chunk:
            break
        out += chunk
        if until is not None and until in strip(out).encode():
            break
    return out


def strip(raw: bytes) -> str:
    """The text, without escape sequences."""
    text = re.sub(rb"\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(\x07|\x1b\\)|\x1b[@-_]", b"", raw)
    return text.decode("utf8", "replace")


def stop(pid: int, fd: int) -> None:
    """Kills dash and reaps it. The pty closes first: a process that exits with
    output nobody reads waits for it to drain, so waiting with it open can hang."""
    try:
        os.kill(pid, 9)
    except ProcessLookupError:
        pass
    os.close(fd)
    os.waitpid(pid, 0)


def tui(command: str, version: str, home: str) -> str | None:
    """Opens dash in a pty, waits for its header, presses q. None when all went well."""
    import fcntl
    import termios

    pid, fd = pty.fork()
    if pid == 0:
        env = {
            "PATH": os.environ.get("PATH", "/usr/bin:/bin"),
            "HOME": home,
            "TERM": "xterm-256color",
            "DASH_NO_UPDATE_CHECK": "1",
        }
        try:
            os.execve(command, [command], env)
        finally:
            os._exit(127)
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", ROWS, COLUMNS, 0, 0))
    header = f"dash v{version}".encode()
    out = read_for(fd, 20, until=header)
    if header not in strip(out).encode():
        stop(pid, fd)
        return f"no frame with '{header.decode()}' in 20 s; got:\n{strip(out)[:800]}"
    # The first frame can come before dash reads keys: press q every second.
    # Keep reading meanwhile, so dash never waits on a full pty.
    deadline = time.time() + 10
    pressed = 0.0
    while time.time() < deadline:
        if time.time() - pressed >= 1:
            os.write(fd, b"q")
            pressed = time.time()
        read_for(fd, 0.2)
        done, status = os.waitpid(pid, os.WNOHANG)
        if done:
            os.close(fd)
            code = os.waitstatus_to_exitcode(status)
            return None if code == 0 else f"exited with {code} after q"
    stop(pid, fd)
    return "did not quit within 10 s of q"


def check(command: str, version: str, home: str) -> list[str]:
    failures = []
    env = {**os.environ, "HOME": home, "DASH_NO_UPDATE_CHECK": "1"}
    got = subprocess.run([command, "--version"], capture_output=True, text=True, env=env, timeout=60)
    if got.returncode != 0 or got.stdout.strip() != version:
        failures.append(f"--version: exit {got.returncode}, printed {got.stdout.strip()!r} {got.stderr.strip()!r}")
    if shutil.which("dash") or any(os.path.exists(p) for p in ("/bin/dash", "/usr/bin/dash")):
        got = subprocess.run([command, "-c", "echo ok"], capture_output=True, text=True, env=env, timeout=60)
        if got.returncode != 0 or got.stdout != "ok\n":
            failures.append(f"-c 'echo ok': exit {got.returncode}, printed {got.stdout!r} {got.stderr.strip()!r}")
    else:
        print("  (no system dash here: skipping -c 'echo ok')")
    problem = tui(command, version, home)
    if problem:
        failures.append(f"TUI: {problem}")
    return failures


def main() -> int:
    if len(sys.argv) != 3:
        print(__doc__, file=sys.stderr)
        return 2
    archive, version = sys.argv[1], sys.argv[2]
    work = tempfile.mkdtemp(prefix="dash-smoke-")
    try:
        with tarfile.open(archive) as tar:
            if hasattr(tarfile, "data_filter"):
                tar.extractall(work, filter="data")
            else:  # Python before 3.12 without the backport: our own archive, trusted.
                tar.extractall(work)
        home = os.path.join(work, "home")
        os.mkdir(home)
        failures = []
        for label, command in (
            ("launcher bin/dash", os.path.join(work, "bin", "dash")),
            ("binary libexec/dash/dash", os.path.join(work, "libexec", "dash", "dash")),
        ):
            print(f"{label}:", flush=True)
            found = check(command, version, home)
            failures += [f"{label}: {f}" for f in found]
            print("  ok" if not found else "\n".join(f"  FAIL {f}" for f in found), flush=True)
        return 1 if failures else 0
    finally:
        shutil.rmtree(work, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main())
