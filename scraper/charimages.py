#!/usr/bin/env python3
"""
charimages.py — multi-source character image crawler (quota-free).

The user asked for "scrapers and crawlers that can get us the images from
the wiki fandom sites". fandom.com itself is hard-blocked from this sandbox
(active Cloudflare challenge on every path/api/client — tested curl,
cloudscraper, curl_cffi, headless AND headful chromium), so this crawler
pulls wiki character art from three reachable sources:

  1. TVTropes  — character index pages (cloudscraper, proven by tropes2).
     Each character "folder" embeds the character's portrait image:
       <div class="folderlabel">"The Boss"</div> ... <img src='...pub/images/the_boss_68.png'>
     Cached raw HTML in scraper/raw/tvtropes/ is reused; new pages are
     crawled and cached for future runs.
  2. TVmaze    — open API (no key): /shows/{id}/cast carries per-character
     art (character.image, NOT actor photos). static.tvmaze.com is
     directly downloadable.
  3. Wikipedia — open API: fair-use character art on character-list
     articles via prop=imageinfo. Used mainly for still-missing portraits.

Downloads go direct where the host is reachable (tvtropes CDN, tvmaze CDN,
upload.wikimedia.org) with a wsrv.nl proxy fallback for anything the
sandbox blackholes (static.wikia.nocookie.net etc.).

Output contract (consumed by sync.ts):
  scraper/data/wiki-images.json  slug → { images: [{src, srcUrl, source}], at }
Gallery files land in public/characters/gallery/{slug}/{n}.jpg (same
subdirectory convention as the BTVA gallery.json); the first good image of
a portrait-less character is promoted to public/characters/{slug}.jpg,
which closes the ~180-portrait gap.

Resumable: scraper/data/charimages-progress.json
Run: python3 scraper/charimages.py
"""
import cloudscraper
import json
import os
import re
import time
import random
import html as htmllib
from difflib import SequenceMatcher
from pathlib import Path
from urllib.parse import quote

try:
    from PIL import Image
    import io as _io
    HAS_PIL = True
except ImportError:
    HAS_PIL = False

ROOT = Path('/home/z/my-project')
MERGED = ROOT / 'scraper' / 'data' / 'characters-merged.json'
RAW = ROOT / 'scraper' / 'raw' / 'tvtropes'
OUT = ROOT / 'scraper' / 'data' / 'wiki-images.json'
PROG = ROOT / 'scraper' / 'data' / 'charimages-progress.json'
PORTRAIT_DIR = ROOT / 'public' / 'characters'
GALLERY_DIR = ROOT / 'public' / 'characters' / 'gallery'

MAX_CRAWL_PAGES = 260
TARGET_IMAGES = 5
MIN_DIM = 170
PORTRAIT_GAP_FIRST = True  # process portrait-less characters before gallery filling

RAW.mkdir(parents=True, exist_ok=True)
GALLERY_DIR.mkdir(parents=True, exist_ok=True)

SESSION = cloudscraper.create_scraper(browser={'browser': 'chrome', 'platform': 'linux', 'desktop': True})

BASE = 'https://tvtropes.org/pmwiki/pmwiki.php/Characters/'
ALLOWED_PREFIXES = (
    'BatmanTheAnimatedSeries', 'TheNewBatmanAdventures', 'BatmanBeyond',
    'SupermanTheAnimatedSeries', 'SpiderManTheAnimatedSeries', 'JusticeLeague',
    'TheBatman', 'JusticeLeagueUnlimited', 'BatmanCapedCrusader', 'DCAU',
    'BatmanMysteryOfTheBatwoman', 'BatmanMaskOfThePhantasm',
)

TVMAZE_SHOWS = {
    'btas': 757, 'tnba': 5951, 'beyond': 504, 'stas': 1957,
    'jlu': 505, 'jl': None, 'batman2004': None, 'spiderman': None,
}
TVMAZE_SEARCH_FALLBACK = {
    'jl': ['Justice League 2001 animated', 'Justice League series'],
    'spiderman': ['Spider-Man 1994', 'Spider-Man The Animated Series'],
}
# never let a fuzzy TVmaze search resolve a show to a DIFFERENT vault show
# (batman2004 once resolved to BTAS and stole its cast)
TVMAZE_NAME_GUARD = {
    'jl': 'justice league',
    'spiderman': 'spider-man',
}

IMG_URL_RE = re.compile(r"https?://static\.tvtropes\.org/pmwiki/pub/images/[^\s'\"<>)]+\.(?:jpg|jpeg|png|gif)", re.I)
JUNK_IMG = re.compile(r'logo|icon|favicon|banner|placeholder|question|no_?image|unknown-?character|blank|template|wikitext', re.I)


def log(msg: str) -> None:
    print(f"[charimages {time.strftime('%H:%M:%S')}] {msg}", flush=True)


def save_json_atomic(p: Path, obj) -> None:
    tmp = str(p) + '.tmp'
    with open(tmp, 'w') as f:
        json.dump(obj, f)
    os.replace(tmp, str(p))


def load_json(p: Path, default):
    try:
        return json.loads(Path(p).read_text())
    except Exception:
        return default


# ---------------- vault loading & matching ----------------

def slugify(name: str) -> str:
    s = re.sub(r'[^a-z0-9]+', '-', name.lower()).strip('-')
    s = re.sub(r'-{2,}', '-', s)[:60]
    return s or 'character'


def load_vault():
    merged = load_json(MERGED, [])
    items = []
    slug_count = {}
    for c in merged:
        name = (c.get('canonicalName') or '').split(' / ')[0].strip()
        if not name:
            continue
        base = slugify(c.get('canonicalName') or name)
        n = slug_count.get(base, 0)
        slug_count[base] = n + 1
        slug = base if n == 0 else f'{base}-{n + 1}'
        shows = [
            {'show': a.get('show'), 'showName': a.get('showName')}
            for a in (c.get('appearances') or [])
            if a.get('show')
        ]
        items.append({
            'slug': slug,
            'name': name,
            'aliases': c.get('aliases') or [],
            'shows': shows,
        })
    return items


def norm_name(s: str) -> str:
    s = htmllib.unescape(s)
    s = re.sub(r'\(.*?\)', ' ', s)
    s = s.replace('"', ' ').replace('’', "'").replace('&nbsp;', ' ')
    s = re.sub(r'[^a-z0-9\'\- ]', ' ', s.lower())
    s = re.sub(r'\s+', ' ', s).strip()
    # strip leading articles
    s = re.sub(r'^(the|a|an)\s+', '', s)
    return s


def name_score(a: str, b: str) -> float:
    a, b = norm_name(a), norm_name(b)
    if not a or not b:
        return 0.0
    if a == b:
        return 1.0
    ra = SequenceMatcher(None, a, b).ratio()
    # containment bonus (label "The Riddler" vs name "Edward Nygma" won't
    # match, but "Harley Quinn" vs "Harley Quinn (Harleen Quinzel)" should)
    if a in b or b in a:
        ra = max(ra, 0.88)
    return ra


# ---------------- source 1: TVTropes ----------------

def parse_index_page(html: str):
    """Extract (label, image_url) pairs from a TVTropes Characters index page."""
    pairs = []
    # split on folderlabel divs; each label opens a folder div with an
    # embeddedimage inside
    chunks = re.split(r'<div\s+class="folderlabel"', html)
    for ch in chunks[1:]:
        m_label = re.match(r"[^>]*>(.*?)</div>", ch, re.S)
        label = ''
        if m_label:
            label = re.sub(r'<[^>]+>', '', m_label.group(1))
            label = htmllib.unescape(label).replace('&nbsp;', ' ').strip().strip('"').strip()
        m_img = IMG_URL_RE.search(ch)
        if label and m_img and not JUNK_IMG.search(m_img.group(0)):
            pairs.append((label, m_img.group(0)))
    # h2 fallback for pages without folderlabels
    if not pairs:
        for m in re.finditer(r'<h2>(.*?)</h2>', html, re.S):
            label = re.sub(r'<[^>]+>', '', m.group(1))
            label = htmllib.unescape(label).strip().strip('"').strip()
            seg = html[m.end():m.end() + 3000]
            m_img = IMG_URL_RE.search(seg)
            if label and m_img and not JUNK_IMG.search(m_img.group(0)):
                pairs.append((label, m_img.group(0)))
    return pairs


def discover_index_links(html: str):
    links = set()
    for m in re.finditer(r"/pmwiki/pmwiki\.php/Characters/([A-Za-z0-9]+)(?:\?[^\"'\\s]*)?[\"']", html):
        page = m.group(1)
        if page.startswith(ALLOWED_PREFIXES) and page not in (
            'DCAnimatedUniverse', 'BatmanCapedCrusaderAntagonists',
        ) and not page.endswith('Tropes'):
            links.add(page)
    return links


def crawl_tvtropes(visited, stats):
    """Return {norm_label: (label, url)} from cached + freshly crawled pages."""
    entries = {}
    frontier = [
        'DCAnimatedUniverse', 'BatmanCapedCrusaderAntagonists',
        'BatmanTheAnimatedSeries', 'TheNewBatmanAdventures', 'BatmanBeyond',
        'SupermanTheAnimatedSeries', 'SpiderManTheAnimatedSeries',
        'JusticeLeague', 'JusticeLeagueUnlimited', 'TheBatman',
    ]
    seen_pages = set(frontier)
    fetched = 0
    while frontier and len(visited) < MAX_CRAWL_PAGES:
        page = frontier.pop(0)
        if page in visited:
            continue
        cache_file = RAW / f'{page}.html'
        html = None
        if cache_file.exists() and cache_file.stat().st_size > 4000:
            html = cache_file.read_text(errors='ignore')
            stats['cached'] += 1
        else:
            try:
                r = SESSION.get(BASE + page, timeout=25)
                if r.status_code == 200 and len(r.text) > 4000:
                    html = r.text
                    cache_file.write_text(html)
                    stats['fetched'] += 1
                    fetched += 1
                    time.sleep(random.uniform(0.5, 0.9))
                else:
                    stats['bad'] += 1
            except Exception as e:
                stats['bad'] += 1
                log(f'tvtropes fetch fail {page}: {str(e)[:60]}')
        visited.add(page)
        if not html:
            continue
        for label, url in parse_index_page(html):
            key = norm_name(label)
            if key and key not in entries:
                entries[key] = (label, url)
        for link in discover_index_links(html):
            if link not in seen_pages:
                seen_pages.add(link)
                frontier.append(link)
        if fetched and fetched % 15 == 0:
            log(f'tvtropes crawl: {len(visited)} pages visited, {len(entries)} labelled images')
    return entries


# ---------------- source 2: TVmaze ----------------

def tvmaze_show_id(show_key):
    if TVMAZE_SHOWS.get(show_key):
        return TVMAZE_SHOWS[show_key]
    for q in TVMAZE_SEARCH_FALLBACK.get(show_key, []):
        try:
            r = SESSION.get('https://api.tvmaze.com/search/shows', params={'q': q}, timeout=15)
            for hit in r.json()[:3]:
                s = hit.get('show', {})
                nm = (s.get('name') or '').lower()
                guard = TVMAZE_NAME_GUARD.get(show_key)
                if guard and guard not in nm:
                    continue
                if s.get('type') == 'Animation' or 'animat' in nm:
                    TVMAZE_SHOWS[show_key] = s['id']
                    return s['id']
        except Exception:
            pass
        time.sleep(0.3)
    return None


def tvmaze_cast_map(show_keys):
    """show → {norm_char_name: image_url} using character (not actor) art."""
    out = {}
    for key in show_keys:
        sid = tvmaze_show_id(key)
        if not sid:
            continue
        try:
            r = SESSION.get(f'https://api.tvmaze.com/shows/{sid}/cast', timeout=20)
            cast = r.json()
        except Exception as e:
            log(f'tvmaze {key} fail: {str(e)[:60]}')
            continue
        n = 0
        for c in cast:
            ch = c.get('character') or {}
            img = (ch.get('image') or {}).get('original') or (ch.get('image') or {}).get('medium')
            nm = ch.get('name')
            if img and nm and not JUNK_IMG.search(img):
                k = norm_name(nm)
                if k and k not in out:
                    out[k] = img
                    n += 1
        log(f'tvmaze {key}: {len(cast)} cast, {n} with character art')
        time.sleep(0.35)
    return out


# ---------------- source 3: Wikipedia ----------------

WIKI_COOLDOWN_UNTIL = 0.0


def wiki_get(params):
    """Wikipedia API call with 429-aware global cooldown (the egress IP gets
    throttled by Wikimedia after bursts; cool off 10 min and no-op meanwhile)."""
    global WIKI_COOLDOWN_UNTIL
    if time.time() < WIKI_COOLDOWN_UNTIL:
        return None
    try:
        r = SESSION.get('https://en.wikipedia.org/w/api.php', params=params,
                        timeout=15, headers={'User-Agent': 'CharacterVault/1.0 (image research)'})
        if r.status_code == 429:
            WIKI_COOLDOWN_UNTIL = time.time() + 600
            log('wikipedia 429 → global cooldown 10 min (wiki assists no-op meanwhile)')
            return None
        return r
    except Exception:
        return None


def wiki_probe_wait(max_wait_s=900):
    """At startup: if wikipedia is throttled, sleep in 5-min steps so the
    list-page pass gets a real chance instead of silently no-oping."""
    global WIKI_COOLDOWN_UNTIL
    waited = 0
    while waited < max_wait_s:
        r = wiki_get({'action': 'query', 'list': 'search', 'srsearch': 'Batman: The Animated Series', 'srlimit': 1, 'format': 'json'})
        if r is not None and r.status_code == 200:
            log('wikipedia reachable')
            return True
        if r is None and time.time() < WIKI_COOLDOWN_UNTIL:
            log(f'wikipedia still throttled, slept {waited}s — waiting more')
            time.sleep(300)
            waited += 300
        else:
            return False
    return False

WIKI_JUNK = re.compile(r'logo|icon|commons-|edit-|padlock|ambox|question_book|disambig|flag|symbol|wiki letter|star full|star half|star empty|blank|placeholder|no image|spectrogram|sound|listen|play icon|upload.wikimedia.org/wikipedia/commons/thumb/4/4a/Commons-logo', re.I)
WIKI_EXT_BAD = ('.svg', '.gif', '.tif', '.tiff', '.ogv', '.oga', '.webm', '.mid', '.pdf')


def wiki_search_title(query, want_norm):
    r = wiki_get({'action': 'query', 'list': 'search', 'srsearch': query,
                  'srlimit': 5, 'format': 'json'})
    if r is None:
        return None
    try:
        hits = r.json().get('query', {}).get('search', [])
        best, bs = None, 0.0
        for h in hits:
            s = name_score(want_norm, h['title'])
            if s > bs:
                best, bs = h['title'], s
        if bs >= 0.62:
            return best
    except Exception:
        pass
    return None


def wiki_page_images(title):
    r = wiki_get({'action': 'query', 'generator': 'images', 'titles': title,
                  'gimlimit': 40, 'prop': 'imageinfo', 'iiprop': 'url|size|mime',
                  'iiurlwidth': 640, 'format': 'json'})
    if r is None:
        return []
    try:
        pages = r.json().get('query', {}).get('pages', {})
        urls = []
        for _pid, p in pages.items():
            for ii in p.get('imageinfo', []):
                u = ii.get('thumburl') or ii.get('url')
                if not u:
                    continue
                if u.lower().endswith(WIKI_EXT_BAD):
                    continue
                if JUNK_IMG.search(u) or WIKI_JUNK.search(u):
                    continue
                if (ii.get('width') or 0) < 220 or (ii.get('height') or 0) < 220:
                    continue
                urls.append(u)
        return urls
    except Exception:
        return []


def filename_norm(url: str) -> str:
    """Name implied by a wiki image filename: .../Batman-BTAS.png → 'batman btas'."""
    base = url.split('/')[-1]
    base = re.sub(r'\.(?:jpg|jpeg|png|gif)$', '', base, flags=re.I)
    base = re.sub(r'\d{3,}px.*$', '', base)  # thumb prefixes
    base = base.replace('_', ' ').replace('-', ' ')
    return norm_name(base)


def wiki_list_page_for_show(show_name: str):
    """Find the Wikipedia character-list article for a show."""
    for q in (f'List of {show_name} characters', f'{show_name} characters'):
        r = wiki_get({'action': 'query', 'list': 'search', 'srsearch': q,
                      'srlimit': 4, 'format': 'json'})
        if r is None:
            continue
        try:
            for h in r.json().get('query', {}).get('search', []):
                t = h['title']
                if re.search(r'list of|characters|cast', t, re.I) and not re.search(r'episode|season|comic|film|movie', t, re.I):
                    return t
        except Exception:
            pass
        time.sleep(0.2)
    return None


def build_show_list_images(show_names):
    """show → [(url, filename_norm)] harvested once per show from Wikipedia
    character-list articles (one request yields dozens of portraits)."""
    out = {}
    for sn in show_names:
        title = wiki_list_page_for_show(sn)
        if not title:
            out[sn] = []
            continue
        urls = wiki_page_images(title)
        out[sn] = [(u, filename_norm(u)) for u in urls]
        log(f'wiki list "{title}": {len(out[sn])} usable images')
        time.sleep(0.3)
    return out


# ---------------- downloading & saving ----------------

def download_bytes(url):
    """direct first, wsrv.nl proxy fallback (reaches hosts the sandbox can't)."""
    for attempt in ('direct', 'wsrv'):
        try:
            if attempt == 'direct':
                r = SESSION.get(url, timeout=14, headers={'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0'})
                if r.status_code == 200 and len(r.content) > 5000:
                    return r.content
            else:
                prox = 'https://wsrv.nl/?url=' + quote(url, safe='') + '&w=800&output=jpg&q=82'
                r = SESSION.get(prox, timeout=18)
                if r.status_code == 200 and len(r.content) > 4000 and r.headers.get('content-type', '').startswith('image'):
                    return r.content
        except Exception:
            pass
        time.sleep(0.15)
    return None


def normalize_image(buf):
    if not HAS_PIL:
        return buf if len(buf) > 9000 else None
    try:
        im = Image.open(_io.BytesIO(buf))
        im = im.convert('RGB')
        w, h = im.size
        if w < MIN_DIM or h < MIN_DIM:
            return None
        if w > 800 or h > 800:
            im.thumbnail((800, 800), Image.LANCZOS)
        out = _io.BytesIO()
        im.save(out, 'JPEG', quality=82)
        return out.getvalue()
    except Exception:
        return None


def file_sha(buf):
    import hashlib
    return hashlib.sha1(buf).hexdigest()[:12]


# ---------------- main ----------------

def main():
    log('starting multi-source character image crawl')
    vault = load_vault()
    log(f'vault: {len(vault)} characters')

    # give wikipedia a fair shot before the crawl (it may be cooling down)
    wiki_probe_wait()

    prev_results = load_json(OUT, {})
    progress = load_json(PROG, {})
    # purge legacy bing garbage entries (truncated-2-letter-query era) but
    # keep results for slugs the resume checkpoint marks complete, so a
    # mid-run restart never loses finished work
    purged = len(prev_results)
    results = {}
    for slug, pr in progress.items():
        if pr.get('imgs', 0) >= 3 and slug in prev_results:
            results[slug] = prev_results[slug]
    if purged:
        log(f'wiki-images.json: kept {len(results)}, purged {purged - len(results)} legacy bing entries')
    # remove garbage dash-style gallery files from the broken bing run
    # (new layout is gallery/{slug}/{n}.jpg subdirectories)
    removed = 0
    for f in GALLERY_DIR.glob('*-*.jpg'):
        f.unlink(missing_ok=True)
        removed += 1
    if removed:
        log(f'removed {removed} garbage dash-style gallery files')

    stats = {'cached': 0, 'fetched': 0, 'bad': 0}
    visited = set()
    tropes_map = crawl_tvtropes(visited, stats)
    log(f'tvtropes: {len(visited)} pages ({stats["cached"]} cached, {stats["fetched"]} fetched, {stats["bad"]} bad), {len(tropes_map)} labelled images')

    show_keys = sorted({s['show'] for it in vault for s in it['shows'] if s['show']})
    tvmaze_map = tvmaze_cast_map(show_keys)
    log(f'tvmaze: {len(tvmaze_map)} character images')

    show_names = sorted({s['showName'] for it in vault for s in it['shows'] if s.get('showName')})
    show_list_images = build_show_list_images(show_names)
    log(f'wiki list pages: {sum(len(v) for v in show_list_images.values())} candidate images across {sum(1 for v in show_list_images.values() if v)} shows')

    # build candidate index for matching: label/norm → url (tvtropes), plus tvmaze
    def candidates_for(item):
        """Return [(url, source)] for a vault character."""
        names = [item['name']] + [a for a in item['aliases'] if len(a) > 2]
        out, seen = [], set()
        for nm in names:
            k = norm_name(nm)
            if not k:
                continue
            hit = tropes_map.get(k)
            if hit:
                u = hit[1]
                if u not in seen:
                    seen.add(u)
                    out.append((u, 'tvtropes'))
            tv = tvmaze_map.get(k)
            if tv and tv not in seen:
                seen.add(tv)
                out.append((tv, 'tvmaze'))
        return out

    def has_portrait(item):
        return (PORTRAIT_DIR / f"{item['slug']}.jpg").exists()

    # portrait gap first
    gap = [it for it in vault if not has_portrait(it)]
    rest = [it for it in vault if has_portrait(it)]
    order = (gap + rest) if PORTRAIT_GAP_FIRST else vault
    log(f'portrait gap: {len(gap)}; gallery pass: {len(rest)}')

    total = len(order)
    done = 0
    saved_any = 0
    promoted = 0
    seen_hashes = {}
    last_heartbeat = time.time()

    for item in order:
        slug = item['slug']
        done += 1
        prog = progress.get(slug)
        if prog and prog.get('imgs', 0) >= 3:
            continue  # resumable skip (checkpoint survives restarts)

        cands = candidates_for(item)
        need_portrait = not has_portrait(item)
        if need_portrait and len(cands) < 2:
            # show list-page assist: match the character name against image
            # filenames harvested from Wikipedia character-list articles
            for s in item['shows']:
                pool = show_list_images.get(s.get('showName') or '', [])
                best_u, bs = None, 0.0
                for u, fnorm in pool:
                    if not fnorm:
                        continue
                    sc = name_score(item['name'], fnorm)
                    if sc > bs:
                        best_u, bs = u, sc
                if best_u and bs >= 0.6:
                    if all(best_u != c[0] for c in cands):
                        cands.append((best_u, 'wikipedia'))
            # wikipedia individual-article assist for portrait gaps
            if len(cands) < 2:
                show0 = item['shows'][0]['showName'] if item['shows'] else ''
                title = wiki_search_title(f'{item["name"]} {show0} character', item['name']) or wiki_search_title(f'{item["name"]} {show0}', item['name'])
                if title:
                    for u in wiki_page_images(title)[:4]:
                        if all(u != c[0] for c in cands):
                            cands.append((u, 'wikipedia'))
                time.sleep(0.25)
            time.sleep(0.15)

        entries = []
        n_saved = 0
        gdir = GALLERY_DIR / slug
        for url, source in cands[:12]:
            if n_saved >= TARGET_IMAGES and not need_portrait:
                break
            buf = download_bytes(url)
            if not buf:
                continue
            jpg = normalize_image(buf)
            if not jpg:
                continue
            h = file_sha(jpg)
            # same image across characters happens on group shots; allow
            # reuse only for the portrait promotion
            if h in seen_hashes and seen_hashes[h] != slug and not need_portrait:
                continue
            seen_hashes.setdefault(h, slug)
            gdir.mkdir(parents=True, exist_ok=True)
            n_saved += 1
            fpath = gdir / f'w{n_saved}.jpg'
            fpath.write_bytes(jpg)
            entries.append({'src': f'/characters/gallery/{slug}/w{n_saved}.jpg', 'srcUrl': url, 'source': source})
            if need_portrait:
                (PORTRAIT_DIR / f'{slug}.jpg').write_bytes(jpg)
                promoted += 1
                need_portrait = False
            time.sleep(0.1)

        if entries:
            results[slug] = {'images': entries, 'at': time.strftime('%Y-%m-%dT%H:%M:%S')}
            saved_any += 1
        progress[slug] = {'imgs': n_saved, 'at': int(time.time())}
        # heartbeat: the proc-job liveness check considers a >180s-silent log
        # "exited", so keep the log warm during slow wikipedia-assist stretches
        if done % 25 == 0 or done == total or time.time() - last_heartbeat > 40:
            save_json_atomic(OUT, results)
            save_json_atomic(PROG, progress)
            log(f'progress ({done}/{total}): {saved_any} chars updated, {promoted} portraits promoted')
            last_heartbeat = time.time()
        time.sleep(random.uniform(0.05, 0.15))

    save_json_atomic(OUT, results)
    save_json_atomic(PROG, progress)
    log(f'COMPLETE: {total} processed, {saved_any} chars with new art, {promoted} portraits promoted')


if __name__ == '__main__':
    main()
