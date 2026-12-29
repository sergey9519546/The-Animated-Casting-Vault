#!/usr/bin/env python3
"""
Gallery + portrait provenance fix (deterministic, no VLM needed).

Three fixes, driven by user complaint "random images with characters":
  F1  btva-match.json wrong-CHARACTER matches (7 expected: Damian/Jason got
      Dick Grayson's face, Kirk Langstrom got Bruce Wayne's, Cassandra Cain
      got Barbara Gordon's, Ryan Choi got Ray Palmer's, Rocket got Rocket
      Racer's, Iron got Iron Man's). Remove entry + delete the local
      130x148 BTVA-thumb jpg + clear manifest so the image worker re-searches.
  F2  btva-gallery.json wrong-PERSON entries (codename collisions: Dick
      Grayson's gallery holds Tim Drake/Carrie Kelly, Barry Allen's holds
      Wally West, the three Clayfaces hold each other's faces...). Same-person
      check uses canonicalName + aliases + civilians, alnum-normalized names,
      and a db-name-is-prefix-of-btva-name rule (catches "Ventriloquist and
      Scarface" ⊂ "Ventriloquist and Scarface / Arnold Wesker").
      Remove entry + delete its local file.
  F3  wiki-images.json domain allowlist — keep only dedicated animation-
      portrait sources; drop Pinterest/DeviantArt/Amazon/YouTube/ComicVine/
      stock-photo/marketplace junk (~64% of Bing-scraped gallery art).
      Remove entry + delete its local file.

Backups: scraper/data/fix-backup-<ts>/  Report: scraper/audit/gallery-fix-report.json
"""
import json, os, re, shutil, sys, time
from urllib.parse import urlparse

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, 'scraper', 'data')

# ---------- helpers ----------
def norm(s):
    return " ".join(re.sub(r"[^a-z0-9 ]", " ", (s or "").lower()).split())

def alnum(s):
    return re.sub(r"[^a-z0-9]", "", (s or "").lower())

def identity_parts(name):
    parts = [p.strip() for p in (name or '').split('/')]
    ident = norm(parts[1]) if len(parts) > 1 else norm(name)
    return ident, norm(name)

ALLOW_WIKI_DOMAINS = {
    'behindthevoiceactors.com', 'statici.behindthevoiceactors.com',
    'static.tvtropes.org', 'dcanimated.com', 'ami.animecharactersdatabase.com',
    'static.tvmaze.com', 'static.wikia.nocookie.net', 'upload.wikimedia.org',
}

def wiki_domain_ok(src_url):
    try:
        d = urlparse(src_url or '').netloc.lower().replace('www.', '')
    except Exception:
        return False
    return d in ALLOW_WIKI_DOMAINS

# ---------- load ----------
merged = json.load(open(os.path.join(DATA, 'characters-merged.json')))

def slugify(name):
    s = re.sub(r'[^a-z0-9]+', '-', (name or '').lower())
    s = re.sub(r'^-+|-+$', '', s)
    s = re.sub(r'-{2,}', '-', s)
    return (s[:60] or 'character')

# replicate sync slug assignment (canonical order + counter)
slug_count = {}
slug_info = {}   # slug -> (canonicalName, aliases, civilians set)
for c in merged:
    nm = (c.get('canonicalName') or '').split(' / ')[0].strip()
    if not nm:
        continue
    base = slugify(c.get('canonicalName') or '')
    n = slug_count.get(base, 0)
    slug_count[base] = n + 1
    slug = base if n == 0 else f"{base}-{n + 1}"
    civilians = set()
    for civ in (c.get('civilians') or []) + (c.get('aliases') or []):
        civilians.add(norm(civ))
        civilians.add(alnum(civ))
    slug_info[slug] = (c.get('canonicalName') or '', set(c.get('aliases') or []), civilians)

def same_person(db_slug, btva_name):
    """True if the BTVA gallery/match name refers to the same person as the DB character."""
    info = slug_info.get(db_slug)
    if not info:
        return False
    canon, aliases, civilians = info
    bt_ident, bt_full = identity_parts(btva_name)
    bt_alnum_full = alnum(btva_name)
    # candidate db names: canonical + aliases (+ civilians handled via set)
    cand = [canon] + list(aliases)
    for n in cand:
        i, f = identity_parts(n)
        if bt_ident and bt_ident == i:
            return True
        if bt_full and bt_full == f:
            return True
        if bt_alnum_full and bt_alnum_full == alnum(n):
            return True
        # db name (no-slash full) is a word-prefix of btva full name
        # ("ventriloquist and scarface" ⊂ "ventriloquist and scarface arnold wesker")
        if f and bt_full.startswith(f + ' '):
            return True
    # btva identity is one of the character's civilian names
    if bt_ident and bt_ident in civilians:
        return True
    if bt_ident and alnum(bt_ident) and alnum(bt_ident) in {alnum(c) for c in civilians}:
        return True
    return False

# ---------- backups ----------
ts = time.strftime('%Y%m%d-%H%M%S')
bdir = os.path.join(DATA, f'fix-backup-{ts}')
os.makedirs(bdir, exist_ok=True)
for f in ('btva-match.json', 'btva-gallery.json', 'wiki-images.json', 'images.json'):
    shutil.copy2(os.path.join(DATA, f), os.path.join(bdir, f))

btva_match = json.load(open(os.path.join(DATA, 'btva-match.json')))
btva_gallery = json.load(open(os.path.join(DATA, 'btva-gallery.json')))
wiki_images = json.load(open(os.path.join(DATA, 'wiki-images.json')))
manifest = json.load(open(os.path.join(DATA, 'images.json')))

report = {'f1_wrong_match': [], 'f2_gallery_wrong': [], 'f3_wiki_dropped': [],
          'f3_wiki_kept': 0, 'deleted_files': [], 'manifest_cleared': []}

def rm(p):
    if p and os.path.exists(p):
        try:
            os.remove(p)
            report['deleted_files'].append(p)
            return True
        except Exception as e:
            print('  !! could not delete', p, e)
    return False

# ---------- F1: wrong-character btva-match ----------
new_match = {}
for slug, e in btva_match.items():
    if same_person(slug, e.get('name', '')):
        new_match[slug] = e
    else:
        report['f1_wrong_match'].append({'slug': slug, 'matched_as': e.get('name'),
                                         'show': e.get('show'), 'via': e.get('via')})
        rm(os.path.join(ROOT, 'public', 'characters', f'{slug}.jpg'))
        if slug in manifest:
            del manifest[slug]
            report['manifest_cleared'].append(slug)
json.dump(new_match, open(os.path.join(DATA, 'btva-match.json'), 'w'), indent=1)

# ---------- F2: wrong-person btva-gallery ----------
new_gallery = {}
for slug, lst in btva_gallery.items():
    kept = []
    for g in (lst or []):
        if same_person(slug, g.get('name', '')):
            kept.append(g)
        else:
            report['f2_gallery_wrong'].append({'slug': slug, 'matched_as': g.get('name'),
                                               'show': g.get('show'), 'file': g.get('src')})
            rm(os.path.join(ROOT, g.get('src') or ''))
            # also try the /gallery/{slug}/N.jpg pattern if src missing
            if not g.get('src'):
                rm(os.path.join(ROOT, 'public', 'characters', 'gallery', slug, ''))
    if kept:
        new_gallery[slug] = kept
json.dump(new_gallery, open(os.path.join(DATA, 'btva-gallery.json'), 'w'), indent=1)

# ---------- F3: wiki-images domain allowlist ----------
new_wiki = {}
for slug, e in wiki_images.items():
    kept = []
    for im in (e.get('images') or []):
        if wiki_domain_ok(im.get('srcUrl', '')):
            kept.append(im)
            report['f3_wiki_kept'] += 1
        else:
            report['f3_wiki_dropped'].append({'slug': slug, 'srcUrl': (im.get('srcUrl') or '')[:90],
                                              'file': im.get('src')})
            rm(os.path.join(ROOT, im.get('src') or ''))
    if kept:
        new_wiki[slug] = {'images': kept}
json.dump(new_wiki, open(os.path.join(DATA, 'wiki-images.json'), 'w'), indent=1)

json.dump(manifest, open(os.path.join(DATA, 'images.json'), 'w'), indent=1)

# ---------- summary ----------
print(f"F1 wrong btva-match: {len(report['f1_wrong_match'])} removed")
for x in report['f1_wrong_match']:
    print(f"   {x['slug']}: matched as {x['matched_as']} ({x['show']})")
print(f"F2 wrong gallery entries: {len(report['f2_gallery_wrong'])} removed")
seen_slugs = sorted({x['slug'] for x in report['f2_gallery_wrong']})
print(f"   affected characters ({len(seen_slugs)}):", ', '.join(seen_slugs[:20]), '...' if len(seen_slugs) > 20 else '')
print(f"F3 wiki images: kept {report['f3_wiki_kept']}, dropped {len(report['f3_wiki_dropped'])}")
from collections import Counter
doms = Counter()
for x in report['f3_wiki_dropped']:
    try: doms[urlparse(x['srcUrl']).netloc] += 1
    except Exception: pass
print("   dropped by domain:", dict(doms.most_common(12)))
print(f"deleted local files: {len(report['deleted_files'])}")
print(f"manifest cleared for: {report['manifest_cleared']}")

json.dump(report, open(os.path.join(ROOT, 'scraper', 'audit', 'gallery-fix-report.json'), 'w'), indent=1)
print("report: scraper/audit/gallery-fix-report.json")
print("backup:", bdir)
