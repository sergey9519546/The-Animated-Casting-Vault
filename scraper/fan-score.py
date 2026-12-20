#!/usr/bin/env python3
"""
fan-score.py — Fan Rating System for the Animated Casting Vault.

Deep-and-wide research distilled into one 0-100 fan score per character:

  EPISODE QUALITY (34%)  IMDb episode ratings (datasets.imdbws.com, joined
                         per character via BTAS-wiki appearance lists; show
                         average + shrinkage prior for the rest)
  FAN BUZZ (30%)         TVTropes YMMV fan signals (Ensemble Darkhorse,
                         Evil Is Cool, Love to Hate, Memetic Badass, Woobies
                         ... The Scrappy / Creator's Pet penalties) plus
                         optional article mentions (fan-buzz.json)
  CHARACTER DEPTH (18%)  Trope DNA richness, backstory, powers, portrait
  PROMINENCE (18%)       Tier, show span, incarnations, voice-actor count

Boosts: "cult favorite" for one-off guests adopted by the fandom or born in
a beloved episode (IMDb >= 8.7); villain-love boost for Evil Is Cool /
Love To Hate. Output: scraper/data/fan-research/fan-scores.json

Run:  python3 scraper/fan-score.py   (offline — artifacts only)
"""
import json
import re
import sqlite3
from pathlib import Path

ROOT = Path('/home/z/my-project')
DB = ROOT / 'db' / 'custom.db'
EPS = ROOT / 'scraper' / 'data' / 'imdb' / 'episodes.json'
YMMV = ROOT / 'scraper' / 'data' / 'fan-research' / 'ymmv.json'
BUZZ = ROOT / 'scraper' / 'data' / 'fan-research' / 'fan-buzz.json'
OUT = ROOT / 'scraper' / 'data' / 'fan-research' / 'fan-scores.json'

# ---------------------------------------------------------------- weights
W_EP, W_BUZZ, W_DEPTH, W_PROM = 0.34, 0.30, 0.18, 0.18

YMMV_W = {
    'EnsembleDarkhorse': 45, 'EvilIsCool': 35, 'LoveToHate': 35,
    'MemeticBadass': 30, 'JerkassWoobie': 20, 'TheWoobie': 18,
    'MemeticMutation': 12,
    'BadassDecay': -6, 'BaseBreakingCharacter': -10,
    'CreatorsPet': -25, 'TheScrappy': -35,
}
# TNBA + JLU YMMV content lives on their parent show's page (TVTropes folds)
SHOW_POOL = {'tnba': ['btas'], 'jlu': ['jl']}

# generic common nouns / VA & crew first names — a bare "detective" or
# "kevin" in YMMV prose is never that background character (same policy
# as fan-buzz-build.py)
GENERIC_SINGLE = {
    'children', 'detective', 'manager', 'officer', 'captain', 'mayor',
    'doctor', 'reporter', 'crook', 'crooks', 'thug', 'thugs', 'goon',
    'goons', 'shark', 'fox', 'vulture', 'wolf', 'butler', 'anchor',
    'teacher', 'lawyer', 'banker', 'sailor', 'pilot', 'farmer', 'nurse',
    'student', 'sergeant', 'guard', 'judge', 'chief', 'priest', 'monk',
    'clown', 'cop', 'cops', 'henchman', 'henchmen', 'minion', 'minions',
    'announcer', 'newscaster', 'correspondent', 'narrator', 'operator',
    'cashier', 'waiter', 'waitress', 'bartender', 'mechanic', 'engineer',
    'bruce', 'paul', 'alan', 'eric', 'frank', 'miller', 'kevin', 'richard',
    'elliot', 'maggin', 'dennis', 'oneil', 'neal', 'adams', 'steve', 'grant',
    'scott', 'tom', 'king', 'geoff', 'johns', 'dwayne', 'jeph', 'loeb',
    'jim', 'lee', 'jack', 'kirby', 'stan', 'michael', 'reaves', 'andrea',
    'romano', 'shirley', 'walker', 'burnett', 'radomski', 'timm',
}

JUNK_PAREN = re.compile(r'spoiler|unmarked|voiced|aka|dcau|\d{4}', re.I)

# episode titles (IMDb) — parenthetical aliases that reference episodes
# ("Valet (Heart of Ice)") must not match YMMV episode chatter
EP_TITLES = set()
if EPS.exists():
    for _eps in json.loads(EPS.read_text()).values():
        for _e in _eps:
            EP_TITLES.add(re.sub(r'[^a-z0-9]', '', _e['t'].lower()))


def is_episode_title(t):
    return re.sub(r'[^a-z0-9]', '', t.lower()) in EP_TITLES


def norm_ep(t):
    """Normalize an episode title for matching (handles Part I / Part 1)."""
    t = t.lower().replace('\u2019', "'").replace('\u2013', '-').replace('\u2014', '-')
    romans = {'i': '1', 'ii': '2', 'iii': '3', 'iv': '4', 'v': '5',
              'vi': '6', 'vii': '7', 'viii': '8', 'ix': '9', 'x': '10'}
    m = re.search(r'part\s*([ivxl]+)\b(?![a-z])', t)
    if m and m.group(1) in romans:
        t = t[:m.start()] + 'part' + romans[m.group(1)] + t[m.end():]
    words = {'one': '1', 'two': '2', 'three': '3', 'four': '4', 'five': '5'}
    m = re.search(r'\bpart\s*(one|two|three|four|five)\b', t)
    if m:
        t = t[:m.start()] + 'part' + words[m.group(1)] + t[m.end():]
    return re.sub(r'[^a-z0-9]', '', t)


def name_tokens(name, aliases):
    """Candidate display names for YMMV/article matching."""
    raw = [name] + list(aliases or [])
    tokens = set()
    for n in raw:
        if not n:
            continue
        # split slash-names: "Batman / Bruce Wayne" -> both halves
        for part in re.split(r'\s+/\s+', n):
            part = part.strip()
            if not part:
                continue
            # drop junk parentheticals, keep meaningful ones
            parens = re.findall(r'\(([^)]{3,60})\)', part)
            base = re.sub(r'\([^)]*\)', ' ', part)
            base = re.sub(r'\s+', ' ', base).strip()
            if len(base) >= 3:
                tokens.add(base)
            for p in parens:
                if JUNK_PAREN.search(p) or is_episode_title(p):
                    continue
                for sub in re.split(r'[/,]', p):
                    sub = sub.strip()
                    if len(sub) >= 3 and not is_episode_title(sub):
                        tokens.add(sub)
    return tokens


def clip(x, lo, hi):
    return max(lo, min(hi, x))


def main():
    episodes = json.loads(EPS.read_text())
    ymmv = json.loads(YMMV.read_text())
    buzz = json.loads(BUZZ.read_text()) if BUZZ.exists() else {}

    # per-show norm-title -> (rating, votes, title); show averages
    ep_map = {}
    show_avg = {}
    for show, eps in episodes.items():
        show_avg[show] = sum(e['r'] for e in eps) / len(eps) if eps else 7.8
        for e in eps:
            ep_map[(show, norm_ep(e['t']))] = (e['r'], e['v'], e['t'])

    con = sqlite3.connect(DB)
    cur = con.cursor()
    rows = cur.execute(
        'SELECT slug, name, aliases, tier, tropes, powers, backstory, '
        'shows, variants, voiceActors, incarnations, hasImage, wikiData '
        'FROM Character').fetchall()

    # variant demotion: when several vault characters share a bare base
    # name ("Brainiac" vs "Brainiac (Alarm Clock)", "Ten" vs "Ten"), only
    # the primary (best tier, most shows) may match that name — variants
    # stay on their parenthetical identity
    TIER_ORDER = {'main': 0, 'recurring': 1, 'guest': 2}
    base_claims = {}
    for r in rows:
        slug, name, tier, shows_json = r[0], r[1], r[3], r[7]
        base = re.sub(r'\([^)]*\)', ' ', name.split(' / ')[0])
        base = re.sub(r'\s+', ' ', base).strip()
        if base and ' ' not in base and len(base) >= 3:
            base_claims.setdefault(base.lower(), []).append(
                (slug, TIER_ORDER.get(tier, 2), len(json.loads(shows_json or '[]'))))
    primary_of_base = {}
    for base, claims in base_claims.items():
        if len(claims) > 1:
            primary_of_base[base] = sorted(claims, key=lambda c: (c[1], -c[2]))[0][0]

    def demoted(slug, token):
        """True when this slug is a non-primary claimant of a bare name."""
        if ' ' in token:
            return False
        prim = primary_of_base.get(token.lower())
        return prim is not None and prim != slug

    # precompute YMMV entry pools per show
    pool_entries = {}   # showKey -> list of (section, polarity, entry_text)
    for show, data in ymmv.items():
        entries = []
        for section, payload in (data.get('sections') or {}).items():
            for entry in payload.get('entries', []):
                entries.append((section, payload.get('polarity', 0), entry))
        pool_entries[show] = entries

    def ep_norm(avg):
        return clip((avg - 6.9) / (9.3 - 6.9) * 100, 0, 100)

    scores = {}
    for (slug, name, aliases_json, tier, tropes_json, powers_json, backstory,
         shows_json, variants_json, va_json, incarnations, has_image, wiki_json) in rows:
        aliases = json.loads(aliases_json or '[]')
        tropes = json.loads(tropes_json or '[]')
        powers = json.loads(powers_json or '[]')
        shows = json.loads(shows_json or '[]')
        vas = json.loads(va_json or '[]')
        show_keys = [s['show'] for s in shows]
        aliases_clean = [a for a in aliases if a and a.lower() != name.lower()]

        # ---------------- episode quality ----------------
        ep_avg = ep_n = ep_top = None
        ep_top_title = None
        eps_matched = []
        if wiki_json:
            try:
                wd = json.loads(wiki_json)
                for a in (wd.get('appearances') or []):
                    nt = norm_ep(a.get('ep', ''))
                    for pool in ('btas', 'tnba'):
                        hit = ep_map.get((pool, nt))
                        if hit:
                            eps_matched.append(hit)
                            break
            except Exception:
                pass
        if eps_matched:
            # shrinkage toward show average for 1-2 episode characters
            prior = show_avg.get(show_keys[0], 7.8) if show_keys else 7.8
            raw_avg = sum(h[0] for h in eps_matched) / len(eps_matched)
            ep_avg = (len(eps_matched) * raw_avg + 2 * prior) / (len(eps_matched) + 2)
            ep_n = len(eps_matched)
            best = max(eps_matched, key=lambda h: h[0])
            ep_top, ep_top_title = best[0], best[2]
            eq = ep_norm(ep_avg)
            eq_src = 'episodes'
        elif show_keys:
            avg = sum(show_avg.get(k, 7.8) for k in show_keys) / len(show_keys)
            ep_avg = avg
            eq = ep_norm(avg)
            eq_src = 'show-avg'
        else:
            eq = 45.0
            eq_src = 'none'

        # ---------------- fan buzz (YMMV) ----------------
        fb = 0.0
        signals = {}
        quotes = []   # matched YMMV prose — surfaced as "why fans love them"
        pools = []
        for k in show_keys:
            for p in ([k] + SHOW_POOL.get(k, [])):
                if p not in pools:
                    pools.append(p)
        tokens = name_tokens(name, aliases_clean)
        # matchable tokens: multi-word always safe; single-word only when
        # distinctive (not a generic noun / VA / crew first name) and not a
        # borrowed base name (variant demotion)
        loose, strict = set(), set()
        for t in tokens:
            nt = t.strip()
            if ' ' in nt:
                loose.add(nt)
            elif nt.lower() in GENERIC_SINGLE or len(nt) < 4 or demoted(slug, nt):
                continue
            elif len(nt) >= 5:
                loose.add(nt)
            else:
                strict.add(nt)
        if loose or strict:
            for pool in pools:
                for section, polarity, entry in pool_entries.get(pool, []):
                    hit = False
                    for t in loose:
                        if re.search(r'\b' + re.escape(t) + r'\b', entry, re.I):
                            hit = True
                            break
                    if not hit:
                        for t in strict:
                            if re.search(r'\b' + re.escape(t) + r'\b', entry):
                                hit = True
                                break
                    if hit:
                        w = YMMV_W.get(section, 0)
                        fb += w
                        if w > 0:
                            signals[section] = True
                        elif w < 0:
                            signals.setdefault('neg_' + section, True)
                        # keep the fan-voice prose (positive signals only,
                        # most-weighted first, capped for the profile UI)
                        if w > 0 and len(quotes) < 4:
                            quotes.append({
                                'signal': section,
                                'text': entry.strip()[:280],
                            })

        # ---------------- fan buzz (articles) ----------------
        art = buzz.get(slug) or {}
        art_n = art.get('articles', 0)
        art_top3 = art.get('top3', 0)
        art_bonus = clip(7 * art_n + 8 * art_top3, 0, 40)
        fb += art_bonus

        fb = clip(fb, -30, 100)

        # ---------------- depth + prominence ----------------
        depth = clip(len(tropes) / 24 * 70
                     + (10 if backstory else 0)
                     + (10 if powers else 0)
                     + (10 if has_image else 0), 0, 100)
        tier_base = {'main': 70, 'recurring': 55, 'guest': 35}.get(tier, 35)
        prom = clip(tier_base
                    + min(max(len(show_keys) - 1, 0), 4) * 5
                    + min(incarnations or 0, 5) * 2
                    + min(len(vas), 4) * 2, 0, 100)

        # ---------------- composite ----------------
        score = W_EP * eq + W_BUZZ * fb + W_DEPTH * depth + W_PROM * prom

        cult = (tier == 'guest'
                and (signals.get('EnsembleDarkhorse')
                     or (ep_top is not None and ep_top >= 8.7)
                     or art_top3 > 0))
        villain_love = bool(signals.get('EvilIsCool') or signals.get('LoveToHate'))
        if cult:
            score += 6
        if villain_love:
            score += 4
        score = round(clip(score, 5, 99))

        if cult and score >= 58:
            label = 'Cult Favorite'
        elif score >= 88:
            label = 'Icon'
        elif score >= 78:
            label = 'Fan Favorite'
        elif score >= 66:
            label = 'Beloved'
        elif score >= 54:
            label = 'Fan-Approved'
        elif score >= 42:
            label = 'Solid Presence'
        elif score >= 30:
            label = 'Deep Cut'
        else:
            label = 'Bit Part'

        scores[slug] = {
            'score': score,
            'label': label,
            'ep': {
                'avg': round(ep_avg, 2) if ep_avg else None,
                'n': ep_n,
                'top': ep_top,
                'topTitle': ep_top_title,
                'src': eq_src,
            },
            'signals': {k: True for k in signals},
            'quotes': quotes,
            'buzz': {'articles': art_n, 'top3': art_top3},
            'parts': {
                'episodes': round(eq), 'buzz': round(fb),
                'depth': round(depth), 'prominence': round(prom),
            },
        }

    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(scores, indent=0, sort_keys=True))

    # ---------------- calibration report ----------------
    ranked = sorted(scores.items(), key=lambda kv: -kv[1]['score'])
    print(f'scored {len(scores)} characters -> {OUT}')
    print('\nTOP 15:')
    for slug, s in ranked[:15]:
        print(f"  {s['score']:3d} {s['label']:14s} {slug}")
    print('\nFAMOUS ANCHORS:')
    for slug in ['joker', 'harley-quinn-harleen-quinzel', 'batman-bruce-wayne',
                 'mr-freeze-victor-fries', 'gray-ghost', 'baby-doll',
                 'blight-derek-powers', 'static-virgil-hawkins']:
        if slug in scores:
            s = scores[slug]
            print(f"  {s['score']:3d} {s['label']:14s} {slug}  ep={s['ep']['avg']} sig={list(s['signals'])[:3]}")
    guest_hi = [(k, v) for k, v in ranked if v['score'] >= 60]
    print(f'\nguests+recurring scoring >= 60: {len(guest_hi)}')


if __name__ == '__main__':
    main()
