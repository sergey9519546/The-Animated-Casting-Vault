'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useLibrary } from '@/store/library';
import { asCharacter, type Character, type LedgerProfile } from '@/lib/types';

/** "Who else could play this role" — slim projection from the detail API. */
export interface SimilarLite {
  slug: string;
  name: string;
  franchise: string;
  imagePath: string | null;
  btvaImage: string | null;
}

/** True scene partner — screen co-occurrence mined from episode casts and
 *  film cast sheets (count = shared stories). */
export interface ScenePartnerLite {
  slug: string;
  name: string;
  count: number;
  imagePath: string | null;
  btvaImage: string | null;
  franchise: string;
}

/** One produced episode that cast this character (reverse index of
 *  Episode.characters; deep-links into the Stories view). */
export interface FilmographyItem {
  id: string;
  show: string;
  showName: string;
  season: number;
  episode: number;
  title: string;
  logline: string | null;
  rating: number | null;
  votes: number;
  tone: string[];
  role: string | null;
  focus: boolean;
  airDate?: string | null;
}

/** The full per-character detail payload from /api/characters/[slug]. */
export interface RelationshipEdge {
  slug: string;
  name: string;
  alignment: string;
  tier: string;
  type: 'opposition' | 'opposed-by';
  note: string;
}

/** The character's standing in the fan ledger — rank/percentile out of the
 * SAME ordering /api/fan-favorites ranks its boards by, so the dossier
 * can never disagree with the leaderboard. */
export interface FanProfile {
  /** 1-based position among all scored characters */
  rank: number;
  /** whole-ledger percentile (0 = the very top) */
  pct: number;
  /** how many characters the ledger has scored */
  scored: number;
}

export interface CharacterProfile {
  character: Character;
  similar: SimilarLite[];
  scenePartners: ScenePartnerLite[];
  filmography: FilmographyItem[];
  /** their best-rated episodes over the FULL join (not just the shipped
   *  40-row filmography cap) — the ranked watch thread */
  bestOf: FilmographyItem[];
  tropeInfo: Array<{ key: string; title: string }>;
  relationshipWeb: RelationshipEdge[];
  ledger: LedgerProfile | null;
  fan: FanProfile | null;
}

/** Session cache: a popup → page transition (or revisiting a character)
 *  renders instantly without a refetch. Character data is static per
 *  session, so entries never go stale in practice. */
const profileCache = new Map<string, CharacterProfile>();

/**
 * Loads the full profile for one character slug.
 *
 * Render order when a slug arrives:
 *  1. cached payload (instant, no network),
 *  2. otherwise the grid summary as an instant shell while fetching,
 *  3. the full payload when it lands (sections pop in over the shell).
 *
 * Used by the full character page (the popup renders from the grid summary
 * directly — only this hook pays the detail-fetch cost).
 */
export function useCharacterProfile(slug: string | null) {
  const [profile, setProfile] = useState<CharacterProfile | null>(
    () => (slug ? profileCache.get(slug) ?? null : null)
  );
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  // guards against out-of-order responses when the slug swaps quickly
  // (page → scene partner → scene partner)
  const tokenRef = useRef(0);

  const load = useCallback(async (s: string) => {
    const cached = profileCache.get(s);
    if (cached) {
      setProfile(cached);
      setFailed(false);
      setLoading(false);
      return;
    }
    const token = ++tokenRef.current;
    setLoading(true);
    setFailed(false);
    // instant summary shell from the grid while the full profile is in flight
    const local = useLibrary.getState().items.find(c => c.slug === s);
    if (local) {
      setProfile({ character: asCharacter(local), similar: [], scenePartners: [], filmography: [], bestOf: [], tropeInfo: [], relationshipWeb: [], ledger: null, fan: null });
    } else {
      setProfile(null);
    }
    try {
      const res = await fetch(`/api/characters/${s}`);
      if (!res.ok) throw new Error(`profile request failed (${res.status})`);
      const data = await res.json();
      if (token !== tokenRef.current) return;
      const normalized: CharacterProfile = {
        character: data.character,
        similar: data.similar || [],
        scenePartners: Array.isArray(data.scenePartners) ? data.scenePartners : [],
        filmography: Array.isArray(data.filmography) ? data.filmography : [],
        bestOf: Array.isArray(data.bestOf) ? data.bestOf : [],
        tropeInfo: Array.isArray(data.tropeInfo) ? data.tropeInfo : [],
        relationshipWeb: Array.isArray(data.relationshipWeb) ? data.relationshipWeb : [],
        ledger: data.ledger ?? null,
        fan: data.fan && typeof data.fan.rank === 'number' ? data.fan : null,
      };
      profileCache.set(s, normalized);
      setProfile(normalized);
    } catch {
      if (token !== tokenRef.current) return;
      // keep the summary shell if we have one; only hard-fail with nothing shown
      if (!local) {
        setProfile(null);
        setFailed(true);
      }
    } finally {
      if (token === tokenRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (slug) {
      load(slug);
    } else {
      tokenRef.current++;
      setProfile(null);
      setFailed(false);
      setLoading(false);
    }
  }, [slug, load]);

  return {
    profile,
    loading,
    failed,
    retry: () => { if (slug) load(slug); },
  };
}
