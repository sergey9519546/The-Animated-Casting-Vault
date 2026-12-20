#!/usr/bin/env python3
"""Deep audit part 2: fields, dupes, shows, images on disk."""
import sqlite3, json, os, collections

DB = "/home/z/my-project/db/custom.db"
con = sqlite3.connect(DB)
con.row_factory = sqlite3.Row
cur = con.cursor()

print("=== FIELD COVERAGE (non-empty) ===")
cols = [r[1] for r in cur.execute("PRAGMA table_info(Character)").fetchall()]
total = cur.execute("SELECT COUNT(*) FROM Character").fetchone()[0]
text_cols = ["aliases","tier","alignment","roleType","personality","powers","storyHooks","shows","variants","voiceActors","incarnations","searchText","imagePath"]
for c in text_cols:
    if c in cols:
        n = cur.execute(f"SELECT COUNT(*) FROM Character WHERE {c} IS NOT NULL AND TRIM({c})!=''").fetchone()[0]
        print(f"  {c}: {n}/{total}")
    else:
        print(f"  {c}: MISSING COLUMN")

print("\n=== SAMPLE FIELD VALUES (one rich row) ===")
r = cur.execute("SELECT * FROM Character WHERE slug='joker'").fetchone()
if r:
    for k in ["name","aliases","franchise","tier","alignment","roleType","personality","powers","storyHooks","shows","variants","voiceActors","incarnations"]:
        v = r[k]
        print(f"  {k}: {str(v)[:300]}")

print("\n=== TIER / ALIGNMENT / ROLE distributions ===")
for c in ["tier","alignment","roleType","curated"]:
    if c in cols:
        rows = cur.execute(f"SELECT COALESCE({c},'∅'), COUNT(*) FROM Character GROUP BY {c} ORDER BY COUNT(*) DESC LIMIT 12").fetchall()
        print(f"  {c}: {[(row[0], row[1]) for row in rows]}")

print("\n=== SHOWS coverage ===")
# shows appears to be JSON
rows = cur.execute("SELECT name, shows FROM Character WHERE shows IS NOT NULL AND shows!='' LIMIT 3").fetchall()
for r in rows:
    print(f"  {r['name']}: shows={str(r['shows'])[:200]}")
n_shows = cur.execute("SELECT COUNT(*) FROM Character WHERE shows IS NOT NULL AND TRIM(shows)!=''").fetchone()[0]
print(f"  characters with shows data: {n_shows}/{total}")

print("\n=== DUPLICATE GROUPS DETAIL ===")
for (nm,) in cur.execute("""SELECT LOWER(TRIM(name)) FROM Character GROUP BY LOWER(TRIM(name)) HAVING COUNT(*)>1""").fetchall():
    rows = cur.execute("SELECT slug, name, shows, tier, alignment, roleType, imagePath FROM Character WHERE LOWER(TRIM(name))=? ", (nm,)).fetchall()
    print(f"  -- {nm} x{len(rows)}")
    for r in rows:
        print(f"     {r['slug']} | shows={str(r['shows'])[:120]} | {r['tier']}/{r['alignment']}/{r['roleType']} | img={r['imagePath']}")

print("\n=== IMAGE FILES ON DISK ===")
d = "/home/z/my-project/public/characters"
files = os.listdir(d) if os.path.isdir(d) else []
print(f"  public/characters: {len(files)} files")
sizes = [os.path.getsize(os.path.join(d,f)) for f in files]
if sizes:
    sizes.sort()
    print(f"  size: min={sizes[0]}, median={sizes[len(sizes)//2]}, max={sizes[-1]}")
    tiny = [f for f,s in zip([os.listdir(d)], sizes)]
db_paths = set(r[0] for r in cur.execute("SELECT imagePath FROM Character WHERE imagePath IS NOT NULL AND imagePath!=''").fetchall())
on_disk = set("/characters/"+f for f in files)
print(f"  DB imagePaths: {len(db_paths)}, on disk: {len(on_disk)}")
missing_on_disk = sorted(db_paths - on_disk)
print(f"  DB paths missing on disk: {len(missing_on_disk)}: {missing_on_disk[:5]}")
orphan_disk = sorted(on_disk - db_paths)
print(f"  disk files not in DB: {len(orphan_disk)}: {orphan_disk[:5]}")

# check scraper working storage for images
for cand in ["/home/z/my-project/scraper/data/images", "/home/z/my-project/scraper/data"]:
    if os.path.isdir(cand):
        entries = os.listdir(cand)
        print(f"  {cand}: {len(entries)} entries; sample: {entries[:8]}")

print("\n=== BAD IMAGE EXTENSIONS ===")
bad = cur.execute("SELECT slug, imagePath FROM Character WHERE imagePath IS NOT NULL AND imagePath!='' AND imagePath NOT LIKE '%.jpg' AND imagePath NOT LIKE '%.png' AND imagePath NOT LIKE '%.jpeg' AND imagePath NOT LIKE '%.webp'").fetchall()
print(f"  count: {len(bad)}: {[(r[0], r[1]) for r in bad[:5]]}")

print("\n=== BACKSTORY SPOT SAMPLES ===")
for slug in ["batman-bruce-wayne","joker"]:
    r = cur.execute("SELECT name, backstory, proDescription, storyHooks FROM Character WHERE slug=?", (slug,)).fetchone()
    if r:
        print(f"  --- {r['name']} ---")
        print(f"  backstory: {r['backstory'][:500]}")
        print(f"  proDescription: {str(r['proDescription'])[:300]}")
        print(f"  storyHooks: {str(r['storyHooks'])[:250]}")

print("\n=== PERSONALITY/POWERS/STORYHOOKS emptiness among non-curated ===")
n = cur.execute("SELECT COUNT(*) FROM Character WHERE curated=0").fetchone()[0]
for c in ["personality","powers","storyHooks"]:
    m = cur.execute(f"SELECT COUNT(*) FROM Character WHERE curated=0 AND ({c} IS NULL OR TRIM({c})='')").fetchone()[0]
    print(f"  curated=0 ({n} rows): {c} empty: {m}")
