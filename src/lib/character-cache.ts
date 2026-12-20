/**
 * In-memory character cache for the read-heavy library APIs.
 * Loaded once from Prisma on first request; invalidated by sync.
 */
import { db } from '@/lib/db';

export interface CharacterRow {
  id: string; slug: string; name: string; aliases: string[];
  franchise: string; tier: string; alignment: string; roleClass: string;
  roleType: string | null; personality: string | null;
  powers: string[]; backstory: string | null; proDescription: string | null;
  storyHooks: string[]; shows: any[]; variants: any[]; voiceActors: string[];
  voiceCast: any; relationships: any[];
  fanScore: number; fanLabel: string | null; fanData: any;
  incarnations: number; imagePath: string | null; hasImage: boolean;
  btvaImage: string | null; gallery: any[]; tropes: string[]; tropeSource: string | null;
  wikiUrl: string | null; wikiData: any;
  /** 26-field story-engine bible (LLM in-character chat + StoryEngine
   *  section + stats.withBibles all read it — the whole chain was dead
   *  when the projection dropped this column) */
  narrative: any;
  showCount: number; searchText: string; curated: boolean;
}

interface CacheState {
  loaded: boolean;
  loading: Promise<void> | null;
  characters: CharacterRow[];
  bySlug: Map<string, CharacterRow>;
}

declare global {
   
  var __characterCache: CacheState | undefined;
}

function state(): CacheState {
  if (!globalThis.__characterCache) {
    globalThis.__characterCache = { loaded: false, loading: null, characters: [], bySlug: new Map() };
  }
  return globalThis.__characterCache;
}

export function invalidateCharacterCache() {
  const s = state();
  s.loaded = false;
  s.characters = [];
  s.bySlug = new Map();
  s.loading = null;
}

function parseJson<T>(v: string, fallback: T): T {
  try { return JSON.parse(v); } catch { return fallback; }
}

async function load() {
  const s = state();
  const rows = await db.character.findMany({ orderBy: [{ tier: 'asc' }, { showCount: 'desc' }, { name: 'asc' }] });
  s.characters = rows.map(r => {
    const fanData = parseJson<any>(r.fanData ?? 'null', null);
    return {
    id: r.id, slug: r.slug, name: r.name,
    aliases: parseJson<string[]>(r.aliases, []),
    franchise: r.franchise, tier: r.tier, alignment: r.alignment,
    roleClass: r.roleClass || 'named',
    roleType: r.roleType, personality: r.personality,
    powers: parseJson<string[]>(r.powers, []),
    backstory: r.backstory, proDescription: r.proDescription,
    storyHooks: parseJson<string[]>(r.storyHooks, []),
    shows: parseJson<any[]>(r.shows, []),
    variants: parseJson<any[]>(r.variants, []),
    voiceActors: parseJson<string[]>(r.voiceActors, []),
    voiceCast: parseJson<any>(r.voiceCast ?? 'null', null),
    relationships: parseJson<any[]>(r.relationships ?? '[]', []),
    fanScore: r.fanScore || 0,
    fanLabel: fanData?.label ?? null,
    fanData,
    incarnations: r.incarnations, imagePath: r.imagePath, hasImage: r.hasImage,
    btvaImage: (r as any).btvaImage ?? null,
    gallery: parseJson<any[]>((r as any).gallery ?? '[]', []),
    tropes: parseJson<string[]>((r as any).tropes, []),
    tropeSource: (r as any).tropeSource ?? null,
    wikiUrl: (r as any).wikiUrl ?? null,
    // parsed object ({sources, appearances}) — fan-favorites reads
    // wikiData.appearances for the episode-anchor join; serving the raw
    // JSON string made that join silently dead
    wikiData: parseJson<any>((r as any).wikiData ?? 'null', null),
    narrative: parseJson<any>((r as any).narrative ?? 'null', null),
    showCount: r.showCount, searchText: r.searchText, curated: r.curated,
    };
  });
  s.bySlug = new Map(s.characters.map(c => [c.slug, c]));
  s.loaded = true;
}

export async function ensureCache(): Promise<CharacterRow[]> {
  const s = state();
  if (s.loaded) return s.characters;
  if (!s.loading) s.loading = load().finally(() => { s.loading = null; });
  await s.loading;
  return s.characters;
}

export async function getCharacterBySlug(slug: string): Promise<CharacterRow | null> {
  const chars = await ensureCache();
  return chars.find(c => c.slug === slug) || null;
}
