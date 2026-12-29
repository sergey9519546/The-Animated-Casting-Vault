// Shared vault types + pure helpers. Importable from both server and client.

export type WikiKind = 'note' | 'character' | 'trope' | 'episode' | 'film' | 'ghost';

export type NoteDTO = {
  id: string;
  title: string;
  content: string;
  folder: string;
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
};

export type CharacterPage = {
  kind: 'character';
  slug: string;
  name: string;
  aliases: string[];
  franchise: string;
  tier: string;
  alignment: string;
  roleType: string | null;
  fanScore: number;
  showCount: number;
  imagePath: string | null;
  powers: string[];
  backstory: string | null;
  tropes: string[];
  shows: string[];
  voiceActors: string[];
  relationships: { slug: string; name: string; type: string; note: string | null }[];
  episodes: { key: string; label: string; show: string; rating: number }[];
};

export type TropePage = {
  kind: 'trope';
  key: string;
  title: string;
  laconic: string | null;
  description: string | null;
  category: string | null;
  url: string;
  characters: string[];
};

// ---------------------------------------------------------------- one-pager
// The Story One-Pager contract — shared by the server-side derivation
// engine (lib/one-pager.ts), the episode wiki page and the Obsidian brain
// export. Pure types: safe on the client.

export type OnePagerRef =
  | { kind: 'character'; slug: string; label: string }
  | { kind: 'trope'; title: string; label: string }
  | { kind: 'episode'; id: string; label: string }
  | { kind: 'show'; key: string; label: string }
  | { kind: 'film'; id: string; label: string };

/** The character arm of the ref union — what charRef() builds and
 *  filmCastRefs() returns: a ref that always carries a slug. */
export type CharacterRef = Extract<OnePagerRef, { kind: 'character' }>;

/** A ref → display-name resolver. The plain form reads `ref.label`; the
 *  vault export wraps it so a name can also carry its folder prefix. */
export type NameOf = (ref: OnePagerRef) => string;

export type GutCheckItem = {
  check: string;
  pass: boolean;
  /** what the audit actually measured — the evidence behind the verdict */
  evidence: string;
};

export type ProtagonistSheet = {
  ref: OnePagerRef;
  who: string;
  want: string;
  need: string;
  falseBelief: string;
  flaw: string;
  line: string;
  /** where the sheet was read from — the field's own provenance */
  source: string;
};

export type OppositionSheet = {
  ref: OnePagerRef | null;
  who: string;
  logic: string;
  exploit: string;
  source: string;
};

export type AllySheet = { ref: OnePagerRef; who: string; help: string };

export type Comparable = { ref: OnePagerRef; how: string };

export type OnePager = {
  kind: 'episode' | 'film' | 'draft';
  title: string;
  /** display label of the story's container (show / film series) */
  container?: string;
  header: {
    format: string;
    length: string;
    audience: string;
    genreTone: string;
    status: string;
  };
  premise: { experience: string; expectedScenes: OnePagerRef[] };
  logline: {
    text: string;
    fresh: string;
    comparables: Comparable[];
    dramaticQuestion: string;
    whyNow: string;
  };
  story: string;
  characters: {
    protagonist: ProtagonistSheet;
    opposition: OppositionSheet;
    ally: AllySheet | null;
  };
  world: {
    worldRule: string;
    stakes: string;
    pressure: string;
    noWayOut: string;
    lookSound: string;
  };
  beats: Array<{ label: string; text: string }>;
  ending: { outcome: string; change: string; themeQuestion: string; themeAnswer: string };
  formatAddon: string;
  gutCheck: GutCheckItem[];
  gutPass: number;
  /** the refs a renderer must make clickable (chips on the web page) */
  refs: OnePagerRef[];
};

export type EpisodePage = {
  kind: 'episode';
  id: string;
  title: string;
  show: string;
  season: number;
  episode: number;
  rating: number;
  votes: number;
  synopsis: string | null;
  logline: string | null;
  tropes: string[];
  guests: string[];
  characters: string[];
  /** the Story One-Pager derived from this episode's own record */
  onePager: OnePager | null;
};

export type GhostPage = { kind: 'ghost'; title: string };
export type NoteRefPage = { kind: 'note'; id: string; title: string };

export type FilmPage = {
  kind: 'film';
  id: string;
  title: string;
  year: number;
  runtime: string | null;
  cast: string[];
  onePager: OnePager | null;
};

export type EntityPage = CharacterPage | TropePage | EpisodePage | FilmPage | GhostPage | NoteRefPage;

export type GraphNode = {
  key: string;
  title: string;
  kind: WikiKind;
  auto?: boolean;
};

export type GraphEdge = { source: string; target: string };

export type GraphEntities = {
  nodes: GraphNode[];
  edges: GraphEdge[];
  resolved: Record<string, { key: string; kind: WikiKind } | null>;
};

export type Suggestions = {
  notes: { id: string; title: string; folder: string }[];
  characters: { name: string; slug: string; franchise: string; fanScore: number }[];
  tropes: { key: string; title: string; category: string | null }[];
  episodes: { id: string; title: string; show: string; rating: number }[];
  films: { id: string; title: string; year: number }[];
};

// ---------------------------------------------------------------- parsing

export const WIKI_LINK_RE = /\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g;
export const WIKI_TAG_RE = /(^|\s)#([A-Za-z][A-Za-z0-9_-]*)/g;

/** Removes fenced + inline code so wiki-links inside backticks are ignored. */
export function stripCode(content: string): string {
  return content
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`\n]*`/g, ' ');
}

/** Unique wiki-link targets of a note, in order of first appearance. */
export function parseLinks(content: string): string[] {
  const src = stripCode(content);
  const out: string[] = [];
  const seen = new Set<string>();
  const re = new RegExp(WIKI_LINK_RE.source, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    const target = m[1].trim();
    if (target && !seen.has(target)) {
      seen.add(target);
      out.push(target);
    }
  }
  return out;
}

/** Unique #tags of a note. */
export function parseTags(content: string): string[] {
  const src = stripCode(content);
  const out: string[] = [];
  const seen = new Set<string>();
  const re = new RegExp(WIKI_TAG_RE.source, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    const tag = m[2];
    if (!seen.has(tag)) {
      seen.add(tag);
      out.push(tag);
    }
  }
  return out;
}

export function findWikiLinks(content: string, title: string): number[] {
  const src = stripCode(content);
  const re = new RegExp(`\\[\\[\\s*${escapeRegExp(title)}\\s*(\\|[^\\]]*)?\\]\\]`, 'gi');
  const positions: number[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) positions.push(m.index);
  return positions;
}

/** Short context snippet around the first mention of `title` in `content`. */
export function linkSnippet(content: string, title: string, radius = 52): string {
  const positions = findWikiLinks(content, title);
  if (positions.length === 0) return '';
  const idx = positions[0];
  const start = Math.max(0, idx - radius);
  const end = Math.min(content.length, idx + title.length + 2 + radius);
  return `${start > 0 ? '… ' : ''}${content.slice(start, end).replace(/\s+/g, ' ').trim()}${end < content.length ? ' …' : ''}`;
}

export function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function slugify(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** TVTropes-style key normalization: character.tropes stores CamelCase keys
 *  ("AbusiveParents") while Trope.key is lowercase ("abusiveparents"). */
export function normalizeTropeKey(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

export function wordCount(s: string): number {
  return s.trim() ? s.trim().split(/\s+/).length : 0;
}

export function parseJsonArray<T>(raw: string | null | undefined): T[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}
