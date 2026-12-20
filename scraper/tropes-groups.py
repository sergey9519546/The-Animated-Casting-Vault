#!/usr/bin/env python3
"""
tropes-groups.py — attribute GROUP-folder tropes to individual members
(2026-11-19 audit: recurring-tier trope gap).

Two Spider-Man (1994) group folders on the cached TVTropes page
Characters/SpiderManTheAnimatedSeriesOtherHeroes merge their members'
trope bullets into ONE shared list:

  The Fantastic Four      — Mister Fantastic, Invisible Woman, Human
                            Torch, The Thing
  The Six American Warriors — Destroyer, Miss America, Thunderer,
                            Black Marvel, Whizzer

The folder-level matcher (tropes-gap.py) can't use these folders: the
label is a group name, and gap7's GROUP_OR_POSSESSIVE purge correctly
rejects group→single-character attribution. But each trope bullet's
explanation names the member it applies to:

    <li><a .../Main/SuperSpeed>Super-Speed</a>: The Whizzer's power.</li>

Rule: a trope bullet is attributed to EVERY member whose name (or known
alias) appears in the explanation text after the trope link. Bullets
naming no member (or only non-members like "Captain America") stay
unassigned — they are group-level facts.

Safety:
  - never touches a slug that already has tropes (same policy as
    tropes-gap phase 4)
  - only processes the two named folders on the one cached page
  - writes to scraper/data/tropes.json atomically (tmp + rename)
  - logs every attribution decision for auditability
  - POSTs the pipeline sync at the end so the DB absorbs the tropes

Run:  python3 scraper/tropes-groups.py        (offline — cache only)
Log:  scraper/logs/tropes-groups.log
"""
import json
import re
import time
import urllib.request
from pathlib import Path

ROOT = Path('/home/z/my-project')
RAW = ROOT / 'scraper' / 'raw' / 'tvtropes'
OUT = ROOT / 'scraper' / 'data' / 'tropes.json'
LOG = ROOT / 'scraper' / 'logs' / 'tropes-groups.log'
PAGE = 'Characters_SpiderManTheAnimatedSeriesOtherHeroes'
BASE = 'https://tvtropes.org/pmwiki/pmwiki.php/Characters/SpiderManTheAnimatedSeriesOtherHeroes'

TROPE_RE = re.compile(r'/pmwiki/pmwiki\.php/(?:Main|UsefulNotes|Trivia|Analysis)/([A-Za-z0-9]+)')

# folder label -> {member display name(s)/aliases -> vault slug}
GROUPS = {
    'The Fantastic Four': {
        'Mister Fantastic': 'mr-fantastic',
        'Mr. Fantastic': 'mr-fantastic',
        'Reed Richards': 'mr-fantastic',
        'Invisible Woman': 'invisible-woman',
        'Sue Storm': 'invisible-woman',
        'Human Torch': 'human-torch',
        'Johnny Storm': 'human-torch',
        'The Thing': 'the-thing',
        'Ben Grimm': 'the-thing',
    },
    'The Six American Warriors': {
        'Destroyer': 'destroyer',
        'Keene Marlow': 'destroyer',
        'Miss America': 'miss-america',
        'Madeline Joyce': 'miss-america',
        'Thunderer': 'thunderer',
        'Jerry Carstairs': 'thunderer',
        'Black Marvel': 'black-marvel',
        'Omar Mosley': 'black-marvel',
        'Whizzer': 'the-whizzer',
        'Robert Frank': 'the-whizzer',
    },
}


def log(line):
    stamp = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())
    with open(LOG, 'a') as f:
        f.write(f"{stamp} {line}\n")
    print(f"[tropes-groups] {line}", flush=True)


def folder_span(html, label):
    """Content span of one folder, from its folderlabel to the next."""
    labels = [(m.start(), m.group(1))
              for m in re.finditer(r'<div class="folderlabel"[^>]*>([\s\S]*?)</div>', html)]
    for k, (pos, lab) in enumerate(labels):
        if label in re.sub(r'<[^>]+>', ' ', lab):
            end = labels[k + 1][0] if k + 1 < len(labels) else len(html)
            return html[pos:end]
    return None


def main():
    html = (RAW / f'{PAGE}.html').read_text(encoding='utf-8', errors='ignore')
    tropes = json.loads(OUT.read_text())
    log(f"loaded tropes.json: {len(tropes)} entries")

    attributed = {}   # slug -> {name, source, tropes[]}
    for label, members in GROUPS.items():
        span = folder_span(html, label)
        if not span:
            log(f"FOLDER NOT FOUND: {label}")
            continue
        lis = re.findall(r'<li[^>]*>([\s\S]*?)</li>', span)
        log(f"[{label}] {len(lis)} list items")
        for li in lis:
            m = TROPE_RE.search(li)
            if not m:
                continue  # roster intro / prose bullet, not a trope
            trope = m.group(1)
            # explanation = text AFTER the trope link (name mentions in the
            # trope TITLE itself — e.g. "Super-Speed" — never count)
            after = li[m.end():]
            text = re.sub(r'<[^>]+>', ' ', after)
            text = re.sub(r'\s+', ' ', text)
            hits = sorted({slug for name, slug in members.items() if name in text})
            if not hits:
                continue  # group-level or non-member mention (e.g. Captain America)
            for slug in hits:
                attributed.setdefault(slug, {'name': label, 'source': BASE,
                                             'tropes': []})['tropes'].append(trope)
        for slug, entry in attributed.items():
            if entry['name'] == label:
                log(f"  {slug}: {len(entry['tropes'])} tropes so far")

    # dedupe trope lists, keep page order
    for slug, entry in attributed.items():
        entry['tropes'] = list(dict.fromkeys(entry['tropes']))

    # skip slugs that already have tropes (phase-4 policy: never overwrite)
    written = []
    for slug, entry in attributed.items():
        if slug in tropes and tropes[slug].get('tropes'):
            log(f"  SKIP {slug} — already has {len(tropes[slug]['tropes'])} tropes")
            continue
        if not entry['tropes']:
            continue
        tropes[slug] = entry
        written.append((slug, len(entry['tropes'])))

    if not written:
        log("nothing new to write — DONE (no changes)")
        return

    tmp = OUT.with_suffix('.json.tmp')
    tmp.write_text(json.dumps(tropes, indent=1))
    tmp.replace(OUT)
    log(f"wrote {OUT}: +{len(written)} chars "
        f"({', '.join(f'{s}:{n}' for s, n in written)})")

    try:
        req = urllib.request.Request(
            'http://localhost:3000/api/admin/pipeline',
            method='POST', data=b'{"job":"sync"}',
            headers={'Content-Type': 'application/json'})
        with urllib.request.urlopen(req, timeout=90) as r:
            log(f"sync POST -> HTTP {r.status}")
    except Exception as e:
        log(f"sync POST failed: {e} — run sync manually")
    log('[tropes-groups] DONE')


if __name__ == '__main__':
    main()
