#!/usr/bin/env python3
"""
build-relationships.py — mine a typed relationship web from the story bibles.

Every 26-field bible carries an `opposition` field naming the character's
canon antagonist ("Tony Zucco, the extortion thug who cut the trapeze...").
That is hand-quality, directional ENEMY data for 1,500+ characters — but it
was only ever rendered as prose. This miner turns it into typed edges:

  opposition : A's bible names B   →  A --opposition--> B
  opposed-by : reverse edge        →  B --opposed-by--> A

Resolution is exact-match-only (case/punctuation-insensitive) against the
vault alias map (canonical names, aliases, civilians, codenames) with "The "
and possessive stripping. Anything that does not resolve cleanly is SKIPPED
— precision over recall: a wrong edge is worse than a missing one.

Input : db/custom.db (Character.narrative + name/aliases),
        scraper/data/characters-merged.json (civilians/codenames aliases)
Output: scraper/data/relationships.json
        { slug: [{ slug, type, note }] }

Run: python3 scraper/build-relationships.py [--report]
"""
import json
import os
import re
import sqlite3
import sys
from collections import defaultdict

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DB = os.path.join(ROOT, 'db', 'custom.db')
MERGED = os.path.join(ROOT, 'scraper', 'data', 'characters-merged.json')
OUT = os.path.join(ROOT, 'scraper', 'data', 'relationships.json')

MAX_EDGES = 8          # opposition edges first, then opposed-by
NOTE_LEN = 140
MIN_WORDS, MAX_WORDS = 1, 4   # a resolvable antagonist name is short


def slugify(name: str) -> str:
    s = re.sub(r'[^a-z0-9]+', '-', name.lower())
    s = re.sub(r'^-+|-+$', '', s)
    s = re.sub(r'--+', '-', s)
    return s[:60] or 'character'


def norm(s: str) -> str:
    s = str(s or '').strip().lower()
    s = re.sub(r'[^a-z0-9 ]+', ' ', s)
    return re.sub(r'\s+', ' ', s).strip()


def name_variants(raw: str):
    """All normalized lookup forms of a raw name string:
    'The Joker's' -> {'the joker s', 'joker s', 'the joker', 'joker'}
    plus honorific-stripped forms ('Dr Achilles Milo' -> 'achilles milo')."""
    s = str(raw or '').strip()
    if not s:
        return set()
    bases = {s}
    for b in list(bases):
        bases.add(re.sub(r'^the\s+', '', b, flags=re.I))
    for b in list(bases):
        p = re.sub(r"[\u2019']s$", '', b)
        if p and p != b:
            bases.add(p)
            bases.add(re.sub(r'^the\s+', '', p, flags=re.I))
    for b in list(bases):
        h = re.sub(r'^(professor|captain|lieutenant|detective|sergeant|commissioner|general|officer|doctor|dr|prof|capt|gen|lt|sgt|rev|mr|mrs|ms|sir|lord|lady|judge|mayor)\.?\s+', '', b, flags=re.I)
        if h and h != b:
            bases.add(h)
            bases.add(re.sub(r'^the\s+', '', h, flags=re.I))
    out = set()
    for b in bases:
        n = norm(b)
        if n:
            out.add(n)
            n2 = re.sub(r'\s+s$', '', n)   # norm split "joker's" -> "joker s"
            if n2:
                out.add(n2)
    return out


def build_alias_map():
    con = sqlite3.connect(DB)
    rows = con.execute('SELECT slug, name, aliases FROM Character').fetchall()
    con.close()
    amap = defaultdict(set)  # normalized name -> {slug}
    slug_by_name = {}
    for slug, name, aliases in rows:
        slug_by_name[slug] = name
        for v in name_variants(name):
            amap[v].add(slug)
        try:
            for a in json.loads(aliases or '[]'):
                for v in name_variants(a):
                    amap[v].add(slug)
        except Exception:
            pass
    # civilians / codenames from the manifest (matched against vault slugs)
    if os.path.exists(MERGED):
        with open(MERGED, encoding='utf-8') as f:
            merged = json.load(f)
        slug_count = {}
        for c in merged:
            canonical = c.get('canonicalName') or ''
            if not canonical.strip() or re.search(r'\bcharacters$', canonical.strip().lower()):
                continue
            base = slugify(canonical)
            n = slug_count.get(base, 0)
            slug_count[base] = n + 1
            slug = base if n == 0 else f'{base}-{n + 1}'
            for key in ('civilians', 'codenames', 'aliases'):
                for nm in c.get(key) or []:
                    for v in name_variants(nm):
                        amap[v].add(slug)
    return amap, slug_by_name


def first_clause(text: str):
    """Antagonist name = prose up to the first comma/colon/em-dash — but NOT
    a period inside an abbreviated name ('Dr. Joan Leland' must survive)."""
    text = re.sub(r'\b(Dr|Prof|Mr|Mrs|Ms|Capt|Gen|Sgt|Lt|Rev|St)\.', r'\1', text)
    clause = re.split(r'[,\u2026:;\u2014\u2013]| \u2014 | — ', text.strip(), 1)[0]
    clause = re.split(r'\.\s|\.$', clause.strip(), 1)[0]
    return clause.strip()


def main():
    report = '--report' in sys.argv
    amap, slug_by_name = build_alias_map()

    con = sqlite3.connect(DB)
    rows = con.execute(
        "SELECT slug, narrative FROM Character WHERE narrative IS NOT NULL AND narrative != ''"
    ).fetchall()
    con.close()

    edges = defaultdict(list)       # slug -> [(target, type, note)]
    seen = set()                    # (a, b, type) dedupe
    n_bible = n_matched = n_skip_abstract = n_skip_unresolved = 0
    unresolved_samples = []

    for slug, narr_json in rows:
        try:
            narr = json.loads(narr_json)
        except Exception:
            continue
        opp = str(narr.get('opposition') or '').strip()
        if len(opp) < 4:
            continue
        n_bible += 1
        clause = first_clause(opp)
        # candidates, longest first: full clause, conjunct halves ("Batman
        # and Robin"), then word-prefixes ("The Joker's conditioning" ->
        # "joker"). Exact-hit-only matching keeps prefixes precise.
        words = clause.split()
        if not (1 <= len(words) <= 6):
            n_skip_abstract += 1
            continue
        candidates = [clause]
        low = clause.lower()
        for conj in (' and ', ' & ', ' + '):
            if conj in low:
                for half in re.split(re.escape(conj), clause, flags=re.I):
                    h = half.strip()
                    if h:
                        candidates.append(h)
        for k in (4, 3, 2, 1):
            if 0 < k < len(words):
                candidates.append(' '.join(words[:k]))
        resolved = None
        for cand in candidates:
            for v in sorted(name_variants(cand), key=len, reverse=True):
                hits = amap.get(v)
                if hits:
                    # self-reference (rare) is not an edge
                    hits = hits - {slug}
                    if hits:
                        resolved = sorted(hits)[0]
                        break
            if resolved:
                break
        if not resolved:
            n_skip_unresolved += 1
            if len(unresolved_samples) < 12:
                unresolved_samples.append(f'{slug}: UNRESOLVED "{clause}"')
            continue
        if (slug, resolved, 'opposition') in seen:
            continue
        seen.add((slug, resolved, 'opposition'))
        seen.add((resolved, slug, 'opposed-by'))
        note = opp[:NOTE_LEN].rstrip() + ('\u2026' if len(opp) > NOTE_LEN else '')
        edges[slug].append((resolved, 'opposition', note))
        edges[resolved].append((slug, 'opposed-by', f'Named as antagonist in {slug_by_name.get(slug, slug)}\u2019s story bible.'))
        n_matched += 1

    out = {}
    for slug, lst in edges.items():
        lst.sort(key=lambda x: (0 if x[1] == 'opposition' else 1, x[0]))
        trimmed = lst[:MAX_EDGES]
        out[slug] = [
            {'slug': t, 'type': ty, 'note': nt}
            for t, ty, nt in trimmed
        ]

    tmp = OUT + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(out, f, ensure_ascii=False, separators=(',', ':'))
    os.replace(tmp, OUT)

    opp_edges = sum(1 for lst in out.values() for e in lst if e['type'] == 'opposition')
    by_edges = sum(1 for lst in out.values() for e in lst if e['type'] == 'opposed-by')
    print(f'[relationships] bibles with opposition: {n_bible}')
    print(f'[relationships] resolved edges: {n_matched} opposition '
          f'({opp_edges} forward + {by_edges} reverse live in artifact)')
    print(f'[relationships] skipped: {n_skip_abstract} abstract, {n_skip_unresolved} unresolved')
    print(f'[relationships] characters in web: {len(out)}')
    if report:
        for s in unresolved_samples:
            print('  ' + s)


if __name__ == '__main__':
    main()
