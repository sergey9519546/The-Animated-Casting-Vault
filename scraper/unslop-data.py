#!/usr/bin/env python3
"""
unslop-data.py — data-level unslop pass (companion to the component passes).

The component-level unslop passes (12f2084, 1d97630, 377e178) cleaned the UI
chrome, but the dominant visible text is database content. This script removes
the AI-typography tells from that content, at its source (the DB):

  1. Character.roleType — 49 hand-written "The Epithet — Descriptor" values
     become "The Epithet, descriptor" (comma, sentence-case descriptor).
     Hand-mapped because automatic re-casing would break proper nouns
     (Gotham, Krypton, Apokolips, Marine, AI).
  2. Character.proDescription / backstory / personality — " — " and " - "
     (spaced hyphen used as a dash) become ", ".
  3. Character.storyHooks / narrative — same swap, applied recursively to the
     JSON structures (validated after edit).
  4. Character.searchText — same swap (it embeds lowercased roleType and
     profile prose, so it stays in sync).
  5. Episode.logline / synopsis — same swap.

Deliberately untouched: powers, aliases, wikiData (scraped source material),
fanData (research artifacts / quotes), Trope.laconic/description (verbatim
TVTropes transcriptions), and lone "—" empty-value placeholders.

Usage: python3 scraper/unslop-data.py [--dry]
"""
import json
import re
import shutil
import sqlite3
import sys
import time

DB = "db/custom.db"
BACKUP = "db/custom.db.bak-unslop-data"

DRY = "--dry" in sys.argv

# ---------------------------------------------------------------- roleType map
# old (exact DB value) -> new. Keep the epithet's case (proper epithets stay
# "The Dark Knight"); sentence-case the descriptor half.
ROLE_TYPE_MAP = {
    "The Boy Detective — The Robin Who Figured It Out": "The Boy Detective, the Robin who figured it out",
    "The Brute Strategist — More Than Muscle": "The Brute Strategist, more than muscle",
    "The Cackling Industrialist — Halloween Nightmare with a Corporate Jet": "The Cackling Industrialist, a Halloween nightmare with a corporate jet",
    "The Cat Burglar — Thief with a Conscience": "The Cat Burglar, thief with a conscience",
    "The Clown Prince of Crime — Chaos as Performance Art": "The Clown Prince of Crime, chaos as performance art",
    "The Codependent Clown — Villainy's Most Lovable Disaster": "The Codependent Clown, villainy's most lovable disaster",
    "The Collected Mind — Krypton's Killer AI": "The Collected Mind, Krypton's killer AI",
    "The Conscience with a Bow — Liberal Aristocrat, Arrow Absolutist": "The Conscience with a Bow, liberal aristocrat, arrow absolutist",
    "The Corporate Radioactive Ghost — Terry's White Whale": "The Corporate Radioactive Ghost, Terry's white whale",
    "The Corporate Titan — Genius Without a Conscience": "The Corporate Titan, genius without a conscience",
    "The Crime CEO — The City's Other Owner": "The Crime CEO, the city's other owner",
    "The Crossover Temptation — Cat Burglar with a Hero's Heart (Mostly)": "The Crossover Temptation, cat burglar with a hero's heart (mostly)",
    "The Dark Knight — Obsessive Vigilante": "The Dark Knight, obsessive vigilante",
    "The Dark Mirror — Spider-Man's Hate Made Flesh": "The Dark Mirror, Spider-Man's hate made flesh",
    "The Demon's Daughter — Loyalty Divided by Love": "The Demon's Daughter, loyalty divided by love",
    "The Demon's Head — Immortal Eco-Fascist": "The Demon's Head, immortal eco-fascist",
    "The Eco-Terrorist — Mother Nature with a Grudge": "The Eco-Terrorist, mother nature with a grudge",
    "The Everyman Wall-Crawler — Guilt-Driven Hero of the Ordinary": "The Everyman Wall-Crawler, guilt-driven hero of the ordinary",
    "The Fallen Angel — Warrior with Divided Loyalties": "The Fallen Angel, warrior with divided loyalties",
    "The Fear Doctor — Terror as Science": "The Fear Doctor, terror as science",
    "The Fearless Reporter — Truth's First Line of Defense": "The Fearless Reporter, truth's first line of defense",
    "The First Partner — Charismatic Acrobat Turned Independent Hero": "The First Partner, charismatic acrobat turned independent hero",
    "The Frozen Grief — Vengeance at Absolute Zero": "The Frozen Grief, vengeance at absolute zero",
    "The Future Batman — Rebellious Teen, Reluctant Legacy": "The Future Batman, rebellious teen, reluctant legacy",
    "The Gentle Scientist Unbent — Arms with a Mind of Their Own": "The Gentle Scientist Unbent, arms with a mind of their own",
    "The Gentlemen's Club Crook — Aristocrat of the Underworld": "The Gentlemen's Club Crook, aristocrat of the underworld",
    "The God of Tyranny — Apokolips Incarnate": "The God of Tyranny, Apokolips incarnate",
    "The Hacker Ally — Console Jockey of the Future": "The Hacker Ally, console jockey of the future",
    "The Honest Cop — Weary Guardian of a Corrupt City": "The Honest Cop, weary guardian of a corrupt city",
    "The Icon — Farm Boy Heart, God-Level Power": "The Icon, farm boy heart, god-level power",
    "The Last Martian — Telepathic Heart of the League": "The Last Martian, telepathic heart of the league",
    "The Leading Lady — Actress with Steel Under the Glamour": "The Leading Lady, actress with steel under the glamour",
    "The Liquid Assassin — Ink Made Lethal": "The Liquid Assassin, ink made lethal",
    "The Loyal Confidant — Butler, Medic, and Conscience": "The Loyal Confidant, butler, medic, and conscience",
    "The Mercenary Nightmare — Goblin Tech for Hire": "The Mercenary Nightmare, goblin tech for hire",
    "The Obsessed Mind-Controller — Wonderland Made Literal": "The Obsessed Mind-Controller, Wonderland made literal",
    "The Pure Chaos — Serial Killer Symbiote": "The Pure Chaos, serial killer symbiote",
    "The Puzzle-Maker — Arrogance in Question Mark Green": "The Puzzle-Maker, arrogance in question mark green",
    "The Sea King — Sovereign of a Rival Nation": "The Sea King, sovereign of a rival nation",
    "The Self-Made Heroine — Librarian by Day, Cipher Expert by Night": "The Self-Made Heroine, librarian by day, cipher expert by night",
    "The Sewer King — Gotham's Reptilian Muscle": "The Sewer King, Gotham's reptilian muscle",
    "The Shapeshifting Tragedy — The Actor Who Lost His Face": "The Shapeshifting Tragedy, the actor who lost his face",
    "The Soldier Architect — Marine Turned Galactic Lawman": "The Soldier Architect, Marine turned galactic lawman",
    "The Speedster Heart — Comic Relief with a Hero's Core": "The Speedster Heart, comic relief with a hero's core",
    "The Stage Magician — Real Magic, Great Legs, Better Timing": "The Stage Magician, real magic, great legs, better timing",
    "The Tragic Fallen Hero — Gotham's Split Personality Made Literal": "The Tragic Fallen Hero, Gotham's split personality made literal",
    "The Tragic Transformation — The Friend Beneath the Scales": "The Tragic Transformation, the friend beneath the scales",
    "The Warrior Ambassador — Amazon Princess in Man's World": "The Warrior Ambassador, Amazon princess in man's world",
    "The Young Kryptonian — Power Without a Manual": "The Young Kryptonian, power without a manual",
}

stats = {
    "roleType": 0, "proDescription": 0, "backstory": 0, "personality": 0,
    "storyHooks": 0, "narrative": 0, "searchText": 0,
    "episode.logline": 0, "episode.synopsis": 0,
}


ATTR = "\x00"  # placeholder protecting quote-attribution dashes


def swap_emdash(s: str) -> str:
    """Every em dash used as a dash becomes ', ' — spaced ('a — b'), closed
    ('a—b') and one-sided ('a— b' / 'a —b') alike. Quote-attribution dashes
    ('\"\\n— Name' at a line start, '\"—Name' after a closing quote) are
    legitimate typography and stay untouched."""
    if "—" not in s:
        return s
    # protect attributions: dash before a capitalized name, at line start or
    # right after a closing quote
    s = re.sub(r"(?m)^(\s*)—(\s*)(?=[A-Z])", r"\1" + ATTR + r"\2", s)
    s = re.sub(r'(["\u201d\u2019])\s*—\s*(?=[A-Z])', r"\1" + ATTR, s)
    # every remaining dash, with whatever spaces surround it, becomes ', '
    s = re.sub(r"\s*—\s*", ", ", s)
    return s.replace(ATTR, "—")


def swap_spaced_hyphen(s: str) -> str:
    """' - ' -> ', ' — only ever used as an appositive dash in the prose
    fields we sampled; ranges in this dataset are unspaced or en dashes."""
    if " - " not in s:
        return s
    return re.sub(r"\s-\s", ", ", s)


def swap_prose(s: str) -> str:
    return swap_spaced_hyphen(swap_emdash(s))


def swap_json(obj, emdash_only: bool):
    """Recursively apply the swap to every string in a JSON structure."""
    if isinstance(obj, str):
        return swap_emdash(obj) if emdash_only else swap_prose(obj)
    if isinstance(obj, list):
        return [swap_json(x, emdash_only) for x in obj]
    if isinstance(obj, dict):
        return {k: swap_json(v, emdash_only) for k, v in obj.items()}
    return obj


def main():
    if not DRY:
        shutil.copy2(DB, BACKUP)
        print(f"backup: {BACKUP}")

    db = sqlite3.connect(DB, timeout=30)
    db.execute("PRAGMA busy_timeout=15000")
    c = db.cursor()

    # sanity: every map key must exist in the DB right now
    for old in ROLE_TYPE_MAP:
        n = c.execute("SELECT COUNT(*) FROM Character WHERE roleType = ?", (old,)).fetchone()[0]
        if n == 0:
            print(f"WARN: map key not present in DB: {old!r}")

    c.execute("BEGIN")

    # 1. roleType hand map
    for old, new in ROLE_TYPE_MAP.items():
        cur = c.execute("UPDATE Character SET roleType = ? WHERE roleType = ?", (new, old))
        stats["roleType"] += cur.rowcount

    # 2. plain prose fields
    for col in ("proDescription", "backstory", "personality"):
        rows = c.execute(
            f"SELECT id, {col} FROM Character WHERE {col} LIKE '%—%' OR {col} LIKE '% - %'"
        ).fetchall()
        for cid, text in rows:
            new = swap_prose(text)
            if new != text:
                c.execute(f"UPDATE Character SET {col} = ? WHERE id = ?", (new, cid))
                stats[col] += 1

    # 3. storyHooks (JSON array of strings)
    rows = c.execute("SELECT id, storyHooks FROM Character WHERE storyHooks LIKE '%—%'").fetchall()
    for cid, raw in rows:
        try:
            hooks = json.loads(raw)
        except (json.JSONDecodeError, TypeError):
            print(f"WARN: storyHooks JSON broken for {cid}, skipped")
            continue
        new = swap_json(hooks, emdash_only=True)
        if new != hooks:
            # validate it still serializes and parses
            enc = json.dumps(new, ensure_ascii=False)
            json.loads(enc)
            c.execute("UPDATE Character SET storyHooks = ? WHERE id = ?", (enc, cid))
            stats["storyHooks"] += 1

    # 4. narrative (26-field bible JSON) — recursive, em dash only
    rows = c.execute("SELECT id, narrative FROM Character WHERE narrative LIKE '%—%'").fetchall()
    for cid, raw in rows:
        try:
            narr = json.loads(raw)
        except (json.JSONDecodeError, TypeError):
            print(f"WARN: narrative JSON broken for {cid}, skipped")
            continue
        new = swap_json(narr, emdash_only=True)
        if new != narr:
            enc = json.dumps(new, ensure_ascii=False)
            json.loads(enc)
            c.execute("UPDATE Character SET narrative = ? WHERE id = ?", (enc, cid))
            stats["narrative"] += 1

    # 5. searchText — mirrors the prose above (already lowercase)
    rows = c.execute(
        "SELECT id, searchText FROM Character WHERE searchText LIKE '%—%' OR searchText LIKE '% - %'"
    ).fetchall()
    for cid, text in rows:
        new = swap_prose(text)
        if new != text:
            c.execute("UPDATE Character SET searchText = ? WHERE id = ?", (new, cid))
            stats["searchText"] += 1

    # 6. Episode prose
    for col in ("logline", "synopsis"):
        rows = c.execute(f"SELECT id, {col} FROM Episode WHERE {col} LIKE '%—%'").fetchall()
        for eid, text in rows:
            new = swap_emdash(text)
            if new != text:
                c.execute(f"UPDATE Episode SET {col} = ? WHERE id = ?", (new, eid))
                stats[f"episode.{col}"] += 1

    if DRY:
        db.rollback()
        print("dry run — counts only:")
        print(json.dumps(stats, indent=2))
        return

    db.commit()

    # ---- verification pass: nothing swap-able left, JSON all valid.
    # Idempotency check: swap_emdash(t) == t for every row means only
    # intentionally-kept attribution dashes remain.
    leftover = {}
    for col in ("roleType", "proDescription", "backstory", "personality", "searchText"):
        n = 0
        for (t,) in c.execute(f"SELECT {col} FROM Character WHERE {col} LIKE '%—%'"):
            if t and swap_prose(t) != t:
                n += 1
        if n:
            leftover[f"Character.{col}"] = n
    for col in ("logline", "synopsis"):
        n = 0
        for (t,) in c.execute(f"SELECT {col} FROM Episode WHERE {col} LIKE '%—%'"):
            if t and swap_emdash(t) != t:
                n += 1
        if n:
            leftover[f"Episode.{col}"] = n
    # any remaining '—' in narrative/hooks that is NOT a lone placeholder
    stray = 0
    for (raw,) in c.execute("SELECT narrative FROM Character WHERE narrative LIKE '%—%'"):
        d = json.loads(raw)
        def walk(v):
            global stray
            if isinstance(v, str) and "—" in v and v.strip() != "—":
                stray += 1
            elif isinstance(v, list):
                for x in v: walk(x)
            elif isinstance(v, dict):
                for x in v.values(): walk(x)
        walk(d)
    # JSON integrity for every row we could have touched
    bad = 0
    for (raw,) in c.execute("SELECT storyHooks FROM Character"):
        try:
            if raw and raw != "[]": json.loads(raw)
        except Exception: bad += 1
    for (raw,) in c.execute("SELECT narrative FROM Character WHERE narrative IS NOT NULL"):
        try:
            if raw: json.loads(raw)
        except Exception: bad += 1

    print(json.dumps(stats, indent=2))
    print(f"leftover em dashes in scope: {leftover or 'none'}; narrative strays: {stray}; broken JSON rows: {bad}")
    if leftover or bad:
        print("RESTORE with: cp", BACKUP, DB)
        sys.exit(1)
    print("OK — data pass clean")


if __name__ == "__main__":
    main()
