#!/usr/bin/env python3
"""Reassemble the vault's sharded data files in a fresh clone of this repo.

Large source files were pushed as gzip+base64 shards (the push transport
could not carry megabyte-size blobs in one piece). This tool rebuilds the
originals byte-for-byte and verifies SHA-256 against the manifests.

Usage:
    python3 tools/reassemble-data.py            # data shards + avatar shards
    python3 tools/reassemble-data.py --data    # only scraper/data files
    python3 tools/reassemble-data.py --avatars # only public/characters images

Requires: python3, gzip (stdlib). Everything lands where the app expects it:
after reassembling, `bun install && bun run dev` boots the full vault (the
boot hook seeds db/custom.db from the reassembled JSONs).
"""
import argparse
import base64
import gzip
import hashlib
import json
import os
import sys
import tarfile
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def sha256_of(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''):
            h.update(chunk)
    return h.hexdigest()


def reassemble_manifest(manifest_path, verbose=True):
    with open(manifest_path, 'r', encoding='utf-8') as f:
        manifest = json.load(f)
    ok = bad = missing = 0
    for entry in manifest.get('files', []):
        target = os.path.join(ROOT, entry['target'])
        parts = entry.get('parts', [])
        blob = b''
        try:
            for p in parts:
                with open(os.path.join(ROOT, p), 'rb') as f:
                    blob += base64.b64decode(f.read())
            blob = gzip.decompress(blob)
        except FileNotFoundError:
            print(f'  MISSING parts for {entry["target"]}')
            missing += 1
            continue
        except Exception as e:
            print(f'  BAD parts for {entry["target"]}: {e}')
            bad += 1
            continue
        digest = hashlib.sha256(blob).hexdigest()
        if digest != entry['sha256']:
            print(f'  SHA MISMATCH for {entry["target"]} '
                  f'(want {entry["sha256"][:12]}, got {digest[:12]})')
            bad += 1
            continue
        if entry.get('kind') == 'archive':
            os.makedirs(os.path.dirname(target) or '.', exist_ok=True)
            with tempfile.NamedTemporaryFile(suffix='.tar.gz', delete=False) as tf:
                tf.write(blob)
                tmp = tf.name
            try:
                with tarfile.open(tmp, 'r:gz') as tar:
                    tar.extractall(os.path.dirname(target) or ROOT)
                print(f'  ok (archive) {entry["target"]}')
            finally:
                os.unlink(tmp)
            ok += 1
        else:
            os.makedirs(os.path.dirname(target) or '.', exist_ok=True)
            with open(target, 'wb') as f:
                f.write(blob)
            print(f'  ok {entry["target"]} ({len(blob):,} bytes)')
            ok += 1
    return ok, bad, missing


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--data', action='store_true', help='only data shards')
    ap.add_argument('--avatars', action='store_true', help='only avatar shards')
    ap.add_argument('--gallery', action='store_true', help='only gallery shards')
    args = ap.parse_args()
    only = args.data or args.avatars or args.gallery
    total_ok = total_bad = total_missing = 0
    jobs = []
    if not only or args.data:
        jobs.append(os.path.join(ROOT, 'data-shards', 'manifest.json'))
    if not only or args.avatars:
        jobs.append(os.path.join(ROOT, 'avatar-shards', 'manifest.json'))
    if not only or args.gallery:
        jobs.append(os.path.join(ROOT, 'gallery-shards', 'manifest.json'))
    for m in jobs:
        if not os.path.exists(m):
            print(f'(no manifest at {os.path.relpath(m, ROOT)} — skipping)')
            continue
        print(f'== {os.path.relpath(m, ROOT)} ==')
        ok, bad, missing = reassemble_manifest(m)
        total_ok += ok
        total_bad += bad
        total_missing += missing
    print(f'\nreassembled {total_ok} files; {total_bad} corrupt, {total_missing} missing')
    if total_bad or total_missing:
        sys.exit(1)


if __name__ == '__main__':
    main()
