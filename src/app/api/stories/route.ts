import { NextResponse } from 'next/server';
import { existsSync, readFileSync } from 'fs';
import path from 'path';
import { db } from '@/lib/db';
import { ensureCache } from '@/lib/character-cache';
import { getCachedStories, setCachedStories, storiesGeneration } from '@/lib/stories-cache';
import { SHOW_META } from '@/lib/types';
import type { EpisodeRecord, EpisodeShowRollup, FilmRecord, FilmBible, ShowBible } from '@/lib/types';

export const dynamic = 'force-dynamic';

/** Per-row JSON guard — one malformed Episode column (tropes/tone/…)
 *  must degrade that one row's field, never take the whole archive down
 *  with it (the 436-row payload is one bad cell away from a 503). */
function safeArr<T>(v: string | null | undefined): T[] {
  try {
    const p = JSON.parse(v || '[]');
    return Array.isArray(p) ? (p as T[]) : [];
  } catch {
    return [];
  }
}

const STORY_ORDER = ['btas', 'tnba', 'beyond', 'stas', 'jl', 'jlu', 'batman2004', 'spiderman'];

// per-process cache lives in lib/stories-cache (TTL + sync invalidation)
// so a fresh pipeline run is visible immediately, not after the TTL

function tropeKey(title: string): string {
  // deaccent-transliterate — must agree with sync's tropeNorm so fallback
  // keys ('Doppelganger Link' ↔ 'Doppelgänger Link') resolve to the same row
  return title.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

// ---- hand-maintained JSON normalization (show-bibles.json / films.json) ----
// Both files are research documents edited by hand, and the bible dialog
// renders their fields unguarded (.length on themes/seasonArcs/acts, every
// string raw) — a malformed hand-edit must degrade to an empty fact, never
// a TypeError. Present, well-typed values pass through untouched, so the
// served payload is byte-identical while the data is clean.

function asStr(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function asStrOrNull(v: unknown): string | null {
  return typeof v === 'string' ? v : null;
}

function asNum(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

function asStrArray(v: unknown): string[] {
  return Array.isArray(v) ? v.filter(t => typeof t === 'string') : [];
}

/** Arc list (seasonArcs / acts) — [] when missing or not an array; entries
 *  coerced to { label, arc } strings (a null entry would otherwise TypeError
 *  the dialog's s.label render). */
function asArcs(v: unknown): Array<{ label: string; arc: string }> {
  return Array.isArray(v)
    ? v.map(a => {
        const e = (a && typeof a === 'object' ? a : {}) as { label?: unknown; arc?: unknown };
        return { label: asStr(e.label), arc: asStr(e.arc) };
      })
    : [];
}

/** Normalize one hand-edited show bible to the ShowBible contract — every
 *  field coerced to its declared type so the bible dialog can render it
 *  unguarded. */
function normalizeShowBible(raw: unknown): ShowBible {
  const b = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return {
    show: asStr(b.show),
    short: asStrOrNull(b.short),
    franchise: asStr(b.franchise),
    years: asStr(b.years),
    aired: asStr(b.aired),
    network: asStr(b.network),
    studio: asStr(b.studio),
    creators: asStr(b.creators),
    episodes: asNum(b.episodes),
    seasons: asNum(b.seasons),
    format: asStr(b.format),
    tagline: asStrOrNull(b.tagline),
    premise: asStrOrNull(b.premise),
    world: asStrOrNull(b.world),
    tone: asStrOrNull(b.tone),
    themes: asStrArray(b.themes),
    ensemble: asStrOrNull(b.ensemble),
    seasonArcs: asArcs(b.seasonArcs),
    continuity: asStrOrNull(b.continuity),
    legacy: asStrOrNull(b.legacy),
  };
}

/** Normalize one film bible (the films.json "bible" object) — same contract
 *  as normalizeShowBible for the film-shaped fields; null when missing or
 *  not an object ("no researched bible yet"). */
function normalizeFilmBible(raw: unknown): FilmBible | null {
  if (!raw || typeof raw !== 'object') return null;
  const b = raw as Record<string, unknown>;
  return {
    directors: asStr(b.directors),
    writers: asStr(b.writers),
    music: asStr(b.music),
    runtime: asStr(b.runtime),
    released: asStr(b.released),
    world: asStr(b.world),
    tone: asStr(b.tone),
    themes: asStrArray(b.themes),
    ensemble: asStr(b.ensemble),
    acts: asArcs(b.acts),
    continuity: asStr(b.continuity),
    legacy: asStr(b.legacy),
  };
}

/** Load the researched story bibles (scraper/data/show-bibles.json, built by
 *  scraper/build-show-bibles.py). Returns {} on a missing/unreadable file —
 *  every consumer degrades gracefully. Each entry is normalized on load: the
 *  file is hand-maintained, and a malformed edit (a dropped themes array, a
 *  missing network string) must degrade to empty facts, not TypeError the
 *  bible dialog. */
function loadBibles(): Record<string, ShowBible> {
  try {
    const p = path.join(process.cwd(), 'scraper', 'data', 'show-bibles.json');
    if (!existsSync(p)) return {};
    const raw = JSON.parse(readFileSync(p, 'utf-8')) as Record<string, unknown>;
    const out: Record<string, ShowBible> = {};
    for (const [k, v] of Object.entries(raw)) out[k] = normalizeShowBible(v);
    return out;
  } catch {
    return {};
  }
}

/** First ~2 clean sentences of a show-bible premise — the "World" blurb.
 *  The bibles file is now researched hand-written prose; this keeps only the
 *  wiki-artifact and junk-sentence safety nets (no-ops on clean prose) and
 *  caps the blurb length. */
const JUNK_SENTENCE = /^(see .{0,40}(disambiguation|other uses)|this article is plagiarized|it seems the information on this article|please (edit|users)|explore saved|unlock more settings|create your free account|there is currently|you can search|but you do not have|dive into the worlds)/i;

function blurbFromPremise(source: string | null | undefined): string | null {
  if (!source) return null;
  try {
    let text = source
      .replace(/\[\s*\d+\s*\]/g, '')
      .replace(/[\u201c\u201d"]/g, '')
      .replace(/ \(RLQ=window[\s\S]*$/, '')
      .replace(/\s+/g, ' ')
      .trim();
    // NOTE: no epigraph stripping — the researched bibles use em-dashes as
    // ordinary punctuation, and the old "quote — attribution" heuristic
    // (built for raw wiki dumps) beheaded clean prose mid-sentence
    // wiki comma/period spacing artifacts ("Unlimited , also")
    text = text.replace(/\s+([,.])\s*/g, '$1 ');
    const sentences = (text.match(/[^.!?]+[.!?]+/g) || [text]).map(s => s.trim());
    const clean = sentences.filter(s => s.length > 40 && !JUNK_SENTENCE.test(s));
    let out = '';
    for (const s of clean) {
      // the first clean sentence is always taken (a 351-char opener beats an
      // empty blurb); the cap bounds the accumulation after that
      if (out && (out + ' ' + s).trim().length > 340) break;
      out = (out ? out + ' ' : '') + s;
    }
    return out.trim() || null;
  } catch {
    return null;
  }
}

const SHOW_FORMAT: Record<string, string> = {
  btas: '22-min episodes', tnba: '22-min episodes', beyond: '22-min episodes',
  stas: '22-min episodes', jl: '22-min episodes', jlu: '22-min episodes',
  batman2004: '22-min episodes', spiderman: '22-min episodes',
};

// the payload is stable between pipeline syncs and the client store latches
// success (storiesFetched), so a short private browser cache is safe — it
// skips the re-download on reload while the stories-cache layer (TTL + sync
// invalidation) still guarantees freshness across a pipeline run
const STORIES_CACHE_CONTROL = 'private, max-age=300';

/** Feature-film cast sheets (scraper/data/films.json) — the wiki aggregate
 *  cast pages ("Mask of the Phantasm Characters", "SubZero Characters")
 *  integrated as structured film data. Cast refs hydrate from the vault
 *  (portrait, alignment, casting archetype) so the Stories film dossier and
 *  the library Title chips tell one story. Films are additive — a missing or
 *  unreadable file degrades to an empty list, never a failed request. */
async function loadFilms(): Promise<FilmRecord[]> {
  try {
    const p = path.join(process.cwd(), 'scraper', 'data', 'films.json');
    if (!existsSync(p)) return [];
    const raw = JSON.parse(readFileSync(p, 'utf-8')) as {
      films: Array<{
        id: string; title: string; year: number; show: string; format: string;
        logline?: string | null; premise?: string | null; source?: string | null; sortOrder?: number;
        bible?: FilmBible | null;
        cast: Array<{ slug: string; name: string; role?: string; note?: string | null }>;
      }>;
    };
    const all = await ensureCache();
    const bySlug = new Map(all.map(c => [c.slug, c]));
    return (Array.isArray(raw.films) ? raw.films : [])
      .slice()
      .sort((a, b) => (a.sortOrder ?? 99) - (b.sortOrder ?? 99))
      .map(f => ({
        // hand-maintained JSON — normalize at load so a malformed edit
        // degrades to empty facts, never a TypeError in the film dossier
        id: asStr(f.id),
        title: asStr(f.title),
        year: asNum(f.year),
        show: asStr(f.show),
        franchise: f.show === 'spiderman' ? 'Marvel' : 'DC',
        format: asStr(f.format),
        logline: asStrOrNull(f.logline),
        premise: asStrOrNull(f.premise),
        source: asStrOrNull(f.source),
        bible: normalizeFilmBible(f.bible),
        cast: (Array.isArray(f.cast) ? f.cast : [])
          .filter(c => c && typeof c === 'object')
          .map(c => {
            const v = c.slug ? bySlug.get(c.slug) : undefined;
            return {
              slug: v ? c.slug : null, // dead roster slugs degrade to display-only rows
              name: v?.name || c.name,
              role: (['lead', 'support', 'oneshot'].includes(String(c.role)) ? c.role : 'oneshot') as FilmRecord['cast'][number]['role'],
              note: asStrOrNull(c.note),
              imagePath: v?.imagePath ?? null,
              btvaImage: v?.btvaImage ?? null,
              roleType: v?.roleType ?? null,
            };
          }),
      }));
  } catch {
    return [];
  }
}

/**
 * GET /api/stories — the episode browser dataset: every aired episode of the
 * vault's shows with its IMDb rating, "what happens" synopsis (TVTropes
 * recap / BTAS wiki), the tropes used in the episode (→ Trope Codex keys)
 * and the cast in that episode (→ vault character slugs). Show rollups
 * (episode counts, season counts, average rating, top episode) drive the
 * filter rail — plus the feature-film cast sheets from films.json.
 */
export async function GET() {
  try {
  const cached = getCachedStories();
  if (cached) {
    return NextResponse.json(cached, { headers: { 'Cache-Control': STORIES_CACHE_CONTROL } });
  }
  // a sync that lands while this response is being built must stop the
  // stale payload from being PINNED for a full TTL — capture the cache
  // generation and only setCachedStories if no invalidation raced us
  const genAtBuild = storiesGeneration();

  const rows = await db.episode.findMany({
    orderBy: [{ show: 'asc' }, { season: 'asc' }, { episode: 'asc' }],
  });

  // trope titles → codex keys (for on-site trope dialog links)
  const tropeTitles = new Set<string>();
  for (const r of rows) {
    for (const t of safeArr<string>(r.tropes)) tropeTitles.add(t);
  }
  const tropeRows = tropeTitles.size
    ? await db.trope.findMany({ where: { title: { in: [...tropeTitles] } }, select: { key: true, title: true } })
    : [];
  const tropeByTitle = new Map(tropeRows.map(t => [t.title, t]));

  // vault portrait index (character cache) — hydrates each cast ref's img
  // (imagePath || btvaImage) so story rows render faces, not just names
  const vaultChars = await ensureCache();
  const vaultBySlug = new Map(vaultChars.map(c => [c.slug, c]));

  // per-episode story-DNA fingerprints, collected while the payload rows are
  // built (full trope list BEFORE the 30-ref payload cap, the slugged cast,
  // and the tone tags) — the input for the kindred-stories links below
  const kinTropes: Set<string>[] = [];
  const kinCast: Set<string>[] = [];
  const kinTone: Set<string>[] = [];

  // ---- multi-part story arcs ----
  // "Feat of Clay: Part 2" style titles group into one arc (handles arabic,
  // roman and word numerals, plus the JLU "Base, Part One: Subtitle" form)
  // so the dossier can offer an explicit "Continue: Part N+1" jump —
  // production order scatters the parts badly ("The Cat and the Claw" parts
  // sit seven slots apart) — and so kindred links don't burn their slots on
  // an episode's own siblings.
  const PART_NUM: Record<string, number> = { i: 1, ii: 2, iii: 3, iv: 4, v: 5, one: 1, two: 2, three: 3, four: 4 };
  const PART_RE = /^(.+?)[,:]\s*Part\s+(\d+|[IVX]+|One|Two|Three|Four)\b/i;
  const arcKeyByRow: string[] = [];
  const arcMetaByRow: Array<{ part: number; total: number; base: string } | null> = [];
  {
    const groups = new Map<string, { base: string; parts: Array<{ part: number; idx: number }> }>();
    rows.forEach((r, idx) => {
      arcKeyByRow[idx] = '';
      arcMetaByRow[idx] = null;
      const m = r.title.match(PART_RE);
      if (!m) return;
      const raw = m[2].toLowerCase();
      const part = /^\d+$/.test(raw) ? parseInt(raw, 10) : PART_NUM[raw];
      if (!part) return;
      const base = m[1].trim().replace(/\s+/g, ' ');
      const key = `${r.show}|${base.toLowerCase()}`;
      arcKeyByRow[idx] = key;
      const g = groups.get(key) || { base, parts: [] };
      g.parts.push({ part, idx });
      groups.set(key, g);
    });
    // JL's IMDb convention: part 1 carries no marker ("Secret Origins" vs
    // "Secret Origins: Part II"). Adopt the unmarked same-show twin of any
    // group missing its part 1 — an exact normalized title match (titles
    // are unique per show in this archive; verified across all 24 groups).
    for (const [key, g] of groups) {
      if (g.parts.some(p => p.part === 1)) continue;
      const [show] = key.split('|');
      const want = g.base.toLowerCase();
      for (let i = 0; i < rows.length; i++) {
        if (arcKeyByRow[i] !== '' || rows[i].show !== show) continue;
        if (rows[i].title.trim().replace(/\s+/g, ' ').toLowerCase() !== want) continue;
        arcKeyByRow[i] = key;
        g.parts.push({ part: 1, idx: i });
        break;
      }
    }
    for (const g of groups.values()) {
      const total = Math.max(...g.parts.map(p => p.part));
      for (const p of g.parts) arcMetaByRow[p.idx] = { part: p.part, total, base: g.base };
    }
  }

  const episodes: EpisodeRecord[] = rows.map((r, idx) => {
    const tropeList = safeArr<string>(r.tropes);
    const toneList = safeArr<string>(r.tone);
    const charList = safeArr<{ slug?: string }>(r.characters);
    kinTropes.push(new Set(tropeList));
    kinTone.push(new Set(toneList));
    kinCast.push(new Set(charList.filter(c => c.slug).map(c => c.slug as string)));
    return {
      arc: arcMetaByRow[idx] ?? undefined,
      id: r.id,
      show: r.show,
      season: r.season,
      episode: r.episode,
      title: r.title,
      rating: r.rating,
      votes: r.votes,
      airDate: r.airDate,
      logline: r.logline,
      tone: toneList,
      synopsis: r.synopsis,
      synopsisSource: (r.synopsisSource as EpisodeRecord['synopsisSource']) || 'none',
      // payload diet: the dossier renders 30 chips, so ship 30 refs — trope
      // refs were 54% of a 2.87MB response. tropeCount carries the episode's
      // FULL count so the "+N more" label stays honest, and hasDesc is
      // dropped entirely (nothing consumes it here — the trope dialog
      // fetches its own record)
      tropes: tropeList.slice(0, 30).map(t => ({
        key: tropeByTitle.get(t)?.key || tropeKey(t),
        title: t,
      })),
      tropeCount: tropeList.length,
      // guest voice actors — celebrity guests and one-off performances the
      // vault's character slugs don't cover (Adrienne Barbeau as Catwoman…)
      guests: safeArr<string>(r.guests),
      // cast refs, portraits hydrated from the vault (img = the resolved
      // image chain) — display-only names (no slug) pass through untouched
      characters: safeArr<Record<string, unknown>>(r.characters).map(c => {
        const slug = typeof c.slug === 'string' ? c.slug : null;
        const v = slug ? vaultBySlug.get(slug) : undefined;
        return v ? { ...c, img: v.imagePath || v.btvaImage || null } : c;
      }) as unknown as EpisodeRecord['characters'],
    };
  });

  // ---- kindred stories — story-to-story DNA links ----
  // Every episode dossier gains up to three "if this one hits, watch next"
  // pointers: the archive's own episodes whose story DNA overlaps this one's.
  // Evidence-based and deterministic — shared trope fingerprint (the story's
  // DNA, weighted heaviest), shared cast co-occurrence, kindred tone tags —
  // computed here, never persisted, so it stays correct through any sync.
  // Guardrails: a pointer needs real evidence (2+ shared tropes or 2+
  // shared cast), and at most two pointers from any single show so the
  // links lead somewhere new instead of ten siblings of the same series.
  for (let i = 0; i < episodes.length; i++) {
    const ti = kinTropes[i], ci = kinCast[i], tni = kinTone[i];
    const candidates: Array<{ j: number; score: number; st: number; sc: number; tone: boolean }> = [];
    for (let j = 0; j < episodes.length; j++) {
      if (i === j) continue;
      // an episode's own multi-part siblings are not "kindred" — the
      // explicit Continue-to-Part-N link covers them, and kindred slots
      // should lead to genuinely different stories
      if (arcKeyByRow[i] && arcKeyByRow[i] === arcKeyByRow[j]) continue;
      const tj = kinTropes[j], cj = kinCast[j], tnj = kinTone[j];
      let st = 0;
      for (const t of ti) if (tj.has(t)) st++;
      let sc = 0;
      for (const c of ci) if (cj.has(c)) sc++;
      if (st < 2 && sc < 2) continue; // no real evidence — no pointer
      let tone = false;
      for (const t of tni) if (tnj.has(t)) { tone = true; break; }
      // Jaccard-style normalization keeps broad-cast episodes (Batman is in
      // everything) from matching every other broad-cast episode on volume
      const tropeSim = st / Math.max(1, ti.size + tj.size - st);
      const castSim = sc / Math.max(1, ci.size + cj.size - sc);
      candidates.push({ j, score: tropeSim * 3 + castSim * 2 + (tone ? 0.5 : 0), st, sc, tone });
    }
    if (candidates.length === 0) continue;
    candidates.sort((a, b) => b.score - a.score || a.j - b.j);
    const picks: typeof candidates = [];
    for (const cand of candidates) {
      // ≤2 pointers from any single show — the links should lead somewhere new
      if (picks.filter(p => episodes[p.j].show === episodes[cand.j].show).length >= 2) continue;
      picks.push(cand);
      if (picks.length === 3) break;
    }
    episodes[i].kindred = picks.map(p => ({
      id: episodes[p.j].id, st: p.st, sc: p.sc, tone: p.tone,
    }));
  }

  const shows: EpisodeShowRollup[] = [];
  const bibles = loadBibles();
  for (const key of STORY_ORDER) {
    const eps = episodes.filter(e => e.show === key);
    if (eps.length === 0) continue;
    const meta = SHOW_META[key];
    const bible = bibles[key] || null;
    // one null rating in the pipeline must not poison a whole show's average
    // with NaN (JSON.stringify turns it into null and the UI sorts break)
    const rated = eps.filter(e => typeof e.rating === 'number' && Number.isFinite(e.rating));
    const avg = rated.length ? rated.reduce((a, e) => a + e.rating, 0) / rated.length : null;
    const top = rated.reduce((a, e) => (e.rating > a.rating ? e : a), rated[0] ?? eps[0]);
    shows.push({
      key,
      name: meta.name,
      short: meta.short,
      year: meta.year,
      // franchise dropped from the rollup — rendered nowhere (the bible
      // dialog reads bible.franchise / film.franchise, both still shipped)
      episodes: eps.length,
      seasons: new Set(eps.map(e => e.season)).size,
      avgRating: avg != null ? Math.round(avg * 10) / 10 : 0,
      topEpisode: top ? { id: top.id, title: top.title, rating: top.rating } : null,
      premise: blurbFromPremise(bible?.premise),
      // SHOW_FORMAT is total over STORY_ORDER (all 8 keys are declared in
      // both constants, right here) — no fallback is reachable
      format: SHOW_FORMAT[key],
      bible,
    });
  }

  const data = { shows, episodes, films: await loadFilms() };
  if (storiesGeneration() === genAtBuild) setCachedStories(data);
  return NextResponse.json(data, { headers: { 'Cache-Control': STORIES_CACHE_CONTROL } });
  } catch {
    return NextResponse.json({ error: 'episode archive unavailable' }, { status: 503 });
  }
}
