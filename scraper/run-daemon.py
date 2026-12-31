#!/usr/bin/env python3
"""
run-daemon.py — double-fork daemonizer + restart-on-nonzero supervisor for the
pipeline workers.

REBUILT 2026-11-26: the container recycle restored the workspace to its
git-tracked state, and this file (untracked) was lost. Restored to the
documented contract so boot-hook.sh revival works again.

HARDENED 2026-12-03 (v2, race fix): boot 2026-12-03T10:19:58Z — two concurrent
boot-hook invocations (.zscripts/dev.sh boot + watchdog-service first pass)
raced the check-then-write lock window and produced DOUBLE imgupgrade and
castaudit supervisors, double-burning the shared z-ai quota on 429 retries and
racing on checkpoint writes. Fix:
- flock(LOCK_EX|LOCK_NB) acquired in the PARENT before the double-fork —
  atomic single-winner arbitration between concurrent starters.
- the supervisor holds the flock fd for its whole life; flock is released by
  the kernel automatically on death, so stale locks can never fake a holder.
- legacy transition: recorded-pid check kept as fallback while pre-flock
  supervisors are still alive (they don't hold flock, but they do write pids).
- pid written by the parent BEFORE the first fork (shrinks the legacy
  check-then-write window to ~zero; the flock closes it entirely).
- SIGTERM/SIGINT handler removes the lock ONLY if it still contains our own
  pid — a killed orphan can no longer delete the real supervisor's lock.

HARDENED 2026-12-31 (v3, orphan reaping): boots 10:15/10:21/10:29/10:37 — the
platform SIGKILLed three successive imgupgrade supervisors WITHOUT delivering
SIGTERM (no signal lines in the daemon log, lock files left stale, flock free).
Each death left its worker chain (sh + bun) alive and reparented to init, and
each revival then spawned a FRESH chain next to the orphans: four concurrent
imgupgrade chains quadrupled image-search traffic into a self-inflicted 429
storm (all four grinding the same 19-target retry queue with the checkpoint
directory empty after the recycle). Fix:
- ORPHAN REAPING: once this supervisor has won the flock, no other supervisor
  of this daemon is alive BY DEFINITION — so every process matching the
  daemon's worker signature is an orphan of a dead generation. The supervisor
  scans /proc cmdlines, TERMs the orphan process groups, KILLs survivors
  after 3s, and only then spawns its own worker.
- Consequence worth knowing: a MANUALLY run worker script (e.g. `bun run
  scraper/portrait-retry.ts` in a shell) matches the signature and will be
  reaped when its daemon's supervisor next (re)starts. Stop the daemon first
  if you need a manual run to survive a revival.

Usage:
    python3 scraper/run-daemon.py <name> <command> [args...]
    python3 scraper/run-daemon.py devserver   bun run dev
    python3 scraper/run-daemon.py imgupgrade  sh -c 'bun run scraper/main-image-upgrade.ts && bun run scraper/portrait-retry.ts'
    python3 scraper/run-daemon.py auditchain  sh -c 'bun run scraper/grid-judge.ts'

Contract (documented in boot-hook.sh, portrait-retry.ts, watchdog notes):
- Daemonizes via double-fork; the caller returns immediately (exit 0 on success).
- Worker stdout+stderr append to scraper/logs/<name>.daemon.log.
- Lock file scraper/logs/<name>.daemon.lock holds the supervisor pid, and the
  live supervisor holds an exclusive flock on it for its lifetime.
- Refuses double-starts while another starter holds the flock or the recorded
  pid is alive (legacy); stale (dead-pid) locks are treated as absent, so
  re-invoking is always safe.
- Supervisor restarts the worker on NONZERO exit after 15s
  ("daemon restarts the pass in 15s" — dry-window contract of portrait-retry /
  grid-judge circuit breakers).
- Worker exit 0 = work complete for now; supervisor removes the lock and exits.
  The next boot-hook revival re-runs it; completed workers no-op instantly.
- SIGTERM/SIGINT: supervisor kills the current worker, removes the lock (only
  if it is still ours), exits.
"""

import fcntl
import os
import signal
import subprocess
import sys
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LOGS = os.path.join(ROOT, "scraper", "logs")
RESTART_DELAY = 15  # seconds; the documented "restarts the pass in 15s"


def pid_alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True  # exists but owned by someone else — still alive
    except OSError:
        return False
    # The pid exists — but after a container recycle the pid space is reused
    # and a stale lock may point at an unrelated process. A real supervisor
    # was launched as `python3 .../run-daemon.py <name> ...`; verify cmdline.
    try:
        with open(f"/proc/{pid}/cmdline", "rb") as f:
            cmd = f.read().replace(b"\x00", b" ").decode("utf-8", "replace")
        return "run-daemon.py" in cmd
    except OSError:
        return True  # cannot inspect (different mount ns?) — assume alive


def read_lock(lock_path: str):
    try:
        with open(lock_path) as f:
            return int(f.read().strip())
    except (ValueError, OSError):
        return None


def remove_own_lock(lock_path: str, logf=None) -> None:
    """Remove the lock file only if it still records OUR pid — never delete a
    live sibling's lock (2026-12-03 race fix: a SIGTERMed orphan used to nuke
    the real supervisor's lock, after which the next boot-hook spawned a third
    duplicate)."""
    try:
        if read_lock(lock_path) == os.getpid():
            os.remove(lock_path)
    except OSError:
        pass


def stamp() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


# ---- 2026-12-31 v3: orphan reaping ----------------------------------------
# Distinctive cmdline substrings that identify each daemon's worker tree.
# The map covers daemons whose command line doesn't name a script
# (devserver is just `bun run dev`); everything else derives signatures
# from its own command tokens below.
WORKER_SIGNATURES = {
    "imgupgrade": ["scraper/main-image-upgrade.ts", "scraper/portrait-retry.ts"],
    "devserver": ["next dev", "next-server"],
    "chardatafill": ["personality-fill.mjs"],
    "auditchain": ["scraper/grid-judge.ts"],
}


def worker_signatures(name: str, cmd) -> list:
    sigs = list(WORKER_SIGNATURES.get(name, []))
    for tok in " ".join(cmd).split():
        if "/" in tok and tok.split("?")[0].endswith((".ts", ".tsx", ".mjs", ".py", ".js", ".sh")):
            if tok not in sigs:
                sigs.append(tok)
    return sigs


def find_orphans(sigs) -> list:
    """[(pid, pgid, cmdline)] of live processes matching a worker signature.
    Cheap /proc scan (no ps dependency). Never returns ourselves or members
    of our own process group — the supervisor can never reap itself."""
    me = os.getpid()
    try:
        my_pgid = os.getpgid(0)
    except OSError:
        my_pgid = os.getpgrp()
    hits = []
    for entry in os.listdir("/proc"):
        if not entry.isdigit():
            continue
        pid = int(entry)
        if pid == me or pid == 1:
            continue
        try:
            with open(f"/proc/{pid}/cmdline", "rb") as f:
                cmd = f.read().replace(b"\x00", b" ").decode("utf-8", "replace")
        except OSError:
            continue  # raced exit, or not ours to read
        if not cmd:
            continue  # kernel thread / zombie
        if any(s in cmd for s in sigs):
            try:
                pgid = os.getpgid(pid)
            except OSError:
                continue
            if pgid == my_pgid:
                continue
            hits.append((pid, pgid, cmd[:90]))
    return hits


def reap_orphans(sigs, w) -> None:
    """Kill worker trees left behind by a SIGKILLed predecessor. Only ever
    called AFTER this supervisor won the flock — so by the single-winner
    contract, every matching process belongs to a dead generation."""
    orphans = find_orphans(sigs)
    if not orphans:
        return
    for pid, pgid, cmd in orphans:
        w(f"v3 reap: orphaned worker pid={pid} pgid={pgid} TERM — {cmd}")
        try:
            os.killpg(pgid, signal.SIGTERM)
        except OSError:
            pass
    time.sleep(3)
    for pid, pgid, cmd in find_orphans(sigs):
        w(f"v3 reap: orphaned worker pid={pid} pgid={pgid} survived TERM — KILL")
        try:
            os.killpg(pgid, signal.SIGKILL)
        except OSError:
            pass


def supervise(name: str, cmd, log_path: str, lock_path: str, lock_fd: int) -> None:
    logf = open(log_path, "a", buffering=1)
    running = {"proc": None}

    def w(msg: str) -> None:
        logf.write(f"[{stamp()}] daemon {name}: {msg}\n")

    def on_term(signum, frame):
        w(f"supervisor received signal {signum} — stopping worker tree and exiting")
        proc = running["proc"]
        if proc is not None:
            # Signal the worker's whole process group: Popen(process_group=0)
            # below makes the worker its own group leader, so the group holds
            # the full worker tree (sh -c wrapper AND its bun children) but
            # never this supervisor. Never wait() re-entrantly here: a wait()
            # inside the handler blocks on Popen's non-reentrant
            # _waitpid_lock against the interrupted outer wait() and burns
            # its whole timeout (observed 2026-12-03: SIGTERM exit took ~10s).
            # Best-effort: leftover group members are reparented to init.
            try:
                os.killpg(os.getpgid(proc.pid), signal.SIGTERM)
            except OSError:
                pass
        remove_own_lock(lock_path)
        logf.close()
        os._exit(0)

    signal.signal(signal.SIGTERM, on_term)
    signal.signal(signal.SIGINT, on_term)

    # the parent recorded ITS pid as the atomicity anchor; now that the
    # double-fork is complete, the long-lived supervisor overwrites the
    # content with its own pid so monitoring and the legacy transition check
    # see the process that actually holds the flock.
    with open(lock_path, "w") as f:
        f.write(str(os.getpid()))

    w(f"supervisor started (pid {os.getpid()}), command: {' '.join(cmd)}")

    # v3 (2026-12-31): a SIGKILLed predecessor may have left its worker tree
    # alive; with the flock now ours, every signature match is an orphan.
    # Reap BEFORE spawning our own worker so exactly one chain ever runs.
    reap_orphans(worker_signatures(name, cmd), w)

    while True:
        code = 1
        try:
            proc = subprocess.Popen(
                cmd,
                cwd=ROOT,
                stdin=subprocess.DEVNULL,
                stdout=logf,
                stderr=subprocess.STDOUT,
                process_group=0,  # own pgroup: on_term can kill the whole tree
            )
            running["proc"] = proc
            code = proc.wait()
        except Exception as e:  # spawn failure — treat as nonzero exit
            w(f"spawn error: {e}")
            code = 1
        finally:
            running["proc"] = None
        if code == 0:
            w("worker exited 0 — work complete; supervisor stopping")
            break
        w(f"worker exited {code} — restarting in {RESTART_DELAY}s")
        time.sleep(RESTART_DELAY)

    remove_own_lock(lock_path)
    w("supervisor exiting")
    logf.close()
    os.close(lock_fd)  # releases the flock (exit would too — explicit for clarity)


def main() -> None:
    if len(sys.argv) < 3:
        print("usage: run-daemon.py <name> <command...>", file=sys.stderr)
        sys.exit(2)
    name, cmd = sys.argv[1], sys.argv[2:]
    os.makedirs(LOGS, exist_ok=True)
    lock_path = os.path.join(LOGS, f"{name}.daemon.lock")
    log_path = os.path.join(LOGS, f"{name}.daemon.log")

    # ---- atomic single-winner arbitration (2026-12-03 race fix) ----
    # Open + flock BEFORE anything else. Concurrent starters race on the flock,
    # exactly one wins; the losers refuse. The kernel releases the flock when
    # the winning supervisor dies, so stale locks can never fake a holder.
    try:
        lock_fd = os.open(lock_path, os.O_RDWR | os.O_CREAT, 0o666)
    except OSError as e:
        print(f"{name}: cannot open lock: {e}", file=sys.stderr)
        sys.exit(1)
    try:
        fcntl.flock(lock_fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        print(f"{name}: already running (flock held) — refusing double-start",
              file=sys.stderr)
        os.close(lock_fd)
        sys.exit(1)

    # ---- legacy transition check (pre-flock supervisors write pids only) ----
    pid = read_lock(lock_path)
    if pid is not None and pid_alive(pid):
        print(f"{name}: already running (pid {pid}) — refusing double-start",
              file=sys.stderr)
        os.close(lock_fd)
        sys.exit(1)
    if pid is not None:
        print(f"{name}: stale lock (pid {pid} dead) — treating as absent")

    # record a pid as content BEFORE forking so legacy (pid-only) readers
    # never see an empty lock; the grandchild supervisor overwrites it with
    # its own pid immediately after the double-fork (see supervise()).
    os.truncate(lock_fd, 0)
    os.lseek(lock_fd, 0, os.SEEK_SET)
    os.write(lock_fd, str(os.getpid()).encode())

    print(f"{name}: daemonizing, log: {log_path}")

    # double-fork so the supervisor survives the caller's session end; the
    # flock fd (no CLOEXEC) and its lock are inherited by the grandchild.
    if os.fork() > 0:
        os._exit(0)  # original parent returns to the shell
    os.setsid()
    if os.fork() > 0:
        os._exit(0)  # intermediate exits; grandchild is reparented to init

    # detach stdio from the caller entirely (lock_fd > 2 stays open for life)
    devnull = os.open(os.devnull, os.O_RDWR)
    os.dup2(devnull, 0)
    os.dup2(devnull, 1)
    os.dup2(devnull, 2)
    if devnull > 2:
        os.close(devnull)

    supervise(name, cmd, log_path, lock_path, lock_fd)


if __name__ == "__main__":
    main()
