#!/usr/bin/env python3
"""tropes-wire-gaps.py — fetch definitions for trope names that dangle in the DB.

235 distinct trope chips (261 refs across characters + episodes) resolve to no
Trope codex row: their names never entered tropes-dict.json (character-list
scrape missed them) or entered as nodesc stubs (no laconic + no description,
skipped by sync). This fetches each name's TVTropes Main page (description)
with Laconic-page fallback — same transport/parse as tropes-episode-full.py
(cloudscraper, no ZAI quota). Entries keyed by norm(title) so sync's
canonTrope() resolves the raw chips onto the new rows.

Resume-safe: re-running skips names already complete (title AND (laconic OR
nodesc marker)). Genuinely undescribed tropes get nodesc:true (known-absent,
sync keeps skipping them by design).
"""
import json, os, re, time, random, sys
from html import unescape
import cloudscraper
from bs4 import BeautifulSoup

ROOT = '/home/z/my-project'
FETCH_LIST = '/home/z/audit-tmp/fetch-list.json'
OUT = os.path.join(ROOT, 'scraper', 'data', 'tropes-dict.json')
LOG = os.path.join(ROOT, 'scraper', 'logs', 'tropes-wire-gaps.log')
BASE = 'https://tvtropes.org/pmwiki/pmwiki.php/'

os.makedirs(os.path.dirname(LOG), exist_ok=True)
def log(line):
    with open(LOG, 'a') as f:
        f.write(f"{time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())} {line}\n")

def norm(t):
    return re.sub(r'[^a-z0-9]', '', t.lower())

names = json.load(open(FETCH_LIST))
dict_data = json.load(open(OUT))

def complete(key):
    e = dict_data.get(key)
    return bool(e) and bool(e.get('title')) and (e.get('laconic') or e.get('description') or e.get('nodesc'))

todo = [n for n in names if not complete(norm(n))]
log(f"[wire-gaps] START dangling={len(names)} todo={len(todo)}")
print(f"[wire-gaps] dangling={len(names)} todo={len(todo)}")
if not todo:
    log("[wire-gaps] COMPLETE nothing to do")
    print("[wire-gaps] COMPLETE nothing to do")
    sys.exit(0)

scraper = cloudscraper.create_scraper(browser={'browser': 'chrome', 'platform': 'linux', 'desktop': True})
OG_TITLE = re.compile(r'<meta property="og:title" content="([^"]*)"')
OG_DESC = re.compile(r'<meta property="og:description" content="([^"]*)"')
CAPTION_JUNK = re.compile(r'^(open/close all folders|click the edit button|compare|contrast|see also|examples? of)\b', re.I)

def camel(display):
    words = [w for w in re.split(r'[^A-Za-z0-9]+', display) if w]
    return ''.join(w[0].upper() + w[1:] for w in words) if words else re.sub(r'[^A-Za-z0-9]', '', display)

def deaccent(s):
    import unicodedata
    s = unicodedata.normalize('NFKD', s)
    return ''.join(c for c in s if not unicodedata.combining(c))

def first_sentence(text, cap=240):
    if not text: return None
    s = re.split(r'(?<=[.!?])\s', text.strip())[0]
    return s[:cap] or None

def extract_description(html):
    soup = BeautifulSoup(html, 'lxml')
    article = soup.select_one('#main-article') or soup.select_one('.page-content')
    if not article: return None
    paras = []
    for el in article.find_all(['p', 'h2', 'hr'], recursive=True):
        if el.name == 'h2' and 'example' in el.get_text(' ', strip=True).lower(): break
        if el.name == 'hr' and paras:
            following = el.find_next_sibling()
            if following and following.name == 'h2': break
        if el.name == 'p':
            txt = re.sub(r'\s+', ' ', el.get_text(' ', strip=True)).strip()
            if not txt or len(txt) < 3: continue
            if CAPTION_JUNK.match(txt) or txt.startswith('("'): continue
            if el.find_parent('div', class_=re.compile(r'folder|quote|caption|quoteright')): continue
            paras.append(txt)
            if len(paras) >= 8 or sum(len(p) for p in paras) > 1600: break
    return '\n\n'.join(paras)[:2000] if paras else None

def fetch_page(url):
    try:
        r = scraper.get(url, timeout=30)
    except Exception as e:
        return ('error', str(e)[:100])
    if r.status_code in (200, 404):
        return (r.status_code, r.text if r.status_code == 200 else '')
    return ('error', f'HTTP {r.status_code}')

def save():
    tmp = OUT + '.tmp'
    with open(tmp, 'w') as f:
        json.dump(dict_data, f, ensure_ascii=False, indent=0)
        f.flush(); os.fsync(f.fileno())
    os.replace(tmp, OUT)

done = errors = 0
started = time.time()
for i, display in enumerate(todo):
    key = norm(display)
    # URL name: CamelCase of the de-accented display name
    page = camel(deaccent(display)) or deaccent(display).replace(' ', '')
    entry = dict_data.get(key) or {}
    status, html = fetch_page(BASE + 'Main/' + page)
    if status == 'error':
        errors += 1
        time.sleep(3)
        continue  # transient — leave for retry
    title = entry.get('title')
    laconic = entry.get('laconic')
    description = None
    if status == 200:
        t = OG_TITLE.search(html)
        if t:
            og = unescape(t.group(1)).replace(' - TV Tropes', '').strip()
            if norm(og) == key or norm(deaccent(og)) == key:
                title = og
        d = OG_DESC.search(html)
        if d and not laconic:
            laconic = first_sentence(unescape(d.group(1)).strip())
        description = extract_description(html)
    if status == 404 or description is None:
        ls, lhtml = fetch_page(BASE + 'Laconic/' + page)
        if ls == 200:
            lt, ld = OG_TITLE.search(lhtml), OG_DESC.search(lhtml)
            if lt and not title:
                ltl = unescape(lt.group(1)).replace(' - TV Tropes', '').strip()
                if norm(ltl) == key or norm(deaccent(ltl)) == key:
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
        **({'nodesc': True} if (description is None and not laconic) else {}),
    }
    done += 1
    if done % 25 == 0:
        save()
        rate = done / max(1, time.time() - started)
        eta = (len(todo) - done) / max(0.05, rate) / 60
        log(f"[wire-gaps] progress {i+1}/{len(todo)} saved={done} errors={errors} eta={eta:.0f}min")
    time.sleep(random.uniform(1.0, 1.5))

save()
resolved = sum(1 for n in todo if dict_data.get(norm(n), {}).get('laconic') or dict_data.get(norm(n), {}).get('description'))
log(f"[wire-gaps] COMPLETE dict={len(dict_data)} fetched={done} errors={errors} resolved={resolved}/{len(todo)}")
print(f"[wire-gaps] COMPLETE fetched={done} errors={errors} resolved={resolved}/{len(todo)}")
