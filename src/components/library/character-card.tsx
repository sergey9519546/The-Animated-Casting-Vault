'use client';

import { memo, useState } from 'react';
import { Plus, Check, Star, Images } from 'lucide-react';
import { useLibrary } from '@/store/library';
import { Monogram } from './monogram';
import { ALIGNMENT_META, SHOW_META, TIER_META, type CharacterSummary } from '@/lib/types';
import { cn } from '@/lib/utils';

function CharacterCardInner({ character }: { character: CharacterSummary }) {
  const openCharacter = useLibrary(s => s.openCharacter);
  const addToCast = useLibrary(s => s.addToCast);
  const cast = useLibrary(s => s.cast);
  const [imgBroken, setImgBroken] = useState(false);
  const inCast = cast.some(x => x.slug === character.slug);
  const align = ALIGNMENT_META[character.alignment] || ALIGNMENT_META.unknown;
  const tier = TIER_META[character.tier] || TIER_META.guest;
  // image chain: local file → BTVA portrait hotlink → monogram
  const imgSrc = imgBroken ? null : (character.imagePath || character.btvaImage || null);
  // display name: lead with the codename, demote the civilian identity
  // ("Batman / Bruce Wayne" → "Batman" + "Bruce Wayne · Detective")
  const nameParts = character.name.split(' / ');
  const primaryName = nameParts[0].trim();
  const civilianName = nameParts.length > 1 ? nameParts.slice(1).join(' / ').trim() : '';

  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={`Open ${character.name}`}
      onClick={() => openCharacter(character.slug)}
      onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openCharacter(character.slug); } }}
      className={cn(
        'group relative flex cursor-pointer flex-col overflow-hidden rounded-xl border border-zinc-800/80 bg-zinc-900/60',
        'transition-all duration-200 hover:-translate-y-1 hover:border-amber-500/50 hover:shadow-[0_8px_30px_-8px_rgba(245,158,11,0.25)]',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500/60'
      )}
    >
      {/* portrait */}
      <div className="relative aspect-[3/4] w-full overflow-hidden bg-zinc-950">
        {imgSrc ? (
          <img
            src={imgSrc}
            alt={character.name}
            loading="lazy"
            className="h-full w-full object-cover object-top transition-transform duration-300 group-hover:scale-[1.04]"
            onError={() => setImgBroken(true)}
          />
        ) : (
          <Monogram name={character.name} franchise={character.franchise} />
        )}
        {/* gradient scrim */}
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-zinc-950/90 via-transparent to-transparent" />
        {/* pin button */}
        <button
          type="button"
          aria-label={inCast ? `${character.name} is in your cast` : `Add ${character.name} to cast`}
          title={inCast ? 'In your cast' : 'Add to cast'}
          onClick={e => { e.stopPropagation(); if (!inCast) addToCast(character); }}
          className={cn(
            'absolute right-2 top-2 z-10 flex h-8 w-8 items-center justify-center rounded-full border backdrop-blur-sm transition-all',
            inCast
              ? 'border-amber-400/60 bg-amber-500/90 text-zinc-950 opacity-100'
              : 'border-zinc-600/60 bg-zinc-950/70 text-zinc-200 opacity-0 hover:border-amber-400/60 hover:text-amber-300 group-hover:opacity-100 focus-visible:opacity-100'
          )}
        >
          {inCast ? <Check className="h-4 w-4" /> : <Plus className="h-4 w-4" />}
        </button>
        {/* curated star */}
        {character.curated && (
          <span title="Curated flagship profile" className="absolute left-2 top-2 z-10 flex h-8 w-8 items-center justify-center rounded-full border border-amber-400/40 bg-zinc-950/70 text-amber-300 backdrop-blur-sm">
            <Star className="h-3.5 w-3.5 fill-amber-300" />
          </span>
        )}
        {/* bottom overlay: name plate */}
        <div className="absolute inset-x-0 bottom-0 p-2.5">
          <div className="flex items-center gap-1.5">
            <span role="img" className={cn('h-1.5 w-1.5 shrink-0 rounded-full', align.dot)} aria-label={align.label} />
            <h3 className="truncate text-[13px] font-semibold leading-tight text-zinc-50">{primaryName}</h3>
          </div>
          {(civilianName || character.roleType) && (
            <p className="mt-0.5 truncate text-[10.5px] leading-tight text-zinc-400">
              {[civilianName, character.roleType].filter(Boolean).join(' · ')}
            </p>
          )}
        </div>
      </div>
      {/* meta strip */}
      <div className="flex flex-wrap items-center gap-1 border-t border-zinc-800/60 px-2.5 py-1.5">
        <span className={cn('rounded-sm border px-1.5 py-px text-[9px] font-semibold uppercase tracking-wider', tier.badge)}>
          {tier.label}
        </span>
        {(character.gallery?.length || 0) > 0 && (
          <span
            title={`${character.gallery.length + 1} distinct looks across shows`}
            className="flex items-center gap-0.5 rounded-sm border border-violet-500/25 bg-violet-500/10 px-1.5 py-px text-[9px] font-semibold text-violet-300/90"
          >
            <Images className="h-2.5 w-2.5" />{character.gallery.length + 1} looks
          </span>
        )}
        <div className="ml-auto flex flex-wrap items-center justify-end gap-1">
          {character.shows.slice(0, 3).map(s => (
            <span key={s.show} className="rounded-sm bg-zinc-800/80 px-1.5 py-px text-[9px] font-medium text-zinc-400">
              {SHOW_META[s.show]?.short || s.showName}
            </span>
          ))}
          {character.shows.length > 3 && (
            <span className="text-[9px] font-medium text-zinc-500">+{character.shows.length - 3}</span>
          )}
          {character.shows.length === 0 && character.incarnations > 0 && (
            <span className="rounded-sm bg-zinc-800/80 px-1.5 py-px text-[9px] font-medium text-zinc-400">
              {character.incarnations} versions
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

export const CharacterCard = memo(CharacterCardInner);
