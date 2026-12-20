#!/usr/bin/env python3
"""Enrich Episode.airDate from Wikipedia episode-list tables.

Born 2026-12-09: only 57/436 episodes carried an air date (the TVTropes
recaps that seeded btas). This fills the gaps from Wikipedia's episode
lists — a citable, on-the-record source matching the product's promise —
writing ONLY rows where airDate is NULL (existing TVTropes dates are
never overwritten).

Match strategy: normalized-title lookup within each show (wiki episode
tables are the source of truth for aired titles; season/episode numbers
differ between IMDb and Wikipedia orderings, titles do not). A small
alias map patches known retitles; the dry-run report surfaces any
remaining unmatched episodes for aliasing.

Usage:
  python3 scripts/airdates-enrich.py            # dry run (report only)
  python3 scripts/airdates-enrich.py --apply    # write to DB
"""
import html as html_mod
import json
import re
import sqlite3
import sys
import time
import urllib.parse
import urllib.request

DB = "/home/z/my-project/db/custom.db"
API = "https://en.wikipedia.org/w/api.php"
UA = "CastingVaultAirdates/1.0 (library enrichment; contact: dev@localhost)"

# (show key, [candidate page titles])
SHOWS = [
    ("btas", ["List of Batman: The Animated Series episodes"]),
    ("tnba", ["List of The New Batman Adventures episodes",
              "The New Batman Adventures"]),
    ("stas", ["List of Superman: The Animated Series episodes"]),
    ("jl", ["List of Justice League episodes"]),
    ("jlu", ["List of Justice League Unlimited episodes"]),
    ("beyond", ["List of Batman Beyond episodes"]),
    ("batman2004", ["List of The Batman episodes"]),
    ("spiderman", ["List of Spider-Man (1994 TV series) episodes"]),
]

# normalized-title fixes: DB title norm -> wiki title norm (per show)
ALIASES = {
    "jlu:kids stuff": "kid stuff",
    "batman2004:the rubberface of comedy": "the rubber face of comedy",
    "batman2004:fleurs de mal": "fleurs du mal",
    # "Fire & Ice" — the ampersand collapses to nothing in normalization
    "batman2004:fire and ice": "fire ice",
}

ROMAN = {"i": 1, "ii": 2, "iii": 3, "iv": 4, "v": 5}
WORDS = {"one": 1, "two": 2, "three": 3, "four": 4}


def norm_title(t: str) -> str:
    t = t.lower()
    t = re.sub(r"[\u2019']", "", t)
    t = re.sub(r"\bpart\s+([ivx]+)\b", lambda m: f"part {ROMAN.get(m.group(1), m.group(1))}", t)
    t = re.sub(r"\bpart\s+(one|two|three|four)\b", lambda m: f"part {WORDS[m.group(1)]}", t)
    t = re.sub(r"[^a-z0-9]+", " ", t)
    return t.strip()


def fetch_rows(show: str, candidates: list[str]):
    """Read the prefetched page cache (scraper/data/wiki-pages/<show>.json);
    fall back to a polite curl fetch (curl's UA passes Wikimedia's limiter,
    urllib's does not from this egress) when the cache is missing."""
    import os
    import subprocess
    cache = f"/home/z/my-project/scraper/data/wiki-pages/{show}.json"
    if not os.path.exists(cache):
        url = (f"{API}?action=parse&page={urllib.parse.quote(candidates[0])}"
               "&prop=text&format=json&formatversion=2&redirects=1")
        subprocess.run(["curl", "-s", "--max-time", "30", "-o", cache, url], check=True)
        time.sleep(3)
    d = json.load(open(cache))
    if "parse" not in d:
        return None
    html = d["parse"]["text"]
    rows = []
    for row in re.findall(r'<tr class="vevent[^"]*".*?</tr>', html, re.S):
        # drop ref markers and styling before flattening
        row = re.sub(r"<sup[^>]*>.*?</sup>", "", row, flags=re.S)
        row = re.sub(r"<style[^>]*>.*?</style>", "", row, flags=re.S)
        cells = [re.sub(r"<[^>]+>", " ", c) for c in re.findall(r"<t[hd][^>]*>(.*?)</t[hd]>", row, re.S)]
        cells = [re.sub(r"\s+", " ", html_mod.unescape(c).replace("\xa0", " ")).strip() for c in cells]
        if len(cells) < 3:
            continue
        m = re.search(r"(\d{4}-\d{2}-\d{2})", " ".join(cells))
        if not m:
            continue
        # the title is the first cell that isn't a plain integer (some tables
        # carry a "No. in season" column before it, some don't)
        title_cell = next((c for c in cells if not re.fullmatch(r"\d+", c)), cells[2])
        # quoted titles are authoritative — sidesteps CSS/anchor junk that
        # tag-stripping can leave behind in these tables
        q = re.search(r'"([^"\\]{2,})"', title_cell)
        if q:
            title_cell = q.group(1)
        rows.append((norm_title(title_cell), m.group(1), title_cell))
    # multi-date rows — some premieres/arc blocks are plain <tr> rows (no
    # vevent class) listing one date per part ("The Return of Hydro-Man"
    # → October 24 & 31, 1997). Collected separately, consulted last.
    multi = []
    for row in re.findall(r"<tr[^>]*>.*?</tr>", html, re.S):
        if 'class="vevent' in row:
            continue
        row = re.sub(r"<sup[^>]*>.*?</sup>", "", row, flags=re.S)
        row = re.sub(r"<style[^>]*>.*?</style>", "", row, flags=re.S)
        cells = [re.sub(r"<[^>]+>", " ", c) for c in re.findall(r"<t[hd][^>]*>(.*?)</t[hd]>", row, re.S)]
        cells = [re.sub(r"\s+", " ", html_mod.unescape(c).replace("\xa0", " ")).strip() for c in cells]
        if len(cells) < 2:
            continue
        dates = re.findall(r"(\d{4}-\d{2}-\d{2})", " ".join(cells))
        if not dates:
            continue
        title_cell = next((c for c in cells if not re.fullmatch(r"\d+", c)), cells[1])
        q = re.search(r'"([^"\\]{2,})"', title_cell)
        if q:
            title_cell = q.group(1)
        norm = norm_title(title_cell)
        if len(norm) < 3:
            continue
        multi.append((norm, dates, title_cell))
    return rows, multi


def iso_to_display(iso: str) -> str:
    y, mo, d = iso.split("-")
    months = ["January", "February", "March", "April", "May", "June", "July",
              "August", "September", "October", "November", "December"]
    return f"{months[int(mo) - 1]} {int(d)}, {y}"


def main() -> int:
    apply = "--apply" in sys.argv
    con = sqlite3.connect(DB, timeout=30)
    con.execute("PRAGMA busy_timeout = 30000")

    total_filled, total_missing = 0, 0
    updates = []
    for show, candidates in SHOWS:
        try:
            rows, multi = fetch_rows(show, candidates)
        except Exception as e:
            print(f"  [{show}] fetch failed: {e}")
            rows = None
        if not rows:
            print(f"[{show}] NO TABLE FOUND (tried {candidates})")
            continue
        by_multi = {}
        for norm, dates, raw in multi:
            by_multi.setdefault(norm, dates)
        by_norm = {}
        dup = set()
        for norm, iso, raw in rows:
            if norm in by_norm:
                dup.add(norm)
            by_norm[norm] = iso
        # subtitle index — wiki rows like "Chapter I: The Insidious Six" reduce
        # to their subtitle so IMDb's arc-prefixed titles can find them
        by_sub = {}
        for norm, iso, raw in rows:
            m = re.match(r"^chapter [ivxlcdm0-9]+ (.+)$", norm)
            if m and m.group(1) not in by_sub:
                by_sub[m.group(1)] = iso
        eps = con.execute(
            "SELECT id, season, episode, title FROM Episode WHERE show=? AND (airDate IS NULL OR airDate='')",
            (show,),
        ).fetchall()
        filled, unmatched = 0, []
        for eid, season, epno, title in eps:
            norm = norm_title(title)
            iso = by_norm.get(norm)
            # layered fallbacks, most specific first — each is a documented
            # naming convention difference between IMDb (our titles) and the
            # wiki episode lists, never a guess:
            # 1. manual aliases (retitles like "Kid Stuff")
            if not iso:
                iso = by_norm.get(ALIASES.get(f"{show}:{norm}", ""))
            # 2. multi-parters the wiki merges into one row ("The Last Son of
            #    Krypton" = one premiere block, three IMDb episodes): every
            #    part shares the block's original air date
            if not iso:
                base = re.sub(r"\bpart \d+\b", "", norm).strip()
                if base and base != norm:
                    iso = by_norm.get(base)
                # the part-stripped base can still carry a leading article
                # ("The Curse of the Kobra" → wiki "Curse of the Kobra")
                if not iso and base.startswith("the "):
                    iso = by_norm.get(base[4:])
            # 3. leading article ("The Curse of the Kobra" vs "Curse of the
            #    Kobra", "The Return of the Spider-Slayers")
            if not iso and norm.startswith("the "):
                iso = by_norm.get(norm[4:])
            # 4. story-arc chapter subtitles (Spider-Man's "Neogenic Nightmare
            #    Chapter 1: The Insidious Six" — the wiki lists bare subtitles)
            if not iso:
                sub = re.search(r"\bchapter \d+ (.+)$", norm)
                if sub:
                    s = sub.group(1).strip()
                    iso = by_norm.get(s) or by_sub.get(s)
                    # article drift both ways ("The Rocket Racer" vs "Rocket
                    # Racer", "Lizard King" vs "The Lizard King")
                    if not iso and s.startswith("the "):
                        iso = by_sub.get(s[4:])
                    if not iso:
                        iso = by_sub.get(f"the {s}")
                    # IMDb truncates long subtitles ("The Haunting of Mary Jane"
                    # vs the wiki's "... Mary Jane Watson") — unique prefix
                    if not iso:
                        hits = [v for k, v in by_sub.items() if k.startswith(s)]
                        if len(hits) == 1:
                            iso = hits[0]
            # 5. chapter -> part wording ("Six Forgotten Warriors Chapter 1"
            #    may be listed as "... Part 1" or as the bare arc title)
            if not iso:
                as_part = re.sub(r"\bchapter (\d+)\b", r"part \1", norm)
                if as_part != norm:
                    iso = by_norm.get(as_part)
                if not iso:
                    base = re.sub(r"\bchapter \d+\b", "", norm).strip()
                    if base:
                        iso = by_norm.get(base) or by_sub.get(base)
                        if not iso and base.startswith("the "):
                            iso = by_sub.get(base[4:])
            # 6. multi-date plain rows ("The Return of Hydro-Man" → one date
            #    per part): pick this episode's part date from the block
            if not iso:
                pm = re.search(r"\b(?:part|chapter) (\d+)\b", norm)
                base = re.sub(r"\b(?:part|chapter) \d+\b", "", norm).strip()
                for cand_norm in (norm, base, base[4:] if base.startswith("the ") else ""):
                    dates = by_multi.get(cand_norm)
                    if dates:
                        if pm and len(dates) > 1 and int(pm.group(1)) <= len(dates):
                            iso = dates[int(pm.group(1)) - 1]
                        else:
                            iso = dates[0]
                        break
            if iso:
                updates.append((iso_to_display(iso), eid))
                filled += 1
            else:
                unmatched.append(f"  s{season}e{epno} {title!r} (norm={norm!r})")
        print(f"[{show}]: {len(rows)} wiki rows, "
              f"{filled}/{len(eps)} missing dates matched, {len(dup)} dup titles")
        for u in unmatched:
            print(u)
        total_filled += filled
        total_missing += len(unmatched)
        time.sleep(0.5)  # API etiquette

    print(f"\nTOTAL: {total_filled} fillable, {total_missing} unmatched")
    if not apply:
        print("dry run — rerun with --apply to write")
        return 0
    # 1. the durable source: episodes-final.json is what the sync pipeline
    #    rebuilds the Episode table from (a boot-time sync wiped a DB-only
    #    write once) — the file must carry the dates or nothing survives
    path = "/home/z/my-project/scraper/data/episodes/episodes-final.json"
    data = json.load(open(path))
    by_id = {e["id"]: e for e in data["episodes"]}
    file_filled = 0
    for display, eid in updates:
        e = by_id.get(eid)
        if e is not None and not e.get("airDate"):
            e["airDate"] = display
            file_filled += 1
    with open(path, "w") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
        f.write("\n")
    print(f"episodes-final.json: {file_filled} dates written "
          f"({sum(1 for e in data['episodes'] if e.get('airDate'))}/436 dated)")
    # 2. the live DB, for immediate effect without a sync cycle
    with con:
        for display, eid in updates:
            con.execute("UPDATE Episode SET airDate=? WHERE id=? AND (airDate IS NULL OR airDate='')",
                        (display, eid))
    got = con.execute("SELECT count(*) FROM Episode WHERE airDate IS NOT NULL AND airDate != ''").fetchone()[0]
    print(f"applied; episodes with airDate now: {got}/436")
    return 0


if __name__ == "__main__":
    sys.exit(main())
