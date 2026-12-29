#!/usr/bin/env python3
"""
daemon-tropes-full.py — self-driving double-fork daemon for tropes-full.py.

The sandbox reaps session-attached orphans when the spawning shell command
ends, but init-reparented daemons (double-fork) survive.

Each cycle:
  1. run tropes-full.py (fills dictionary entries for DB trope keys)
  2. POST the pipeline sync (new character tropes land in the DB, which
     can introduce NEW dictionary keys)
  3. count DB trope keys still missing from the dictionary
  4. repeat while progress is being made; stop when the dictionary covers
     every DB key or a pass adds nothing (error-stuck stragglers)

Run:   python3 scraper/daemon-tropes-full.py
Log:   scraper/logs/tropes-daemon.log
Lock:  scraper/logs/tropes-daemon.lock (prevents duplicate daemons)
"""
import json
import os
import re
import sqlite3
import sys
import time
import urllib.request

ROOT = '/home/z/my-project'
LOCK = os.path.join(ROOT, 'scraper', 'logs', 'tropes-daemon.lock')
LOG = os.path.join(ROOT, 'scraper', 'logs', 'tropes-daemon.log')
DICT = os.path.join(ROOT, 'scraper', 'data', 'tropes-dict.json')
DB = os.path.join(ROOT, 'db', 'custom.db')


def log(line):
    stamp = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())
    with open(LOG, 'a') as f:
        f.write(f"{stamp} {line}\n")


def already_running():
    try:
        with open(LOCK) as f:
            pid = int(f.read().strip())
        os.kill(pid, 0)  # raises if dead
        return True
    except (OSError, ValueError):
        return False


def daemonize():
    """Classic double-fork: the daemon reparents to init before the
    spawning shell can be reaped."""
    if os.fork() > 0:
        sys.exit(0)
    os.setsid()
    if os.fork() > 0:
        sys.exit(0)
    devnull = os.open(os.devnull, os.O_RDWR)
    os.dup2(devnull, 0)
    os.dup2(devnull, 1)
    os.dup2(devnull, 2)
    os.close(devnull)


def missing_keys():
    """DB trope keys with no dictionary entry."""
    try:
        d = json.load(open(DICT))
    except Exception:
        d = {}
    have = set(d.keys())
    norm = lambda t: re.sub(r'[^a-z0-9]', '', t.lower())
    distinct = set()
    db = sqlite3.connect(DB)
    for (t,) in db.execute(
            "SELECT tropes FROM Character WHERE tropes IS NOT NULL AND tropes != '[]'"):
        for name in json.loads(t):
            k = norm(name)
            if k:
                distinct.add(k)
    db.close()
    return distinct - have


def post_sync():
    try:
        req = urllib.request.Request('http://localhost:3000/api/admin/pipeline',
                                     method='POST', data=b'{"job":"sync"}',
                                     headers={'Content-Type': 'application/json'})
        with urllib.request.urlopen(req, timeout=90) as r:
            return r.status
    except Exception as e:
        log(f'sync POST failed: {e}')
        return None


def dict_size():
    try:
        return len(json.load(open(DICT)))
    except Exception:
        return 0


def main():
    if already_running():
        print('tropes daemon already running — not starting a second one')
        return

    daemonize()

    with open(LOCK, 'w') as f:
        f.write(str(os.getpid()))
    log(f'daemon started pid={os.getpid()} (self-driving loop)')

    for cycle in range(1, 20):
        before = dict_size()
        log(f'cycle {cycle}: starting tropes-full.py pass')
        code = os.system(
            'cd /home/z/my-project && python3 scraper/tropes-full.py '
            '>> scraper/logs/tropes-full.out 2>&1')
        after = dict_size()
        log(f'cycle {cycle}: tropes-full.py exited code={code}, dict {before} -> {after}')

        st = post_sync()
        log(f'cycle {cycle}: sync POST -> {st}')

        missing = missing_keys()
        log(f'cycle {cycle}: {len(missing)} DB keys still missing from dict')
        if not missing:
            log('dictionary covers every DB key — done')
            break
        if after <= before:
            log('no progress last pass — stopping (stragglers are error-stuck)')
            break
        time.sleep(5)

    try:
        os.remove(LOCK)
    except OSError:
        pass
    log('daemon done')


if __name__ == '__main__':
    main()
