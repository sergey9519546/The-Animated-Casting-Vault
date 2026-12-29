#!/usr/bin/env python3
"""wikiurl-fill.py — fill missing wikiUrl via the Wikipedia API (NAREX-2).

The primary wiki source (fandom) sits behind a Cloudflare wall that blocked
further research. Wikipedia's API is open and needs no LLM quota, so it is
the alternative source: for every Character row whose wikiUrl is empty, search
Wikipedia, take the top hit when its title matches the character name (or an
alias), and append it as a source to scraper/data/wiki-data.json — the file
the boot sync reads (sync.ts: wikiUrl = primary wiki source page).

Run a sync afterwards (curl -X POST :3000/api/admin/pipeline -d
'{"job":"sync"}') to materialize the new URLs into the DB. JSON stays the
source of truth, so no JSON<->DB drift.

Conservative matching: only fill when the top-1 Wikipedia title, normalized,
equals the character name or one of its aliases — "Batman" lands correctly
while "Penguin's Goon #3" is skipped rather than mis-linked. Skipped
characters keep their empty wikiUrl (reported in the DONE line).

Resumable: progress lives in scraper/data/wikiurl-work/progress.json.

Usage:
  python3 scraper/wikiurl-fill.py             # full pass
  python3 scraper/wikiurl-fill.py --limit 5   # small test batch
  python3 scraper/wikiurl-fill.py --dry-run   # search but write nothing
"""
import json
import os
import re
import sqlite3
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DB_PATH = os.path.join(ROOT, "db/custom.db")
WIKI_DATA = os.path.join(ROOT, "scraper/data/wiki-data.json")
WORK_DIR = os.path.join(ROOT, "scraper/data/wikiurl-work")
PROGRESS = os.path.join(WORK_DIR, "progress.json")
API = "https://en.wikipedia.org/w/api.php"
UA = "VaultResearch/1.0 (animated-casting-vault research; contact: vault@proton.me)"
SLEEP = 2.5  # ~24 req/min — Wikimedia datacenter-IP throttling demands politeness


def norm(s):
    s = s.lower()
    s = re.sub(r"\(.*?\)", " ", s)      # drop parentheticals
    s = re.sub(r"[^a-z0-9]+", " ", s)
    return " ".join(s.split())


def wiki_search(name):
    params = {
        "action": "query", "list": "search", "srlimit": 3,
        "srsearch": name, "format": "json",
    }
    url = API + "?" + urllib.parse.urlencode(params)
    delay = 10
    for attempt in range(4):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=15) as r:
                data = json.loads(r.read().decode("utf-8"))
            hits = data.get("query", {}).get("search", [])
            if not hits:
                return None, None
            return hits[0].get("title"), (
                "https://en.wikipedia.org/wiki/"
                + urllib.parse.quote(hits[0]["title"].replace(" ", "_")))
        except urllib.error.HTTPError as e:
            if e.code in (403, 429) and attempt < 3:
                time.sleep(delay)
                delay *= 2
                continue
            raise
    return None, None


def main():
    args = sys.argv[1:]
    dry = "--dry-run" in args
    limit = 0
    if "--limit" in args:
        limit = int(args[args.index("--limit") + 1])
    os.makedirs(WORK_DIR, exist_ok=True)
    progress = {}
    if os.path.exists(PROGRESS):
        with open(PROGRESS, encoding="utf-8") as f:
            progress = json.load(f)
    with open(WIKI_DATA, encoding="utf-8") as f:
        wiki_data = json.load(f)
    db = sqlite3.connect(DB_PATH)
    db.row_factory = sqlite3.Row
    rows = db.execute(
        "select slug, name, aliases from Character "
        "where wikiUrl is null or wikiUrl = ''").fetchall()
    targets = [r for r in rows if r["slug"] not in progress]
    print(f"db-missing={len(rows)} already-progressed={len(progress)} "
          f"targets={len(targets)}", flush=True)
    if limit:
        targets = targets[:limit]
    filled = skipped = errors = 0
    for i, r in enumerate(targets):
        slug, name = r["slug"], (r["name"] or r["slug"])
        try:
            aliases = json.loads(r["aliases"] or "[]")
        except Exception:
            aliases = []
        try:
            title, url = wiki_search(name)
        except Exception as e:
            errors += 1
            print(f"ERR {slug}: {e}", flush=True)
            time.sleep(2)
            continue
        cands = {norm(name)} | {norm(a) for a in aliases if isinstance(a, str)}
        if title and norm(title) in cands:
            progress[slug] = {"url": url, "title": title, "matched": True}
            if not dry:
                entry = wiki_data.setdefault(slug, {"sources": []})
                entry["sources"] = [
                    s for s in entry.get("sources", [])
                    if s.get("site") != "en.wikipedia.org"]
                entry["sources"].append({
                    "source": "wikipedia", "site": "en.wikipedia.org",
                    "title": title, "url": url})
            filled += 1
        else:
            progress[slug] = {"url": None, "title": title, "matched": False}
            skipped += 1
        if not dry and i % 10 == 0:
            with open(PROGRESS + ".tmp", "w", encoding="utf-8") as f:
                json.dump(progress, f)
            os.replace(PROGRESS + ".tmp", PROGRESS)
        time.sleep(SLEEP)
    if not dry:
        with open(PROGRESS + ".tmp", "w", encoding="utf-8") as f:
            json.dump(progress, f)
        os.replace(PROGRESS + ".tmp", PROGRESS)
    if not dry and filled:
        with open(WIKI_DATA + ".tmp", "w", encoding="utf-8") as f:
            json.dump(wiki_data, f)
        os.replace(WIKI_DATA + ".tmp", WIKI_DATA)
    db.close()
    print(f"DONE: filled {filled}, skipped {skipped}, errors {errors}"
          f"{' (dry run — nothing written)' if dry else ''}", flush=True)


if __name__ == "__main__":
    main()
