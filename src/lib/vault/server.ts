// Server-side vault helpers: seeding, entity page resolution, graph building,
// suggestions. Uses Prisma directly — server only.

import type { Character, Episode, Note, Trope } from '@prisma/client';
import { db } from '@/lib/db';
import {
  deriveEpisodeOnePager, deriveFilmOnePager, filmCastRefs, listFilmStories,
  TEMPLATE_NOTE_TITLE, templateNoteMarkdown, type NameOf, type OnePager,
} from '@/lib/one-pager';
import {
  normalizeTropeKey,
  parseJsonArray,
  slugify,
  type CharacterPage,
  type EntityPage,
  type EpisodePage,
  type FilmPage,
  type GraphEdge,
  type GraphEntities,
  type GraphNode,
  type OnePagerRef,
  type Suggestions,
  type TropePage,
  type WikiKind,
} from './core';

// ---------------------------------------------------------------- seed

/** Seeds the vault on first boot with notes wired into the live archive. */
export async function ensureSeed(): Promise<void> {
  const count = await db.note.count();
  if (count > 0) return;

  const topChars = await db.character.findMany({
    orderBy: [{ fanScore: 'desc' }],
    take: 5,
    select: { name: true },
  });

  const batman = await db.character.findFirst({
    where: { slug: { contains: 'batman' } },
    orderBy: [{ fanScore: 'desc' }],
    select: { name: true, relationships: true },
  });

  const relNames: string[] = [];
  if (batman) {
    const rels = parseJsonArray<{ slug?: string }>(batman.relationships);
    const slugs = rels
      .map((r) => r.slug)
      .filter((s): s is string => typeof s === 'string')
      .slice(0, 3);
    if (slugs.length) {
      const relChars = await db.character.findMany({
        where: { slug: { in: slugs } },
        select: { name: true },
      });
      relNames.push(...relChars.map((c) => c.name));
    }
  }

  const joker = await db.character.findFirst({
    where: { name: { contains: 'Joker' } },
    orderBy: [{ fanScore: 'desc' }],
    select: { name: true, tropes: true },
  });

  const jokerTropes: string[] = [];
  if (joker) {
    const keys = parseJsonArray<string>(joker.tropes).slice(0, 3);
    if (keys.length) {
      const rows = await db.trope.findMany({
        where: { key: { in: keys.map(normalizeTropeKey) } },
        select: { title: true },
      });
      jokerTropes.push(...rows.map((r) => r.title));
    }
  }

  const topEpisodes = await db.episode.findMany({
    orderBy: [{ rating: 'desc' }, { votes: 'desc' }],
    take: 3,
    select: { title: true, show: true },
  });

  const topTropes = await db.trope.findMany({
    orderBy: [{ usage: 'desc' }],
    take: 3,
    select: { title: true },
  });

  const batmanName = batman?.name ?? 'Batman / Bruce Wayne';
  const jokerName = joker?.name ?? 'Joker';
  const favList =
    topChars.length > 0
      ? topChars.map((c, i) => `${i + 1}. [[${c.name}]]`).join('\n')
      : '1. [[Joker]]';

  const notes: { title: string; folder: string; content: string; pinned: boolean }[] = [
    {
      title: 'Home',
      folder: 'Start',
      pinned: true,
      content: `# Home

Welcome to your second brain. Every note, character, trope and episode is one link away.

- [[The Brain Manual]] — how this vault works
- [[Fan Favorites]] — the characters the fandom loves most
- [[Casting Notes]] — working ideas, wired into the wiki
- [[Watchlist]] — the top-rated episodes worth revisiting
- [[Relationship Map]] — how characters connect

Type \`[[\` inside any note to link anything. Open the **graph** from the left ribbon to watch the whole brain light up. #hub`,
    },
    {
      title: 'The Brain Manual',
      folder: 'Start',
      pinned: false,
      content: `# The Brain Manual

This vault works like a wiki. Nothing is an island — everything connects.

## Linking
Write \`[[Casting Notes]]\` inside any note to link it. A link to a page that does not exist yet is *unresolved* — click it and the page is created on the spot. Typing \`[[\` opens an autocomplete over your notes, every character in the archive, every trope and episode.

## Everything is a page
Characters and episodes already live here as full wiki pages. [[${batmanName}]] is a page. So is [[${jokerName}]] — complete with tropes, relations and voice cast. Tropes are pages too, each listing the characters who wear it.

## Backlinks
Open the **context** panel on the right: every page shows its links and every place that mentions it. Backlinks are how a brain grows — a note that links to nothing is a note that is lost.

## The graph
The graph view maps notes, characters, tropes and episodes into one connected network. Hover a node to trace its neighborhood; click it to jump there. #meta #howto`,
    },
    {
      title: 'Fan Favorites',
      folder: 'Characters',
      pinned: false,
      content: `# Fan Favorites

The fandom's loudest loves, ranked by fan score:

${favList}

Each of these pages carries tropes and relations — follow any link, then check the [[Relationship Map]] to see the wiring. #characters`,
    },
    {
      title: 'Casting Notes',
      folder: 'Inbox',
      pinned: false,
      content: `# Casting Notes

Loose thoughts, half-locked ideas:

- [[${jokerName}]] still reads as the crown jewel — chaotic, theatrical, endlessly castable. The tropes do the heavy lifting${
        jokerTropes.length ? `: ${jokerTropes.map((t) => `[[${t}]]`).join(', ')}` : ''
      }.
- [[${batmanName}]] is the anchor. Every performance around him bends toward his gravity.
- Idea: pair a fan-favorite with an overlooked performer and see what breaks.

Cross-reference with [[Fan Favorites]] before locking a cast. #idea #casting`,
    },
    {
      title: 'Watchlist',
      folder: 'Inbox',
      pinned: false,
      content: `# Watchlist

The highest-rated episodes in the archive, ready for a rewatch:

${
  topEpisodes.length
    ? topEpisodes.map((e) => `- [ ] [[${e.title}]] — ${e.show}`).join('\n')
    : '- [ ] Nothing in the archive yet.'
}

Checked episodes stay linked — their character and trope pages are one hop away. #list`,
    },
    {
      title: 'Trope Radar',
      folder: 'Concepts',
      pinned: false,
      content: `# Trope Radar

The tropes doing the most work across the archive, by usage:

${
  topTropes.length
    ? topTropes.map((t) => `- [[${t.title}]]`).join('\n')
    : '- No tropes yet.'
}

Each trope page lists the characters who wear it — useful when a scene needs a familiar shape. Cross-reference with [[Casting Notes]] before locking a cast. #concept`,
    },
    {
      title: 'Relationship Map',
      folder: 'Concepts',
      pinned: false,
      content: `# Relationship Map

Character pages wire themselves together — every relation is a link the graph can walk.

- [[${batmanName}]] sits at the center of a web${
        relNames.length ? `: ${relNames.map((n) => `[[${n}]]`).join(', ')}` : ''
      }.
- Open his page, hover him in the graph, and watch oppositions and mirrors light up.
- Follow an edge to see how a scene-partner changes a performance. #concept`,
    },
  ];

  await db.note.createMany({ data: notes });
}

/** Idempotently ensures the Story One-Pager Template note exists — the
 *  template is a working tool here: it documents the machine that fills
 *  every field and the forge that runs on any cast of [[linked]]
 *  characters. Safe to call on every boot; no-op when the note is present. */
export async function ensureTemplateNote(): Promise<void> {
  const existing = await db.note.findFirst({ where: { title: TEMPLATE_NOTE_TITLE } });
  if (existing) return;
  await db.note.create({
    data: {
      title: TEMPLATE_NOTE_TITLE,
      folder: 'Start',
      pinned: true,
      content: templateNoteMarkdown(),
    },
  });
}

// ---------------------------------------------------------------- helpers

export async function uniqueTitle(base: string): Promise<string> {
  const clean = base.trim() || 'Untitled';
  const existing = new Set(
    (await db.note.findMany({ select: { title: true } })).map((n) => n.title.toLowerCase()),
  );
  if (!existing.has(clean.toLowerCase())) return clean;
  let i = 2;
  while (existing.has(`${clean} ${i}`.toLowerCase())) i++;
  return `${clean} ${i}`;
}

/** Regex matching wiki links to `oldTitle` (keeps any alias segment). */
export function buildLinkRewriteRegex(oldTitle: string): RegExp {
  const esc = oldTitle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`\\[\\[\\s*${esc}\\s*(\\|[^\\]]*)?\\]\\]`, 'g');
}

export function rewriteLinks(content: string, oldTitle: string, newTitle: string): string {
  const replacement = newTitle.replace(/\$/g, '$$$$');
  return content.replace(buildLinkRewriteRegex(oldTitle), `[[${replacement}$1]]`);
}

function normalizeEpisodeTropeTitles(raw: string[]): string[] {
  // Episode tropes are stored as human titles already; trim + cap.
  return raw.map((t) => t.trim()).filter(Boolean).slice(0, 20);
}

// ---------------------------------------------------------------- pages

async function buildCharacterPage(c: Character): Promise<CharacterPage> {
  const tropeKeys = parseJsonArray<string>(c.tropes).slice(0, 20);
  const tropeRows = tropeKeys.length
    ? await db.trope.findMany({
        where: { key: { in: [...tropeKeys, ...tropeKeys.map(normalizeTropeKey)] } },
        take: 40,
        select: { key: true, title: true },
      })
    : [];
  const titleByTropeKey = new Map<string, string>();
  for (const t of tropeRows) {
    titleByTropeKey.set(t.key, t.title);
    titleByTropeKey.set(normalizeTropeKey(t.key), t.title);
  }

  const rels = parseJsonArray<{ slug?: string; type?: string; note?: string }>(c.relationships).slice(0, 12);
  const relSlugs = rels
    .map((r) => r.slug)
    .filter((s): s is string => typeof s === 'string' && s.length > 0);
  const relChars = relSlugs.length
    ? await db.character.findMany({ where: { slug: { in: relSlugs } }, select: { slug: true, name: true } })
    : [];
  const slugToName = new Map(relChars.map((x) => [x.slug, x.name]));

  const eps = await db.episode.findMany({
    where: { characters: { contains: `"${c.slug}"` } },
    orderBy: [{ rating: 'desc' }, { votes: 'desc' }],
    take: 6,
    select: { id: true, title: true, show: true, rating: true },
  });

  const showRows = parseJsonArray<{ showName?: string; show?: string }>(c.shows);

  return {
    kind: 'character',
    slug: c.slug,
    name: c.name,
    aliases: parseJsonArray<string>(c.aliases).slice(0, 8),
    franchise: c.franchise,
    tier: c.tier,
    alignment: c.alignment,
    roleType: c.roleType,
    fanScore: c.fanScore,
    showCount: c.showCount,
    imagePath: c.hasImage && c.imagePath ? c.imagePath : null,
    powers: parseJsonArray<string>(c.powers).slice(0, 16),
    backstory: c.backstory,
    tropes: tropeKeys.map((k) => titleByTropeKey.get(k) ?? titleByTropeKey.get(normalizeTropeKey(k)) ?? k),
    shows: showRows
      .map((s) => s.showName ?? s.show ?? '')
      .filter(Boolean)
      .slice(0, 16),
    voiceActors: parseJsonArray<string>(c.voiceActors).slice(0, 16),
    relationships: rels
      .filter((r) => typeof r.slug === 'string' && r.slug.length > 0)
      .map((r) => ({
        slug: r.slug as string,
        name: slugToName.get(r.slug as string) ?? r.slug as string,
        type: r.type ?? 'link',
        note: typeof r.note === 'string' ? r.note : null,
      })),
    episodes: eps.map((e) => ({
      key: `episode:${e.id}`,
      label: e.title,
      show: e.show,
      rating: e.rating,
    })),
  };
}

async function buildTropePage(t: Trope): Promise<TropePage> {
  const chars = await db.character.findMany({
    where: { tropes: { contains: `"${t.key}"` } },
    orderBy: [{ fanScore: 'desc' }],
    take: 8,
    select: { name: true },
  });
  const laconic = t.laconic && t.laconic.length > 600 ? `${t.laconic.slice(0, 600)}…` : t.laconic;
  const description =
    t.description && t.description.length > 2400 ? `${t.description.slice(0, 2400)}…` : t.description;
  return {
    kind: 'trope',
    key: t.key,
    title: t.title,
    laconic,
    description,
    category: t.category,
    url: t.url,
    characters: chars.map((c) => c.name),
  };
}

/** The web vault's link convention: plain display names — the episode page
 *  renders the refs as clickable chips, prose stays readable. */
const plainNameOf: NameOf = (ref: OnePagerRef) => ref.label;

async function buildEpisodePage(e: Episode): Promise<EpisodePage> {
  const cast = parseJsonArray<{ name?: string }>(e.characters);
  // the Story One-Pager — derived from this episode's own record; a failure
  // degrades to null and the page renders the plain dossier as before
  let onePager: OnePager | null = null;
  try {
    onePager = await deriveEpisodeOnePager(e.id, plainNameOf);
  } catch {
    onePager = null;
  }
  return {
    kind: 'episode',
    id: e.id,
    title: e.title,
    show: e.show,
    season: e.season,
    episode: e.episode,
    rating: e.rating,
    votes: e.votes,
    synopsis: e.synopsis && e.synopsis.length > 1200 ? `${e.synopsis.slice(0, 1200)}…` : e.synopsis,
    logline: e.logline,
    tropes: normalizeEpisodeTropeTitles(parseJsonArray<string>(e.tropes)),
    guests: parseJsonArray<string>(e.guests).slice(0, 16),
    characters: cast
      .map((c) => c.name ?? '')
      .filter(Boolean)
      .slice(0, 24),
    onePager,
  };
}

/** Resolve a wiki target to a page payload. Order: note, character, trope, episode, ghost. */
export async function resolveEntity(title: string): Promise<EntityPage> {
  const clean = title.trim();
  if (!clean) return { kind: 'ghost', title };

  const note = await db.note.findFirst({ where: { title: clean } });
  if (note) return { kind: 'note', id: note.id, title: note.title };

  const character = await db.character.findFirst({
    where: { OR: [{ name: clean }, { slug: slugify(clean) }] },
    orderBy: [{ fanScore: 'desc' }],
  });
  if (character) return buildCharacterPage(character);

  const tropeByKey = await db.trope.findUnique({ where: { key: clean } });
  if (tropeByKey) return buildTropePage(tropeByKey);
  const tropeByNormKey = await db.trope.findFirst({ where: { key: normalizeTropeKey(clean) } });
  if (tropeByNormKey) return buildTropePage(tropeByNormKey);
  const trope = await db.trope.findFirst({ where: { title: clean } });
  if (trope) return buildTropePage(trope);

  const episode = await db.episode.findFirst({
    where: { title: clean },
    orderBy: [{ rating: 'desc' }, { votes: 'desc' }],
  });
  if (episode) return await buildEpisodePage(episode);

  const film = await resolveFilmPage(clean);
  if (film) return film;

  return { kind: 'ghost', title: clean };
}

/** Feature-film wiki pages: the film one-pager wired to its cast — the
 *  same machine the episodes use, fed by the researched film bibles. */
async function resolveFilmPage(title: string): Promise<FilmPage | null> {
  try {
    const films = await listFilmStories();
    const key = title.trim().toLowerCase();
    const hit =
      films.find((f) => f.title.toLowerCase() === key) ||
      films.find((f) => f.title.toLowerCase().includes(key) || key.includes(f.title.toLowerCase()));
    if (!hit) return null;
    let onePager: OnePager | null = null;
    try {
      onePager = await deriveFilmOnePager(hit.id, plainNameOf);
    } catch {
      onePager = null;
    }
    const cast = (await filmCastRefs(hit.id)).map((c) => c.ref.label);
    return {
      kind: 'film',
      id: hit.id,
      title: hit.title,
      year: hit.year,
      runtime: hit.runtime || null,
      cast,
      onePager,
    };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- graph

const NODE_CAP = 240;

/**
 * For the set of referenced (non-note) wiki targets, returns entity nodes and
 * entity-entity edges — including one hop of auto-expansion from referenced
 * characters (their tropes, relations, top episodes) — plus a resolution map
 * from requested title to node key.
 */
export async function buildGraphEntities(titles: string[]): Promise<GraphEntities> {
  const uniq = Array.from(new Set(titles.map((t) => t.trim()).filter(Boolean))).slice(0, 80);

  const nodeMap = new Map<string, GraphNode>();
  const edgeSet = new Set<string>();
  const edges: GraphEdge[] = [];
  const resolved: Record<string, { key: string; kind: WikiKind } | null> = {};

  const canAddNode = () => nodeMap.size < NODE_CAP;
  const addNode = (key: string, title: string, kind: WikiKind, auto: boolean) => {
    if (!nodeMap.has(key) && canAddNode()) nodeMap.set(key, { key, title, kind, auto });
  };
  const addEdge = (a: string, b: string) => {
    if (a === b || !nodeMap.has(a) || !nodeMap.has(b)) return;
    const id = a < b ? `${a}|${b}` : `${b}|${a}`;
    if (!edgeSet.has(id)) {
      edgeSet.add(id);
      edges.push({ source: a, target: b });
    }
  };

  const slugForms = uniq.map((t) => slugify(t));
  const keyForms = uniq.map((t) => normalizeTropeKey(t));
  const [refChars, refTropes, refEpisodes] = await Promise.all([
    db.character.findMany({
      where: { OR: [{ name: { in: uniq } }, { slug: { in: slugForms } }] },
      take: 40,
    }),
    db.trope.findMany({
      where: { OR: [{ title: { in: uniq } }, { key: { in: [...uniq, ...keyForms] } }] },
      take: 60,
      select: { key: true, title: true },
    }),
    db.episode.findMany({
      where: { title: { in: uniq } },
      orderBy: [{ rating: 'desc' }],
      take: 30,
      select: { id: true, title: true, show: true, rating: true, characters: true, tropes: true },
    }),
  ]);
  const charByName = new Map<string, Character>();
  const charBySlug = new Map<string, Character>();
  for (const c of refChars) {
    addNode(`character:${c.slug}`, c.name, 'character', false);
    charByName.set(c.name.toLowerCase(), c);
    charBySlug.set(c.slug, c);
  }

  const tropeByKey = new Map<string, { key: string; title: string }>();
  const tropeByTitle = new Map<string, { key: string; title: string }>();
  for (const t of refTropes) {
    addNode(`trope:${t.key}`, t.title, 'trope', false);
    tropeByKey.set(t.key, t);
    tropeByKey.set(normalizeTropeKey(t.key), t);
    tropeByTitle.set(t.title.toLowerCase(), t);
  }

  const episodeById = new Map<string, Pick<Episode, 'id' | 'title' | 'characters' | 'tropes'>>();
  const episodeByTitle = new Map<string, Pick<Episode, 'id' | 'title' | 'characters' | 'tropes'>>();
  for (const e of refEpisodes) {
    addNode(`episode:${e.id}`, e.title, 'episode', false);
    episodeById.set(e.id, e);
    if (!episodeByTitle.has(e.title.toLowerCase())) episodeByTitle.set(e.title.toLowerCase(), e);
  }

  // resolution index for requested titles
  const resolveKey = (title: string): { key: string; kind: WikiKind } | null => {
    const char =
      charByName.get(title.toLowerCase()) ??
      charBySlug.get(slugify(title)) ??
      (charBySlug.get(title) ?? null);
    if (char) return { key: `character:${char.slug}`, kind: 'character' };
    const trope = tropeByKey.get(title) ?? tropeByKey.get(normalizeTropeKey(title)) ?? tropeByTitle.get(title.toLowerCase()) ?? null;
    if (trope) return { key: `trope:${trope.key}`, kind: 'trope' };
    const ep = episodeByTitle.get(title.toLowerCase()) ?? null;
    if (ep) return { key: `episode:${ep.id}`, kind: 'episode' };
    return null;
  };
  for (const t of uniq) resolved[t] = resolveKey(t);

  // auto-expansion from referenced characters
  const refCharList = refChars.slice(0, 24);
  const tropeKeyRequests = new Set<string>();
  const relSlugRequests = new Set<string>();
  for (const c of refCharList) {
    for (const k of parseJsonArray<string>(c.tropes).slice(0, 10)) {
      tropeKeyRequests.add(k);
      tropeKeyRequests.add(normalizeTropeKey(k));
    }
    for (const r of parseJsonArray<{ slug?: string }>(c.relationships).slice(0, 8)) {
      if (typeof r.slug === 'string' && r.slug && r.slug !== c.slug) relSlugRequests.add(r.slug);
    }
  }

  const [expandTropes, expandChars] = await Promise.all([
    tropeKeyRequests.size
      ? db.trope.findMany({
          where: { key: { in: Array.from(tropeKeyRequests) } },
          take: 120,
          select: { key: true, title: true },
        })
      : Promise.resolve([] as { key: string; title: string }[]),
    relSlugRequests.size
      ? db.character.findMany({
          where: { slug: { in: Array.from(relSlugRequests) } },
          take: 40,
        })
      : Promise.resolve([] as Character[]),
  ]);

  for (const t of expandTropes) {
    if (!tropeByKey.has(t.key)) {
      tropeByKey.set(t.key, t);
      tropeByKey.set(normalizeTropeKey(t.key), t);
      tropeByTitle.set(t.title.toLowerCase(), t);
    }
    addNode(`trope:${t.key}`, t.title, 'trope', true);
  }
  for (const c of expandChars) {
    if (!charBySlug.has(c.slug)) {
      charBySlug.set(c.slug, c);
      charByName.set(c.name.toLowerCase(), c);
    }
    addNode(`character:${c.slug}`, c.name, 'character', true);
  }

  for (const c of refCharList) {
    for (const k of parseJsonArray<string>(c.tropes).slice(0, 10)) {
      const t = tropeByKey.get(k) ?? tropeByKey.get(normalizeTropeKey(k));
      if (t) addEdge(`character:${c.slug}`, `trope:${t.key}`);
    }
    for (const r of parseJsonArray<{ slug?: string }>(c.relationships).slice(0, 8)) {
      if (r.slug) addEdge(`character:${c.slug}`, `character:${r.slug}`);
    }
  }

  // top episodes per referenced character (auto nodes)
  for (const c of refCharList) {
    if (!canAddNode()) break;
    const eps = await db.episode.findMany({
      where: { characters: { contains: `"${c.slug}"` } },
      orderBy: [{ rating: 'desc' }, { votes: 'desc' }],
      take: 4,
      select: { id: true, title: true, show: true, rating: true, characters: true, tropes: true },
    });
    for (const e of eps) {
      if (!episodeById.has(e.id)) {
        episodeById.set(e.id, e);
        addNode(`episode:${e.id}`, e.title, 'episode', true);
      }
      addEdge(`character:${c.slug}`, `episode:${e.id}`);
    }
  }

  // referenced feature films — resolve to film nodes wired to their cast,
  // so a note that links a film joins the film's story cluster in the graph
  try {
    const filmsList = await listFilmStories();
    const filmHits: typeof filmsList = [];
    for (const t of uniq) {
      const key = t.toLowerCase();
      const hit =
        filmsList.find((f) => f.title.toLowerCase() === key) ||
        (key.length > 6 ? filmsList.find((f) => f.title.toLowerCase().includes(key) || key.includes(f.title.toLowerCase())) : undefined);
      if (hit && !filmHits.some((f) => f.id === hit.id)) {
        filmHits.push(hit);
        if (!resolved[t]) resolved[t] = { key: `film:${hit.id}`, kind: 'film' };
      }
    }
    for (const film of filmHits) {
      addNode(`film:${film.id}`, film.title, 'film', false);
      if (!canAddNode()) break;
      const castRefs = await filmCastRefs(film.id);
      for (const { ref } of castRefs.slice(0, 10)) {
        addNode(`character:${ref.slug}`, ref.label, 'character', true);
        addEdge(`film:${film.id}`, `character:${ref.slug}`);
      }
    }
  } catch {
    // films are additive — a failure leaves the rest of the graph intact
  }

  // episode <-> present characters / tropes
  for (const e of episodeById.values()) {
    for (const cast of parseJsonArray<{ slug?: string; name?: string }>(e.characters)) {
      const target =
        (cast.slug ? charBySlug.get(cast.slug) : undefined) ??
        (cast.name ? charByName.get(cast.name.toLowerCase()) : undefined);
      if (target) addEdge(`episode:${e.id}`, `character:${target.slug}`);
    }
    for (const tt of parseJsonArray<string>(e.tropes).slice(0, 24)) {
      const t = tropeByTitle.get(tt.trim().toLowerCase()) ?? tropeByKey.get(tt.trim());
      if (t) addEdge(`episode:${e.id}`, `trope:${t.key}`);
    }
  }

  // trope <-> trope (atlas relations, only among present nodes)
  const atlasKeys = Array.from(tropeByKey.keys());
  if (atlasKeys.length && atlasKeys.length <= 60) {
    const atlasTropes = await db.trope.findMany({
      where: { key: { in: atlasKeys } },
      take: 60,
      select: { key: true, atlasData: true },
    });
    for (const t of atlasTropes) {
      const atlas = parseJsonArray<[string, string?] | { rels: [string, string?][] }>(t.atlasData);
      const rels: [string, string?][] = Array.isArray((atlas[0] as { rels?: [string, string?][] } | undefined)?.rels)
        ? (atlas[0] as unknown as { rels: [string, string?][] }).rels
        : (atlas as [string, string?][]);
      for (const rel of rels.slice(0, 20)) {
        const dst = Array.isArray(rel) ? rel[0] : null;
        if (dst && tropeByKey.has(dst)) addEdge(`trope:${t.key}`, `trope:${dst}`);
      }
    }
  }

  return { nodes: Array.from(nodeMap.values()), edges, resolved };
}

// ---------------------------------------------------------------- suggest

export async function suggest(q: string): Promise<Suggestions> {
  const query = q.trim();
  const [notes, characters, tropes, episodes, films] = await Promise.all([
    db.note.findMany({
      where: query ? { title: { contains: query } } : undefined,
      orderBy: [{ updatedAt: 'desc' }],
      take: 8,
      select: { id: true, title: true, folder: true },
    }),
    db.character.findMany({
      where: query ? { name: { contains: query } } : undefined,
      orderBy: [{ fanScore: 'desc' }],
      take: 6,
      select: { name: true, slug: true, franchise: true, fanScore: true },
    }),
    query
      ? db.trope.findMany({
          where: { title: { contains: query } },
          orderBy: [{ usage: 'desc' }],
          take: 5,
          select: { key: true, title: true, category: true },
        })
      : Promise.resolve([] as { key: string; title: string; category: string | null }[]),
    query
      ? db.episode.findMany({
          where: { title: { contains: query } },
          orderBy: [{ rating: 'desc' }],
          take: 4,
          select: { id: true, title: true, show: true, rating: true },
        })
      : Promise.resolve([] as { id: string; title: string; show: string; rating: number }[]),
    // the feature films carry one-pagers too — searchable like everything else
    (async () => {
      const all = await listFilmStories();
      if (!query) return all.slice(0, 2);
      const key = query.toLowerCase();
      return all.filter((f) => f.title.toLowerCase().includes(key)).slice(0, 3);
    })(),
  ]);
  return {
    notes: notes.map((n) => ({ id: n.id, title: n.title, folder: n.folder })),
    characters,
    tropes,
    episodes,
    films: films.map((f) => ({ id: f.id, title: f.title, year: f.year })),
  };
}

export type { Note };
