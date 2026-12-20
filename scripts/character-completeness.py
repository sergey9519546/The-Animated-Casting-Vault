#!/usr/bin/env python3
"""Character completeness audit — per-field coverage across the vault.

The vault's own definition of a complete character (1,889 rows):
complete-by-design: backstory, narrative (story bible), fanScore, aliases,
alignment — these are 100% by pipeline guarantee, a gap here is a BUG.
depth-tiered: tropes, voiceCast, relationships, gallery, portraits —
coverage varies by design (monogram fallbacks are correct).
casting-pool: ~178 named DC guests carry no show links on purpose
(the matcher's wider pool; the source research has no appearances).

Usage:
  python3 scripts/character-completeness.py            # field summary
  python3 scripts/character-completeness.py --gaps 20  # top incomplete dossiers
  python3 scripts/character-completeness.py --slug batman-bruce-wayne
"""
import sqlite3
import sys

DB = "/home/z/my-project/db/custom.db"

# fields a "complete dossier" carries, weighted by visibility on the page
FIELDS = {
    "personality": 2, "powers": 1, "proDescription": 2, "storyHooks": 2,
    "tropes": 3, "voiceCast": 2, "relationships": 2, "imagePath": 2,
    "wikiUrl": 1, "gallery": 1, "roleType": 1,
}


def empty(v) -> bool:
    return v is None or (isinstance(v, str) and v in ("", "[]", "null"))


def main() -> int:
    args = sys.argv[1:]
    con = sqlite3.connect(f"file:{DB}?mode=ro", uri=True)
    cols = [r[1] for r in con.execute("PRAGMA table_info(Character)")]
    idx = {c: i for i, c in enumerate(cols)}
    rows = con.execute("SELECT * FROM Character WHERE roleClass != 'extra'").fetchall()

    if "--slug" in args:
        slug = args[args.index("--slug") + 1]
        r = next((x for x in rows if x[idx["slug"]] == slug), None)
        if not r:
            print(f"{slug}: not found (or an extra)")
            return 1
        print(f"{r[idx['name']]} ({slug}) — tier {r[idx['tier']]}")
        missing = [f for f in FIELDS if empty(r[idx[f]])]
        print("  missing:", ", ".join(missing) if missing else "nothing — complete")
        return 0

    named_n = len(rows)
    print(f"named characters: {named_n}\n")
    print(f"{'field':<15} {'missing':>8} {'coverage':>9}")
    for f in FIELDS:
        miss = sum(1 for r in rows if empty(r[idx[f]]))
        print(f"{f:<15} {miss:>8} {100 * (named_n - miss) / named_n:>8.1f}%")

    if "--gaps" in args:
        n = int(args[args.index("--gaps") + 1]) if args[args.index("--gaps") + 1].isdigit() else 20
        scored = []
        for r in rows:
            gaps = [f for f in FIELDS if empty(r[idx[f]])]
            weight = sum(FIELDS[f] for f in gaps)
            # prioritize prominent characters: tier main > recurring > guest
            tier_w = {"main": 3, "recurring": 2}.get(r[idx["tier"]], 1)
            scored.append((weight * tier_w, r[idx["name"]], r[idx["tier"]], gaps))
        scored.sort(reverse=True)
        print(f"\ntop {n} most-incomplete prominent dossiers:")
        for w, name, tier, gaps in scored[:n]:
            print(f"  [{tier}] {name}: {', '.join(gaps)}")
    con.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
