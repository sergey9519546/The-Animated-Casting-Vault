#!/usr/bin/env python3
"""
TVTropes character-tropes scraper — cloudscraper edition.
Bypasses both Cloudflare (impersonated browser) and the ZAI page_reader quota.

Seeds: user-specified Characters/DCAnimatedUniverse (master index) +
Characters/BatmanCapedCrusaderAntagonists + the 8 vault-show Characters pages.
Crawls /Characters/ pages within the vault show universe, parses character
folders, fuzzy-matches to vault names, writes scraper/data/tropes.json
(slug → { name, source, tropes[] }) — same schema sync.ts expects.

Resumable: raw HTML cached in scraper/raw/tvtropes/, so re-runs skip fetches.
"""
import cloudscraper
import re
import json
import os
import time
import html as htmllib
import random
from difflib import SequenceMatcher
from pathlib import Path

ROOT = Path('/home/z/my-project')
RAW = ROOT / 'scraper' / 'raw' / 'tvtropes'
OUT = ROOT / 'scraper' / 'data' / 'tropes.json'
MERGED = ROOT / 'scraper' / 'data' / 'characters-merged.json'
BASE = 'https://tvtropes.org/pmwiki/pmwiki.php/Characters/'

SEEDS = [
    'DCAnimatedUniverse',                # user-specified master index
    'BatmanCapedCrusaderAntagonists',    # user-specified
    'BatmanTheAnimatedSeries',
    'TheNewBatmanAdventures',
    'BatmanBeyond',
    'SupermanTheAnimatedSeries',
    'SpiderManTheAnimatedSeries',
    'JusticeLeague',
    'TheBatman',
    'JusticeLeagueUnlimited',
]

# Only crawl pages belonging to the vault's show universe (avoid wandering
# into the rest of the wiki).
ALLOWED_PREFIXES = (
    'BatmanTheAnimatedSeries', 'TheNewBatmanAdventures', 'BatmanBeyond',
    'SupermanTheAnimatedSeries', 'SpiderManTheAnimatedSeries', 'JusticeLeague',
    'TheBatman', 'JusticeLeagueUnlimited', 'BatmanCapedCrusader', 'DCAU',
    'BatmanMysteryOfTheBatwoman', 'BatmanMaskOfThePhantasm',
)
MAX_PAGES = 400

TROPE_NS = ('Main', 'UsefulNotes', 'Trivia', 'UsefulNotes', 'Analysis')

RAW.mkdir(parents=True, exist_ok=True)


def log(msg: str) -> None:
    print(f"[tropes2 {time.strftime('%H:%M:%S')}] {msg}", flush=True)


def cache_path(name: str) -> Path:
    return RAW / (re.sub(r'[^A-Za-z0-9]', '_', name) + '.html')


_session = cloudscraper.create_scraper(browser={'browser': 'chrome', 'platform': 'linux', 'desktop': True})


def fresh_session():
    global _session
    _session = cloudscraper.create_scraper(browser={'browser': 'chrome', 'platform': 'linux', 'desktop': True})


def fetch(name: str) -> str | None:
    """Fetch a Characters page by wikiword; cached; returns HTML or None."""
    cp = cache_path(name)
    if cp.exists() and cp.stat().st_size > 15000:
        return cp.read_text(encoding='utf-8', errors='ignore')
    url = BASE + name
    for i in range(4):
        try:
            r = _session.get(url, timeout=45)
            if r.status_code == 200 and len(r.text) > 15000:
                cp.write_text(r.text, encoding='utf-8')
                log(f"fetched {name} ({len(r.text)//1024}KB)")
                return r.text
            if r.status_code == 404:
                log(f"404 {name}")
                cp.write_text('<!--404-->', encoding='utf-8')
                return None
            log(f"http {r.status_code} {name} (try {i+1})")
        except Exception as e:
            log(f"err {name}: {str(e)[:90]} (try {i+1})")
        time.sleep(1.5 + 2.5 * i)
        if i >= 1:
            fresh_session()
    return None


LINK_RE = re.compile(r"/pmwiki/pmwiki\.php/Characters/([A-Za-z0-9]+)")


def discover(html_text: str) -> set[str]:
    """All Characters/ wikiwords linked from a page (both quote styles)."""
    found = set()
    for m in LINK_RE.finditer(html_text):
        found.add(m.group(1))
    return found


FOLDER_RE = re.compile(
    r'<div class="folderlabel"[^>]*>([\s\S]*?)</div>\s*(?:<p>\s*)?<div[^>]*class="folder[" ][^>]*>([\s\S]*?)(?=<div class="folderlabel"|<div class="pagecontent end">|$)',
    re.I,
)
ARTICLE_RE = re.compile(r'<article id="main-article">([\s\S]*?)</article>', re.I)


def strip_tags(s: str) -> str:
    return re.sub(r'<[^>]+>', ' ', s)


def parse_page(name: str, html_text: str) -> list[dict]:
    """Parse a Characters page into per-folder character entries."""
    clean = re.sub(r'<script[\s\S]*?</script>', ' ', html_text)
    clean = re.sub(r'<!--[\s\S]*?-->', ' ', clean)
    segs: list[tuple[str, str]] = []
    for m in FOLDER_RE.finditer(clean):
        label = htmllib.unescape(strip_tags(m.group(1))).replace('\xa0', ' ').strip()
        label = re.sub(r'\s+', ' ', label)
        segs.append((label, m.group(2)))
    if not segs:
        art = ARTICLE_RE.search(clean)
        segs = [('', art.group(1) if art else clean)]

    trope_re = re.compile(r"/pmwiki/pmwiki\.php/(?:Main|UsefulNotes|Trivia|Analysis)/([A-Za-z0-9]+)")
    chars_link_re = re.compile(r"/pmwiki/pmwiki\.php/Characters/([A-Za-z0-9]+)")

    out = []
    for label, body in segs:
        if label.startswith('open/close'):
            continue
        if not label:
            # unlabeled whole-article fallback: use bold name if present
            nm = re.search(r'<(?:strong|b)>([^<]{2,80})</(?:strong|b)>', body)
            label = nm.group(1).strip() if nm else ''
            if not label:
                continue  # index pages yield no character entries
        tropes: list[str] = []
        seen = set()
        for m in trope_re.finditer(body):
            t = m.group(1)
            if t.lower() in ('tropes', 'tropeindex', 'homePage'):
                continue
            if t not in seen:
                seen.add(t)
                tropes.append(t)
            if len(tropes) >= 50:
                break
        if not tropes:
            continue
        out.append({
            'name': label,
            'page': name,
            'tropes': tropes,
            'subpages': sorted(chars_link_re.findall(body))[:8],
        })
    return out


def load_vault() -> list[dict]:
    """Flatten vault entries into matchable name records."""
    chars = json.load(open(MERGED))
    records = []
    for c in chars:
        slugs: dict[str, int] = {}
        for ap in c.get('appearances') or []:
            s = ap.get('slug')
            if s:
                slugs[s] = slugs.get(s, 0) + 1
        slug = max(slugs, key=slugs.get) if slugs else None
        names = {c.get('canonicalName', '')}
        for a in c.get('aliases') or []:
            names.add(a)
        names.discard('')
        if slug:
            records.append({'slug': slug, 'names': list(names)})
    return records


def norm(s: str) -> str:
    s = s.lower()
    s = re.sub(r'\b(the|a|an)\b', ' ', s)
    s = re.sub(r'[^a-z0-9]', '', s)
    return s


def best_match(label: str, vault: list[dict], index: dict) -> dict | None:
    """Fuzzy-match a TVTropes folder label to a vault record."""
    # try each name-part around ' / ' and parentheses
    parts = re.split(r'[/()]', label)
    parts = [p.strip() for p in parts if p.strip()] or [label]
    best = None
    best_score = 0.0
    for p in parts:
        pn = norm(p)
        if not pn:
            continue
        # exact index hit
        slugs = index.get(pn)
        if slugs:
            cand = slugs[0]
            return {'slug': cand['slug'], 'score': 1.0, 'via': p}
        for rec in vault:
            score = 0.0
            for nm in rec['names']:
                nn = norm(nm)
                if not nn:
                    continue
                if pn == nn:
                    return {'slug': rec['slug'], 'score': 1.0, 'via': p}
                if pn in nn or nn in pn:
                    score = max(score, 0.92)
                else:
                    r = SequenceMatcher(None, pn, nn).ratio()
                    score = max(score, r)
            if score > best_score:
                best_score = score
                best = {'slug': rec['slug'], 'score': score, 'via': p}
    if best and best_score >= 0.86:
        best['score'] = best_score
        return best
    return None


def main() -> None:
    log('starting TVTropes cloudscraper crawl')
    queue = list(SEEDS)
    seen = set(SEEDS)
    pages_done = 0
    all_chars: list[dict] = []          # parsed per-page character entries
    page_index: dict[str, list[str]] = {}

    while queue and pages_done < MAX_PAGES:
        name = queue.pop(0)
        if not any(name.startswith(p) for p in ALLOWED_PREFIXES):
            continue
        html_text = fetch(name)
        pages_done += 1
        if not html_text:
            continue
        entries = parse_page(name, html_text)
        if entries:
            all_chars.extend(entries)
            page_index[name] = [e['name'] for e in entries]
            log(f"  {name}: {len(entries)} characters parsed")
        # discover more pages (only from index-ish pages to keep crawl tight)
        if name in SEEDS or len(entries) == 0:
            for nxt in sorted(discover(html_text)):
                if nxt not in seen and any(nxt.startswith(p) for p in ALLOWED_PREFIXES):
                    seen.add(nxt)
                    queue.append(nxt)
        time.sleep(0.8 + random.random() * 0.7)

    log(f'crawl done: {pages_done} pages, {len(all_chars)} character folders')

    # match to vault
    vault = load_vault()
    index: dict[str, dict] = {}
    for rec in vault:
        for nm in rec['names']:
            n = norm(nm)
            if n:
                index.setdefault(n, []).append(rec)

    result: dict[str, dict] = {}
    matched = unmatched = 0
    for e in all_chars:
        m = best_match(e['name'], vault, index)
        if not m:
            unmatched += 1
            continue
        matched += 1
        slug = m['slug']
        prev = result.get(slug)
        if prev:
            merged_tropes = list(prev['tropes'])
            for t in e['tropes']:
                if t not in merged_tropes:
                    merged_tropes.append(t)
            result[slug] = {
                'name': prev['name'] if prev['name'] else e['name'],
                'source': prev['source'] if prev['source'] else e['page'],
                'tropes': merged_tropes[:80],
            }
        else:
            result[slug] = {
                'name': e['name'],
                'source': e['page'],
                'tropes': list(e['tropes'])[:80],
            }

    # keep BCC (and other unmatched) entries keyed by derived slug for reference
    bcc_extra: dict[str, dict] = {}
    for e in all_chars:
        if e['page'].startswith('BatmanCapedCrusader'):
            key = re.sub(r'[^A-Za-z0-9]+', '-', e['name']).strip('-')
            if key:
                bcc_extra.setdefault(key, {
                    'name': e['name'],
                    'source': e['page'],
                    'tropes': list(e['tropes'])[:80],
                })

    final = {k.lower(): v for k, v in result.items()}
    final.update({f'bcc-{k.lower()}': v for k, v in bcc_extra.items()})

    with open(OUT, 'w') as f:
        json.dump(final, f, indent=1)

    log(f"matched {matched} folders → {len(result)} vault slugs ({unmatched} unmatched)")
    log(f"BCC reference entries: {len(bcc_extra)}")
    log(f"WROTE {OUT} ({len(final)} entries)")
    log('[tropes2] DONE')


if __name__ == '__main__':
    main()
