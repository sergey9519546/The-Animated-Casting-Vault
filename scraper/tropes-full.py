#!/usr/bin/env python3
"""
tropes-full.py — TVTropes full-description scraper (Trope Codex builder).

Upgrades tropes-dict.json from laconic-only one-liners to full on-site trope
entries: title + laconic + multi-paragraph description, so every trope chip
renders entirely in-app (Trope Codex) instead of redirecting to tvtropes.org.

Input:  db/custom.db Character.tropes (raw CamelCase names, case/space
        variants) — normalized to lowercase-alnum keys, ranked by how many
        vault characters reference each trope (most-used first so the UI
        enriches fastest while the long tail fills in).
Output: scraper/data/tropes-dict.json (same file, extended)
          { "<normKey>": { "title", "laconic", "description", "url",
                           "nodesc"?, "chars" } }
        - description: first paragraphs of the Main article (pre-Examples)
        - nodesc: true when the page has no extractable body (parse
          artifacts / redirect stubs) — prevents retry loops
        - chars: usage count across vault characters (sync writes -> Trope.usage)
        Resume-safe: keys with title AND (description OR nodesc) are skipped;
        atomic tmp+rename saves.

Transport: cloudscraper (Cloudflare bypass) — same as tropes-dict.py; does
NOT consume ZAI quota.

Run: nohup python3 scraper/tropes-full.py &   (background, ORPHAN pattern)
Log: scraper/logs/tropes-full.log, ends with "[tropes-full] COMPLETE"
"""
import cloudscraper
import json
import os
import random
import re
import sqlite3
import time
from bs4 import BeautifulSoup
from html import unescape

ROOT = '/home/z/my-project'
DB = os.path.join(ROOT, 'db', 'custom.db')
OUT = os.path.join(ROOT, 'scraper', 'data', 'tropes-dict.json')
LOG = os.path.join(ROOT, 'scraper', 'logs', 'tropes-full.log')
BASE = 'https://tvtropes.org/pmwiki/pmwiki.php/'

os.makedirs(os.path.dirname(LOG), exist_ok=True)

def log(line):
    with open(LOG, 'a') as f:
        f.write(f"{time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())} {line}\n")

def norm(t):
    return re.sub(r'[^a-z0-9]', '', t.lower())

# ---- collect distinct trope keys + usage counts from the DB ----
db = sqlite3.connect(DB)
usage = {}
raw_names = {}
for (t,) in db.execute("SELECT tropes FROM Character WHERE tropes IS NOT NULL AND tropes != '[]'"):
    for name in json.loads(t):
        k = norm(name)
        if not k:
            continue
        usage[k] = usage.get(k, 0) + 1
        # prefer the tight CamelCase variant for URLs
        cur = raw_names.get(k)
        tight = re.sub(r'[^A-Za-z0-9]', '', name)
        if cur is None or (len(name) < len(cur) and name == tight):
            raw_names[k] = tight if tight else name
db.close()

# ---- resume: entry is complete when it has a title AND a verdict
# (description present or explicitly marked no-description) ----
dict_data = {}
if os.path.exists(OUT):
    try:
        dict_data = json.load(open(OUT))
    except Exception:
        dict_data = {}

def complete(k):
    e = dict_data.get(k)
    return bool(e) and bool(e.get('title')) and (e.get('description') or e.get('nodesc'))

todo = [k for k in usage if not complete(k)]
# most-referenced tropes first — the codex front page enriches while we run
todo.sort(key=lambda k: -usage[k])
log(f"[tropes-full] START distinct={len(usage)} already={len(dict_data)} complete={sum(1 for k in usage if complete(k))} todo={len(todo)}")

scraper = cloudscraper.create_scraper(browser={'browser': 'chrome', 'platform': 'linux', 'desktop': True})

CAPTION_JUNK = re.compile(r'^(open/close all folders|click the edit button|compare|contrast|see also|examples? of)\b', re.I)
SUBTROPE_LINE = re.compile(r'^(this is a sub-trope|a sub-trope of|super-trope)', re.I)

def extract_description(html):
    """First paragraphs of the Main article, before the Examples section."""
    soup = BeautifulSoup(html, 'lxml')
    article = soup.select_one('#main-article') or soup.select_one('.page-content')
    if not article:
        return None
    paras = []
    for el in article.find_all(['p', 'h2', 'hr', 'div'], recursive=True):
        # stop at the Examples heading / folder area
        if el.name == 'h2' and 'example' in el.get_text(' ', strip=True).lower():
            break
        if el.name == 'hr' and paras:
            # the hr right before Examples — keep one extra paragraph max after it
            following = el.find_next_sibling()
            if following and following.name == 'h2':
                break
        if el.name == 'p':
            txt = el.get_text(' ', strip=True)
            txt = re.sub(r'\s+', ' ', txt).strip()
            if not txt or len(txt) < 3:
                continue
            # skip image captions, meta chatter, folder controls
            if CAPTION_JUNK.match(txt) or txt.startswith('("'):
                continue
            if el.find_parent('div', class_=re.compile(r'folder|quote|caption|quoteright')):
                continue
            paras.append(txt)
            if len(paras) >= 8 or sum(len(p) for p in paras) > 1600:
                break
    if not paras:
        return None
    # keep paragraph structure — the codex UI splits on \n\n
    desc = '\n\n'.join(paras)
    return desc[:2000]

OG_TITLE = re.compile(r'<meta property="og:title" content="([^"]*)"')
OG_DESC = re.compile(r'<meta property="og:description" content="([^"]*)"')

def first_sentence(text, cap=240):
    if not text:
        return None
    s = re.split(r'(?<=[.!?])\s', text.strip())[0]
    return s[:cap] or None

def fetch_page(url):
    """Return (status, html) — status 200/404/'error'."""
    try:
        r = scraper.get(url, timeout=30)
    except Exception as e:
        return ('error', str(e)[:100])
    if r.status_code in (200, 404):
        return (r.status_code, r.text if r.status_code == 200 else '')
    return ('error', f'HTTP {r.status_code}')

def prettify(raw):
    return re.sub(r'\s+', ' ', re.sub(r'([a-z0-9])([A-Z])', r'\1 \2', raw)).strip()

def save():
    tmp = OUT + '.tmp'
    with open(tmp, 'w') as f:
        json.dump(dict_data, f, indent=0)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, OUT)

done = 0
errors = 0
started = time.time()
for i, key in enumerate(todo):
    raw = raw_names[key]
    entry = dict_data.get(key) or {}
    # 1) Main page — full description
    status, html = fetch_page(BASE + 'Main/' + raw)
    if status == 'error':
        errors += 1
        if errors % 20 == 0:
            log(f"[tropes-full] note: {errors} fetch errors so far (last: {raw})")
        time.sleep(3)
        continue  # transient — leave for retry (not complete)
    title = entry.get('title')
    laconic = entry.get('laconic')
    description = None
    if status == 200:
        t = OG_TITLE.search(html)
        if t:
            title = unescape(t.group(1)).replace(' - TV Tropes', '').strip()
        d = OG_DESC.search(html)
        if d:
            og = unescape(d.group(1)).strip()
            if not laconic:
                laconic = first_sentence(og)
        description = extract_description(html)
    if status == 404 or description is None:
        # 2) fallback — Laconic page definition only (old dict source)
        ls, lhtml = fetch_page(BASE + 'Laconic/' + raw)
        if ls == 200:
            lt = OG_TITLE.search(lhtml)
            ld = OG_DESC.search(lhtml)
            if lt and not title:
                title = unescape(lt.group(1)).replace(' - TV Tropes', '').strip()
            if ld:
                laconic = unescape(ld.group(1)).strip()
    if not title:
        title = prettify(raw)
    dict_data[key] = {
        'title': title,
        'laconic': laconic or None,
        'description': description,
        'url': BASE + 'Main/' + raw,
        'chars': usage[key],
        **({'nodesc': True} if description is None else {}),
    }
    done += 1
    if done % 25 == 0:
        save()
        rate = done / max(1, time.time() - started)
        eta = (len(todo) - done) / max(0.05, rate) / 60
        log(f"[tropes-full] progress {i+1}/{len(todo)} saved={done} errors={errors} eta={eta:.0f}min")
    time.sleep(random.uniform(1.05, 1.65))

save()
log(f"[tropes-full] COMPLETE saved={len(dict_data)} this-run={done} errors={errors}")
print(f"[tropes-full] COMPLETE saved={len(dict_data)} this-run={done} errors={errors}")
