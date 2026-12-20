#!/usr/bin/env python3
"""
atlas-import.py — merge the Trope Atlas research corpus into the Trope table.

Source: upload/atlas_payload.json (extracted from upload/Trope_Atlas.html)
  tropes : [slug, name, category, source, score, cc, rc, wc, hasd, inc, inl, ine, tier, rel]
  desc   : slug -> definition text (26,182)
  exp    : slug -> full source text (510)
  alts   : slug -> [{source, text}] (506)
  cats   : slug -> index memberships string (26,593)
  media  : slug -> media scope (253)
  fn     : slug -> narrative function (7)
  cls    : slug -> [page-role, note] (477)
  notes  : slug -> research note (18)
  rels   : slug -> [[dst, type, inter, conf, proof, ev]] (417)
  works  : slug -> [[work, note]] (503)

Merge rules ( NOTHING curated is overwritten ):
  - existing rows keep title / laconic / url / usage; description is filled
    ONLY when NULL; category + atlasData are added
  - atlas-only tropes are INSERTed as dictionary-only entries (usage 0) —
    the codex's default minUsage>=1 view stays identical, while the
    "All entries" filter reveals the full 32.5k encyclopedia
  - key normalization matches the app's tropeTitleNorm (NFKD-deaccent +
    lowercase + strip non-alnum)

Run:  python3 scraper/atlas-import.py   (idempotent — re-running only refreshes
category/atlasData and fills still-missing descriptions)
"""
import json
import re
import sqlite3
import sys
import unicodedata

ROOT = "/home/z/my-project"
DB = f"{ROOT}/db/custom.db"
PAYLOAD = f"{ROOT}/upload/atlas_payload.json"


def norm(v: str) -> str:
    """Must match the app's tropeTitleNorm."""
    v = unicodedata.normalize("NFKD", v)
    v = "".join(ch for ch in v if not unicodedata.combining(ch))
    v = v.lower()
    return re.sub(r"[^a-z0-9]", "", v)


def main() -> None:
    print("loading atlas payload ...")
    with open(PAYLOAD, encoding="utf-8") as f:
        P = json.load(f)

    tropes, desc, exp = P["tropes"], P.get("desc", {}), P.get("exp", {})
    alts, cats, media = P.get("alts", {}), P.get("cats", {}), P.get("media", {})
    fn, cls, notes = P.get("fn", {}), P.get("cls", {}), P.get("notes", {})
    rels, works = P.get("rels", {}), P.get("works", {})
    print(f"  atlas tropes: {len(tropes):,} · desc {len(desc):,} · rels {len(rels):,} · works {len(works):,}")

    # ---- build the atlas side, deduped by normalized key (prefer rows with
    # a description when two slugs collapse to the same key)
    by_key: dict[str, dict] = {}
    dupes = 0
    for t in tropes:
        slug, name, category, source, score = t[0], t[1], t[2], t[3], t[4]
        tier = t[12] if len(t) > 12 else None
        k = norm(slug) or norm(name)
        if not k:
            continue
        row = {
            "key": k,
            "title": name,
            "slug": slug,
            "category": category or None,
            "desc": desc.get(slug),
            "exp": exp.get(slug),
            "alts": alts.get(slug),
            "cats": cats.get(slug),
            "media": media.get(slug),
            "fn": fn.get(slug),
            "cls": cls.get(slug),
            "note": notes.get(slug),
            "rels": rels.get(slug),
            "works": works.get(slug),
            "source": source,
            "score": score,
            "tier": tier,
        }
        prev = by_key.get(k)
        if prev is None or (not prev["desc"] and row["desc"]):
            if prev is not None:
                dupes += 1
            by_key[k] = row
        else:
            dupes += 1
    print(f"  deduped atlas entries: {len(by_key):,} ({dupes} key collisions resolved)")

    # ---- measure what we are about to store
    desc_bytes = sum(len(r["desc"] or "") for r in by_key.values())
    exp_bytes = sum(len(r["exp"] or "") for r in by_key.values())
    print(f"  description text: {desc_bytes/1e6:.1f} MB · full source text: {exp_bytes/1e6:.1f} MB")

    def atlas_json(r: dict) -> str | None:
        parts = {}
        if r["cats"]:
            parts["cats"] = r["cats"]
        if r["media"]:
            parts["media"] = r["media"]
        if r["rels"]:
            # [dst, type, confidence, proof] — drop the intermediate flag and
            # keep the cue sentence when present
            parts["rels"] = [
                [e[0], e[1], e[3], e[4]] + ([e[5]] if len(e) > 5 and e[5] else [])
                for e in r["rels"][:30]
            ]
        if r["works"]:
            parts["works"] = r["works"][:40]
        if r["alts"]:
            parts["alts"] = [{"s": a.get("source"), "t": a.get("text")} for a in r["alts"][:4]]
        if r["exp"]:
            parts["exp"] = r["exp"]
        if r["fn"]:
            parts["fn"] = r["fn"]
        if r["cls"]:
            parts["cls"] = r["cls"]
        if r["note"]:
            parts["note"] = r["note"]
        if r["source"]:
            parts["src"] = r["source"]
        if isinstance(r["score"], int) and r["score"] > 0:
            parts["score"] = r["score"]
        return json.dumps(parts, ensure_ascii=False) if parts else None

    # ---- open the DB and read existing rows
    con = sqlite3.connect(DB)
    cur = con.cursor()
    cur.execute("SELECT key, title, description FROM Trope")
    existing = {row[0]: {"title": row[1], "desc": row[2]} for row in cur.fetchall()}
    print(f"  existing trope rows: {len(existing):,}")

    updates, inserts = [], []
    filled_desc = 0
    for k, r in by_key.items():
        aj = atlas_json(r)
        ex = existing.get(k)
        if ex is not None:
            new_desc = ex["desc"] or r["desc"]
            if not ex["desc"] and r["desc"]:
                filled_desc += 1
            updates.append((
                r["category"],
                aj,
                1 if new_desc else 0,
                new_desc,
                k,
            ))
        else:
            inserts.append((
                k,
                r["title"],
                None,  # laconic — atlas has none; the scrape keeps ownership
                r["desc"],
                f"https://tvtropes.org/pmwiki/pmwiki.php/Main/{r['slug']}",
                0,
                1 if r["desc"] else 0,
                r["category"],
                aj,
            ))

    print(f"  matched (update): {len(updates):,} — descriptions filled on {filled_desc}")
    print(f"  atlas-only (insert): {len(inserts):,}")

    con.execute("BEGIN")
    cur.executemany(
        "UPDATE Trope SET category=?, atlasData=?, hasDesc=?, description=? WHERE key=?",
        updates,
    )
    cur.executemany(
        "INSERT OR IGNORE INTO Trope (key, title, laconic, description, url, usage, hasDesc, category, atlasData) "
        "VALUES (?,?,?,?,?,?,?,?,?)",
        inserts,
    )
    con.commit()

    cur.execute("SELECT COUNT(*), SUM(hasDesc) FROM Trope")
    total, with_desc = cur.fetchone()
    cur.execute("SELECT COUNT(*) FROM Trope WHERE category IS NOT NULL")
    with_cat = cur.fetchone()[0]
    cur.execute("SELECT COUNT(*) FROM Trope WHERE atlasData IS NOT NULL")
    with_atlas = cur.fetchone()[0]
    con.close()
    print(f"DONE — Trope table: {total:,} rows · {with_desc:,} with text · {with_cat:,} categorized · {with_atlas:,} with atlas data")


if __name__ == "__main__":
    sys.exit(main())
