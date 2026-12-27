#!/usr/bin/env python3
"""Restore the DB-only layers into db/custom.db from the scraper/data exports.

The container recycle can land a custom.db with the auth tables only (the
2026-12-26 incident: Character/Episode/Trope gone, .env rewritten). The boot
sync (src/lib/pipeline/sync.ts) rebuilds Character rows from the source
JSONs, but three layers live ONLY in the DB and one table has no importer
at all:

  Episode            <- scraper/data/episodes/episodes-final.json (the whole
                        story archive; stats/stories/ledger/brain all read
                        db.episode and there is no other writer)
  Trope              <- scraper/data/tropes-dict.json (the dictionary; usage
                        recomputed from live carries + episode plays, the
                        same blended number scripts/import-missing-tropes.ts
                        maintains)
  Character.fanScore   <- scraper/data/fan-export.json (raw fanData string)
  Character.fanData
  Character.narrative  <- scraper/data/narratives-export.json (raw string)
  Character.relationships <- scraper/data/relationships.json
  Character.voiceCast    <- scraper/data/voice-cast.json

Existing non-empty DB values always win (gap-FILL, never overwrite), so the
script is idempotent and safe to run after every boot sync.

Follow-up, 2026-12-27: this script does NOT restore Trope.category /
Trope.atlasData (the Trope Atlas research merge). Those come from
  python3 scraper/atlas-import.py
which reads upload/atlas_payload.json — the 32MB research corpus IS present
in this sandbox (verified present and valid: 32,571 tropes, 26,182
definitions, 26,593 category memberships, 417 typed relations). The earlier
"sandbox no longer has it" claim was wrong — the payload had been
missed during the 2026-12-26 incident response, not lost; it survived the
container recycle. The import is idempotent and curation-safe (existing
title/laconic/url/usage and any existing description are never overwritten);
after it, the codex's category lens and each entry's Atlas research panel
come back. Run it right after this script whenever a recycle wipes the DB.

Usage: python3 scripts/restore-db-layers.py
"""
import json
import os
import sqlite3
import unicodedata

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DB_PATH = os.path.join(ROOT, "db", "custom.db")
DATA = os.path.join(ROOT, "scraper", "data")


def norm_key(s: str) -> str:
    """Same ladder as lib/brain.ts normKey — ASCII-folded alnum."""
    s = unicodedata.normalize("NFKD", s)
    s = "".join(ch for ch in s if not unicodedata.combining(ch))
    return "".join(ch for ch in s.lower() if ch.isalnum())


def load(name):
    with open(os.path.join(DATA, name), encoding="utf-8") as f:
        return json.load(f)


def main():
    if not os.path.exists(DB_PATH):
        raise SystemExit(f"no db at {DB_PATH}")
    db = sqlite3.connect(DB_PATH)
    cur = db.cursor()

    # ---- Episode ----------------------------------------------------------
    ep_payload = load("episodes/episodes-final.json")
    eps = ep_payload if isinstance(ep_payload, list) else next(iter(ep_payload.values()))
    have_eps = cur.execute("SELECT count(*) FROM Episode").fetchone()[0]
    if have_eps == 0:
        n = 0
        for e in eps:
            cur.execute(
                "INSERT OR IGNORE INTO Episode "
                "(id, show, season, episode, title, rating, votes, airDate, "
                " synopsis, synopsisSource, logline, tone, tropes, guests, characters) "
                "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (
                    e["id"], e["show"], int(e["season"]), int(e["episode"]),
                    e["title"], float(e.get("rating") or 0), int(e.get("votes") or 0),
                    e.get("airDate"), e.get("synopsis"), e.get("synopsisSource") or "imported",
                    e.get("logline"), json.dumps(e.get("tone") or []),
                    json.dumps(e.get("tropes") or []), json.dumps(e.get("guests") or []),
                    json.dumps(e.get("characters") or []),
                ),
            )
            n += cur.rowcount
        print(f"Episode: inserted {n} of {len(eps)}")
    else:
        print(f"Episode: {have_eps} already present — skipped")

    # ---- Trope dictionary ---------------------------------------------------
    tropes = load("tropes-dict.json")
    have_tropes = cur.execute("SELECT count(*) FROM Trope").fetchone()[0]
    if have_tropes == 0:
        by_norm = {}
        for key, t in tropes.items():
            by_norm.setdefault(norm_key(key), key)
            by_norm.setdefault(norm_key(t.get("title") or ""), key)

        def resolve(raw):
            if raw in tropes:
                return raw
            return by_norm.get(norm_key(str(raw or "")))

        usage = {}
        for (tropes_json,) in cur.execute("SELECT tropes FROM Character"):
            try:
                carried = json.loads(tropes_json or "[]")
            except Exception:
                continue
            seen = set()
            for raw in carried:
                k = resolve(raw)
                if k and k not in seen:
                    seen.add(k)
                    usage[k] = usage.get(k, 0) + 1
        for (tropes_json,) in cur.execute("SELECT tropes FROM Episode"):
            try:
                played = json.loads(tropes_json or "[]")
            except Exception:
                continue
            seen = set()
            for raw in played:
                k = resolve(raw)
                if k and k not in seen:
                    seen.add(k)
                    usage[k] = usage.get(k, 0) + 1

        rows = []
        for key, t in tropes.items():
            desc = t.get("description") or None
            rows.append((
                key, t.get("title") or key, t.get("laconic"), desc,
                t.get("url") or "", usage.get(key, 0), 1 if desc else 0,
            ))
        cur.executemany(
            "INSERT OR IGNORE INTO Trope (key, title, laconic, description, url, usage, hasDesc) "
            "VALUES (?,?,?,?,?,?,?)",
            rows,
        )
        print(f"Trope: inserted {len(rows)} dictionary entries "
              f"({sum(1 for r in rows if r[6])} with write-ups); usage recomputed")
    else:
        print(f"Trope: {have_tropes} already present — skipped")

    # ---- Character DB-only columns (gap-fill; existing values win) ----------
    fan = load("fan-export.json")
    narratives = load("narratives-export.json")
    relationships = load("relationships.json")
    voice_cast = load("voice-cast.json")

    filled = {"fanScore": 0, "narrative": 0, "relationships": 0, "voiceCast": 0}
    for slug, fan_score, narrative, rel_json, vc_json in cur.execute(
        "SELECT slug, fanScore, narrative, relationships, voiceCast FROM Character"
    ).fetchall():
        if slug in fan and not (fan_score or 0):
            cur.execute(
                "UPDATE Character SET fanScore=?, fanData=? WHERE slug=?",
                (fan[slug]["fanScore"], fan[slug]["fanData"], slug),
            )
            filled["fanScore"] += 1
        if slug in narratives and not (narrative or "").strip():
            cur.execute(
                "UPDATE Character SET narrative=? WHERE slug=?", (narratives[slug], slug)
            )
            filled["narrative"] += 1
        if slug in relationships and not (rel_json or "[]").strip("[] \n"):
            cur.execute(
                "UPDATE Character SET relationships=? WHERE slug=?",
                (json.dumps(relationships[slug], ensure_ascii=False), slug),
            )
            filled["relationships"] += 1
        if slug in voice_cast and (vc_json or "null").strip() in ("", "null"):
            cur.execute(
                "UPDATE Character SET voiceCast=? WHERE slug=?",
                (json.dumps(voice_cast[slug], ensure_ascii=False), slug),
            )
            filled["voiceCast"] += 1

    db.commit()
    print(
        "Character gap-fill: fanScore {fanScore}, narrative {narrative}, "
        "relationships {relationships}, voiceCast {voiceCast}".format(**filled)
    )
    for name, q in [
        ("Character", "SELECT count(*) FROM Character"),
        ("Episode", "SELECT count(*) FROM Episode"),
        ("Trope", "SELECT count(*) FROM Trope"),
    ]:
        print(f"{name}: {cur.execute(q).fetchone()[0]} rows")
    db.close()


if __name__ == "__main__":
    main()
