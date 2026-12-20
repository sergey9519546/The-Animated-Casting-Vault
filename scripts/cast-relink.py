#!/usr/bin/env python3
"""
cast-relink.py — reconnect episode cast entries to vault characters + provision
the two genuinely-missing recurring characters the cast sheets prove exist.

THE PROBLEM
  episodes-template.json (the enriched cast that takes precedence in the dev
  sync) carries 241 cast entries whose slug was lost to name drift between
  the cast sheet and the vault's canonical name — "Det. Harvey Bullock" vs
  "Detective Harvey Bullock", "Curaré" vs "Curare", "Young Vulture" vs
  "Vulture (Young)". Every broken link silently degrades BOTH sides of the
  story↔character web: the character loses filmography + scene partners, the
  episode dossier loses a clickable cast row, kindred shared-cast evidence
  weakens. Two characters with real screen time never made it into the vault
  at all: Joe "Robbie" Robertson (26 Spider-Man episodes — the Bugle's
  editor-in-chief) and Blade (4 Batman Beyond episodes — Chelsea's best
  friend, already had a "Blade's Date" row but no row of her own).

THE PASS
  1. provision — add joe-robertson + blade to characters-merged.json (lean,
     real, appearance-derived rows) with concise canon-true curated profiles;
     fix three data bugs the matching surfaced (the decade Batmen/Joker/Robin
     rows are tagged btas but only ever appear in TNBA "Legends of the Dark
     Knight"; the Spider-Man Vulture rows carry the misspelled alias
     "Adrian Tombs" for Adrian Toomes)
  2. relink — normalized exact match (strip honorifics/titles, fold accents,
     drop quoted nicknames, parenthetical-form swap) plus a hand-verified
     manual map for form/identity decisions no normalizer should guess;
     show-sanity on every automatic match (a BTAS "Jake" is NOT the
     batman2004 Jake)
  3. dual-write — episodes-template.json (slug only; name/role/want stay
     as-authored) AND episodes-final.json (slug + canonical name) so the
     running sync and every future boot rebuild agree
  4. dedupe — relinking can map two name-variants in ONE episode to the same
     slug ("Superman / Clark Kent" + "Young Superman"); run
     `python3 scripts/cast-dedupe.py` afterwards so every story carries each
     character exactly once (keep-first, absorb focus/role/roleType/want)

  Entries that reference no vault character (Bat Computer, Gun Runner #2,
  Penny Dee…) intentionally stay display-only — that's the designed home for
  one-off performances the vault's roster doesn't cover.

Usage:
  python3 scripts/cast-relink.py --dry    # report only, nothing written
  python3 scripts/cast-relink.py         # write all four files
  (then: curl -s -X POST localhost:3000/api/admin/pipeline -H
   'content-type: application/json' -d '{"job":"sync"}')
"""
import json
import re
import sqlite3
import sys
import unicodedata
from collections import Counter

ROOT = '/home/z/my-project'
MERGED = f'{ROOT}/scraper/data/characters-merged.json'
CURATED = f'{ROOT}/scraper/data/curated-profiles.json'
TPL = f'{ROOT}/scraper/data/episodes/episodes-template.json'
FIN = f'{ROOT}/scraper/data/episodes/episodes-final.json'
DB = f'{ROOT}/db/custom.db'

# ---------------------------------------------------------------------------
# curated manual map — cast-sheet name (exact) → vault slug. Hand-verified
# one by one against the episode + vault row. These encode form/identity
# decisions and spelling drift no normalizer should guess.
MANUAL = {
    # --- form/identity decisions ------------------------------------------
    # Spider-Man's Vulture is Adrian Toomes; the vault carries his two
    # on-screen forms as separate rows. The identity entry links to the
    # young (canonical) row — the partner index dedupes slugs per story.
    'Adrian Toomes': 'vulture-young',
    'Old Vulture': 'vulture-old',
    'Young Vulture': 'vulture-young',
    # flashback/aged variants of vault characters
    'Robin - Age 10': 'dick-grayson-age-9',        # Robin's Reckoning flashback
    'Dick Grayson - Age 10': 'dick-grayson-age-9',
    # first-name drift / honorific mismatch
    'Carrie Kelley': 'robin-carrie-kelly',         # Kelley vs vault Kelly
    'Anthony \'Tony\' Zucco': 'tony-zucco',
    'John Zatara': 'zatara',
    'Inza Nelson': 'inza',                         # vault row is "Inza"
    'Detective Kurt Bowman': 'detective-bowman',  # vault drops the first name
    'Dr. Sarah Corwin': 'dr-corwin',
    'Lead Manhunter': 'manhunter',
    'Bennet': 'agent-bennett',                     # one-t drift, Batman Beyond
    'Dr. Abel Cuvier': 'dr-able-cuvier',           # Abel vs vault Able
    'Doctor Groitzig': 'dr-wolfgang-groitzig',     # vault carries "Wolfgang"
    'Courier McWhirter': 'mcwhirter',
    'Carmine Falcone': 'falcone',                  # vault btas row is "Falcone"
    # alt-display names
    'Langstrom - Manbat': 'man-bat-dr-kirk-langstrom',
    'Dr. Francine March-Langstrom': 'francine',    # married-name drift
    'She-Bat': 'francine',                         # Francine transformed
    'Isis the Cat': 'isis',                        # Catwoman's cat
    "Chelsea's Dad": 'mr-cunningham',
    'Princess Audrey': 'queen-audrey',             # coronated mid-arc
    'Glorious Gordon Godfrey': 'g-gordon-godfrey',
    # --- provisioned this pass (see PROVISION below) ----------------------
    "Joe 'Robbie' Robertson": 'joe-robertson',
    'Blade': 'blade',
}

# honorifics/titles stripped from BOTH sides before comparison
TITLES = (
    'detective det dr doctor d.a. da ms miss mrs mr lt sgt capt captain '
    'prof professor officer sergeant lieutenant colonel col general gen '
    'major maj sir lady lord the young old child kid baby'
).split()

# the two genuinely-missing recurring characters, provisioned from their real
# cast-sheet appearances. Lean on purpose: everything here is proven by the
# cast sheets; the richer narrative layers (story bible, trope DNA) belong to
# the pipelines that own them.
PROVISION = [
    {
        'canonicalName': 'Joe Robertson',
        'aliases': ['Joe Robertson', 'Robbie Robertson', 'Robbie'],
        'civilians': ['Joseph Robertson'],
        'codenames': [],
        'appearances': [{
            'show': 'spiderman', 'showName': 'Spider-Man (1994)',
            'section': 'recurring', 'vas': [], 'otherVaCount': 0,
        }],
        'variants': [],
        'franchise': 'Marvel',
        'tier': 'recurring',
    },
    {
        'canonicalName': 'Blade',
        'aliases': ['Blade'],
        'civilians': ['Blade'],
        'codenames': [],
        'appearances': [{
            'show': 'beyond', 'showName': 'Batman Beyond',
            'section': 'recurring', 'vas': [], 'otherVaCount': 0,
        }],
        'variants': [],
        'franchise': 'DC',
        'tier': 'recurring',
    },
]

# concise canon-true curated profiles for the provisioned rows — the
# curated-profiles mechanism exists exactly for hand-authored profiles and
# overrides LLM output at sync time.
PROFILES = {
    'joe-robertson': {
        'alignment': 'hero',
        'roleType': 'The conscience of the Daily Bugle',
        'personality': (
            'A calm, principled newsman with a backbone Jameson can\'t buy '
            'or bully — patient with the paper\'s crusades, protective of '
            'young reporters, and quietly fierce about the difference '
            'between reporting the truth and selling outrage.'
        ),
        'powers': [],
        'backstory': (
            'Joseph "Robbie" Robertson is the managing editor of the Daily '
            'Bugle and the paper\'s moral ballast. Where publisher J. Jonah '
            'Jameson sees circulation in anti-Spider-Man headlines, Robbie '
            'sees a city that needs its heroes covered fairly, and he says '
            'so — plainly, repeatedly, and without flinching at the man who '
            'signs his checks. He treats Peter Parker like a son and pushes '
            'him to be a better journalist, while holding the Bugle to '
            'standards its owner would happily trade for a scoop. His wife '
            'Martha and son Randy anchor a home life the newsroom rarely '
            'touches.'
        ),
        'proDescription': (
            'Cast him as the grounded adult in a room full of hotheads: the '
            'editor who can hold a moral line and a deadline at the same '
            'time, whose disagreements with authority are quiet, firm and '
            'impossible to dismiss.'
        ),
    },
    'blade': {
        'alignment': 'neutral',
        'roleType': 'The sardonic classmate',
        'personality': (
            'Sharp-tongued and unimpressed — the first to roll her eyes at '
            'Terry McGinnis\'s disappearing act and the last to pretend '
            'Gotham\'s teenage hierarchies deserve taking seriously.'
        ),
        'powers': [],
        'backstory': (
            'Blade is a Hill High student in the Batman Beyond era and '
            'Chelsea Cunningham\'s best friend — the deadpan half of the '
            'pair, usually found one beat behind the drama with a better '
            'line. She moves through Terry\'s world of Jokerz, splicers and '
            'runaway technology like a native: unbothered,observant, and '
            'reliably the coolest head in the cafeteria.'
        ),
        'proDescription': (
            'Cast her for color and texture: the quip from the back row that '
            'deflates a scene\'s self-importance, a grounded teenage POV when '
            'the adult world gets complicated.'
        ),
    },
}


def fold(s: str) -> str:
    """accent-fold + punctuation-drop + case-fold"""
    s = unicodedata.normalize('NFKD', s)
    s = ''.join(ch for ch in s if not unicodedata.combining(ch))
    s = re.sub(r"[''’]", '', s.lower())
    return re.sub(r'[^a-z0-9]+', ' ', s).strip()


def strip_titles(s: str) -> str:
    """drop leading honorifics/titles repeatedly — includes the folded
    'd a' of 'D.A.' so 'D.A. Sam Young' meets 'Sam Young'"""
    words = s.split()
    while words and words[0] in TITLES:
        words = words[1:]
    # folded "D.A." → "d a" — never stripped as two generic one-letter tokens
    while len(words) >= 2 and words[0] == 'd' and words[1] == 'a':
        words = words[2:]
    return ' '.join(words)


def variants(name: str):
    """the name + every useful normalization of it"""
    base = fold(name)
    # nickname in quotes: Joe 'Robbie' Robertson → joe robertson
    nonick = fold(re.sub(r"[''’][^''’]*[''’]", ' ', name))
    forms = {base}
    for f in (strip_titles(base), strip_titles(nonick)):
        if f:
            forms.add(f)
            # parenthetical form swap: "Vulture (Young)" → "young vulture"
            m = re.match(r'^(\w+) \((.+)\)$', f)
            if m:
                forms.add(f'{m.group(2)} {m.group(1)}')
    return {f for f in forms if f}


def show_of(ep_id: str) -> str:
    # "btas-s1e3" → "btas"; show keys never contain "-s"
    return ep_id.rsplit('-s', 1)[0]


def load_json(path):
    with open(path) as f:
        return json.load(f)


def save_json(path, data):
    with open(path, 'w') as f:
        json.dump(data, f, ensure_ascii=False, indent=1)
        f.write('\n')


def provision(dry: bool) -> dict:
    """add the missing characters + fix the data bugs the matching surfaced"""
    merged = load_json(MERGED)
    report = {'added': [], 'fixed_shows': [], 'fixed_alias': []}
    by_name = {c['canonicalName']: c for c in merged}

    for p in PROVISION:
        if p['canonicalName'] in by_name:
            report['added'].append(f"{p['canonicalName']} (already present)")
            continue
        merged.append(p)
        report['added'].append(p['canonicalName'])

    # decade Batmen & co: tagged btas by the wiki crawl, but they only ever
    # appear on screen in TNBA "Legends of the Dark Knight" — and the btas
    # tag blocks the show-checked relink of that episode's cast
    for c in merged:
        if c['canonicalName'] in ('80s Batman', '50s Joker', '50s Robin', '80s Robin'):
            for a in c['appearances']:
                if a.get('show') == 'btas':
                    a['show'] = 'tnba'
                    a['showName'] = 'The New Batman Adventures'
                    a['section'] = 'guest'
                    report['fixed_shows'].append(c['canonicalName'])
        if c['canonicalName'] in ('Vulture (Young)', 'Vulture (Old)'):
            for key in ('aliases', 'civilians'):
                if 'Adrian Tombs' in c.get(key, []):
                    # the character is Adrian Toomes — the vault's alias
                    # misspells him; keep the corrected name on the young
                    # (canonical) row only, so name→slug stays unambiguous
                    c[key] = [
                        'Adrian Toomes' if (x == 'Adrian Tombs' and c['canonicalName'] == 'Vulture (Young)') else x
                        for x in c[key]
                    ]
                    report['fixed_alias'].append(f"{c['canonicalName']}.{key}")

    if not dry:
        save_json(MERGED, merged)

    curated = load_json(CURATED)
    added_profiles = []
    for slug, profile in PROFILES.items():
        if slug not in curated:
            curated[slug] = profile
            added_profiles.append(slug)
    if not dry:
        save_json(CURATED, curated)
    report['curated_added'] = added_profiles
    return report


def relink(dry: bool) -> dict:
    tpl = load_json(TPL)
    fin = load_json(FIN)
    eps = fin['episodes'] if isinstance(fin, dict) else fin

    # the roster straight from the DB (what the UI serves today). The DB was
    # itself built from characters-merged.json by the sync, so for the
    # provisioned rows to be linkable this script runs AFTER the sync that
    # ingests them — the script therefore ALSO consults the provisioned
    # slugs directly (below) so a single pass works pre-sync too.
    db = sqlite3.connect(DB)
    rows = db.execute('SELECT slug, name, aliases, shows FROM Character').fetchall()
    extra_slugs = {p['canonicalName'].lower().replace(' ', '-').replace("'", '') for p in PROVISION}
    extra_slugs = {re.sub(r'[^a-z0-9]+', '-', s).strip('-') for s in extra_slugs}

    index: dict[str, dict[str, set]] = {}
    for slug, name, aliases, shows in rows:
        show_keys = {s['show'] for s in json.loads(shows or '[]')}
        for label in [name] + json.loads(aliases or '[]'):
            for v in variants(label):
                index.setdefault(v, {}).setdefault(slug, set()).update(show_keys)
    # provisioned rows: show membership from their real cast appearances
    for p in PROVISION:
        shows = {a['show'] for a in p['appearances']}
        for label in [p['canonicalName']] + p['aliases']:
            for v in variants(label):
                index.setdefault(v, {}).setdefault(
                    re.sub(r'[^a-z0-9]+', '-', p['canonicalName'].lower()).strip('-'),
                    set()).update(shows)

    known_slugs = {r[0] for r in rows} | extra_slugs
    linked = Counter()
    unresolved = Counter()
    for ep in tpl:
        show = show_of(ep['id'])
        for c in ep.get('characters', []):
            if c.get('slug'):
                continue
            name = c['name']
            slug = None
            how = None
            if name in MANUAL and MANUAL[name] in known_slugs:
                slug, how = MANUAL[name], 'manual'
            else:
                cands: set = set()
                for v in variants(name):
                    for s, shows in index.get(v, {}).items():
                        if show in shows:
                            cands.add(s)
                if len(cands) == 1:
                    slug, how = next(iter(cands)), 'norm'
                elif len(cands) > 1:
                    unresolved[f'{name} [ambiguous: {",".join(sorted(cands))}]'] += 1
                    continue
            if slug:
                c['slug'] = slug
                linked[f'{name} → {slug} ({how})'] += 1
            else:
                unresolved[f'{name} [{show}]'] += 1

    # dual-write episodes-final.json: same entries there (its cast lists are
    # the slug+name pairs the boot sync falls back to). Match by name against
    # the template's newly-linked rows; carry the slug + canonical name.
    fin_changes = 0
    by_id = {e['id']: e for e in tpl}
    canon = {r[0]: r[1] for r in rows}
    linked_names = {}  # name → slug (from this pass's template edits)
    for ep in tpl:
        for c in ep['characters']:
            if c.get('slug'):
                linked_names.setdefault(c['name'], c['slug'])
    for ep in eps:
        t = by_id.get(ep['id'])
        if not t:
            continue
        for c in ep.get('characters', []):
            if c.get('slug') or c['name'] not in linked_names:
                continue
            c['slug'] = linked_names[c['name']]
            if c['slug'] in canon:
                c['name'] = canon[c['slug']]
            fin_changes += 1

    if not dry:
        save_json(TPL, tpl)
        save_json(FIN, fin)

    return {
        'linked': linked,
        'unresolved': unresolved,
        'fin_changes': fin_changes,
    }


def main():
    dry = '--dry' in sys.argv
    print('=' * 70)
    print('STEP 1 — provisioning + data fixes')
    print('=' * 70)
    prov = provision(dry)
    print('added characters :', ', '.join(prov['added']))
    print('shows fixed      :', ', '.join(prov['fixed_shows']) or 'none')
    print('alias fixes     :', ', '.join(prov['fixed_alias']) or 'none')
    print('curated profiles :', ', '.join(prov['curated_added']) or 'none (already present)')

    print()
    print('=' * 70)
    print('STEP 2 — cast relink')
    print('=' * 70)
    res = relink(dry)
    linked, unresolved = res['linked'], res['unresolved']
    print(f'LINKED {sum(linked.values())} entries:')
    for k, n in linked.most_common():
        print(f'  {n:3d}  {k}')
    print(f'\nSTILL UNLINKED {sum(unresolved.values())} entries '
          f'({len(unresolved)} names — display-only by design):')
    for k, n in unresolved.most_common():
        print(f'  {n:3d}  {k}')
    print(f"\nepisodes-final.json entries updated: {res['fin_changes']}")
    if dry:
        print('\n(dry run — nothing written)')
    else:
        print('\nfiles written: characters-merged.json, curated-profiles.json,')
        print('              episodes-template.json, episodes-final.json')
        print('next: curl -s -X POST localhost:3000/api/admin/pipeline '
              "-H 'content-type: application/json' -d '{\"job\":\"sync\"}'")


if __name__ == '__main__':
    main()
