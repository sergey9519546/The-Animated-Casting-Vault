#!/usr/bin/env python3
"""
tropes-detail.py — TVTropes trope-definition scraper (cloudscraper edition).

For every distinct trope name on Character.tropes, fetches
  https://tvtropes.org/pmwiki/pmwiki.php/Main/<Name>
and extracts the definition (first ~3 clean paragraphs of <main>),
plus the Laconic/<Name> one-liner when available.

- Raw HTML cached in scraper/raw/tvtropes-main/ (re-runs skip fetches)
- Progress in scraper/data/tropes-detail-progress.json (atomic)
- Upserts rows into the Prisma `Trope` table in batches of 50
- Rate limited (~1.3-2.1s), 429/403 exponential backoff, resumable

Run:  nohup python3 scraper/tropes-detail.py >> scraper/logs/tropes-detail.log 2>&1 &
Stop: touch scraper/data/PAUSE_TROPES_DETAIL
"""
import cloudscraper
import json
import os
import random
import re
import sqlite3
import sys
import time
from pathlib import Path

ROOT = Path('/home/z/my-project')
RAW = ROOT / 'scraper' / 'raw' / 'tvtropes-main'
PROGRESS = ROOT / 'scraper' / 'data' / 'tropes-detail-progress.json'
PAUSE = ROOT / 'scraper' / 'data' / 'PAUSE_TROPES_DETAIL'
DB = ROOT / 'db' / 'custom.db'
BASE = 'https://tvtropes.org/pmwiki/pmwiki.php/'

RAW.mkdir(parents=True, exist_ok=True)
(PROGRESS.parent).mkdir(parents=True, exist_ok=True)

# nav junk paragraph markers (the "Name123FollowingGo To..." header line —
# these concatenated nav strings never appear in real definitions)
NAV_MARKERS = ('FollowingGo To', 'Go ToEdit Page', 'Edit PageRelated', 'Create Subpage')

MAX_PARAS = 3
MAX_DESC_CHARS = 900


def log(msg: str) -> None:
    print(f"[tropes-detail {time.strftime('%H:%M:%S')}] {msg}", flush=True)


def load_progress() -> dict:
    if PROGRESS.exists():
        try:
            return json.loads(PROGRESS.read_text())
        except Exception:
            pass
    return {'done': {}, 'failed': {}}  # name -> timestamp


def save_progress(p: dict) -> None:
    tmp = PROGRESS.with_suffix('.tmp')
    tmp.write_text(json.dumps(p))
    os.replace(tmp, PROGRESS)


def trope_names_from_db() -> list:
    conn = sqlite3.connect(str(DB))
    names = set()
    for (t,) in conn.execute(
            "SELECT tropes FROM Character WHERE tropes IS NOT NULL AND tropes != '[]'"):
        try:
            for n in json.loads(t):
                n = (n or '').strip()
                if n:
                    names.add(n)
        except Exception:
            continue
    conn.close()
    return sorted(names)


def page_name(name: str) -> str:
    """TVTropes page fragment: strip non-alphanumerics (wiki CamelCase)."""
    return re.sub(r'[^A-Za-z0-9]', '', name)


def extract_description(html: str) -> str | None:
    m = re.search(r'<main[^>]*>(.*?)</main>', html, re.S)
    if not m:
        return None
    content = m.group(1)
    paras = re.findall(r'<p[^>]*>(.*?)</p>', content, re.S)
    out = []
    for p in paras:
        t = re.sub(r'<[^>]+>', '', p)
        t = re.sub(r'&#0?39;|&apos;|&rsquo;', "'", t)
        t = re.sub(r'&quot;|&ldquo;|&rdquo;', '"', t)
        t = re.sub(r'&amp;', '&', t)
        t = re.sub(r'&nbsp;', ' ', t)
        t = re.sub(r'&#\d+;', '', t)
        t = re.sub(r'\s+', ' ', t).strip()
        if not t or len(t) < 60:
            continue
        if any(mk in t for mk in NAV_MARKERS):
            continue  # header/nav line (anywhere in the paragraph)
        if t.lower().startswith(('follow ', 'go to', 'edit page', 'create new')):
            continue
        out.append(t)
        if len(out) >= MAX_PARAS:
            break
    if not out:
        return None
    desc = ' '.join(out)
    return desc[:MAX_DESC_CHARS].rsplit(' ', 1)[0] if len(desc) > MAX_DESC_CHARS else desc


def extract_laconic(html: str) -> str | None:
    m = re.search(r'<main[^>]*>(.*?)</main>', html, re.S)
    if not m:
        return None
    content = m.group(1)
    paras = re.findall(r'<p[^>]*>(.*?)</p>', content, re.S)
    for p in paras:
        t = re.sub(r'<[^>]+>', '', p)
        t = re.sub(r'&#0?39;|&apos;|&rsquo;', "'", t)
        t = re.sub(r'&quot;|&ldquo;|&rdquo;', '"', t)
        t = re.sub(r'&amp;', '&', t)
        t = re.sub(r'\s+', ' ', t).strip()
        if t and len(t) >= 10 and 'Go To' not in t and 'Following' not in t:
            return t[:300]
    return None


def fetch(s, url: str) -> tuple[int, str]:
    r = s.get(url, timeout=35)
    return r.status_code, r.text


def upsert_db(rows: list) -> int:
    """rows: [{name, url, description, laconic, status}]"""
    conn = sqlite3.connect(str(DB), timeout=30)
    n = 0
    for r in rows:
        conn.execute(
            """INSERT INTO Trope (id, name, url, description, laconic, status, scrapedAt)
               VALUES (lower(hex(randomblob(16))), ?, ?, ?, ?, ?, datetime('now'))
               ON CONFLICT(name) DO UPDATE SET
                 url=excluded.url, description=excluded.description,
                 laconic=excluded.laconic, status=excluded.status,
                 scrapedAt=excluded.scrapedAt""",
            (r['name'], r['url'], r.get('description'), r.get('laconic'), r['status']))
        n += 1
    conn.commit()
    conn.close()
    return n


def main():
    names = trope_names_from_db()
    progress = load_progress()
    # reconcile: 'done' names that never landed in the DB (killed mid-batch,
    # failed upserts) are re-processed — raw cache makes this fetch-free
    conn = sqlite3.connect(str(DB))
    in_db = {r[0] for r in conn.execute('SELECT name FROM Trope')}
    conn.close()
    todo = [n for n in names if n not in progress['done'] or n not in in_db]
    log(f"distinct tropes: {len(names)} | done: {len(progress['done'])} | "
        f"todo: {len(todo)} (incl. {sum(1 for n in names if n in progress['done'] and n not in in_db)} reconciling)")

    scraper = cloudscraper.create_scraper(
        browser={'browser': 'chrome', 'platform': 'windows', 'desktop': True})

    batch: list = []
    processed = 0
    for i, name in enumerate(todo):
        if PAUSE.exists():
            log("pause file present — flushing and exiting")
            break
        pn = page_name(name)
        if not pn:
            progress['done'][name] = time.time()
            continue
        cache = RAW / f'{pn}.html'
        laconic_cache = RAW / f'Laconic_{pn}.html'
        url = f'{BASE}Main/{pn}'
        try:
            # --- main page ---
            if cache.exists():
                html = cache.read_text(errors='replace')
            else:
                status, html = fetch(scraper, url)
                if status in (429, 403, 503):
                    backoff = 45 * (1 + random.random())
                    log(f"  {name}: {status} — backing off {backoff:.0f}s")
                    time.sleep(backoff)
                    status, html = fetch(scraper, url)
                if status != 200:
                    # retry once more after a longer wait
                    time.sleep(60 + random.random() * 30)
                    status, html = fetch(scraper, url)
                if status != 200:
                    log(f"  {name}: FAILED status {status}")
                    progress['failed'][name] = {'status': status, 'at': time.time()}
                    save_progress(progress)
                    continue
                cache.write_text(html)
                time.sleep(1.3 + random.random() * 0.8)

            desc = extract_description(html)

            # --- laconic page (optional, one extra fetch) ---
            laconic = None
            if laconic_cache.exists():
                lhtml = laconic_cache.read_text(errors='replace')
                laconic = extract_laconic(lhtml)
            else:
                try:
                    lstatus, lhtml = fetch(scraper, f'{BASE}Laconic/{pn}')
                    if lstatus == 200:
                        laconic_cache.write_text(lhtml)
                        laconic = extract_laconic(lhtml)
                    time.sleep(1.1 + random.random() * 0.6)
                except Exception:
                    pass  # laconic is best-effort

            if not desc and not laconic:
                status_str = 'missing'
                desc = None
            else:
                status_str = 'ok'

            batch.append({
                'name': name, 'url': url, 'description': desc,
                'laconic': laconic, 'status': status_str,
            })
            progress['done'][name] = time.time()
            processed += 1

            if len(batch) >= 20:
                upsert_db(batch)
                save_progress(progress)
                log(f"  upserted {len(batch)} (total processed {processed}/{len(todo)})")
                batch = []
            elif processed % 10 == 0:
                save_progress(progress)
        except KeyboardInterrupt:
            log("interrupted — flushing")
            break
        except Exception as e:
            log(f"  {name}: ERROR {type(e).__name__}: {e}")
            progress['failed'][name] = {'error': str(e)[:200], 'at': time.time()}
            save_progress(progress)
            time.sleep(5)

    if batch:
        upsert_db(batch)
    save_progress(progress)
    log(f"run complete: processed {processed}, failed {len(progress['failed'])}, "
        f"done total {len(progress['done'])}/{len(names)}")


if __name__ == '__main__':
    main()
