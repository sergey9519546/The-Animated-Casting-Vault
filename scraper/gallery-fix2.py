#!/usr/bin/env python3
"""
Gallery + portrait fix v2 (corrected logic; v1 had a prefix-rule false-positive
bug and an os.path.join absolute-path bug that no-op'd file deletions).

  F1 btva-match.json  — drop stale keys; wrong-person or wrong-show entries
                        removed (+ delete local jpg + clear manifest so the
                        image worker re-searches later). Same-person check:
                        identity / full / alnum equality against canonicalName,
                        aliases, and civilians — NO prefix rule.
  F2 btva-gallery.json + gallery.json — wrong-person entries removed from both
                        files and their local files deleted. All-wrong or
                        misaligned slugs are purged entirely.
  F3 wiki-images.json — domain allowlist (dedicated animation sources only),
                        entries removed + local files deleted.
  B1 UPGRADE          — every main portrait still at BTVA thumb size (130x148)
                        is replaced with the BTVA full-size version (210x240)
                        via the wsrv.nl proxy. No LLM quota involved. Manifest
                        updated (source 'btva').

Backups: scraper/data/fix-backup-<ts>/   Report: scraper/audit/gallery-fix2-report.json
"""
import json, os, re, shutil, sys, time, glob, io, threading, urllib.request, urllib.parse
from urllib.parse import urlparse
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, 'scraper', 'data')
BTVA_DIMS = {(130, 148), (130, 149)}

# ---------- helpers ----------
def norm(s):
    return " ".join(re.sub(r"[^a-z0-9 ]", " ", (s or "").lower()).split())

def alnum(s):
    return re.sub(r"[^a-z0-9]", "", (s or '').lower())

def identity_parts(name):
    parts = [p.strip() for p in (name or '').split('/')]
    ident = norm(parts[1]) if len(parts) > 1 else norm(name)
    return ident, norm(name)

def abspath(src):
    if not src:
        return None
    return ROOT + src if src.startswith('/') else os.path.join(ROOT, src)

report = {'f1_stale': [], 'f1_wrong': [], 'f2_purged_slugs': [], 'f2_removed_entries': [],
          'f3_kept': 0, 'f3_dropped': [], 'b1_upgraded': [], 'b1_kept_thumb': [], 'b1_failed': [],
          'deleted_files': [], 'errors': []}
lock = threading.Lock()

def rm(p):
    if p and os.path.exists(p):
        try:
            os.remove(p)
            with lock:
                report['deleted_files'].append(p)
            return True
        except Exception as e:
            with lock:
                report['errors'].append(f'del {p}: {e}')
    return False

# ---------- load ----------
import sqlite3
db = sqlite3.connect(os.path.join(ROOT, 'db', 'custom.db'))
rows = db.execute("SELECT slug, name, aliases, shows FROM Character").fetchall()
live = {}
for s, n, a, sh in rows:
    live[s] = {'name': n, 'aliases': json.loads(a or '[]'),
               'shows': {x.get('show') for x in json.loads(sh or '[]') if x.get('show')}}
print('live DB characters:', len(live))

merged = json.load(open(os.path.join(DATA, 'characters-merged.json')))

def slugify(name):
    s = re.sub(r'[^a-z0-9]+', '-', (name or '').lower())
    s = re.sub(r'^-+|-+$', '', s)
    s = re.sub(r'-{2,}', '-', s)
    return (s[:60] or 'character')

slug_count = {}
slug_info = {}
for c in merged:
    nm = (c.get('canonicalName') or '').split(' / ')[0].strip()
    if not nm:
        continue
    base = slugify(c.get('canonicalName') or '')
    n = slug_count.get(base, 0)
    slug_count[base] = n + 1
    slug = base if n == 0 else f"{base}-{n + 1}"
    civs = set()
    for x in (c.get('civilians') or []) + (c.get('aliases') or []):
        civs.add(norm(x)); civs.add(alnum(x))
    aliases = set(c.get('aliases') or [])
    slug_info[slug] = {'canon': c.get('canonicalName') or '', 'aliases': aliases, 'civilians': civs}

missing_map = [s for s in live if s not in slug_info]
print('slug replication diverges for', len(missing_map), 'live slugs:', missing_map[:8])

def same_person(db_slug, btva_name):
    info = slug_info.get(db_slug)
    if info is None:
        # fall back to the DB row alone (aliases; no civilians)
        row = live.get(db_slug)
        if row is None:
            return False
        variants = [row['name']] + list(row['aliases'])
        civs = set()
    else:
        variants = [info['canon']] + list(info['aliases'])
        civs = info['civilians']
    bt_ident, bt_full = identity_parts(btva_name)
    bt_alnum = alnum(btva_name)
    for v in variants:
        vi, vf = identity_parts(v)
        if bt_ident and bt_ident == vi:
            return True
        if bt_full and bt_full == vf:
            return True
        if bt_alnum and bt_alnum == alnum(v):
            return True
    if bt_ident and (bt_ident in civs or alnum(bt_ident) in civs):
        return True
    return False

# ---------- backups ----------
ts = time.strftime('%Y%m%d-%H%M%S')
bdir = os.path.join(DATA, f'fix-backup-{ts}')
os.makedirs(bdir, exist_ok=True)
for f in ('btva-match.json', 'btva-gallery.json', 'gallery.json', 'wiki-images.json', 'images.json'):
    shutil.copy2(os.path.join(DATA, f), os.path.join(bdir, f))

btva_match = json.load(open(os.path.join(DATA, 'btva-match.json')))
btva_gallery = json.load(open(os.path.join(DATA, 'btva-gallery.json')))
gallery = json.load(open(os.path.join(DATA, 'gallery.json')))
wiki_images = json.load(open(os.path.join(DATA, 'wiki-images.json')))
manifest = json.load(open(os.path.join(DATA, 'images.json')))

# ================= F1: btva-match =================
new_match = {}
for slug, e in btva_match.items():
    if slug not in live:
        report['f1_stale'].append(slug)   # dead key — sync never reads it
        continue
    row = live[slug]
    ok_person = same_person(slug, e.get('name', ''))
    ok_show = (not row['shows']) or (e.get('show') in row['shows'])
    if ok_person and ok_show:
        new_match[slug] = e
    else:
        why = 'wrong-person' if not ok_person else 'wrong-show'
        report['f1_wrong'].append({'slug': slug, 'name': row['name'], 'matched_as': e.get('name'),
                                   'show': e.get('show'), 'why': why})
        rm(os.path.join(ROOT, 'public', 'characters', f'{slug}.jpg'))
        if slug in manifest:
            del manifest[slug]
json.dump(new_match, open(os.path.join(DATA, 'btva-match.json'), 'w'), indent=1)
print(f"F1: {len(report['f1_stale'])} stale keys dropped, {len(report['f1_wrong'])} wrong entries removed")
for x in report['f1_wrong']:
    print(f"    {x['slug']}: {x['name']!r} had {x['matched_as']!r} ({x['show']}) — {x['why']}")

# ================= F2: btva-gallery + gallery.json =================
new_bg, new_g = {}, {}
for slug, lst in btva_gallery.items():
    entries = lst or []
    gals = gallery.get(slug) or []
    wrong_mask = [not same_person(slug, g.get('name', '')) for g in entries]
    if not any(wrong_mask):
        if entries:
            new_bg[slug] = entries
        if slug in gallery:
            new_g[slug] = gals
        continue
    if all(wrong_mask):
        report['f2_purged_slugs'].append({'slug': slug, 'entries': len(entries), 'reason': 'all-wrong'})
        for g in gals:
            rm(abspath(g.get('src')))
        try:
            d = os.path.join(ROOT, 'public', 'characters', 'gallery', slug)
            if os.path.isdir(d) and not os.listdir(d):
                os.rmdir(d)
        except Exception:
            pass
        continue
    if len(entries) != len(gals):
        report['f2_purged_slugs'].append({'slug': slug, 'entries': len(entries), 'reason': 'misaligned'})
        for g in gals:
            rm(abspath(g.get('src')))
        continue
    # aligned: remove wrong entries at matching indexes
    kept_bg, kept_g = [], []
    for i, g in enumerate(entries):
        if wrong_mask[i]:
            report['f2_removed_entries'].append({'slug': slug, 'idx': i, 'matched_as': g.get('name'),
                                                 'show': g.get('show'), 'file': gals[i].get('src') if i < len(gals) else None})
            if i < len(gals):
                rm(abspath(gals[i].get('src')))
        else:
            kept_bg.append(g)
            if i < len(gals):
                kept_g.append(gals[i])
    if kept_bg:
        new_bg[slug] = kept_bg
    new_g[slug] = kept_g
for slug, gals in gallery.items():
    if slug not in btva_gallery and gals:
        new_g.setdefault(slug, gals)
json.dump(new_bg, open(os.path.join(DATA, 'btva-gallery.json'), 'w'), indent=1)
json.dump(new_g, open(os.path.join(DATA, 'gallery.json'), 'w'), indent=1)
print(f"F2: purged {len(report['f2_purged_slugs'])} slugs, removed {len(report['f2_removed_entries'])} aligned entries")
for x in report['f2_purged_slugs'][:15]:
    print(f"    {x['slug']} ({x['entries']} entries, {x['reason']})")
for x in report['f2_removed_entries'][:15]:
    print(f"    {x['slug']}[{x['idx']}] {x['matched_as']!r} ({x['show']})")

# ================= F3: wiki-images allowlist =================
ALLOW = {'behindthevoiceactors.com', 'statici.behindthevoiceactors.com', 'static.tvtropes.org',
         'dcanimated.com', 'ami.animecharactersdatabase.com', 'static.tvmaze.com',
         'static.wikia.nocookie.net', 'upload.wikimedia.org'}
def domain_ok(u):
    try:
        return urlparse(u or '').netloc.lower().replace('www.', '') in ALLOW
    except Exception:
        return False

new_wiki = {}
for slug, e in wiki_images.items():
    kept = []
    for im in (e.get('images') or []):
        if domain_ok(im.get('srcUrl', '')):
            kept.append(im)
            report['f3_kept'] += 1
        else:
            report['f3_dropped'].append({'slug': slug, 'srcUrl': (im.get('srcUrl') or '')[:90]})
            rm(abspath(im.get('src')))
    if kept:
        new_wiki[slug] = {'images': kept}
json.dump(new_wiki, open(os.path.join(DATA, 'wiki-images.json'), 'w'), indent=1)
print(f"F3: wiki kept {report['f3_kept']}, dropped {len(report['f3_dropped'])}")

# ================= B1: thumb → full-size upgrade =================
def proxied(url):
    return 'https://wsrv.nl/?url=' + urllib.parse.quote(url, safe='')

def fetch(url, timeout=25):
    for attempt in range(2):
        try:
            req = urllib.request.Request(proxied(url), headers={'User-Agent': 'Mozilla/5.0 (compatible; casting-vault-builder/1.0)'})
            raw = urllib.request.urlopen(req, timeout=timeout).read()
            if len(raw) >= 2000:
                return raw
            return None  # placeholder
        except Exception:
            time.sleep(1.5 * (attempt + 1))
    return None

jobs = []
for slug, e in new_match.items():
    if slug not in live:
        continue
    p = os.path.join(ROOT, 'public', 'characters', f'{slug}.jpg')
    if not os.path.exists(p):
        continue
    try:
        size = Image.open(p).size
    except Exception:
        continue
    if size in BTVA_DIMS:
        jobs.append((slug, e.get('fullUrl'), p))
print(f"B1: {len(jobs)} thumbnails queued for full-size upgrade")

last_req = [0.0]
pace_lock = threading.Lock()
def paced():
    while True:
        with pace_lock:
            wait = 0.35 - (time.time() - last_req[0])
            if wait <= 0:
                last_req[0] = time.time()
                return
        time.sleep(max(wait, 0.05))

def upgrade(job):
    slug, full_url, p = job
    if not full_url:
        with lock: report['b1_kept_thumb'].append((slug, 'no-fullUrl'))
        return
    paced()
    raw = fetch(full_url)
    if raw is None:
        with lock: report['b1_failed'].append(slug)
        return
    try:
        im = Image.open(io.BytesIO(raw))
        if im.size in BTVA_DIMS or im.size[0] < 150:
            with lock: report['b1_kept_thumb'].append((slug, f'source-served-thumb {im.size}'))
            return
        tmp = p + '.tmp'
        open(tmp, 'wb').write(raw)
        os.replace(tmp, p)
        with lock:
            report['b1_upgraded'].append({'slug': slug, 'size': im.size, 'bytes': len(raw)})
            manifest[slug] = {'url': full_url, 'source': 'btva', 'w': im.size[0], 'h': im.size[1],
                              'query': 'btva-portrait', 'score': 0, 'vlm': 'btva'}
    except Exception as e:
        with lock: report['errors'].append(f'upgrade {slug}: {e}')

from concurrent.futures import ThreadPoolExecutor
with ThreadPoolExecutor(max_workers=6) as ex:
    done = 0
    for _ in ex.map(upgrade, jobs):
        done += 1
        if done % 150 == 0:
            print(f'  ...{done}/{len(jobs)}')

json.dump(manifest, open(os.path.join(DATA, 'images.json'), 'w'), indent=1)
json.dump(report, open(os.path.join(ROOT, 'scraper', 'audit', 'gallery-fix2-report.json'), 'w'), indent=1)

print(f"B1: upgraded {len(report['b1_upgraded'])}, failed {len(report['b1_failed'])}, kept-thumb {len(report['b1_kept_thumb'])}")
print(f"total deleted files: {len(report['deleted_files'])} | errors: {len(report['errors'])}")
print("backup:", bdir)
print("report: scraper/audit/gallery-fix2-report.json")
