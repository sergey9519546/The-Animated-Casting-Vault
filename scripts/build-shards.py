#!/usr/bin/env python3
"""Build gzip+base64 shard staging + manifests for the GitHub vault backup.

Recreates data-shards/, avatar-shards/, gallery-shards/ under the project
root, mirroring exactly the layout the remote repo expects (verified by
tools/reassemble-data.py). Idempotent: re-running rebuilds only entries whose
source file hash changed (unless --force).

Entry kinds:
  file     regular file -> gzip -> base64 -> split into <=PART_SIZE parts
  archive  tar.gz built on the fly from a directory (narr2-work)
  bundleOnly  documented exception: not pushed (oversized originals)

Usage:
  python3 scripts/build-shards.py            # build all three manifests
  python3 scripts/build-shards.py --data     # only data-shards
  python3 scripts/build-shards.py --avatars   # only avatar-shards
  python3 scripts/build-shards.py --gallery   # only gallery-shards
"""
import argparse
import base64
import gzip
import hashlib
import io
import json
import os
import sys
import tarfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PART_SIZE = 240_000  # chars of base64 per part (safe under the 250KB batch rule)
BUNDLE_ONLY_LIMIT = 400_000  # top-level portraits >= this stay sandbox-only
CHANGED_FILE = os.path.join(ROOT, ".shards-changed.json")  # parts rewritten this run
WRITTEN = []  # every part path stage_parts() wrote in this process

DATA_FILES = [
    "scraper/data/voice-cast.json",
    "scraper/data/images.json",
    "scraper/data/wiki-pages/batman2004.json",
    "scraper/data/wiki-pages/beyond.json",
    "scraper/data/wiki-pages/btas.json",
    "scraper/data/wiki-pages/jlu.json",
    "scraper/data/wiki-pages/spiderman.json",
    "scraper/data/wiki-pages/stas.json",
    "scraper/data/wiki-pages/tnba.json",
    "scraper/data/narratives-export.json",
    "scraper/data/episodes/episodes-final.json",
    "scraper/data/characters-merged.json",
    "scraper/data/tropes-raw.json",
    "scraper/data/characters-with-slugs.json",
    "scraper/data/characters-raw.json",
    "scraper/data/episodes/episodes-template.json",
    "scraper/data/episodes/recap-parsed.json",
    "scraper/data/episodes/cast-imdb.json",
    "scraper/data/btva-match.json",
    "scraper/data/btva-portraits.json",
    "scraper/data/btva-faces.json",
    "scraper/data/wiki-images.json",
    "scraper/data/btva-gallery.json",
    "scraper/data/relationships.json",
    "scraper/data/fan-research/fan-scores.json",
    "scraper/data/fan-export.json",
    "scraper/data/tropes-dict.json",
    "scraper/data/backstories.json",
    # sync.ts boot inputs the original manifest missed
    "scraper/data/curated-profiles.json",
    "scraper/data/gallery.json",
    "scraper/data/tropes.json",
    "scraper/data/tropes-junk.json",
    "scraper/data/wiki-data.json",
    # runtime API reads (Stories engine, constellation, shared-stories)
    "scraper/data/show-bibles.json",
    "scraper/data/films.json",
    # research provenance
    "scraper/data/fandom-meta.json",
    "bun.lock",
    # the SQLite binary itself (derived, but the vault owner asked for it in
    # the repo). Sharded from a consistent sqlite3-backup snapshot, never
    # from the live file (WAL in flight) — see snapshot_db() below.
    "db/custom.db",
]


def snapshot_db(apath):
    """Consistent copy of a live SQLite DB via the online backup API."""
    import sqlite3
    snap = apath + ".shard-snapshot"
    dst = os.path.join(ROOT, snap)
    src = sqlite3.connect(f"file:{apath}?mode=ro", uri=True)
    out = sqlite3.connect(dst)
    with out:
        src.backup(out)
    out.close()
    src.close()
    return dst


def sha256_of(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def stage_parts(shard_dir, part_name, blob):
    """Write blob (already base64 str) as numbered .b64 parts.

    Wrapped at 1000 chars/line: single-line parts would hit the Read tool's
    2000-char line truncation and corrupt on copy-through. base64 decoders
    discard newlines, so wrapping is transparent to reassembly.
    Returns part paths."""
    parts = []
    n = (len(blob) + PART_SIZE - 1) // PART_SIZE or 1
    for i in range(n):
        chunk = blob[i * PART_SIZE:(i + 1) * PART_SIZE]
        wrapped = "\n".join(chunk[j:j + 1000] for j in range(0, len(chunk), 1000))
        rel = f"{shard_dir}/{part_name}.{i:03d}.b64"
        apath = os.path.join(ROOT, rel)
        os.makedirs(os.path.dirname(apath), exist_ok=True)
        with open(apath, "w", encoding="ascii") as f:
            f.write(wrapped + "\n")
        parts.append(rel)
        WRITTEN.append(rel)
    return parts


def existing_manifest(path):
    if os.path.exists(path):
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    return None


def build_data(manifests):
    out_dir = os.path.join(ROOT, "data-shards")
    mpath = os.path.join(out_dir, "manifest.json")
    prev = {e["target"]: e for e in (existing_manifest(mpath) or {}).get("files", [])}
    files = []
    changed = []
    for target in DATA_FILES:
        apath = os.path.join(ROOT, target)
        if not os.path.exists(apath):
            print(f"FATAL: data target missing: {target}")
            sys.exit(1)
        spath = snapshot_db(apath) if target.endswith(".db") else apath
        digest = sha256_of(spath)
        size = os.path.getsize(spath)
        if target in prev and prev[target]["sha256"] == digest:
            files.append(prev[target])
            continue
        with open(spath, "rb") as f:
            raw = f.read()
        blob = base64.b64encode(gzip.compress(raw, 9, mtime=0)).decode("ascii")
        base = os.path.basename(target)
        parts = stage_parts("data-shards", base, blob)
        files.append({"target": target, "sha256": digest, "size": size,
                      "parts": parts, "kind": "file"})
        changed.append(target)
    # narr2-work archive (deterministic: sorted walk, zeroed mtimes, gzip mtime=0
    # so identical content yields identical bytes and no re-push)
    narr_dir = os.path.join(ROOT, "scraper/data/narr2-work")
    tar_buf = io.BytesIO()
    with tarfile.open(fileobj=tar_buf, mode="w") as tar:
        paths = []
        for dirpath, dirnames, filenames in os.walk(narr_dir):
            dirnames.sort()
            for fn in sorted(filenames):
                full = os.path.join(dirpath, fn)
                paths.append((full, os.path.relpath(full, os.path.dirname(narr_dir))))
            for dn in sorted(dirnames):
                full = os.path.join(dirpath, dn)
                paths.append((full, os.path.relpath(full, os.path.dirname(narr_dir))))
        paths.sort(key=lambda p: p[1])
        for full, rel in paths:
            if os.path.isdir(full):
                ti = tarfile.TarInfo(rel)
                ti.type = tarfile.DIRTYPE
                ti.mode = 0o755
                tar.addfile(ti)
            else:
                ti = tarfile.TarInfo(rel)
                ti.size = os.path.getsize(full)
                ti.mode = 0o644
                with open(full, "rb") as f:
                    tar.addfile(ti, f)
    raw = gzip.compress(tar_buf.getvalue(), 9, mtime=0)
    digest = hashlib.sha256(raw).hexdigest()
    prev_entry = prev.get("scraper/data/narr2-work.tar.gz")
    if prev_entry and prev_entry["sha256"] == digest:
        files.append(prev_entry)
    else:
        blob = base64.b64encode(gzip.compress(raw, 9, mtime=0)).decode("ascii")
        parts = stage_parts("data-shards", "narr2-work.tar.gz", blob)
        files.append({"target": "scraper/data/narr2-work.tar.gz",
                      "sha256": digest, "size": len(raw), "parts": parts,
                      "kind": "archive"})
        changed.append("scraper/data/narr2-work.tar.gz")
    manifest = {"version": 1, "encoding": "gzip+base64", "files": files}
    tmp = mpath + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=1)
    os.replace(tmp, mpath)
    manifests["data-shards/manifest.json"] = manifest
    print(f"data-shards: {len(files)} entries, changed this run: {len(changed)}")
    for c in changed:
        print(f"  rebuilt {c}")


def build_avatars(manifests):
    out_dir = os.path.join(ROOT, "avatar-shards")
    mpath = os.path.join(out_dir, "manifest.json")
    prev = {e["target"]: e for e in (existing_manifest(mpath) or {}).get("files", [])}
    src_dir = os.path.join(ROOT, "public/characters")
    names = sorted(f for f in os.listdir(src_dir)
                   if os.path.isfile(os.path.join(src_dir, f)))
    files, bundle_only, changed = [], [], 0
    for name in names:
        target = f"public/characters/{name}"
        apath = os.path.join(src_dir, name)
        size = os.path.getsize(apath)
        raw = None
        note = None
        if size >= BUNDLE_ONLY_LIMIT:
            # The 22 oversized originals (1-6MB studio scans) are optimized to
            # a deterministic ~350KB re-encode so every character keeps a
            # portrait after a fresh-clone restore; the untouched originals
            # stay in the sandbox bundle (documented in RESTORE.md).
            try:
                from PIL import Image
                with Image.open(apath) as im:
                    im = im.convert("RGB")
                    im.thumbnail((800, 800), Image.LANCZOS)
                    buf = io.BytesIO()
                    im.save(buf, format="JPEG", quality=82, optimize=True,
                            progressive=True)
                    raw = buf.getvalue()
                if len(raw) >= size:
                    raw = None  # optimization did not help; fall through
                else:
                    note = (f"optimized re-encode of {size:,}-byte original "
                            f"(original stays in the sandbox bundle)")
            except Exception as e:
                print(f"WARN: optimize failed for {name}: {e}")
        if raw is None and size >= BUNDLE_ONLY_LIMIT:
            bundle_only.append({"target": target, "size": size,
                                "reason": "original exceeds 400KB and re-encode failed"})
            continue
        if raw is None:
            digest = sha256_of(apath)
            if target in prev and prev[target]["sha256"] == digest:
                files.append(prev[target])
                continue
            with open(apath, "rb") as f:
                raw = f.read()
        else:
            digest = hashlib.sha256(raw).hexdigest()
            if target in prev and prev[target].get("note") == note and \
                    prev[target]["sha256"] == digest:
                files.append(prev[target])
                continue
        blob = base64.b64encode(gzip.compress(raw, 9, mtime=0)).decode("ascii")
        parts = stage_parts("avatar-shards", name, blob)
        entry = {"target": target, "sha256": digest, "size": size,
                 "parts": parts, "kind": "file"}
        if note:
            entry["note"] = note
            entry["optimizedBytes"] = len(raw)
        files.append(entry)
        changed += 1
    manifest = {"version": 1, "encoding": "gzip+base64", "files": files,
                "bundleOnly": bundle_only}
    tmp = mpath + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=1)
    os.replace(tmp, mpath)
    manifests["avatar-shards/manifest.json"] = manifest
    print(f"avatar-shards: {len(files)} sharded, {len(bundle_only)} bundleOnly, "
          f"rebuilt this run: {changed}")


def build_gallery(manifests):
    out_dir = os.path.join(ROOT, "gallery-shards")
    mpath = os.path.join(out_dir, "manifest.json")
    prev = {e["target"]: e for e in (existing_manifest(mpath) or {}).get("files", [])}
    # Only files actually referenced by gallery.json (the app's gallery data
    # source; sync.ts hard-filters wiki entries and dangling files). The
    # other ~3,100 files on disk are orphans of the retired wiki-images
    # pipeline — unvetted crawl art the vault purged; not part of a restore.
    gpath = os.path.join(ROOT, "scraper/data/gallery.json")
    with open(gpath, encoding="utf-8") as f:
        gallery_data = json.load(f)
    refs = set()
    for _slug, entries in gallery_data.items():
        for e in entries:
            src = str(e.get("src", "")).lstrip("/")
            if src.startswith("characters/"):
                refs.add(src)
    targets = []
    for ref in sorted(refs):
        apath = os.path.join(ROOT, "public", ref)
        if os.path.isfile(apath):
            targets.append(ref)
    # dangling refs stay out — sync drops them anyway; nothing to restore
    files, changed = [], 0
    for ref in targets:
        apath = os.path.join(ROOT, "public", ref)
        full_target = f"public/{ref}"
        digest = sha256_of(apath)
        if full_target in prev and prev[full_target]["sha256"] == digest:
            files.append(prev[full_target])
            continue
        with open(apath, "rb") as f:
            raw = f.read()
        blob = base64.b64encode(gzip.compress(raw, 9, mtime=0)).decode("ascii")
        flat = ref[len("characters/"):] if ref.startswith("characters/") else ref
        flat = flat.replace("gallery/", "").replace("/", "__")
        parts = stage_parts("gallery-shards", flat, blob)
        files.append({"target": full_target, "sha256": digest,
                      "size": os.path.getsize(apath), "parts": parts,
                      "kind": "file"})
        changed += 1
    manifest = {"version": 1, "encoding": "gzip+base64", "files": files}
    tmp = mpath + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=1)
    os.replace(tmp, mpath)
    manifests["gallery-shards/manifest.json"] = manifest
    print(f"gallery-shards: {len(files)} entries, rebuilt this run: {changed}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", action="store_true")
    ap.add_argument("--avatars", action="store_true")
    ap.add_argument("--gallery", action="store_true")
    args = ap.parse_args()
    only = args.data or args.avatars or args.gallery
    manifests = {}
    if not only or args.data:
        build_data(manifests)
    if not only or args.avatars:
        build_avatars(manifests)
    if not only or args.gallery:
        build_gallery(manifests)
    for name, m in manifests.items():
        n_parts = sum(len(e.get("parts", [])) for e in m.get("files", []))
        raw = sum(e.get("size", 0) for e in m.get("files", []))
        print(f"{name}: {len(m.get('files', []))} files, {n_parts} parts, "
              f"{raw/1e6:.1f}MB raw")
    # delta ledger input: which parts this run rewrote (same path, new bytes,
    # so a drain that already pushed them must push them again) — consumed by
    # `python3 scripts/push-ledger.py requeue-changed` after the fills finish
    import time
    with open(CHANGED_FILE, "w", encoding="utf-8") as f:
        json.dump({"at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                   "parts": sorted(set(WRITTEN)),
                   "docs": ["README.md", "RESTORE.md"] + list(manifests)},
                  f, indent=1)
    print(f"parts rewritten this run: {len(set(WRITTEN))} -> {os.path.relpath(CHANGED_FILE, ROOT)}")


if __name__ == "__main__":
    main()
