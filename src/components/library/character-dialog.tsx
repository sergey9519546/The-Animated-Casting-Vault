'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  Dialog, DialogContent, DialogTitle, DialogDescription,
} from '@/components/ui/dialog';
import { VisuallyHidden } from '@radix-ui/react-visually-hidden';
import { Plus, Check, Copy, Star, Images, Sparkles, Swords, BookOpen, Feather, Clapperboard, Tv } from 'lucide-react';
import { useLibrary } from '@/store/library';
import { Monogram } from './monogram';
import { cn } from '@/lib/utils';
import { ALIGNMENT_META, SHOW_META, TIER_META, asCharacter, type Character } from '@/lib/types';
import { SectionTitle, LookThumb, buildProfileText } from './character-sections';
import { toast } from 'sonner';

export function CharacterDialog() {
  const selectedSlug = useLibrary(s => s.selectedSlug);
  const openCharacter = useLibrary(s => s.openCharacter);
  const openCharacterPage = useLibrary(s => s.openCharacterPage);
  const openTrope = useLibrary(s => s.openTrope);
  const items = useLibrary(s => s.items);
  const addToCast = useLibrary(s => s.addToCast);
  const cast = useLibrary(s => s.cast);
  const [character, setCharacter] = useState<Character | null>(null);
  const [similar, setSimilar] = useState<Character[]>([]);
  // title -> {key, title} for the dictionary-confirmed trope chips; chips
  // fall back to the raw title so findTrope's loose ladder still resolves
  const [tropeInfo, setTropeInfo] = useState<Record<string, { key: string; title: string }>>({});
  const [loading, setLoading] = useState(false);
  const [imgBroken, setImgBroken] = useState(false);
  const [lookIdx, setLookIdx] = useState(0); // 0 = signature portrait, n = gallery[n-1]

  const load = useCallback(async (slug: string) => {
    setLoading(true);
    setSimilar([]);
    // try store first (instant) — items are summaries, fill profile-only fields
    const local = useLibrary.getState().items.find(c => c.slug === slug);
    if (local) setCharacter(asCharacter(local));
    try {
      const res = await fetch(`/api/characters/${slug}`);
      if (res.ok) {
        const data = await res.json();
        setCharacter(data.character);
        setSimilar(data.similar || []);
        const info: Record<string, { key: string; title: string }> = {};
        for (const t of (data.tropeInfo || []) as Array<{ key: string; title: string }>) info[t.title] = t;
        setTropeInfo(info);
      } else if (!local) {
        setCharacter(null);
      }
    } catch {
      if (!local) setCharacter(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (selectedSlug) { setImgBroken(false); setLookIdx(0); load(selectedSlug); }
    else { setCharacter(null); setSimilar([]); }
  }, [selectedSlug, load]);

  const open = !!selectedSlug;
  const inCast = character ? cast.some(x => x.slug === character.slug) : false;
  const align = character ? (ALIGNMENT_META[character.alignment] || ALIGNMENT_META.unknown) : null;
  const tier = character ? (TIER_META[character.tier] || TIER_META.guest) : null;
  // display name: codename leads, civilian identity goes to the aka line
  const nameParts = (character?.name || '').split(' / ');
  const primaryName = nameParts[0].trim();
  const akaList = character
    ? character.aliases.filter(a => a.toLowerCase() !== primaryName.toLowerCase())
    : [];

  const copyProfile = () => {
    if (!character) return;
    navigator.clipboard.writeText(buildProfileText(character, align?.label, tier?.label)).then(
      () => toast.success('Profile copied to clipboard'),
      () => toast.error('Could not copy')
    );
  };

  // active portrait: 0 = signature, n = gallery[n-1] (per-show design)
  const primarySrc = character?.imagePath || character?.btvaImage || null;
  const activeSrc = character
    ? (lookIdx === 0 ? primarySrc : character.gallery[lookIdx - 1]?.src || primarySrc)
    : null;
  const selectLook = (i: number) => { setLookIdx(i); setImgBroken(false); };

  return (
    <Dialog open={open} onOpenChange={o => { if (!o) openCharacter(null); }}>
      <DialogContent className="max-h-[92vh] gap-0 overflow-y-auto border-zinc-800 bg-zinc-950 p-0 text-zinc-200 sm:max-w-4xl">
        {character && (
          <>
            <VisuallyHidden>
              <DialogTitle>{character.name}</DialogTitle>
            </VisuallyHidden>
            <DialogDescription asChild>
              <div className="sr-only">Character profile: {character.name}</div>
            </DialogDescription>

            <div className="grid gap-0 sm:grid-cols-[260px_1fr]">
              {/* left column */}
              <div className="relative">
                <div className="relative aspect-[3/4] w-full overflow-hidden bg-zinc-900 sm:rounded-l-lg">
                  {!imgBroken && activeSrc ? (
                    <img src={activeSrc} alt={character.name} className="h-full w-full object-cover object-top" onError={() => setImgBroken(true)} />
                  ) : (
                    <Monogram name={character.name} franchise={character.franchise} />
                  )}
                  <div className="absolute inset-0 bg-gradient-to-t from-zinc-950/80 via-transparent to-transparent sm:from-zinc-950/40" />
                </div>
                {/* actions */}
                <div className="absolute inset-x-3 bottom-3 flex gap-2">
                  <button
                    type="button"
                    onClick={() => { if (!inCast) { addToCast(character); toast.success(`${character.name} pinned to your cast`); } }}
                    disabled={inCast}
                    className={cn(
                      'flex h-9 flex-1 items-center justify-center gap-1.5 rounded-lg text-xs font-semibold backdrop-blur-md transition-all',
                      inCast
                        ? 'bg-amber-500 text-zinc-950 opacity-90'
                        : 'bg-zinc-950/80 text-zinc-100 hover:bg-amber-500 hover:text-zinc-950'
                    )}
                  >
                    {inCast ? <><Check className="h-3.5 w-3.5" /> In your cast</> : <><Plus className="h-3.5 w-3.5" /> Add to cast</>}
                  </button>
                  <button
                    type="button"
                    onClick={copyProfile}
                    aria-label="Copy profile"
                    className="flex h-9 w-9 items-center justify-center rounded-lg bg-zinc-950/80 text-zinc-300 backdrop-blur-md transition-colors hover:bg-zinc-800 hover:text-amber-300"
                  >
                    <Copy className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              {/* right column */}
              <div className="flex min-w-0 flex-col gap-5 p-5">
                {/* header */}
                <div>
                  <div className="mb-1.5 flex flex-wrap items-center gap-2">
                    <span className={cn('flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider', align?.color)}>
                      <span className={cn('h-2 w-2 rounded-full', align?.dot)} /> {align?.label}
                    </span>
                    <span className={cn('rounded-sm border px-1.5 py-px text-[9px] font-bold uppercase tracking-wider', tier?.badge)}>{tier?.label}</span>
                    {character.curated && (
                      <span className="flex items-center gap-1 rounded-sm border border-amber-400/30 bg-amber-500/10 px-1.5 py-px text-[9px] font-bold uppercase tracking-wider text-amber-300">
                        <Star className="h-2.5 w-2.5 fill-amber-300" /> Curated
                      </span>
                    )}
                    <span className="rounded-sm border border-zinc-700 px-1.5 py-px text-[9px] font-bold uppercase tracking-wider text-zinc-400">
                      {character.franchise}
                    </span>
                  </div>
                  {/* the popup is the preview — one click carries the reader
                      into the full dossier (Brain, chat, chemistry, fan
                      rating); the store action closes this popup on the way */}
                  <h2 className="font-serif text-2xl font-bold leading-tight text-zinc-50">
                    <button
                      type="button"
                      onClick={() => openCharacterPage(character.slug)}
                      aria-label={`Open the full dossier for ${primaryName}`}
                      className="text-left transition-colors hover:text-amber-200 hover:underline hover:underline-offset-4"
                    >
                      {primaryName}
                    </button>
                  </h2>
                  {akaList.length > 0 && (
                    <p className="mt-1 text-xs text-zinc-500">aka {akaList.join(' · ')}</p>
                  )}
                  {character.roleType && (
                    <p className="mt-2 text-[13px] font-medium text-amber-300/90">{character.roleType}</p>
                  )}
                  {character.personality && (
                    <p className="mt-2 border-l-2 border-amber-500/40 pl-3 text-[13px] italic leading-relaxed text-zinc-400">
                      “{character.personality}”
                    </p>
                  )}
                  <button
                    type="button"
                    onClick={() => openCharacterPage(character.slug)}
                    className="mt-3 inline-flex items-center gap-1.5 rounded-full border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-[11px] font-semibold text-amber-300 transition-colors hover:bg-amber-500/20"
                    aria-label={`Open the full dossier for ${primaryName} — Brain graph, in-character chat, chemistry and fan rating`}
                  >
                    <BookOpen className="h-3 w-3" aria-hidden /> Open full dossier
                  </button>
                </div>

                {/* looks across shows — swap the main portrait */}
                {character.gallery.length > 0 && (
                  <div>
                    <SectionTitle icon={<Images className="h-3.5 w-3.5" />}>
                      Looks Across Shows
                    </SectionTitle>
                    <div className="scrollbar-thin flex gap-2 overflow-x-auto pb-1" role="group" aria-label="Portrait looks">
                      <LookThumb active={lookIdx === 0} onClick={() => selectLook(0)} src={primarySrc} label="Signature" name={character.name} wClass="w-[68px]" />
                      {character.gallery.map((g, i) => (
                        <LookThumb
                          wClass="w-[68px]"
                          key={g.src}
                          active={lookIdx === i + 1}
                          onClick={() => selectLook(i + 1)}
                          src={g.src}
                          label={SHOW_META[g.show]?.short || g.showName}
                          name={character.name}
                        />
                      ))}
                    </div>
                    <p className="mt-1.5 text-[10px] text-zinc-600">
                      {character.gallery.length + 1} distinct designs — tap a look to view it.
                    </p>
                  </div>
                )}

                {/* powers */}
                {character.powers.length > 0 && (
                  <div>
                    <SectionTitle icon={<Swords className="h-3.5 w-3.5" />}>Powers & Skills</SectionTitle>
                    <div className="flex flex-wrap gap-1.5">
                      {character.powers.map(p => (
                        <span key={p} className="rounded-full border border-zinc-700/80 bg-zinc-900/70 px-2.5 py-1 text-[11px] text-zinc-300">
                          {p}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {/* backstory */}
                <div>
                  <SectionTitle icon={<BookOpen className="h-3.5 w-3.5" />}>Backstory</SectionTitle>
                  <p className="text-[13.5px] leading-relaxed text-zinc-300">
                    {character.backstory || <span className="text-zinc-500 italic">Backstory coming soon — this character is queued in the research pipeline.</span>}
                  </p>
                </div>

                {/* pro description */}
                {character.proDescription && (
                  <div>
                    <SectionTitle icon={<Feather className="h-3.5 w-3.5" />}>Why Cast Them</SectionTitle>
                    <p className="rounded-lg border border-amber-500/20 bg-amber-500/[0.06] p-3.5 text-[13.5px] leading-relaxed text-zinc-200">
                      {character.proDescription}
                    </p>
                  </div>
                )}

                {/* story hooks */}
                {character.storyHooks.length > 0 && (
                  <div>
                    <SectionTitle icon={<Sparkles className="h-3.5 w-3.5" />}>Story Hooks</SectionTitle>
                    <ol className="space-y-2">
                      {character.storyHooks.map((h, i) => (
                        <li key={i} className="flex gap-2.5 text-[13px] leading-relaxed text-zinc-300">
                          <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-amber-500/40 bg-amber-500/10 text-[10px] font-bold text-amber-300">
                            {i + 1}
                          </span>
                          {h}
                        </li>
                      ))}
                    </ol>
                  </div>
                )}

                {/* tropes — Trope Codex entries, fully on-site: every chip
                    opens the in-app codex dialog (definition, carriers,
                    companions, episodes), never a link-out */}
                {character.tropes.length > 0 && (
                  <div>
                    <SectionTitle icon={<Clapperboard className="h-3.5 w-3.5" />}>
                      Trope DNA
                      <span className="ml-1 font-normal text-zinc-600">({character.tropes.length})</span>
                    </SectionTitle>
                    <div className="flex flex-wrap gap-1.5">
                      {character.tropes.map(t => {
                        const info = tropeInfo[t];
                        return (
                          <button
                            key={t}
                            type="button"
                            aria-label={`${t}, open the full trope entry`}
                            onClick={e => { e.stopPropagation(); openTrope(info?.key || t, info?.title || t); }}
                            className="rounded-full border border-violet-500/25 bg-violet-500/[0.07] px-2.5 py-1 text-[11px] text-violet-300/90 transition-colors hover:border-violet-400/50 hover:bg-violet-500/15 hover:text-violet-200"
                          >
                            {t}
                          </button>
                        );
                      })}
                    </div>
                    {character.tropeSource && (
                      <span className="mt-2 inline-block text-[10px] text-zinc-600">
                        Story patterns researched from TVTropes — merged into the vault's own Trope Codex
                      </span>
                    )}
                  </div>
                )}

                {/* appearances */}
                {(character.shows.length > 0 || character.variants.length > 0) && (
                  <div>
                    <SectionTitle icon={<Tv className="h-3.5 w-3.5" />}>Appearances</SectionTitle>
                    <div className="overflow-hidden rounded-lg border border-zinc-800">
                      {character.shows.map((s, i) => (
                        <div key={s.show} className={cn('flex flex-wrap items-center gap-x-3 gap-y-1 px-3.5 py-2.5 text-xs', i % 2 === 0 ? 'bg-zinc-900/50' : 'bg-zinc-900/25')}>
                          <span className="min-w-0 flex-1 font-semibold text-zinc-200">{s.showName}</span>
                          <span className={cn(
                            'rounded-sm border px-1.5 py-px text-[9px] font-bold uppercase tracking-wider',
                            TIER_META[s.section]?.badge || TIER_META.guest.badge
                          )}>
                            {TIER_META[s.section]?.label || s.section}
                          </span>
                        </div>
                      ))}
                      {character.shows.length === 0 && character.incarnations > 0 && (
                        <div className="px-3.5 py-2.5 text-xs text-zinc-400">
                          Listed in the {character.franchise === 'Marvel' ? 'Marvel' : 'DC'} franchise index — {character.incarnations} animated versions across titles.
                        </div>
                      )}
                      {character.variants.length > 0 && (
                        <div className="border-t border-zinc-800 px-3.5 py-2.5 text-[11px] leading-relaxed text-zinc-500">
                          <span className="font-semibold text-zinc-400">Alternate versions:</span>{' '}
                          {character.variants.map(v =>
                            `${v.name} (${SHOW_META[v.show]?.short || v.show})`
                          ).join(' · ')}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* similar */}
            {similar.length > 0 && (
              <div className="border-t border-zinc-800/70 px-5 py-4">
                <SectionTitle icon={<Sparkles className="h-3.5 w-3.5" />}>Scene Partners</SectionTitle>
                <div className="scrollbar-thin flex gap-2 overflow-x-auto pb-1">
                  {similar.map(s => (
                    <button
                      key={s.slug}
                      type="button"
                      onClick={() => openCharacter(s.slug)}
                      className="group/sim flex w-24 shrink-0 flex-col items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900/40 p-2 transition-colors hover:border-amber-500/40"
                    >
                      <div className="h-16 w-16 overflow-hidden rounded-md bg-zinc-800">
                        {s.imagePath || s.btvaImage ? (
                          <img src={(s.imagePath || s.btvaImage)!} alt={s.name} loading="lazy" className="h-full w-full object-cover object-top" onError={e => { e.currentTarget.style.display = 'none'; }} />
                        ) : (
                          <Monogram name={s.name} franchise={s.franchise} />
                        )}
                      </div>
                      <span className="line-clamp-2 text-center text-[10px] font-medium leading-tight text-zinc-300 group-hover/sim:text-amber-300">
                        {s.name}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </>
        )}
        {loading && !character && (
          <div className="flex items-center justify-center py-24 text-sm text-zinc-500">Opening the case file…</div>
        )}
        {!loading && !character && open && (
          <div className="flex items-center justify-center py-24 text-sm text-zinc-500">Character not found.</div>
        )}
      </DialogContent>
    </Dialog>
  );
}
