#!/usr/bin/env python3
"""
purge-wiki-art.py — remove every "Wiki art" gallery image from the vault.

Why: the wiki-images pipeline (Bing image search + multi-source wiki crawl)
filled character galleries with unvetted picks — travel photos, animal
photos, wallpapers, fan art — labeled "Wiki art" in the UI. Users see
wrong/error images. This purge:

  1. strips wiki entries from scraper/data/gallery.json  (backup kept)
  2. retires scraper/data/wiki-images.json               (renamed, inert)
  3. strips wiki entries from every Character.gallery row in the DB
  4. deletes orphaned image files under public/characters/gallery/
     (only files that no kept gallery entry references anymore)
  5. removes empty per-slug gallery folders
  6. writes a report to scraper/audit/wiki-art-purge-report.json

Run: python3 scraper/purge-wiki-art.py [--dry-run]
"""
import json
import os
import shutil
import sqlite3
import sys
from datetime import datetime, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
GALLERY_JSON = os.path.join(ROOT, 'scraper', 'data', 'gallery.json')
WIKI_IMAGES_JSON = os.path.join(ROOT, 'scraper', 'data', 'wiki-images.json')
DB_PATH = os.path.join(ROOT, 'db', 'custom.db')
GALLERY_DIR = os.path.join(ROOT, 'public', 'characters', 'gallery')
REPORT_PATH = os.path.join(ROOT, 'scraper', 'audit', 'wiki-art-purge-report.json')

DRY_RUN = '--dry-run' in sys.argv


def is_wiki_entry(e: dict) -> bool:
    """A gallery entry sourced from the wiki-images pipeline."""
    if not isinstance(e, dict):
        return False
    show = str(e.get('show') or '').lower()
    show_name = str(e.get('showName') or '').lower()
    source = str(e.get('source') or '').lower()
    return show == 'wiki' or source == 'wiki' or show_name.startswith('wiki')


def norm_path(src: str) -> str:
    """'/characters/gallery/x.jpg' → absolute path under public/."""
    if not src:
        return ''
    rel = src.lstrip('/')
    if not rel.startswith('characters/gallery/'):
        return ''  # never touch anything outside the gallery dir
    return os.path.join(ROOT, 'public', rel)


def main() -> None:
    report = {
        'ran_at': datetime.now(timezone.utc).isoformat(),
        'dry_run': DRY_RUN,
    }

    # ---- 1. gallery.json: strip wiki entries -----------------------------
    with open(GALLERY_JSON, 'r', encoding='utf-8') as f:
        gallery = json.load(f)

    gj_removed = 0
    gj_kept_paths = set()
    removed_paths = set()
    for slug, arr in gallery.items():
        kept = []
        for e in arr:
            if is_wiki_entry(e):
                gj_removed += 1
                p = norm_path(e.get('src', ''))
                if p:
                    removed_paths.add(p)
            else:
                kept.append(e)
                p = norm_path(e.get('src', ''))
                if p:
                    gj_kept_paths.add(p)
        gallery[slug] = kept

    if not DRY_RUN:
        shutil.copy2(GALLERY_JSON, GALLERY_JSON + '.bak-wiki-art')
        with open(GALLERY_JSON, 'w', encoding='utf-8') as f:
            json.dump(gallery, f)
    report['gallery_json_wiki_entries_removed'] = gj_removed

    # ---- 2. retire wiki-images.json ---------------------------------------
    wiki_files = set()
    if os.path.exists(WIKI_IMAGES_JSON):
        with open(WIKI_IMAGES_JSON, 'r', encoding='utf-8') as f:
            wiki_images = json.load(f)
        for slug, v in wiki_images.items():
            for img in (v.get('images') or []):
                p = norm_path(img.get('src', ''))
                if p:
                    wiki_files.add(p)
        if not DRY_RUN:
            os.rename(WIKI_IMAGES_JSON, WIKI_IMAGES_JSON + '.purged-wiki-art')
    report['wiki_images_json_retired'] = os.path.exists(WIKI_IMAGES_JSON + '.purged-wiki-art') or not DRY_RUN

    # ---- 3. DB: strip wiki entries from Character.gallery ----------------
    db = sqlite3.connect(DB_PATH)
    cur = db.cursor()
    rows = cur.execute("SELECT id, slug, gallery FROM Character WHERE gallery != '[]'").fetchall()
    db_rows_updated = 0
    db_entries_removed = 0
    db_kept_paths = set()
    for row_id, slug, gallery_json in rows:
        try:
            arr = json.loads(gallery_json)
        except (json.JSONDecodeError, TypeError):
            continue
        kept = []
        changed = False
        for e in arr:
            if is_wiki_entry(e):
                changed = True
                db_entries_removed += 1
                p = norm_path(e.get('src', ''))
                if p:
                    removed_paths.add(p)
            else:
                kept.append(e)
                p = norm_path(e.get('src', ''))
                if p:
                    db_kept_paths.add(p)
        if changed and not DRY_RUN:
            cur.execute(
                'UPDATE Character SET gallery = ?, updatedAt = ? WHERE id = ?',
                (json.dumps(kept), datetime.now(timezone.utc).isoformat(), row_id),
            )
        if changed:
            db_rows_updated += 1
    if not DRY_RUN:
        db.commit()
    report['db_rows_updated'] = db_rows_updated
    report['db_wiki_entries_removed'] = db_entries_removed

    # ---- 4. delete orphaned files -----------------------------------------
    # keep = anything still referenced by a kept entry (gallery.json or DB)
    keep_paths = gj_kept_paths | db_kept_paths
    # also never delete a file kept under the OTHER dataset even if this
    # dataset dropped it (cross-referenced looks)
    orphans = (wiki_files | removed_paths) - keep_paths
    deleted_files = 0
    missing_files = 0
    for p in sorted(orphans):
        if not os.path.isfile(p):
            missing_files += 1
            continue
        if DRY_RUN:
            deleted_files += 1
            continue
        try:
            os.remove(p)
            deleted_files += 1
        except OSError:
            pass
    report['orphan_files_deleted'] = deleted_files
    report['orphan_paths_already_gone'] = missing_files

    # ---- 5. remove empty per-slug folders ---------------------------------
    removed_dirs = 0
    if os.path.isdir(GALLERY_DIR):
        for name in os.listdir(GALLERY_DIR):
            d = os.path.join(GALLERY_DIR, name)
            if os.path.isdir(d) and not os.listdir(d):
                if not DRY_RUN:
                    try:
                        os.rmdir(d)
                    except OSError:
                        continue
                removed_dirs += 1
    report['empty_slug_folders_removed'] = removed_dirs

    # ---- summary ------------------------------------------------------------
    kept_looks = 0
    for slug, arr in gallery.items():
        kept_looks += len(arr)
    report['gallery_json_kept_looks'] = kept_looks
    with db:
        n = cur.execute("SELECT COUNT(*) FROM Character WHERE gallery != '[]'").fetchone()[0]
    report['db_characters_with_gallery_after'] = n
    total_looks = cur.execute(
        "SELECT SUM(json_array_length(gallery)) FROM Character WHERE gallery != '[]'"
    ).fetchone()[0] or 0
    report['db_total_looks_after'] = total_looks
    db.close()

    os.makedirs(os.path.dirname(REPORT_PATH), exist_ok=True)
    with open(REPORT_PATH, 'w', encoding='utf-8') as f:
        json.dump(report, f, indent=1)
    print(json.dumps(report, indent=1))
    print('\n[wiki-art-purge] ' + ('DRY RUN — nothing written. ' if DRY_RUN else 'DONE. '))


if __name__ == '__main__':
    main()
