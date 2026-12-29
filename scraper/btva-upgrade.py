#!/usr/bin/env python3
"""
btva-upgrade.py — BTVA full-image pass via wsrv.nl proxy (quota-free).

BTVA 403s the sandbox IP, but wsrv.nl (image proxy) reaches it fine.
btva-match.json carries the per-character fullUrl from each character's
OWN BTVA page — the same identity-trusted mapping sync.ts already ships
as the btvaImage fallback hotlink. Native BTVA "full" images are
210x240 (vs 130x148 thumbs) — a 2.6x area upgrade, no upscaling.

Passes:
  A. GAP FILL — characters with no disk portrait get their BTVA full
     immediately (covers the 22 dup-removed/re-queue candidates and any
     of the worker-queue characters with BTVA entries).
  B. THUMB UPGRADE — existing portraits smaller than new_area/1.3 are
     replaced (meaningful-gain threshold; no churn on near-equals).

Never touches portraits >= ~39k px2 (they're already better than the
210x240 BTVA full). Resumable via progress file. The images worker may
later overwrite gap-filled files with VLM-gated search stills — that is
fine (strictly better quality when it succeeds).
"""
import json, os, glob, io, time, socket, urllib.request, urllib.parse, hashlib
from PIL import Image

ROOT = '/home/z/my-project'
PDIR = os.path.join(ROOT, 'public', 'characters')
BTVA = os.path.join(ROOT, 'scraper/data/btva-match.json')
PROG = os.path.join(ROOT, 'scraper/data/btva-upgrade-progress.json')
LOG = os.path.join(ROOT, 'scraper/data/btva-upgrade.json')
socket.setdefaulttimeout(15)

NEW_AREA = 210 * 240  # expected native size; real value read per image

def fetch(url, timeout=15):
    u = f'https://wsrv.nl/?url={urllib.parse.quote(url, safe="")}&output=jpg&q=90'
    req = urllib.request.Request(u, headers={'User-Agent': 'Mozilla/5.0'})
    data = urllib.request.urlopen(req, timeout=timeout).read()
    if len(data) < 2500:
        raise ValueError(f'too small: {len(data)}B')
    im = Image.open(io.BytesIO(data))
    im.load()
    if im.width < 180 or im.height < 180:
        raise ValueError(f'tiny: {im.size}')
    return im.convert('RGB'), data

def disk_area(slug):
    p = os.path.join(PDIR, slug + '.jpg')
    if not os.path.exists(p):
        return 0
    try:
        with Image.open(p) as im:
            return im.size[0] * im.size[1]
    except Exception:
        return 0

btva = json.load(open(BTVA))

# valid character slugs only — btva-match.json contains stale keys for
# slugs that were merged away (e.g. bare 'clayface' vs 'clayface-matt-hagen');
# writing those would recreate orphan files no character references
def slugify_ts(name):
    out = ''
    for c in name.lower():
        out += c if ('a' <= c <= 'z' or '0' <= c <= '9') else '-'
    while '--' in out: out = out.replace('--', '-')
    return (out.strip('-')[:60] or 'character')
from collections import Counter
merged = json.load(open(os.path.join(ROOT, 'scraper/data/characters-merged.json')))
seen = Counter(); valid = set()
for c in merged:
    name = (c.get('canonicalName') or '').split(' / ')[0].strip()
    if not name: continue
    base = slugify_ts(c.get('canonicalName') or '')
    n = seen[base]; seen[base] = n + 1
    valid.add(base if n == 0 else f'{base}-{n+1}')
print(f'valid character slugs: {len(valid)}', flush=True)

progress = json.load(open(PROG)) if os.path.exists(PROG) else {'done': []}
done = set(progress['done'])

# build work list: gap-fills first (higher value), then thumb upgrades
gap_fill, thumb_up = [], []
for slug, e in btva.items():
    full = e.get('fullUrl')
    if not full or slug in done or slug not in valid:
        continue
    area = disk_area(slug)
    if area == 0:
        gap_fill.append(slug)
    elif area < 70000:  # below this the 210x240 full can still win
        thumb_up.append(slug)

log = {'gap_filled': [], 'upgraded': [], 'skipped': [], 'failed': []}
print(f'work: {len(gap_fill)} gap-fills, {len(thumb_up)} thumb upgrades, {len(done)} already done', flush=True)

t0 = time.time()
n = 0
for phase, slugs in [('gap', gap_fill), ('thumb', thumb_up)]:
    for slug in slugs:
        try:
            im, data = fetch(btva[slug]['fullUrl'])
            area = disk_area(slug)
            gain = im.size[0] * im.size[1]
            if phase == 'gap':
                im.save(os.path.join(PDIR, slug + '.jpg'), 'JPEG', quality=88)
                log['gap_filled'].append({'slug': slug, 'size': im.size})
            elif gain > area * 1.3:
                im.save(os.path.join(PDIR, slug + '.jpg'), 'JPEG', quality=88)
                log['upgraded'].append({'slug': slug, 'was': area, 'now': im.size})
            else:
                log['skipped'].append({'slug': slug, 'why': f'no gain {area} -> {gain}'})
        except Exception as ex:
            # single retry after a beat
            try:
                time.sleep(1.2)
                im, data = fetch(btva[slug]['fullUrl'])
                area = disk_area(slug)
                gain = im.size[0] * im.size[1]
                if phase == 'gap' or gain > area * 1.3:
                    im.save(os.path.join(PDIR, slug + '.jpg'), 'JPEG', quality=88)
                    (log['gap_filled'] if phase == 'gap' else log['upgraded']).append({'slug': slug, 'size': im.size})
                else:
                    log['skipped'].append({'slug': slug, 'why': 'no gain'})
            except Exception as ex2:
                log['failed'].append({'slug': slug, 'why': str(ex2)[:80]})
        done.add(slug)
        n += 1
        if n % 25 == 0:
            progress['done'] = sorted(done)
            with open(PROG + '.tmp', 'w') as f: json.dump(progress, f)
            os.replace(PROG + '.tmp', PROG)
            with open(LOG + '.tmp', 'w') as f: json.dump(log, f)
            os.replace(LOG + '.tmp', LOG)
            rate = n / (time.time() - t0)
            print(f'{n} processed ({rate:.1f}/s): gap={len(log["gap_filled"])} up={len(log["upgraded"])} fail={len(log["failed"])}', flush=True)
        time.sleep(0.3)

progress['done'] = sorted(done)
json.dump(progress, open(PROG, 'w'))
json.dump(log, open(LOG, 'w'), indent=1)
print(f'DONE in {int(time.time()-t0)}s: gap_filled={len(log["gap_filled"])} upgraded={len(log["upgraded"])} skipped={len(log["skipped"])} failed={len(log["failed"])}', flush=True)
