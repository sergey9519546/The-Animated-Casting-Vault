#!/usr/bin/env python3
"""
imdb-episodes.py — build per-show IMDb episode rating tables.

Streams title.episode.tsv.gz (episode → parent show, season, number) and
title.ratings.tsv.gz (rating + votes), joins them for the vault's 8 shows
and writes scraper/data/imdb/episodes.json:

    { "<showKey>": [ {"t": title, "s": season, "e": episode,
                      "r": rating, "v": votes}, ... ] }

Run:  python3 scraper/imdb-episodes.py   (offline — dataset files only)
"""
import gzip
import json
import os

HERE = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'data', 'imdb')
OUT = os.path.join(HERE, 'episodes.json')

SHOWS = {
    'btas':      'tt0103359',  # Batman: The Animated Series (1992)
    'tnba':      'tt0118266',  # The New Batman Adventures (1997)
    'beyond':    'tt0147746',  # Batman Beyond (1999)
    'stas':      'tt0115378',  # Superman: The Animated Series (1996)
    'jl':        'tt0275137',  # Justice League (2001)
    'jlu':       'tt6025022',  # Justice League Unlimited (2004)
    'batman2004': 'tt0398417', # The Batman (2004)
    'spiderman': 'tt0112175',  # Spider-Man: The Animated Series (1994)
}

ID2SHOW = {v: k for k, v in SHOWS.items()}  # imdb tconst -> showKey

# 1) episodes of our shows
ep_of_show = {}   # tconst -> (showKey, season, epnum)
with gzip.open(os.path.join(HERE, 'title.episode.tsv.gz'), 'rt', encoding='utf-8') as f:
    header = f.readline().rstrip('\n').split('\t')
    for line in f:
        p = line.rstrip('\n').split('\t')
        d = dict(zip(header, p))
        sk = ID2SHOW.get(d['parentTconst'])
        if not sk:
            continue
        ep_of_show[d['tconst']] = (sk, d['seasonNumber'], d['episodeNumber'])

# 2) titles for those episodes
title_of = {}
with gzip.open(os.path.join(HERE, 'title.basics.tsv.gz'), 'rt', encoding='utf-8') as f:
    header = f.readline().rstrip('\n').split('\t')
    for line in f:
        p = line.rstrip('\n').split('\t')
        tconst = p[0]
        if tconst in ep_of_show:
            title_of[tconst] = p[2]  # primaryTitle

# 3) ratings for those episodes
rows = {sk: [] for sk in SHOWS}
with gzip.open(os.path.join(HERE, 'title.ratings.tsv.gz'), 'rt', encoding='utf-8') as f:
    header = f.readline().rstrip('\n').split('\t')
    for line in f:
        p = line.rstrip('\n').split('\t')
        d = dict(zip(header, p))
        info = ep_of_show.get(d['tconst'])
        if not info:
            continue
        sk, season, epnum = info
        rows[sk].append({
            't': title_of.get(d['tconst'], d['tconst']),
            's': int(season) if season != '\\N' else 0,
            'e': int(epnum) if epnum != '\\N' else 0,
            'r': float(d['averageRating']),
            'v': int(d['numVotes']),
        })

for sk in rows:
    rows[sk].sort(key=lambda x: (x['s'], x['e']))

with open(OUT, 'w') as f:
    json.dump(rows, f, separators=(',', ':'))

for sk, eps in rows.items():
    if eps:
        avg = sum(e['r'] for e in eps) / len(eps)
        top = max(eps, key=lambda e: e['r'])
        print(f"{sk:10s} {len(eps):3d} eps  avg={avg:.2f}  "
              f"top: {top['t']!r} S{top['s']}E{top['e']} {top['r']} ({top['v']}v)")
    else:
        print(f"{sk:10s}   0 eps  !! NO EPISODES FOUND")
