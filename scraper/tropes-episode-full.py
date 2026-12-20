#!/usr/bin/env python3
"""
tropes-episode-full.py — extend the Trope Codex dictionary with episode-recap
tropes (2026-11-19).

Context: tropes-dict.json was built from CHARACTER trope lists
(tropes-full.py) + the laconic supplement. The episode-recap pipeline
(episodes-recap.py → episodes-final.json) references ~5k distinct trope
titles, ~3.1k of which are NOT in the dictionary — those chips open the
"not in the local codex yet" dead-end dialog (63%→100% chip resolution
is the goal).

Method: for every distinct episode trope title missing (or incomplete) in
tropes-dict.json, fetch its TVTropes Main page (full description) with a
Laconic-page fallback — same transport/parse as tropes-full.py
(cloudscraper, no ZAI quota). Entries are keyed by norm(episode title) so
the Stories chips (key fallback = tropeKey(title)) always resolve.

Title guard: TVTropes og:title is preferred but ONLY when
norm(og:title) == norm(episode title) — otherwise the episode display
title wins, because sync keys DB rows by tropeNorm(entry.title) and the
chip lookup depends on that exact alignment.

Resume-safe: entry is complete when it has a title AND (description or
nodesc flag) — re-runs skip completed keys. Atomic tmp+rename saves.
Run via run-daemon.py (restart-on-crash); exits 0 when nothing is left.

Run:   python3 scraper/run-daemon.py tropesgap python3 scraper/tropes-episode-full.py
Log:   scraper/logs/tropes-episode-full.log (ends with COMPLETE)
Input: scraper/data/episodes/episodes-final.json
Output: scraper/data/tropes-dict.json (extended, in place)
"""
import cloudscraper
import json
import os
import random
import re
import time
from bs4 import BeautifulSoup
from html import unescape

ROOT = '/home/z/my-project'
SRC = os.path.join(ROOT, 'scraper', 'data', 'episodes', 'episodes-final.json')
OUT = os.path.join(ROOT, 'scraper', 'data', 'tropes-dict.json')
LOG = os.path.join(ROOT, 'scraper', 'logs', 'tropes-episode-full.log')
BASE = 'https://tvtropes.org/pmwiki/pmwiki.php/'

os.makedirs(os.path.dirname(LOG), exist_ok=True)


def log(line):
    with open(LOG, 'a') as f:
        f.write(f"{time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())} {line}\n")


def norm(t):
    return re.sub(r'[^a-z0-9]', '', t.lower())


# ---- collect distinct episode trope titles + usage counts ----
eps_doc = json.load(open(SRC))
eps_list = eps_doc if isinstance(eps_doc, list) else (eps_doc.get('episodes') or [])
usage = {}
raw_names = {}
for ep in eps_list:
    for name in (ep.get('tropes') or []):
        k = norm(name)
        if not k:
            continue
        usage[k] = usage.get(k, 0) + 1
        cur = raw_names.get(k)
        # prefer the shortest display variant for the URL (tightest CamelCase)
        if cur is None or len(name) < len(cur):
            raw_names[k] = name

# ---- resume: complete == title AND (description or nodesc) ----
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
todo.sort(key=lambda k: -usage[k])
log(f"[tropes-ep] START distinct={len(usage)} dict={len(dict_data)} complete={sum(1 for k in usage if complete(k))} todo={len(todo)}")
if not todo:
    log("[tropes-ep] COMPLETE nothing to do")
    print("[tropes-ep] COMPLETE nothing to do")
    raise SystemExit(0)

scraper = cloudscraper.create_scraper(browser={'browser': 'chrome', 'platform': 'linux', 'desktop': True})

CAPTION_JUNK = re.compile(r'^(open/close all folders|click the edit button|compare|contrast|see also|examples? of)\b', re.I)

def extract_description(html):
    """First paragraphs of the Main article, before the Examples section."""
    soup = BeautifulSoup(html, 'lxml')
    article = soup.select_one('#main-article') or soup.select_one('.page-content')
    if not article:
        return None
    paras = []
    for el in article.find_all(['p', 'h2', 'hr', 'div'], recursive=True):
        if el.name == 'h2' and 'example' in el.get_text(' ', strip=True).lower():
            break
        if el.name == 'hr' and paras:
            following = el.find_next_sibling()
            if following and following.name == 'h2':
                break
        if el.name == 'p':
            txt = el.get_text(' ', strip=True)
            txt = re.sub(r'\s+', ' ', txt).strip()
            if not txt or len(txt) < 3:
                continue
            if CAPTION_JUNK.match(txt) or txt.startswith('("'):
                continue
            if el.find_parent('div', class_=re.compile(r'folder|quote|caption|quoteright')):
                continue
            paras.append(txt)
            if len(paras) >= 8 or sum(len(p) for p in paras) > 1600:
                break
    if not paras:
        return None
    return '\n\n'.join(paras)[:2000]


OG_TITLE = re.compile(r'<meta property="og:title" content="([^"]*)"')
OG_DESC = re.compile(r'<meta property="og:description" content="([^"]*)"')


def first_sentence(text, cap=240):
    if not text:
        return None
    s = re.split(r'(?<=[.!?])\s', text.strip())[0]
    return s[:cap] or None


def fetch_page(url):
    try:
        r = scraper.get(url, timeout=30)
    except Exception as e:
        return ('error', str(e)[:100])
    if r.status_code in (200, 404):
        return (r.status_code, r.text if r.status_code == 200 else '')
    return ('error', f'HTTP {r.status_code}')


def camel(display):
    """Display title → tight CamelCase page name (TVTropes URL convention)."""
    words = [w for w in re.split(r'[^A-Za-z0-9]+', display) if w]
    return ''.join(w[0].upper() + w[1:] for w in words) if words else re.sub(r'[^A-Za-z0-9]', '', display)


def save():
    tmp = OUT + '.tmp'
    with open(tmp, 'w') as f:
        json.dump(dict_data, f, ensure_ascii=False, indent=0)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, OUT)


done = 0
errors = 0
started = time.time()
for i, key in enumerate(todo):
    display = raw_names[key]
    page = camel(display) or display
    entry = dict_data.get(key) or {}
    status, html = fetch_page(BASE + 'Main/' + page)
    if status == 'error':
        errors += 1
        if errors % 20 == 0:
            log(f"[tropes-ep] note: {errors} fetch errors so far (last: {page})")
        time.sleep(3)
        continue  # transient — leave for retry
    title = entry.get('title')
    laconic = entry.get('laconic')
    description = None
    if status == 200:
        t = OG_TITLE.search(html)
        if t:
            og = unescape(t.group(1)).replace(' - TV Tropes', '').strip()
            # title guard: og:title only when it normalizes to the same key
            if norm(og) == key:
                title = og
        d = OG_DESC.search(html)
        if d:
            ogd = unescape(d.group(1)).strip()
            if not laconic:
                laconic = first_sentence(ogd)
        description = extract_description(html)
    if status == 404 or description is None:
        ls, lhtml = fetch_page(BASE + 'Laconic/' + page)
        if ls == 200:
            lt = OG_TITLE.search(lhtml)
            ld = OG_DESC.search(lhtml)
            if lt and not title:
                ltl = unescape(lt.group(1)).replace(' - TV Tropes', '').strip()
                if norm(ltl) == key:
                    title = ltl
            if ld:
                laconic = unescape(ld.group(1)).strip()
    if not title:
        title = display
    dict_data[key] = {
        'title': title,
        'laconic': laconic or None,
        'description': description,
        'url': BASE + 'Main/' + page,
        'eps': usage[key],
        **({'nodesc': True} if description is None else {}),
    }
    done += 1
    if done % 25 == 0:
        save()
        rate = done / max(1, time.time() - started)
        eta = (len(todo) - done) / max(0.05, rate) / 60
        log(f"[tropes-ep] progress {i+1}/{len(todo)} saved={done} errors={errors} eta={eta:.0f}min")
    time.sleep(random.uniform(1.05, 1.65))

save()
with_desc = sum(1 for k in usage if dict_data.get(k, {}).get('description'))
log(f"[tropes-ep] COMPLETE dict={len(dict_data)} this-run={done} errors={errors} episode-tropes-with-desc={with_desc}/{len(usage)}")
print(f"[tropes-ep] COMPLETE dict={len(dict_data)} this-run={done} errors={errors} with-desc={with_desc}/{len(usage)}")
