/**
 * The Obsidian Brain export — turns the wired graph into a real Obsidian
 * vault: one markdown note per node (characters, tropes, shows, episodes,
 * voice actors), YAML frontmatter carrying the node's BrainScore sheet, and
 * [[wiki links]] for every measured connection. Open the folder in Obsidian
 * and the graph view, backlinks pane and link completions all come alive —
 * the download IS the brain.
 *
 *   Characters/<Name>.md    Trope DNA · Canon Bonds · Screen Chemistry ·
 *                           Appears In · Voice Cast · Featured Episodes
 *   Tropes/<Title>.md       laconic · Carried By · Plays In · Episodes
 *   Shows/<Name>.md         cast · tropes played · episodes hosted
 *   Episodes/<Show SxxEyy>.md  the FULL Story One-Pager — premise, logline,
 *                           story, character sheets, world & stakes, eight
 *                           key beats, ending & theme, format add-on, and the
 *                           computed Gut Check audit — plus the wiring
 *                           sections (featured cast · tagged tropes ·
 *                           guest voices · hosted by)
 *   Films/<Title>.md        the feature stories as one-pagers, wired to cast
 *   Voice Actors/<Name>.md  roles (with shows voiced) · guest credits
 *   STORIES.md              the map of every story, grouped by show, with
 *                           ratings and gut-check scores
 *   Story One-Pager Template.md  the working template — the machine that
 *                           fills every field, and the forge for new stories
 *   BRAIN.md                the map of content: the measurement report and
 *                           the scored leaderboards, in note form
 *
 * Zip: STORE method (no compression) written by hand — local headers,
 * central directory, EOCD, CRC32. ~10⁴ small markdown files zip in memory.
 */
import { db } from '@/lib/db';
import { KIND_ORDER, sectionTitle } from '@/lib/brain-kinds';
import { brainGraphExport, brainMeasure, type BrainEdge, type BrainEdgeKind, type BrainNode, type BrainNodeType } from '@/lib/brain';
import { ensureCache, type CharacterRow } from '@/lib/character-cache';
import { SHOW_META } from '@/lib/types';
import type { NameOf } from '@/lib/vault/core';
import {
  cutEnd, deriveEpisodeOnePager, deriveFilmOnePager, filmCastRefs, listFilmStories,
  listEpisodeStories, onePagerMarkdown, templateNoteMarkdown, TEMPLATE_NOTE_TITLE,
  type StoryIndexEntry, type OnePager, type OnePagerRef,
} from '@/lib/one-pager';

const NOTE_DIR: Record<BrainNodeType, string> = {
  character: 'Characters',
  trope: 'Tropes',
  show: 'Shows',
  va: 'Voice Actors',
  episode: 'Episodes',
};

export interface VaultFile {
  path: string;
  data: string;
}

// ---------------------------------------------------------------------------
// note naming — unique across the WHOLE vault (Obsidian resolves [[links]]
// globally, so two different Batmans in two folders would collide)
// ---------------------------------------------------------------------------

/** Windows-safe note name (no \/:*?"<>| and no Obsidian wiki-syntax marks). */
function sanitizeNoteName(raw: string): string {
  return raw
    .replace(/["\\/:*?<>|#^\[\]]/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/[-. ]+$/g, '')
    .trim() || 'Unnamed';
}

/** The [[link]] name for a node — disambiguated on collision. */
function noteNameFor(node: BrainNode, charNameBySlug: Map<string, string>): string {
  let base: string;
  if (node.type === 'character' && node.slug) {
    base = charNameBySlug.get(node.slug) || node.label;
  } else if (node.type === 'episode') {
    base = `${node.sub ?? ''} ${node.label}`;
  } else {
    base = node.label;
  }
  return sanitizeNoteName(base);
}

// ---------------------------------------------------------------------------
// frontmatter
// ---------------------------------------------------------------------------

function yamlScalar(v: unknown): string {
  if (v == null) return 'null';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'null';
  const s = String(v);
  return /[\n"'#:{}\[\],&*!>%@`]/.test(s) ? JSON.stringify(s) : s;
}

function frontmatterBlock(fields: Record<string, unknown>): string {
  const lines = Object.entries(fields)
    .filter(([, v]) => v != null && v !== '')
    .map(([k, v]) => `${k}: ${yamlScalar(v)}`);
  return ['---', ...lines, '---', ''].join('\n');
}

function scoreFields(n: BrainNode): Record<string, unknown> {
  const sc = n.score;
  const out: Record<string, unknown> = { brain: sc?.brain ?? 0 };
  if (sc) {
    out.conn = sc.conn;
    out.degrees = sc.deg;
    out.salience_sum = sc.wdeg;
    out.wire_kinds = sc.kinds;
    if (sc.fan != null) out.fan = sc.fan;
    if (sc.screen != null) out.screen = sc.screen;
    if (sc.depth != null) out.depth = sc.depth;
    if (sc.usage != null) out.usage = sc.usage;
    if (sc.carriers != null) out.carriers = sc.carriers;
    if (sc.epsTagged != null) out.episodes_tagged = sc.epsTagged;
    if (sc.roles != null) out.roles = sc.roles;
    if (sc.eps != null) out.episodes = sc.eps;
    if (sc.rating != null) out.rating = sc.rating;
    if (sc.votes != null) out.votes = sc.votes;
  }
  return out;
}

// ---------------------------------------------------------------------------
// vault build
// ---------------------------------------------------------------------------

export interface VaultBuildResult {
  files: VaultFile[];
  noteCount: number;
  linkCount: number;
}

// ---------------------------------------------------------------------------
// the vault index — the shared substrate
//
// Both products built from this file (the full zip export and the per-node
// note API that powers the in-app Brain panels) need the same things: the
// exported graph, globally disambiguated note names, and the name→node
// resolution the [[wiki links]] point through. Building it once and caching
// it in memory keeps /api/brain?mode=note at note-generation cost instead
// of full-vault cost, and keeps the zip and the API naming the same note
// the same way — one source of truth for what "Batman.md" is.
// ---------------------------------------------------------------------------

type TropeRow = { key: string; title: string; laconic: string | null; description: string | null; url: string | null; category: string | null };
type EpRow = { id: string; synopsis: string | null; airDate: string | null; logline: string | null; tone: string | null };

export interface VaultIndex {
  nodes: BrainNode[];
  edges: BrainEdge[];
  nodeById: Map<string, BrainNode>;
  /** nodeId → the note name on disk ("Characters/Batman.md" → "Batman") */
  nameByNode: Map<string, string>;
  /** note name → nodeId — resolves [[links]] found in generated prose */
  idByName: Map<string, string>;
  neighbors: Map<string, Array<{ e: BrainEdge; otherId: string }>>;
  charBySlug: Map<string, CharacterRow>;
  tropeByKey: Map<string, TropeRow>;
  epById: Map<string, EpRow>;
  filmNameById: Map<string, string>;
  exportNameOf: NameOf;
  measure: Awaited<ReturnType<typeof brainMeasure>>;
  builtAt: number;
}

let indexCache: VaultIndex | null = null;
const INDEX_TTL = 10 * 60 * 1000;

export async function getVaultIndex(): Promise<VaultIndex> {
  if (indexCache && Date.now() - indexCache.builtAt < INDEX_TTL) return indexCache;

  const [{ nodes, edges }, measure] = await Promise.all([
    brainGraphExport(),
    brainMeasure(),
  ]);

  // ---- enrichment: full rows for profile sections ------------------------
  const chars = await ensureCache();
  const charBySlug = new Map(chars.map(c => [c.slug, c]));
  const tropeRows = await db.trope.findMany({
    select: { key: true, title: true, laconic: true, description: true, url: true, category: true },
  });
  const tropeByKey = new Map(tropeRows.map(t => [t.key, t]));
  const epRows = await db.episode.findMany({
    select: { id: true, synopsis: true, airDate: true, logline: true, tone: true },
  });
  const epById = new Map(epRows.map(e => [e.id, e]));

  // ---- unique note names (global pass) ------------------------------------
  // Within a collision group the bare name belongs to the MOST PROMINENT
  // node (Batman is batman-bruce-wayne, not whichever Batman a map iterator
  // happens to visit first) — rank by weight, tiebreak by BrainScore.
  const nameByNode = new Map<string, string>();
  {
    const groups = new Map<string, BrainNode[]>();
    for (const n of nodes) {
      const b = noteNameFor(n, new Map());
      let arr = groups.get(b);
      if (!arr) { arr = []; groups.set(b, arr); }
      arr.push(n);
    }
    for (const [base, group] of groups) {
      group.sort((x, y) => (y.score?.brain ?? y.weight) - (x.score?.brain ?? x.weight));
      const taken = new Set<string>();
      for (let i = 0; i < group.length; i++) {
        const n = group[i];
        let name = base;
        if (i > 0) {
          let alt: string | null = null;
          if (n.type === 'character' && n.slug) {
            const full = charBySlug.get(n.slug)?.name || '';
            const parts = full.split(' / ');
            if (parts.length > 1 && parts[1].trim()) alt = `${base} (${parts[1].trim()})`;
          }
          let candidate = sanitizeNoteName(alt && !taken.has(sanitizeNoteName(alt))
            ? alt
            : `${base} (${n.slug || n.key || n.show || n.id})`);
          while (taken.has(candidate)) candidate = sanitizeNoteName(`${candidate} ${n.id}`);
          name = candidate;
        }
        taken.add(name);
        nameByNode.set(n.id, name);
      }
    }
  }
  const idByName = new Map<string, string>();
  for (const [id, name] of nameByNode) idByName.set(name, id);

  const linkTo = (id: string) => nameByNode.get(id) || id;

  // ---- Story One-Pager machinery -----------------------------------------
  // The export's link convention: every one-pager ref resolves to the note
  // name this vault just assigned (global disambiguation pass above), so
  // the story notes and the character/trope/episode notes point at each
  // other through the exact names on disk — the wiring is bidirectional in
  // Obsidian's backlinks pane.
  const tropeKeyByTitle = new Map<string, string>();
  const tropeKeyByNorm = new Map<string, string>();
  for (const t of tropeRows) {
    tropeKeyByTitle.set(t.title, t.key);
    tropeKeyByNorm.set(t.title.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, ''), t.key);
  }
  const filmNameById = new Map<string, string>();
  for (const f of await listFilmStories()) filmNameById.set(f.id, sanitizeNoteName(f.title));
  const exportNameOf: NameOf = (ref: OnePagerRef): string => {
    switch (ref.kind) {
      case 'character':
        return nameByNode.get(`character:${ref.slug}`) || sanitizeNoteName(ref.label);
      case 'trope': {
        const key = tropeKeyByTitle.get(ref.title) || tropeKeyByNorm.get(ref.title.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, ''));
        return (key && nameByNode.get(`trope:${key}`)) || sanitizeNoteName(ref.label);
      }
      case 'episode':
        return nameByNode.get(`episode:${ref.id}`) || sanitizeNoteName(ref.label);
      case 'show':
        return nameByNode.get(`show:${ref.key}`) || sanitizeNoteName(ref.label);
      case 'film':
        return filmNameById.get(ref.id) || sanitizeNoteName(ref.label);
    }
  };

  // ---- adjacency (neighbor map) from the exported edges -------------------
  const neighbors = new Map<string, Array<{ e: BrainEdge; otherId: string }>>();
  for (const e of edges) {
    for (const [self, other] of [[e.a, e.b], [e.b, e.a]] as Array<[string, string]>) {
      let arr = neighbors.get(self);
      if (!arr) { arr = []; neighbors.set(self, arr); }
      arr.push({ e, otherId: other });
    }
  }

  indexCache = {
    nodes, edges,
    nodeById: new Map(nodes.map(n => [n.id, n])),
    nameByNode, idByName, neighbors,
    charBySlug, tropeByKey, epById, filmNameById,
    exportNameOf, measure,
    builtAt: Date.now(),
  };
  return indexCache;
}

/** One [[wiki link]] as the note API reports it — the name on disk plus the
 *  graph node it resolves to (null = a link the prose carries to something
 *  outside the exported graph). */
export interface NodeNoteLink {
  name: string;
  targetId: string | null;
  kind: BrainEdgeKind | 'ref';
}

export interface NodeNote {
  id: string;
  type: BrainNodeType;
  name: string;
  path: string;
  markdown: string;
  links: NodeNoteLink[];
}

// ---- episode one-pagers — derived once, shared by zip and note API --------

const onePagerCache = new Map<string, OnePager | null>();

async function onePagerFor(idx: VaultIndex, nodeId: string): Promise<OnePager | null> {
  if (onePagerCache.has(nodeId)) return onePagerCache.get(nodeId) ?? null;
  const epId = nodeId.slice('episode:'.length);
  let op: OnePager | null = null;
  try {
    op = await deriveEpisodeOnePager(epId, idx.exportNameOf);
  } catch { /* per-story degradation */ }
  onePagerCache.set(nodeId, op);
  return op;
}

// ---------------------------------------------------------------------------
// note assembly — shared by buildVault (all notes) and nodeNote (one note)
// ---------------------------------------------------------------------------

/** The body of one node's note: profile lead, wiring sections ordered by
 *  meaning, every [[link]] recorded into `links` for the note API. */
function nodeSections(
  idx: VaultIndex,
  n: BrainNode,
  onePager: OnePager | null,
  links?: NodeNoteLink[],
): string[] {
  const { charBySlug, tropeByKey, epById, nameByNode, neighbors } = idx;
  const sections: string[] = [];
  const record = (targetId: string, kind: BrainEdgeKind | 'ref') => {
    if (!links) return;
    links.push({ name: nameByNode.get(targetId) || targetId, targetId, kind });
  };

  // profile lead per type
  if (n.type === 'character' && n.slug) {
    const c = charBySlug.get(n.slug);
    if (c) {
      const lead: string[] = [];
      const bible = c.narrative && typeof c.narrative === 'object' ? c.narrative as Record<string, unknown> : null;
      if (bible?.logline) lead.push(`> ${String(bible.logline)}`);
      if (c.roleType) lead.push(`**Casting archetype:** ${c.roleType}`);
      if (c.alignment) lead.push(`**Alignment:** ${c.alignment}`);
      if (Array.isArray(c.powers) && c.powers.length) lead.push(`**Powers/skills:** ${c.powers.slice(0, 8).join(', ')}`);
      if (c.backstory) lead.push(`**Backstory:** ${String(c.backstory).slice(0, 400)}${String(c.backstory).length > 400 ? '…' : ''}`);
      if (Array.isArray(c.storyHooks) && c.storyHooks.length) {
        lead.push('**Story hooks:**');
        for (const h of c.storyHooks.slice(0, 4)) lead.push(`- ${String(h)}`);
      }
      if (lead.length) sections.push(lead.join('\n'));
    }
  }
  if (n.type === 'trope' && n.key) {
    const t = tropeByKey.get(n.key);
    if (t?.laconic) sections.push(`> ${t.laconic}`);
    if (t?.description) sections.push(String(t.description).slice(0, 500) + (String(t.description).length > 500 ? '…' : ''));
    if (t?.url) sections.push(`[TVTropes](${t.url})`);
  }
  if (n.type === 'episode') {
    if (onePager) {
      // the Story One-Pager IS the note's body — every template section,
      // derived from this episode's own record and wired with [[links]]
      sections.unshift(onePagerMarkdown(onePager, idx.exportNameOf));
    } else {
      // degradation: the previous dossier shape still carries the story
      const rawId = n.id.slice('episode:'.length);
      const ep = epById.get(rawId);
      if (ep?.synopsis) sections.push(`> ${String(ep.synopsis).slice(0, 500)}`);
      if (ep?.airDate) sections.push(`**Aired:** ${ep.airDate}`);
    }
  }
  if (n.type === 'show' && n.show) {
    const meta = SHOW_META[n.show];
    if (meta?.year) sections.push(`**Years:** ${meta.year}`);
  }

  // wiring sections, most meaningful kind first, strongest wire first
  const adj = neighbors.get(n.id) || [];
  const order = KIND_ORDER[n.type];
  const byKind = new Map<BrainEdgeKind, Array<{ e: BrainEdge; otherId: string }>>();
  for (const l of adj) {
    const arr = byKind.get(l.e.kind) || [];
    arr.push(l);
    byKind.set(l.e.kind, arr);
  }
  const linkTo = (id: string) => nameByNode.get(id) || id;
  for (const kind of order) {
    const arr = (byKind.get(kind) || []).slice();
    if (arr.length === 0) continue;
    arr.sort((x, y) => {
      // featured lists read best by episode rating; the rest by salience
      if (kind === 'featured' || kind === 'tagged' || kind === 'hosts') {
        return (y.e.n ?? 0) - (x.e.n ?? 0);
      }
      return y.e.w - x.e.w;
    });
    const lines: string[] = [`## ${sectionTitle(n.type, kind)}`];
    if (kind === 'bond' && n.type === 'character' && n.slug) {
      // Canon Bonds read from the raw relationship rows — the typed bond
      // PLUS its full note (the graph edge carries only the type). The
      // notes are the vault's own words about why the wire exists.
      const c = charBySlug.get(n.slug);
      const rels = Array.isArray(c?.relationships) ? c!.relationships as Array<{ slug?: string; type?: string; note?: string }> : [];
      const seenSlugs = new Set<string>();
      for (const r of rels) {
        const slug = r?.slug;
        if (!slug || seenSlugs.has(slug)) continue;
        seenSlugs.add(slug);
        const type = String(r.type || 'linked');
        const note = r.note ? ` — ${String(r.note).slice(0, 160)}${String(r.note).length > 160 ? '…' : ''}` : '';
        const targetId = `character:${slug}`;
        if (nameByNode.has(targetId)) {
          record(targetId, 'bond');
          lines.push(`- [[${linkTo(targetId)}]] — ${type}${note}`);
        } else {
          lines.push(`- *${slug}* — ${type} (outside the vault)${note}`);
        }
      }
      sections.push(lines.join('\n'));
      continue;
    }
    for (const { e, otherId } of arr) {
      record(otherId, kind);
      const tail: string[] = [];
      if (e.n != null && e.n > 0 && kind !== 'bond') tail.push(String(e.n));
      if (e.lift != null) tail.push(`${e.lift}× chance`);
      if (e.label) tail.push(e.label);
      lines.push(`- [[${linkTo(otherId)}]]${tail.length ? ` — ${tail.join(' · ')}` : ''}`);
    }
    sections.push(lines.join('\n'));
  }
  // kinds outside the type's preferred order still belong in the note
  for (const [kind, arr] of byKind) {
    if (order.includes(kind) || arr.length === 0) continue;
    const lines: string[] = [`## ${sectionTitle(n.type, kind)}`];
    for (const { e, otherId } of arr.slice(0, 60)) {
      record(otherId, kind);
      lines.push(`- [[${linkTo(otherId)}]]${e.label ? ` — ${e.label}` : ''}`);
    }
    sections.push(lines.join('\n'));
  }
  return sections.filter(Boolean);
}

/** The frontmatter of one node's note — BrainScore sheet plus type fields. */
function nodeFrontmatter(idx: VaultIndex, n: BrainNode, onePager: OnePager | null): Record<string, unknown> {
  const front: Record<string, unknown> = { ...scoreFields(n), type: n.type };
  if (n.slug) front.slug = n.slug;
  if (n.key) front.trope = n.key;
  if (n.show) front.show = SHOW_META[n.show]?.name || n.show;
  if (n.sub && n.type !== 'episode') front.note = n.sub;
  if (n.type === 'trope' && n.key && idx.tropeByKey.get(n.key)?.category) front.category = idx.tropeByKey.get(n.key)!.category;
  // Story One-Pager fields — queryable from Obsidian's sidebar
  if (n.type === 'episode' && onePager) {
    front.one_pager = true;
    front.gut_check = `${onePager.gutPass}/${onePager.gutCheck.length}`;
    front.protagonist = idx.exportNameOf(onePager.characters.protagonist.ref);
    if (onePager.characters.opposition.ref) front.opposition = idx.exportNameOf(onePager.characters.opposition.ref);
    front.dramatic_question = onePager.logline.dramaticQuestion;
  }
  return front;
}

/** One node's full note — the exact file the zip would hold, served alone
 *  so the app can show the vault note behind any character, trope, show or
 *  episode without building 35k files. [[links]] resolve to graph nodes so
 *  the UI can turn every wire into in-app navigation. */
export async function nodeNote(id: string): Promise<NodeNote | null> {
  const idx = await getVaultIndex();
  const n = idx.nodeById.get(id);
  if (!n) return null;
  const onePager = n.type === 'episode' ? await onePagerFor(idx, n.id) : null;
  const links: NodeNoteLink[] = [];
  const sections = nodeSections(idx, n, onePager, links);
  const name = idx.nameByNode.get(n.id)!;
  const markdown = `${frontmatterBlock(nodeFrontmatter(idx, n, onePager))}\n${sections.join('\n\n')}\n`;
  // resolve [[names]] embedded in one-pager prose (the one-pager writes its
  // own links through exportNameOf; the wiring sections already recorded)
  const seen = new Set(links.map(l => l.name));
  for (const m of markdown.matchAll(/\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/g)) {
    const raw = m[1].trim();
    if (seen.has(raw)) continue;
    seen.add(raw);
    links.push({ name: raw, targetId: idx.idByName.get(raw) ?? null, kind: 'ref' });
  }
  return {
    id: n.id,
    type: n.type,
    name,
    path: `${NOTE_DIR[n.type]}/${name}.md`,
    markdown,
    links,
  };
}

/** The vault's honest size — notes are graph nodes (+ the index notes the
 *  zip adds); links are the directed [[wires]] those notes write (each edge
 *  appears in both endpoints' notes). */
export async function vaultStats(): Promise<{
  notes: number;
  links: number;
  episodes: number;
  films: number;
  byType: Record<BrainNodeType, number>;
}> {
  const idx = await getVaultIndex();
  const byType: Record<BrainNodeType, number> = { character: 0, trope: 0, show: 0, va: 0, episode: 0 };
  let links = 0;
  for (const n of idx.nodes) {
    byType[n.type]++;
    links += idx.neighbors.get(n.id)?.length ?? 0;
  }
  return {
    notes: idx.nodes.length,
    links,
    episodes: byType.episode,
    films: idx.filmNameById.size,
    byType,
  };
}

// ---------------------------------------------------------------------------
// the full vault — the zip download
// ---------------------------------------------------------------------------

export async function buildVault(): Promise<VaultBuildResult> {
  const idx = await getVaultIndex();
  const { nodes, nameByNode, filmNameById } = idx;

  // Derive every episode's one-pager up front (the kindred pass reads the
  // whole archive per story; doing it once here keeps the node loop sync).
  // A failed derivation degrades that episode to its previous dossier shape.
  const episodeOnePagers = new Map<string, OnePager>();
  for (const n of nodes) {
    if (n.type !== 'episode') continue;
    const op = await onePagerFor(idx, n.id);
    if (op) episodeOnePagers.set(n.id, op);
  }

  const files: VaultFile[] = [];
  let linkCount = 0;
  const pushNote = (node: BrainNode, front: Record<string, unknown>, bodySections: string[]) => {
    const dir = NOTE_DIR[node.type];
    const name = nameByNode.get(node.id)!;
    const body = bodySections.filter(Boolean).join('\n\n');
    files.push({ path: `${dir}/${name}.md`, data: `${frontmatterBlock(front)}\n${body}\n` });
  };

  // ---- per-node notes ------------------------------------------------------
  for (const n of nodes) {
    const links: NodeNoteLink[] = [];
    const sections = nodeSections(idx, n, episodeOnePagers.get(n.id) ?? null, links);
    linkCount += links.length;
    pushNote(n, nodeFrontmatter(idx, n, episodeOnePagers.get(n.id) ?? null), sections);
  }

  // ---- Films/ — the feature stories, wired to the same brain ---------------
  const filmEntries: Array<{ id: string; title: string; year: number; name: string; op: OnePager }> = [];
  for (const f of await listFilmStories()) {
    let filmOp: OnePager | null = null;
    try { filmOp = await deriveFilmOnePager(f.id, idx.exportNameOf); } catch (e) {
      console.error('film one-pager failed in export:', f.id, e instanceof Error ? e.message : e);
    }
    if (!filmOp) continue;
    const name = filmNameById.get(f.id) || sanitizeNoteName(f.title);
    filmEntries.push({ id: f.id, title: f.title, year: f.year, name, op: filmOp });
    const castRefs = await filmCastRefs(f.id);
    const wiring: string[] = [];
    if (castRefs.length) {
      wiring.push('## Featured Cast');
      for (const { ref, role } of castRefs) {
        linkCount++;
        const roleTag = role === 'lead' ? ' — lead' : role === 'support' ? ' — support' : '';
        wiring.push(`- [[${idx.exportNameOf(ref)}]]${roleTag}`);
      }
    }
    const front: Record<string, unknown> = {
      type: 'film', film: f.id, year: f.year,
      gut_check: `${filmOp.gutPass}/${filmOp.gutCheck.length}`,
      protagonist: idx.exportNameOf(filmOp.characters.protagonist.ref),
    };
    const body = `${onePagerMarkdown(filmOp, idx.exportNameOf)}\n\n${wiring.join('\n')}\n`;
    files.push({
      path: `Films/${name}.md`,
      data: `${frontmatterBlock(front)}\n${body}`,
    });
  }

  // ---- STORIES.md — the map of every story in the brain --------------------
  const storyIndex = await listEpisodeStories();
  files.push({
    path: 'STORIES.md',
    data: buildStoriesIndex(storyIndex, episodeOnePagers, filmEntries, idx.exportNameOf),
  });

  // ---- the working template — the machine behind every one-pager -----------
  files.push({
    path: `${TEMPLATE_NOTE_TITLE}.md`,
    data: `---\ntype: template\npinned: true\n---\n\n${templateNoteMarkdown()}`,
  });

  // ---- BRAIN.md — the map of content: measurement + leaderboards -----------
  files.push({
    path: 'BRAIN.md',
    data: buildBrainIndex(
      nodes, idx.measure, (id) => nameByNode.get(id) || id,
      { episodes: episodeOnePagers.size, films: filmEntries.length },
    ),
  });

  return { files, noteCount: files.length, linkCount };
}
function pctLine(label: string, c: { total: number; have: number; pct: number }): string {
  return `| ${label} | ${c.have.toLocaleString('en-US')} / ${c.total.toLocaleString('en-US')} | ${c.pct}% |`;
}

const STORY_SHOW_ORDER = ['btas', 'tnba', 'beyond', 'stas', 'jl', 'jlu', 'batman2004', 'spiderman'];

/** STORIES.md — the Map of Content for every story in the brain. Every
 *  episode and film one-pager, grouped by show, rated, and gut-checked. */
function buildStoriesIndex(
  storyIndex: StoryIndexEntry[],
  episodeOnePagers: Map<string, OnePager>,
  filmEntries: Array<{ id: string; title: string; year: number; name: string; op: OnePager }>,
  nameOf: NameOf,
): string {
  const lines: string[] = [
    '---',
    'type: moc',
    '---',
    '',
    '# Stories',
    '',
    `Every story in the brain carries the [[Story One-Pager Template]] — premise,`,
    'logline, story, character sheets, world & stakes, the eight key beats,',
    'ending & theme, and a **computed gut check** that audits the story\u2019s own',
    'wiring and cites its evidence. This index is the shelf they live on.',
    '',
  ];

  const byShow = new Map<string, StoryIndexEntry[]>();
  for (const e of storyIndex) {
    const arr = byShow.get(e.show) || [];
    arr.push(e);
    byShow.set(e.show, arr);
  }
  const showKeys = [
    ...STORY_SHOW_ORDER.filter(k => byShow.has(k)),
    ...Array.from(byShow.keys()).filter(k => !STORY_SHOW_ORDER.includes(k)),
  ];

  for (const key of showKeys) {
    const eps = (byShow.get(key) || []).sort((a, b) => b.rating - a.rating);
    const showName = eps[0]?.showName || SHOW_META[key]?.name || key;
    const meta = SHOW_META[key];
    lines.push(`## [[${nameOf({ kind: 'show', key, label: showName })}]]`);
    lines.push('');
    lines.push(`${meta?.year ? `${meta.year} \u00b7 ` : ''}${eps.length} stories \u00b7 mean rating ${(eps.reduce((a, e) => a + e.rating, 0) / Math.max(1, eps.length)).toFixed(1)}`);
    lines.push('');
    for (const e of eps) {
      const op = episodeOnePagers.get(`episode:${e.id}`);
      const gut = op ? ` \u00b7 gut ${op.gutPass}/${op.gutCheck.length}` : '';
      const q = op ? ` \u2014 ${op.logline.dramaticQuestion}` : '';
      lines.push(`- [[${nameOf({ kind: 'episode', id: e.id, label: e.title })}]] \u2014 \u2605${e.rating.toFixed(1)}${gut}${q}`);
    }
    lines.push('');
  }

  if (filmEntries.length) {
    lines.push('## Feature films');
    lines.push('');
    for (const f of filmEntries) {
      lines.push(`- [[${f.name}]] (${f.year}) \u00b7 gut ${f.op.gutPass}/${f.op.gutCheck.length} \u2014 ${cutEnd(f.op.logline.text, 160)}`);
    }
    lines.push('');
  }

  lines.push('## How every one-pager here is built');
  lines.push('');
  lines.push('Each field is derived from the story\u2019s own record \u2014 the recap feeds the beats,');
  lines.push('the cast\u2019s dramatic bibles feed the character sheets, the tagged tropes are the');
  lines.push('expected scenes, and comparable titles are real story-DNA links measured across');
  lines.push('the archive. The machine is documented in the [[Story One-Pager Template]]; to');
  lines.push('cast a NEW story, create a note, link its cast with [[wiki links]], and run the');
  lines.push('forge (the wand in the note toolbar in the web vault, or');
  lines.push('POST /api/one-pager with { cast, idea }).');
  lines.push('');

  return lines.join('\n');
}

function buildBrainIndex(
  nodes: BrainNode[],
  m: Awaited<ReturnType<typeof brainMeasure>>,
  linkTo: (id: string) => string,
  stories: { episodes: number; films: number },
): string {
  const byScore = (t: BrainNodeType, n = 15) =>
    nodes.filter(x => x.type === t && x.score)
      .sort((a, b) => (b.score!.brain - a.score!.brain) || (b.weight - a.weight))
      .slice(0, n);

  const board = (t: BrainNodeType, metric: (x: BrainNode) => string) => {
    const rows = byScore(t).map((x, i) =>
      `| ${i + 1} | [[${linkTo(x.id)}]] | ${x.score!.brain} | ${metric(x)} |`);
    return [
      `| # | Note | BrainScore | Measured by |`,
      `|---|------|-----------:|-------------|`,
      ...rows,
    ].join('\n');
  };

  const integ = (label: string, cell: { total: number; resolved: number; pct: number; unresolvedSamples: string[] }) => {
    const samples = cell.unresolvedSamples.length
      ? `\n\n  Unresolved samples: ${cell.unresolvedSamples.slice(0, 6).map(s => `\`${s}\``).join(', ')}${cell.unresolvedSamples.length > 6 ? '…' : ''}`
      : '';
    return `| ${label} | ${cell.resolved.toLocaleString('en-US')} / ${cell.total.toLocaleString('en-US')} | ${cell.pct}% |${samples}`;
  };

  const lines: string[] = [
    '---',
    'type: moc',
    `generated: ${m.generatedAt}`,
    '---',
    '',
    '# The Brain',
    '',
    'The vault as one connected organ: every character, trope, show, episode',
    'and voice actor wired to every measured connection, scored per node and',
    'audited end to end. This note is the map of content — every number below',
    'was counted from the live graph, not asserted.',
    '',
    '## Census',
    '',
    `| Kind | Nodes |`,
    `|------|------:|`,
    ...(['character', 'trope', 'show', 'va', 'episode'] as BrainNodeType[]).map(t => `| ${t} | ${m.nodes[t].toLocaleString('en-US')} |`),
    `| **total** | **${m.nodes.total.toLocaleString('en-US')}** |`,
    '',
    `**Wires:** ${m.edges.total.toLocaleString('en-US')} measured connections — ` +
      Object.entries(m.edges).filter(([k]) => k !== 'total')
        .map(([k, v]) => `${k} ${(v || 0).toLocaleString('en-US')}`).join(' · '),
    '',
    '## Character wiring coverage',
    '',
    `| Wire | Characters | Coverage |`,
    `|------|-----------:|---------:|`,
    pctLine('Trope DNA (carries)', m.characters.tropeCarriers),
    pctLine('Canon bonds', m.characters.canonBonds),
    pctLine('Screen duos', m.characters.screenDuos),
    pctLine('Voice credits', m.characters.voiceCredited),
    pctLine('Featured episodes', m.characters.episodeFeatured),
    pctLine('Show appearances', m.characters.showAppearances),
    pctLine('Narrative bibles', m.characters.narrativeBibles),
    pctLine('Fan scores', m.characters.fanScored),
    pctLine('**Fully wired**', m.characters.fullyWired),
    '',
    `Average wiring breadth: **${m.characters.avgKinds} distinct edge kinds** per character.`,
    '',
    '## Join integrity — every resolution the build attempted',
    '',
    `| Join | Resolved | Rate |`,
    `|------|---------:|-----:|`,
    integ('Character trope mentions → dictionary', m.integrity.tropeMentions).split('\n')[0],
    integ('Episode trope tags → dictionary', m.integrity.episodeTropeTags).split('\n')[0],
    integ('Episode cast refs → vault characters', m.integrity.episodeCastRefs).split('\n')[0],
    integ('Episode guest credits → known VAs', m.integrity.episodeGuestCredits).split('\n')[0],
    integ('Bond targets → vault characters', m.integrity.bondTargets).split('\n')[0],
    '',
    '## Structure',
    '',
    `- **Islands** (disconnected components): ${m.structure.islands}`,
    `- **Orphan nodes** (no wires at all): ${m.structure.orphanCount.toLocaleString('en-US')}` +
      (m.structure.orphans.length
        ? ` — largest: ${m.structure.orphans.slice(0, 5).map(o => `${o.label} (${o.type}, w ${o.weight})`).join(', ')}`
        : ''),
    `- **Average degree**: ` + Object.entries(m.structure.avgDegree)
      .map(([k, v]) => `${k} ${(v || 0).toFixed(1)}`).join(' · '),
    `- **Hubs**: ` + m.structure.topHubs.slice(0, 5).map(h => `${h.label} (${h.deg})`).join(', '),
    '',
    `## Stories`,
    '',
    `Every story carries the Story One-Pager Template, wired and audited:`,
    '',
    `- **Episode one-pagers**: ${stories.episodes.toLocaleString('en-US')} — premise, logline, beats, sheets, gut check`,
    `- **Film one-pagers**: ${stories.films.toLocaleString('en-US')} in \`Films/\``,
    `- The index: [[STORIES]] · The machine: [[Story One-Pager Template]]`,
    '',
    '## Scored leaderboards',
    '',
    '### Characters — brain = .35·conn + .25·fan + .25·screen + .15·depth',
    board('character', x => `fan ${x.score!.fan ?? 0} · screen ${x.score!.screen ?? 0} · depth ${x.score!.depth ?? 0}`),
    '',
    '### Tropes — brain = .50·conn + .30·spread + .20·usage',
    board('trope', x => `${(x.score!.carriers ?? 0).toLocaleString('en-US')} carriers · usage ${(x.score!.usage ?? 0).toLocaleString('en-US')}`),
    '',
    '### Voice actors — brain = connectivity among VAs · roles = distinct characters',
    board('va', x => `${x.score!.roles ?? 0} roles`),
    '',
    '### Shows — brain = connectivity · episodes archived and mean rating in the sheet',
    board('show', x => `${x.score!.eps ?? 0} episodes · rating ${x.score!.rating ?? '—'}`),
    '',
    '### Episodes — brain = rating ×10 (the archive\'s own measurement)',
    board('episode', x => `rating ${x.score!.rating ?? '—'} · ${(x.score!.votes ?? 0).toLocaleString('en-US')} votes`),
    '',
    '## Folders',
    '',
    '- `Characters/` — one note per character, wiring sections per kind',
    '- `Tropes/` — one note per trope, carriers and screen evidence',
    '- `Shows/` — one note per series',
    '- `Episodes/` — one note per archived episode, carrying the full Story One-Pager',
    '- `Films/` — the feature stories as wired one-pagers',
    '- `Voice Actors/` — one note per VA, roles and guest credits',
    '- `STORIES.md` — the map of every story, rated and gut-checked',
    '- `Story One-Pager Template.md` — the working template and its forge',
    '',
    'Open the graph view, click any node, follow the wires. Everything here is',
    'measured, not curated.',
    '',
  ];
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// STORE-method zip — written by hand, no dependencies
// ---------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Zip a flat file list using STORE (no compression) — deterministic, in-memory. */
export function zipStore(files: VaultFile[]): Uint8Array {
  const enc = new TextEncoder();
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;

  for (const f of files) {
    const nameBytes = enc.encode(f.path);
    const dataBytes = enc.encode(f.data);
    const crc = crc32(dataBytes);

    // fixed DOS timestamp 1980-01-01 00:00 — content carries its own dates
    const local = new Uint8Array(30 + nameBytes.length + dataBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);       // version needed
    lv.setUint16(6, 0, true);        // flags
    lv.setUint16(8, 0, true);        // method = STORE
    lv.setUint16(10, 0, true);       // time
    lv.setUint16(12, 0x0021, true);  // date
    lv.setUint32(14, crc, true);
    lv.setUint32(18, dataBytes.length, true); // csize
    lv.setUint32(22, dataBytes.length, true); // size
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);       // extra len
    local.set(nameBytes, 30);
    local.set(dataBytes, 30 + nameBytes.length);
    locals.push(local);

    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0x0021, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, dataBytes.length, true);
    cv.setUint32(24, dataBytes.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);  // local header offset
    central.set(nameBytes, 46);
    centrals.push(central);

    offset += local.length;
  }

  const centralSize = centrals.reduce((a, c) => a + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);

  const total = offset + centralSize + 22;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const chunk of [...locals, ...centrals, eocd]) {
    out.set(chunk, pos);
    pos += chunk.length;
  }
  return out;
}
