# The Animated Casting Vault

The DC Animated Universe (plus Spider-Man 1994), fully cross-referenced and castable: 1,891 characters with portraits and story bibles, 436 rated episodes with trope annotations, 776 voice actors — and the connections between them all.

A single-page casting desk for writers and tabletop groups: browse the vault, open a character dossier (personality, professional casting notes, shared stories, voice cast), check on-screen chemistry between co-stars, follow kinship story arcs across multi-part episodes, and save casting ledgers for your own projects in the Development Room.

## Stack

- Next.js 16 (App Router) + TypeScript 5
- Tailwind CSS 4 + shadcn/ui (New York) + Lucide icons
- Prisma ORM with SQLite (`db/custom.db`)
- Zustand (client state), TanStack Query (server state)
- z-ai-web-dev-sdk for LLM features (character chat, premise generation)

## Setup

```bash
bun install
bun run dev   # boots on :3000; the boot hook seeds db/custom.db from scraper/data/backstories.json
```

Prisma: `bun run db:push` regenerates the schema against SQLite.

## Repository layout

- `src/app` — the one-page app and its API routes (stats, characters, stories, chemistry, tropes, voice actors, picks, projects, ...)
- `src/components/library` — the vault UI (character grid, dossiers, casting drawer, story browser, trope codex, constellation, chemistry check, development room)
- `src/lib` — domain logic: casting matcher, stories engine, lexicon, constellation, boot-sync pipeline
- `prisma/schema.prisma` — data model (Character, Trope, Episode, Project)
- `scripts/` — data ops (personality fill worker, DB<->JSON reconcile, integrity-checked backups)
- `scraper/` — research pipeline code and the run-daemon supervisor that keeps background workers alive

## Data provenance and honest gaps

Character narratives, voice casts, episode data and trope annotations were researched from public sources (episode recaps, voice-actor databases, trope dictionaries) over multiple pipeline passes.

- Personality and professional casting descriptions are LLM-written per character, dual-written to the DB and `scraper/data/backstories.json`, and reconciled (0 drift at time of writing; a background worker finishes the last batch of background characters as quota allows).
- `wikiUrl` coverage is ~32% and non-empty tropes ~34% (2026-12-12): the primary wiki source (fandom) and TV Tropes both sit behind a Cloudflare wall that blocked further crawling. Mitigations shipped: `scraper/wikiurl-fill.py` links characters to Wikipedia articles through its open API (conservative title match), and `scraper/tropes-gap.py --offline` re-parses the 49 cached in-universe TV Tropes pages to recover researched trope lists that the first crawl never linked.
- 12 generic henchman groups share one short shared personality line (background goons; accepted compromise).
- Everything else ships in this repo: the large source JSONs (backstories, episodes, tropes, voice casts, narratives, fan ledgers), all 1,614 portraits, and the referenced gallery art travel as gzip+base64 shards under `data-shards/`, `avatar-shards/` and `gallery-shards/`, each SHA-256-manifested. See `RESTORE.md` for the one-command reassembly (`python3 tools/reassemble-data.py`). The SQLite DB binary also ships: `data-shards/custom.db.*.b64` is a consistent sqlite3-backup snapshot (gzip+base64, SHA-256 in `data-shards/manifest.json`). It is still derived — it rebuilds from the JSONs via the boot hook — and the sandbox holds scheduled integrity-checked backups (`scripts/db-backup.py`).
- Not in this repo: 22 portrait originals (1–6 MB studio scans; pushed as optimized ~350 KB re-encodes), the raw IMDb reference dumps (64 MB, already distilled into `episodes-final.json`), and ~3,100 unreferenced gallery files left over from the retired wiki-images crawl.

## License / ownership

Private research and backup copy. All characters and shows belong to their respective owners (DC Comics, Marvel, Warner Bros.).
