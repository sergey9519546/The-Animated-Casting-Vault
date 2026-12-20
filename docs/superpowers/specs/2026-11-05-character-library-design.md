# Character Library — "The Animated Casting Vault" Design

Date: 2026-11-05
Skill: superpowers-brainstorming (installed from ClawHub)
Status: Approved for implementation (user brief is self-contained; autonomous build)

## 1. Purpose

A production-ready character casting library for **story writers** (fanfic authors,
screenwriters, comic writers, TTRPG game masters) built from scraped BehindTheVoiceActors
data: **1,571 unique characters** across 8 animated shows + 2 franchise pages
(Batman: TAS, The New Batman Adventures, Batman Beyond, Superman: TAS, Spider-Man 1994,
Justice League, The Batman 2004, Justice League Unlimited, Batman franchise, DC Universe
franchise), deduplicated by civilian identity (e.g., Dick Grayson's Robin + Nightwing =
one character; 4 distinct Green Lanterns stay separate), with real web images and
wiki-grounded backstories + pro casting descriptions.

## 2. Clarifying questions (answered from user brief)

- **Who is it for?** Story writers choosing characters to include in their stories.
- **What must every character have?** Image, backstory (researched from show wikis),
  and a "pro description" tuned for casting decisions.
- **Scale?** ALL scraped characters (1,571), deduplicated, kids-show characters excluded
  from the franchise-page additions.
- **Tone?** "Extremely clever and thought out", "ultimate user friendly index and preview".

## 3. Approaches considered

**A. Pure client-side (static JSON, in-memory filter)**
- Pros: instant UX, no DB. Cons: no single source of truth; stack requirements call for
  Prisma; API-first; harder to extend.

**B. Full server-side rendering per page**
- Pros: classic. Cons: 1,571-item browsing with facets wants rich client interactivity;
  server round-trips on every filter tick feel slow.

**C. Hybrid: Prisma + cached API + rich client (CHOSEN)**
- SQLite (Prisma) is the source of truth, seeded/synced by the pipeline.
- API routes serve filtered/sorted lists from an in-memory cache (read-heavy, ~1.6k rows).
- Client (Zustand + TanStack-style hooks) does snappy faceted browsing, live search,
  character detail dialogs, and a persistent **Casting Desk** (localStorage).
- Trade-off accepted: cache invalidation is manual (sync endpoint) — fine for a curated
  dataset refreshed by the pipeline.

## 4. Information architecture

Single route `/` (per project constraints) with:

1. **Cinematic header/hero** — brand, live stats, global search, "Surprise me" random pick.
2. **Facet rail** — show (8 + franchise), franchise (DC/Marvel), alignment
   (hero/villain/antihero/neutral), role tier (main/recurring/guest), "multi-show only",
   "has image", sort (relevance/appearances/name/AZ), density toggle.
3. **Character grid** — image cards (portrait crop), name + primary alias, tier badge,
   alignment dot, show chips, VA snippet. Click → detail dialog.
4. **Detail dialog** — large image, full backstory, pro casting description ("Why cast
   them"), story hooks (3 plot seeds), personality, powers, per-show appearances with
   voice actors, folded variants, similar characters (same alignment+franchise+show).
5. **Casting Desk drawer** — pin characters, write per-story casting notes, reorder,
   copy/export a formatted "Story Bible" text block. Persisted in localStorage.
6. **Sticky footer** — sources & credits (BTVA data, web-sourced images, show-wiki
   backstories).

## 5. Data model (Prisma / SQLite)

Character: slug, name, aliases(JSON), franchise, tier, alignment, roleType, personality,
powers(JSON), backstory, proDescription, storyHooks(JSON), shows(JSON with per-show
sections + VAs), variants(JSON), voiceActors(JSON), incarnations, imagePath, hasImage,
searchText. Indexes: tier, alignment, franchise, hasImage.

## 6. Content pipeline (runs inside the dev server — background orphans are reaped)

- **images worker**: paced Z.ai image-search (2 workers, 3s global gap, 429 cooldown),
  scores candidates (portrait/square, size, source quality, no reuse), downloads to
  `public/characters/{slug}.jpg`, manifest with resume.
- **backstories worker**: batched LLM generation (18-20 chars/call) grounded in show
  bibles distilled from the shows' wikis (DCAU wiki / show knowledge); strict JSON
  output; validation + retry + template fallback; ~45 flagship characters hand-written.
- **sync worker**: characters-merged.json + images manifest + backstories JSON → Prisma.

## 7. API

- `GET /api/characters` — filters: q, show, franchise, alignment, tier, multiShow,
  hasImage, sort, page, pageSize; returns cards + facets + totals from cache.
- `GET /api/characters/[slug]` — full detail + similar characters.
- `GET /api/stats` — library stats for hero.
- `POST /api/admin/pipeline` — trigger/status for pipeline jobs (images|backstories|sync).
  Internal (not surfaced in UI).

## 8. UI design language

Dark cinematic "animation archive" — deep zinc/stone surfaces, **amber/gold accent**
(BTAS art-deco vibe; no blue/indigo per styling rules), Inter/system typography,
subtle framer-motion transitions, custom scrollbars for long lists, responsive
mobile-first (cards 2-col mobile → 5-col xl), 44px touch targets, sticky footer with
safe-area insets, light/dark via next-themes (dark default).

## 9. Error handling & quality

- Missing image → styled monogram fallback (initials on franchise-tinted gradient).
- Missing backstory → brief auto-descriptor from show context (never blank).
- Pipeline resume-safe; API caches rebuilt on sync; client optimistic UI with toasts.
- Post-launch: agent-browser E2E verification (load, search, filter, detail, casting
  desk, responsive + footer checks).

## 10. Out of scope (YAGNI)

Auth/accounts, social features, image AI generation, TTS previews, episode-level data.
