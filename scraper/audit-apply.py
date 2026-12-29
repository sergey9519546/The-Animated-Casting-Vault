#!/usr/bin/env python3
"""
Portrait audit — apply step (image audit v6, final).

Deletes every file the flagger rejected (scraper/audit/verdicts.json),
writes manifest[slug] = {url:'skipped-bad-pick'} so the image worker does
not burn quota re-searching characters whose only available art was
rejected, and for BTVA-sized files removes the wrong btva-match entry so
the hotlink fallback does not resurrect the bad image.
Idempotent; writes apply-report.json.
"""
import json
import os
import glob
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BTVA_DIMS = {(130, 148), (130, 149)}
MANIFEST = os.path.join(ROOT, 'scraper/data/images.json')
BTVA_PATH = os.path.join(ROOT, 'scraper/data/btva-match.json')

verdicts = json.load(open(os.path.join(ROOT, 'scraper/audit/verdicts.json')))
manifest = json.load(open(MANIFEST))
btva = json.load(open(BTVA_PATH))

rejected = {s: v for s, v in verdicts.items() if v.get('verdict') == 'reject'}
applied, missing = [], []
for slug, v in rejected.items():
    p = os.path.join(ROOT, 'public/characters', f'{slug}.jpg')
    entry = {'slug': slug, 'reason': v.get('reason', ''), 'file': False, 'btva_removed': False}
    if os.path.exists(p):
        try:
            if Image.open(p).size in BTVA_DIMS:
                btva.pop(slug, None)
                entry['btva_removed'] = True
        except Exception:
            pass
        os.remove(p)
        entry['file'] = True
    else:
        missing.append(slug)
    manifest[slug] = {'url': 'skipped-bad-pick', 'source': '', 'w': 0, 'h': 0,
                      'query': 'image-audit-v6', 'score': -1, 'vlm': 'audit-reject'}
    applied.append(entry)

json.dump(manifest, open(MANIFEST, 'w'), indent=1)
json.dump(btva, open(BTVA_PATH, 'w'), indent=1)
report = {
    'rejected_total': len(rejected),
    'files_deleted': sum(1 for a in applied if a['file']),
    'btva_entries_removed': sum(1 for a in applied if a['btva_removed']),
    'already_missing': missing,
    'detail': applied,
}
json.dump(report, open(os.path.join(ROOT, 'scraper/audit/apply-report.json'), 'w'), indent=1)
disk = len(glob.glob(os.path.join(ROOT, 'public/characters/*.jpg')))
print(f"applied: {report['files_deleted']} files deleted, "
      f"{report['btva_entries_removed']} btva-match entries removed; "
      f"disk jpg now {disk}")
