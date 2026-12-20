#!/usr/bin/env python3
"""
unslop-artifacts.py — apply the data-level unslop pass to the SOURCE
artifacts, not the derived DB.

Why: the sync worker (src/lib/pipeline/sync.ts) rebuilds the entire Character
and Episode tables from scraper/data/*.json on every run (delete + create),
so direct DB edits to artifact-fed fields are reverted by the next sync.
The durable fix cleans the artifacts; sync then lands the clean text.

Targets:
  1. scraper/data/curated-profiles.json — roleType (hand map, 49 values),
     personality, backstory, proDescription, storyHooks
  2. scraper/data/backstories.json      — same fields (roleType map applied
     for safety; currently 0 em-dash roleTypes live here)
  3. scraper/data/episodes/episodes-final.json — episodes[].synopsis
  4. scraper/data/episodes/episodes-template.json — logline + characters[]
     {role, roleType, want, name}

After running: POST /api/admin/pipeline {"job":"sync"} to rebuild the DB.

Deliberately untouched: powers, alignment, trope data (verbatim TVTropes),
wiki-data (scraped source material), fan research, and lone "—" placeholders.

Usage: python3 scraper/unslop-artifacts.py [--dry]
"""
import json
import re
import shutil
import sys

DRY = "--dry" in sys.argv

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
    "The Split Performer — Meek Man, Wooden Monster": "The Split Performer, meek man, wooden monster",
}

ATTR = "\x00"  # placeholder protecting quote-attribution dashes

stats = {}


def bump(key, n=1):
    stats[key] = stats.get(key, 0) + n


def swap_emdash(s: str) -> str:
    """Every em dash used as a dash becomes ', ' (spaced, closed or one-sided).
    Quote-attribution dashes ('\\n— Name', '\"—Name') stay."""
    if "—" not in s:
        return s
    s = re.sub(r"(?m)^(\s*)—(\s*)(?=[A-Z])", r"\1" + ATTR + r"\2", s)
    s = re.sub(r'(["\u201d\u2019])\s*—\s*(?=[A-Z])', r"\1" + ATTR, s)
    s = re.sub(r"\s*—\s*", ", ", s)
    return s.replace(ATTR, "—")


def swap_spaced_hyphen(s: str) -> str:
    if " - " not in s:
        return s
    return re.sub(r"\s-\s", ", ", s)


def swap_prose(s: str) -> str:
    return swap_spaced_hyphen(swap_emdash(s))


def clean_profile_files(paths):
    """backstories.json / curated-profiles.json: slug → profile dict."""
    for path in paths:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
        for slug, p in data.items():
            if not isinstance(p, dict):
                continue
            rt = p.get("roleType")
            if isinstance(rt, str) and rt in ROLE_TYPE_MAP:
                p["roleType"] = ROLE_TYPE_MAP[rt]
                bump(f"{path}#roleType")
            for col in ("personality", "backstory", "proDescription"):
                v = p.get(col)
                if isinstance(v, str):
                    new = swap_prose(v)
                    if new != v:
                        p[col] = new
                        bump(f"{path}#{col}")
            hooks = p.get("storyHooks")
            if isinstance(hooks, list):
                new_hooks = [swap_emdash(h) if isinstance(h, str) else h for h in hooks]
                if new_hooks != hooks:
                    p["storyHooks"] = new_hooks
                    bump(f"{path}#storyHooks")
        # validate round-trip before writing
        json.loads(json.dumps(data, ensure_ascii=False))
        if not DRY:
            shutil.copy2(path, path + ".bak-unslop")
            with open(path, "w", encoding="utf-8") as f:
                json.dump(data, f, ensure_ascii=False, indent=2)
                f.write("\n")
        print(f"{'[dry] ' if DRY else ''}cleaned {path}")


def clean_episode_final(path):
    """episodes-final.json: { episodes: [{ synopsis }] }"""
    with open(path, encoding="utf-8") as f:
        data = json.load(f)
    for e in data.get("episodes", []):
        v = e.get("synopsis")
        if isinstance(v, str):
            new = swap_emdash(v)
            if new != v:
                e["synopsis"] = new
                bump(f"{path}#synopsis")
    json.loads(json.dumps(data, ensure_ascii=False))
    if not DRY:
        shutil.copy2(path, path + ".bak-unslop")
        with open(path, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
            f.write("\n")
    print(f"{'[dry] ' if DRY else ''}cleaned {path}")


def clean_episode_template(path):
    """episodes-template.json: [{ logline, characters: [{role, roleType, want, name}] }]"""
    with open(path, encoding="utf-8") as f:
        data = json.load(f)
    for t in data:
        v = t.get("logline")
        if isinstance(v, str):
            new = swap_emdash(v)
            if new != v:
                t["logline"] = new
                bump(f"{path}#logline")
        for c in t.get("characters") or []:
            # roleType here carries the same 49-value curated epithet family
            # (verified: all 1,631 em-dash occurrences map onto it) — apply
            # the hand map first so cast chips match the cards exactly
            rt = c.get("roleType")
            if isinstance(rt, str) and rt in ROLE_TYPE_MAP:
                c["roleType"] = ROLE_TYPE_MAP[rt]
                bump(f"{path}#characters.roleType.map")
            for col in ("role", "roleType", "want", "name"):
                cv = c.get(col)
                if isinstance(cv, str):
                    new = swap_emdash(cv)
                    if new != cv:
                        c[col] = new
                        bump(f"{path}#characters.{col}")
    json.loads(json.dumps(data, ensure_ascii=False))
    if not DRY:
        shutil.copy2(path, path + ".bak-unslop")
        with open(path, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
            f.write("\n")
    print(f"{'[dry] ' if DRY else ''}cleaned {path}")


def verify():
    """Idempotency check on disk: no swap-able dash remains in any target."""
    problems = []

    def check(s, where):
        if isinstance(s, str) and swap_emdash(s) != s:
            problems.append(where)
        elif isinstance(s, list):
            for i, x in enumerate(s):
                check(x, f"{where}[{i}]")
        elif isinstance(s, dict):
            for k, v in s.items():
                check(v, f"{where}.{k}")

    for path in (
        "scraper/data/backstories.json",
        "scraper/data/curated-profiles.json",
        "scraper/data/episodes/episodes-final.json",
        "scraper/data/episodes/episodes-template.json",
        "scraper/data/films.json",
    ):
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
        if "episodes" in data and isinstance(data.get("episodes"), list):
            for e in data["episodes"]:
                check(e.get("synopsis"), f"{path}#syn")
        elif "films" in data and isinstance(data.get("films"), list):
            for f in data["films"]:
                for col in ("logline", "premise"):
                    check(f.get(col), f"{path}#{col}")
                check(f.get("bible"), f"{path}#bible")
                for c in f.get("cast") or []:
                    check(c.get("note"), f"{path}#cast.note")
        elif isinstance(data, list):
            for t in data:
                check(t.get("logline"), f"{path}#log")
                for c in t.get("characters") or []:
                    for col in ("role", "roleType", "want", "name"):
                        check(c.get(col), f"{path}#c.{col}")
        else:
            for slug, p in data.items():
                if isinstance(p, dict):
                    for col in ("personality", "backstory", "proDescription", "roleType"):
                        v = p.get(col)
                        if isinstance(v, str) and swap_prose(v) != v:
                            problems.append(f"{path}#{slug}.{col}")
                    for h in p.get("storyHooks") or []:
                        if isinstance(h, str) and swap_emdash(h) != h:
                            problems.append(f"{path}#{slug}.hook")
    return problems


def clean_films(path):
    """films.json: { films: [{ logline, premise, bible: {...}, cast: [{note}] }] }"""
    with open(path, encoding="utf-8") as f:
        data = json.load(f)
    for film in data.get("films", []):
        for col in ("logline", "premise"):
            v = film.get(col)
            if isinstance(v, str):
                new = swap_emdash(v)
                if new != v:
                    film[col] = new
                    bump(f"{path}#{col}")
        bible = film.get("bible")
        if isinstance(bible, dict):
            new_bible = swap_json_obj(bible)
            if new_bible != bible:
                film["bible"] = new_bible
                bump(f"{path}#bible")
        for c in film.get("cast") or []:
            v = c.get("note")
            if isinstance(v, str):
                new = swap_emdash(v)
                if new != v:
                    c["note"] = new
                    bump(f"{path}#cast.note")
    json.loads(json.dumps(data, ensure_ascii=False))
    if not DRY:
        shutil.copy2(path, path + ".bak-unslop")
        with open(path, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
            f.write("\n")
    print(f"{'[dry] ' if DRY else ''}cleaned {path}")


def swap_json_obj(obj):
    """Recursively swap em dashes in every string of a JSON structure."""
    if isinstance(obj, str):
        return swap_emdash(obj)
    if isinstance(obj, list):
        return [swap_json_obj(x) for x in obj]
    if isinstance(obj, dict):
        return {k: swap_json_obj(v) for k, v in obj.items()}
    return obj


def main():
    clean_profile_files(["scraper/data/curated-profiles.json", "scraper/data/backstories.json"])
    clean_episode_final("scraper/data/episodes/episodes-final.json")
    clean_episode_template("scraper/data/episodes/episodes-template.json")
    clean_films("scraper/data/films.json")
    print(json.dumps(stats, indent=2))
    if DRY:
        print("(dry run — nothing written)")
        return
    problems = verify()
    if problems:
        print(f"LEFTOVER swap-able dashes: {len(problems)}")
        for p in problems[:10]:
            print("  ", p)
        sys.exit(1)
    print("OK — artifacts clean")


if __name__ == "__main__":
    main()
