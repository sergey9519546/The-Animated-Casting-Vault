import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { ensureCache } from '@/lib/character-cache';
import { SHOW_META } from '@/lib/types';

export const dynamic = 'force-dynamic';

// Response shapes live HERE, not in lib/types.ts — the shared type table is a
// product-wide contract and the voice-actor surface is still settling.

/** A VA's calling card in the browse grid: their best-known vault character. */
interface VoiceActorTopCharacter {
  slug: string;
  name: string;
  imagePath: string | null;
  btvaImage: string | null;
  fanScore: number;
}

interface VoiceActorEntry {
  name: string;
  characterCount: number;
  /** distinct show names the VA worked on (first ~4, flagship shows first —
   *  the cache orders characters by tier, so main-cast credits surface early) */
  shows: string[];
  topCharacter: VoiceActorTopCharacter | null;
}

interface VoiceActorsResponse {
  voiceActors: VoiceActorEntry[];
  total: number;
  page: number;
  pageSize: number;
}

/** One roster member of a VA — everything the reused CharacterCard renders. */
interface RosterCharacter {
  slug: string;
  name: string;
  imagePath: string | null;
  btvaImage: string | null;
  alignment: string;
  roleType: string | null;
  tier: string;
  franchise: string;
  fanScore: number;
  fanLabel: string | null;
  curated: boolean;
  hasImage: boolean;
  shows: { show: string; showName: string }[];
}

/** One of a VA's best vault-linked episodes — the roster→archive join the
 *  dialog's Best Episodes section renders; (show, id) is the same Stories
 *  deep-link contract filmography rows use. */
interface VoiceActorEpisode {
  id: string;
  show: string;
  showName: string;
  season: number;
  episode: number;
  title: string;
  rating: number; // IMDb 0-10
  votes: number;
  /** the VA's characters appearing in this episode (display names, max 2) */
  charNames: string[];
}

interface VoiceActorRosterResponse {
  name: string;
  count: number;
  characters: RosterCharacter[];
  /** voice-twins hint — "one actor, two roles" is only castable when the
   *  roster holds 2+ characters; the note names the top pair for the UI */
  voiceTwins: string | null;
  /** this roster's characters joined to the rated episode archive, best first */
  topEpisodes: VoiceActorEpisode[];
}

const MAX_SHOWS_PER_ENTRY = 4;
const TOP_EPISODES = 6;
const MAX_EPISODE_CHAR_NAMES = 2;

/** primary codename — "Batman / Bruce Wayne" reads as "Batman" in prose */
function primaryName(name: string): string {
  return name.split(' / ')[0].trim();
}

/** episode cast refs — pipeline-written JSON, but one malformed row must
 *  degrade to an empty cast, never fail the whole roster join (same
 *  discipline as lib/ledger's parse) */
function parseCast(raw: string | null): Array<{ slug?: string }> {
  if (!raw) return [];
  try { return JSON.parse(raw) as Array<{ slug?: string }>; } catch { return []; }
}

export async function GET(req: NextRequest) {
  try {
    const sp = req.nextUrl.searchParams;
    const all = await ensureCache();

    // ?va=<name> — one VA's full roster, sorted by fan rating
    const va = sp.get('va');
    if (va) {
      const characters: RosterCharacter[] = [];
      for (const c of all) {
        // the BTVA credit carries the show keys this character was voiced in
        const credit = (c.voiceCast?.cast || []).find(v => v.name === va);
        if (!credit) continue;
        characters.push({
          slug: c.slug,
          name: c.name,
          imagePath: c.imagePath,
          btvaImage: c.btvaImage,
          alignment: c.alignment,
          roleType: c.roleType,
          tier: c.tier,
          franchise: c.franchise,
          fanScore: c.fanScore || 0,
          fanLabel: c.fanLabel || null,
          curated: c.curated,
          hasImage: c.hasImage,
          shows: credit.shows || [],
        });
      }
      characters.sort((a, b) => b.fanScore - a.fanScore || a.name.localeCompare(b.name));
      // any 2+ roster enables the double-role trick — name the strongest pair
      const voiceTwins = characters.length > 1
        ? `Casting both ${primaryName(characters[0].name)} and ${primaryName(characters[1].name)}? Same voice actor — a classic double-role trick.`
        : null;

      // best episodes — this roster's slugs joined to the rated episode
      // archive. The shared loadEpisodes() corpus drops votes (and the join
      // needs them for the UI's k-format and the rating→votes ordering), so
      // read the same db.episode rows /api/stories serves, select-trimmed
      // down to exactly the join's columns.
      const epRows = await db.episode.findMany({
        select: { id: true, show: true, season: true, episode: true, title: true, rating: true, votes: true, characters: true },
      });
      const nameBySlug = new Map(characters.map(c => [c.slug, primaryName(c.name)]));
      const topEpisodes: VoiceActorEpisode[] = [];
      const seenEp = new Set<string>();
      for (const r of epRows) {
        if (seenEp.has(r.id)) continue; // dedupe by episode id
        const charNames: string[] = [];
        for (const ref of parseCast(r.characters)) {
          const n = ref.slug ? nameBySlug.get(ref.slug) : undefined;
          if (n && !charNames.includes(n)) charNames.push(n);
        }
        if (charNames.length === 0) continue; // features none of this roster
        seenEp.add(r.id);
        topEpisodes.push({
          id: r.id,
          show: r.show,
          showName: SHOW_META[r.show]?.name || r.show,
          season: r.season,
          episode: r.episode,
          title: r.title,
          rating: r.rating,
          votes: r.votes,
          charNames: charNames.slice(0, MAX_EPISODE_CHAR_NAMES),
        });
      }
      // quality first, consensus second
      topEpisodes.sort((a, b) => b.rating - a.rating || b.votes - a.votes);

      return NextResponse.json({
        name: va,
        count: characters.length,
        characters,
        voiceTwins,
        topEpisodes: topEpisodes.slice(0, TOP_EPISODES),
      });
    }

    // index mode — aggregate the whole vault's BTVA credits into a VA index
    const q = (sp.get('q') || '').toLowerCase().trim().slice(0, 100);
    const page = Math.max(1, parseInt(sp.get('page') || '1', 10) || 1);
    const pageSize = Math.min(100, Math.max(1, parseInt(sp.get('pageSize') || '60', 10) || 60));

    const byName = new Map<string, { count: number; shows: Set<string>; top: VoiceActorTopCharacter | null; topScore: number }>();
    for (const c of all) {
      for (const v of c.voiceCast?.cast || []) {
        if (!v.name) continue;
        let entry = byName.get(v.name);
        if (!entry) {
          entry = { count: 0, shows: new Set(), top: null, topScore: -1 };
          byName.set(v.name, entry);
        }
        entry.count++;
        for (const s of v.shows || []) if (s.showName) entry.shows.add(s.showName);
        // calling card = their highest-fan-score character (ties: first seen,
        // and the cache iterates main cast first, so flagship wins land early)
        if ((c.fanScore || 0) > entry.topScore) {
          entry.topScore = c.fanScore || 0;
          entry.top = {
            slug: c.slug,
            name: c.name,
            imagePath: c.imagePath,
            btvaImage: c.btvaImage,
            fanScore: c.fanScore || 0,
          };
        }
      }
    }

    let entries: VoiceActorEntry[] = [...byName.entries()].map(([name, e]) => ({
      name,
      characterCount: e.count,
      shows: [...e.shows].slice(0, MAX_SHOWS_PER_ENTRY),
      topCharacter: e.top,
    }));
    if (q) entries = entries.filter(e => e.name.toLowerCase().includes(q));
    // busiest voices first — the VAs a writer can build a whole dub around
    entries.sort((a, b) => b.characterCount - a.characterCount || a.name.localeCompare(b.name));

    const start = (page - 1) * pageSize;
    return NextResponse.json({
      voiceActors: entries.slice(start, start + pageSize),
      total: entries.length,
      page,
      pageSize,
    });
  } catch {
    return NextResponse.json({ error: 'library unavailable' }, { status: 503 });
  }
}
