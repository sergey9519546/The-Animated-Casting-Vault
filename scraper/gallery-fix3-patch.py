#!/usr/bin/env python3
"""
Patch pass after gallery-fix2: for every F1-removed btva-match slug, look for a
CORRECT replacement entry in btva-portraits.json — same person (identity/civilians),
character's OWN shows only, no age-qualified variants ("(Old)", "(Young)").
If found: re-assign the match, download the full-size portrait via wsrv, save
the local jpg, and set the manifest. Slugs without a clean candidate stay
portrait-less (monogram) until the image worker re-searches them.
"""
import json, os, re, time, urllib.request, urllib.parse, io
from PIL import Image
import sqlite3

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, 'scraper', 'data')

def norm(s):
    return " ".join(re.sub(r"[^a-z0-9 ]", " ", (s or "").lower()).split())
def alnum(s):
    return re.sub(r"[^a-z0-9]", "", (s or '').lower())
def identity_parts(name):
    parts = [p.strip() for p in (name or '').split('/')]
    ident = norm(parts[1]) if len(parts) > 1 else norm(name)
    return ident, norm(name)

db = sqlite3.connect(os.path.join(ROOT, 'db', 'custom.db'))
rows = db.execute("SELECT slug, name, aliases, shows FROM Character").fetchall()
live = {s: {'name': n, 'aliases': json.loads(a or '[]'),
            'shows': {x.get('show') for x in json.loads(sh or '[]') if x.get('show')}} for s, n, a, sh in rows}

merged = json.load(open(os.path.join(DATA, 'characters-merged.json')))
def slugify(name):
    s = re.sub(r'[^a-z0-9]+', '-', (name or '').lower())
    s = re.sub(r'^-+|-+$', '', s); s = re.sub(r'-{2,}', '-', s)
    return (s[:60] or 'character')
slug_count, slug_info = {}, {}
for c in merged:
    nm = (c.get('canonicalName') or '').split(' / ')[0].strip()
    if not nm: continue
    base = slugify(c.get('canonicalName') or '')
    n = slug_count.get(base, 0); slug_count[base] = n + 1
    slug = base if n == 0 else f"{base}-{n + 1}"
    civs = set()
    for x in (c.get('civilians') or []) + (c.get('aliases') or []):
        civs.add(norm(x)); civs.add(alnum(x))
    slug_info[slug] = {'canon': c.get('canonicalName') or '', 'aliases': set(c.get('aliases') or []), 'civilians': civs}

def same_person(db_slug, btva_name):
    info = slug_info.get(db_slug) or {}
    row = live.get(db_slug) or {}
    variants = [info.get('canon') or row.get('name') or ''] + list(info.get('aliases') or row.get('aliases') or [])
    civs = info.get('civilians') or set()
    bt_ident, bt_full = identity_parts(btva_name)
    for v in variants:
        vi, vf = identity_parts(v)
        if bt_ident and bt_ident == vi: return True
        if bt_full and bt_full == vf: return True
        if alnum(btva_name) and alnum(btva_name) == alnum(v): return True
    if bt_ident and (bt_ident in civs or alnum(bt_ident) in civs): return True
    return False

AGE_RE = re.compile(r'\(([^)]*)\)')
def has_age_qualifier(name):
    return any(re.sub(r'[^a-z0-9]', '', m.group(1).lower()) in
               {'old', 'young', 'kid', 'child', 'baby', 'teen', 'future', 'flashback', 'elder'}
               for m in AGE_RE.finditer(name or ''))

report_fix = json.load(open(os.path.join(ROOT, 'scraper', 'audit', 'gallery-fix2-report.json')))
removed = report_fix['f1_wrong']
btva_match = json.load(open(os.path.join(DATA, 'btva-match.json')))
portraits = json.load(open(os.path.join(DATA, 'btva-portraits.json')))
manifest = json.load(open(os.path.join(DATA, 'images.json')))
SHOW_ORDER = {'btas': 1, 'stas': 2, 'spiderman': 3, 'tnba': 4, 'beyond': 5, 'jl': 6, 'batman2004': 7, 'jlu': 8}

def proxied(url):
    return 'https://wsrv.nl/?url=' + urllib.parse.quote(url, safe='')
def fetch(url, timeout=25):
    for attempt in range(2):
        try:
            req = urllib.request.Request(proxied(url), headers={'User-Agent': 'Mozilla/5.0 (compatible; casting-vault-builder/1.0)'})
            raw = urllib.request.urlopen(req, timeout=timeout).read()
            return raw if len(raw) >= 2000 else None
        except Exception:
            time.sleep(1.5 * (attempt + 1))
    return None

patched, skipped = [], []
for x in removed:
    slug = x['slug']
    row = live.get(slug)
    if not row:
        continue
    shows = sorted(row['shows'], key=lambda s: SHOW_ORDER.get(s, 99))
    best = None
    for show in shows:
        for p in (portraits.get(show) or []):
            nm = p.get('name', '')
            if has_age_qualifier(nm):
                continue
            if not same_person(slug, nm):
                continue
            rank = (0 if 'Guest' not in (p.get('section') or '') else 1, SHOW_ORDER.get(show, 99))
            if best is None or rank < best[0]:
                best = (rank, show, p)
    if best is None:
        skipped.append(slug)
        continue
    _, show, p = best
    entry = {'show': show, 'name': p['name'], 'thumbUrl': p['thumbUrl'], 'fullUrl': p['fullUrl'],
             'charUrl': p.get('charUrl', ''), 'section': p.get('section', ''), 'via': 'patch'}
    raw = fetch(p['fullUrl'])
    if raw is None:
        skipped.append(slug + ' (download failed)')
        continue
    im = Image.open(io.BytesIO(raw))
    if im.size in {(130, 148), (130, 149)} or im.size[0] < 150:
        skipped.append(slug + ' (source served thumb)')
        continue
    pth = os.path.join(ROOT, 'public', 'characters', f'{slug}.jpg')
    open(pth, 'wb').write(raw)
    btva_match[slug] = entry
    manifest[slug] = {'url': p['fullUrl'], 'source': 'btva', 'w': im.size[0], 'h': im.size[1],
                      'query': 'btva-portrait', 'score': 0, 'vlm': 'btva'}
    patched.append({'slug': slug, 'entry': p['name'], 'show': show, 'size': im.size})

json.dump(btva_match, open(os.path.join(DATA, 'btva-match.json'), 'w'), indent=1)
json.dump(manifest, open(os.path.join(DATA, 'images.json'), 'w'), indent=1)

print(f"patched {len(patched)} / skipped {len(skipped)}")
for p in patched:
    print(f"   OK  {p['slug']:34} -> {p['entry']!r} ({p['show']}, {p['size']})")
for s in skipped:
    print(f"   --  {s} (stays portrait-less until image worker re-search)")
