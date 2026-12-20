#!/usr/bin/env python3
"""Data audit: coverage, images, backstories, duplicates."""
import sqlite3, json, os, collections, statistics, re

DB = "/home/z/my-project/db/custom.db"
con = sqlite3.connect(DB)
con.row_factory = sqlite3.Row
cur = con.cursor()

print("=" * 70)
print("1. SCHEMA")
cols = [r[1] for r in cur.execute("PRAGMA table_info(Character)").fetchall()]
print("columns:", cols)
tables = [r[0] for r in cur.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()]
print("tables:", tables)

total = cur.execute("SELECT COUNT(*) FROM Character").fetchone()[0]
print(f"\nTOTAL characters: {total}")

def cnt(where=""):
    return cur.execute(f"SELECT COUNT(*) FROM Character {where}").fetchone()[0]

print("\n2. COVERAGE")
for col in ["backstory", "proDescription", "imageUrl", "hasImage"]:
    if col in cols:
        try:
            nonnull = cnt(f"WHERE {col} IS NOT NULL AND TRIM(CAST({col} AS TEXT)) != ''")
            print(f"  {col}: {nonnull}/{total} non-empty")
        except sqlite3.OperationalError as e:
            print(f"  {col}: ERR {e}")

# series/source distribution
for col in cols:
    if col.lower() in ("series", "source", "show", "franchise", "universe"):
        print(f"\n  distribution by {col}:")
        for row in cur.execute(f"SELECT {col}, COUNT(*) c FROM Character GROUP BY {col} ORDER BY c DESC LIMIT 30").fetchall():
            print(f"    {row[0]}: {row[1]}")

print("\n3. BACKSTORY QUALITY")
if "backstory" in cols:
    lens = [r[0] for r in cur.execute("SELECT LENGTH(backstory) FROM Character WHERE backstory IS NOT NULL AND TRIM(backstory)!=''").fetchall()]
    if lens:
        lens.sort()
        print(f"  n={len(lens)}, min={lens[0]}, p25={lens[len(lens)//4]}, median={lens[len(lens)//2]}, p75={lens[3*len(lens)//4]}, max={lens[-1]}")
        short = cur.execute("SELECT name, franchise, LENGTH(backstory) FROM Character WHERE backstory IS NOT NULL AND TRIM(backstory)!='' AND LENGTH(backstory)<200 LIMIT 10").fetchall()
        if short:
            print("  suspiciously short backstories (sample):")
            for r in short: print(f"    {r[0]} ({r[1]}): {r[2]} chars")
    missing = cnt("WHERE backstory IS NULL OR TRIM(backstory)=''")
    print(f"  missing backstory: {missing}")

print("\n4. IMAGES")
img_dir_candidates = [
    "/home/z/my-project/public/characters",
    "/home/z/my-project/public/images",
    "/home/z/my-project/public/img",
    "/home/z/my-project/scraper/data/images",
    "/home/z/my-project/public",
]
img_dirs = [d for d in img_dir_candidates if os.path.isdir(d)]
print("  image dirs found:", img_dirs)
if "imagePath" in cols:
    rows = cur.execute("SELECT imagePath, COUNT(*) c FROM Character WHERE imagePath IS NOT NULL AND imagePath!='' GROUP BY imagePath ORDER BY c DESC LIMIT 10").fetchall()
    dupe_urls = [r for r in rows if r[1] > 1]
    print(f"  distinct imagePath values: {cur.execute('SELECT COUNT(DISTINCT imagePath) FROM Character WHERE imagePath IS NOT NULL AND imagePath!=""').fetchone()[0]}")
    print(f"  imagePath shared by >1 character (top): {[(r[0][:80], r[1]) for r in dupe_urls[:5]]}")
    pat = collections.Counter()
    for (u,) in cur.execute("SELECT imagePath FROM Character WHERE imagePath IS NOT NULL AND imagePath!='' LIMIT 2000").fetchall():
        m = re.match(r"^[a-z]+://([^/]+)", u or "")
        pat[m.group(1) if m else ("local:" + str(u)[:30])] += 1
    print("  imagePath host distribution (sample):", pat.most_common(8))
    nulls = cnt("WHERE imagePath IS NULL OR imagePath=''")
    print(f"  imagePath empty: {nulls}/{total}")
if "hasImage" in cols:
    print(f"  hasImage values: {cur.execute('SELECT hasImage, COUNT(*) FROM Character GROUP BY hasImage').fetchall()}")

print("\n5. DUPLICATES")
if "name" in cols:
    series_col = "franchise"
    rows = cur.execute(f"SELECT name, {series_col}, COUNT(*) c FROM Character GROUP BY LOWER(TRIM(name)), {series_col} HAVING c>1 ORDER BY c DESC LIMIT 15").fetchall()
    print(f"  same name+{series_col} groups: {len(rows)} (top): {[(r[0], r[1], r[2]) for r in rows[:8]]}")
    rows2 = cur.execute("SELECT name, COUNT(*) c FROM Character GROUP BY LOWER(TRIM(name)) HAVING c>1 ORDER BY c DESC LIMIT 15").fetchall()
    print(f"  same name across franchise groups: {len(rows2)} (top): {[(r[0], r[1]) for r in rows2[:8]]}")
    # slug dupes
    rows3 = cur.execute("SELECT slug, COUNT(*) c FROM Character GROUP BY slug HAVING c>1 ORDER BY c DESC LIMIT 10").fetchall()
    print(f"  duplicate slugs: {len(rows3)}: {[(r[0], r[1]) for r in rows3[:5]]}")

print("\n6. SAMPLE ROWS")
selp = ", ".join([c for c in ["id","name","franchise","slug","imagePath","hasImage","curated","LENGTH(backstory)","LENGTH(proDescription)"] if c in cols or "LENGTH" in c])
for r in cur.execute(f"SELECT {selp} FROM Character LIMIT 5").fetchall():
    print(" ", dict(r))

print("\n7. NAME QUALITY")
weird = cur.execute("SELECT name FROM Character WHERE name IS NULL OR TRIM(name)='' OR LENGTH(name)<2 LIMIT 10").fetchall()
print("  empty/short names:", [r[0] for r in weird])
html = cur.execute("SELECT COUNT(*) FROM Character WHERE backstory LIKE '%<%' OR proDescription LIKE '%<%'").fetchone()[0]
print("  rows with '<' in text (possible HTML):", html)
ph = cur.execute("SELECT COUNT(*) FROM Character WHERE backstory LIKE '%TODO%' OR backstory LIKE '%XXX%' OR backstory LIKE '%【%'").fetchone()[0]
print("  rows with placeholder markers:", ph)
