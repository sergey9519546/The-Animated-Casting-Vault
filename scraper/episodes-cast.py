#!/usr/bin/env python3
"""
episodes-cast.py — per-episode cast lists from IMDb title.principals.

Streams the IMDb datasets (no in-memory load of the 754MB principals file):
  title.episode.tsv.gz  episode tconst → (showKey, season, episodeNumber)
  title.principals.tsv.gz  episode tconst → voice-actor rows + characters
  name.basics.tsv.gz    nconst → primaryName (when the file is present)

Output: scraper/data/episodes/cast-imdb.json
  { "<showKey>": [ {"t": title, "s": season, "e": episode,
                    "cast": [ {"actor": "Kevin Conroy",
                               "chars": ["Batman","Bruce Wayne"] }, ... ] } ] }

Run:  python3 scraper/episodes-cast.py   (offline — dataset files only)
"""
import gzip
import json
import os

HERE = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'data', 'imdb')
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'data', 'episodes', 'cast-imdb.json')
os.makedirs(os.path.dirname(OUT), exist_ok=True)

SHOWS = {
    'btas': 'tt0103359',
    'tnba': 'tt0118266',
    'beyond': 'tt0147746',
    'stas': 'tt0115378',
    'jl': 'tt0275137',
    'jlu': 'tt6025022',
    'batman2004': 'tt0398417',
    'spiderman': 'tt0112175',
}
ID2SHOW = {v: k for k, v in SHOWS.items()}


def tsv(path):
    f = gzip.open(path, 'rt', encoding='utf-8') if path.endswith('.gz') \
        else open(path, 'r', encoding='utf-8')
    header = f.readline().rstrip('\n').split('\t')
    for line in f:
        p = line.rstrip('\n').split('\t')
        yield dict(zip(header, p))
    f.close()


# 1) our episodes: tconst -> (showKey, season, epnum)
ep_of = {}
for d in tsv(os.path.join(HERE, 'title.episode.tsv.gz')):
    sk = ID2SHOW.get(d['parentTconst'])
    if sk:
        ep_of[d['tconst']] = (sk, d['seasonNumber'], d['episodeNumber'])
print('our episode tconsts:', len(ep_of))

# 2) titles for those episodes
title_of = {}
for d in tsv(os.path.join(HERE, 'title.basics.tsv.gz')):
    if d['tconst'] in ep_of:
        title_of[d['tconst']] = d['primaryTitle']
print('titles found:', len(title_of))

# 3) principals (actors/actresses) for those episodes
cast_rows = {}   # tconst -> [ {actor, chars[]} ]
for d in tsv(os.path.join(HERE, 'title.principals.tsv.gz')):
    tc = d['tconst']
    if tc not in ep_of or d['category'] not in ('actor', 'actress'):
        continue
    chars = d.get('characters') or '[]'
    try:
        chars = json.loads(chars)
    except Exception:
        chars = [chars] if chars and chars != '\\N' else []
    if not chars:
        continue
    cast_rows.setdefault(tc, []).append({'n': d['nconst'], 'chars': chars})
print('episodes with cast rows:', len(cast_rows))

# 4) actor names (skip gracefully if name.basics absent)
names = {}
nb = os.path.join(HERE, 'name.basics.tsv.gz')
if os.path.exists(nb):
    wanted = {r['n'] for rows in cast_rows.values() for r in rows}
    for d in tsv(nb):
        if d['nconst'] in wanted:
            names[d['nconst']] = d['primaryName']
    print('actor names resolved:', len(names), '/', len(wanted))
else:
    print('name.basics.tsv.gz not present — actor names left as nconst')

# 5) assemble
out = {sk: [] for sk in SHOWS}
for tc, rows in cast_rows.items():
    sk, s, e = ep_of[tc]
    out[sk].append({
        't': title_of.get(tc, tc),
        's': int(s) if s.isdigit() else None,
        'e': int(e) if e.isdigit() else None,
        'cast': [{'actor': names.get(r['n'], r['n']), 'chars': r['chars']}
                 for r in rows],
    })
for sk in out:
    out[sk].sort(key=lambda r: (r['s'] or 0, r['e'] or 0))

with open(OUT, 'w') as f:
    json.dump(out, f, indent=1, ensure_ascii=False)

for sk in out:
    n_chars = sum(len(r['cast']) for r in out[sk])
    print(f'{sk}: {len(out[sk])} episodes, {n_chars} cast rows')
print('written:', OUT)
