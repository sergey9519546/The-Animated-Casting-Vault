'use client';

import { useEffect, useState } from 'react';
import {
  Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription,
} from '@/components/ui/sheet';
import {
  Dialog, DialogContent, DialogTitle, DialogDescription,
} from '@/components/ui/dialog';
import { VisuallyHidden } from '@radix-ui/react-visually-hidden';
import {
  X, ArrowUp, ArrowDown, Copy, Trash2, ScrollText, BookOpen, Sparkles, Plus, Users2, Loader2, Download, FlaskConical,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useLibrary } from '@/store/library';
import { Monogram } from './monogram';
import { ALIGNMENT_META, type Character } from '@/lib/types';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';

/** thumbnail with broken-image fallback (cast entries may reference re-queued portraits) */
function CastThumb({ src, name, className }: { src?: string | null; name: string; className?: string }) {
  const [broken, setBroken] = useState(false);
  if (!src || broken) return <Monogram name={name} />;
  return (
    <img
      src={src}
      alt={name}
      onError={() => setBroken(true)}
      className={className || 'h-full w-full object-cover object-top'}
    />
  );
}

export function CastingDrawer() {
  const castingOpen = useLibrary(s => s.castingOpen);
  const setCastingOpen = useLibrary(s => s.setCastingOpen);
  const cast = useLibrary(s => s.cast);
  const removeFromCast = useLibrary(s => s.removeFromCast);
  const updateCastNote = useLibrary(s => s.updateCastNote);
  const moveCast = useLibrary(s => s.moveCast);
  const clearCast = useLibrary(s => s.clearCast);
  const openCharacter = useLibrary(s => s.openCharacter);
  const costars = useLibrary(s => s.costars);
  const costarsLoading = useLibrary(s => s.costarsLoading);
  const costarError = useLibrary(s => s.errors.costars);
  const fetchCostars = useLibrary(s => s.fetchCostars);
  const chemistry = useLibrary(s => s.chemistry);
  const premiseOpen = useLibrary(s => s.premiseOpen);
  const setPremiseOpen = useLibrary(s => s.setPremiseOpen);
  const premises = useLibrary(s => s.premises);
  const premiseSource = useLibrary(s => s.premiseSource);
  const premiseLoading = useLibrary(s => s.premiseLoading);
  const premiseError = useLibrary(s => s.errors.premise);
  const forgePremise = useLibrary(s => s.forgePremise);
  const [confirmClear, setConfirmClear] = useState(false);
  const [copyingBible, setCopyingBible] = useState(false);
  const castKey = cast.map(c => c.slug).join(',');

  useEffect(() => {
    if (castingOpen && castKey) fetchCostars();
     
  }, [castingOpen, castKey]);

  const copyText = (text: string, successMsg: string) => {
    navigator.clipboard.writeText(text).then(
      () => toast.success(successMsg),
      () => toast.error('Could not copy')
    );
  };

  /** Fetch the full profile for every desk member (copy-bible and
   *  download-bible share one roster-shaped fetch — it used to be a
   *  duplicated Promise.all block in both handlers). */
  const fetchCastProfiles = async (): Promise<(any | null)[]> =>
    Promise.all(
      cast.map(c =>
        fetch(`/api/characters/${c.slug}`)
          .then(r => r.ok ? r.json() : null)
          .catch(() => null)
      )
    );

  const copyBible = () => {
    if (cast.length === 0) return;
    const lines = [
      'MY STORY CAST',
      '===============',
      '',
      ...cast.map((c, i) => {
        const align = ALIGNMENT_META[c.alignment]?.label || '—';
        return [
          `${i + 1}. ${c.name}  [${align}${c.roleType ? ` · ${c.roleType}` : ''}]`,
          ...(c.note.trim() ? [`    Note: ${c.note.trim()}`] : []),
        ].join('\n');
      }),
      '',
      `— ${cast.length} characters cast from The Animated Casting Vault`,
    ];
    copyText(lines.join('\n'), 'Story cast copied — paste it into your draft');
  };

  const copyFullBible = async () => {
    if (cast.length === 0 || copyingBible) return;
    setCopyingBible(true);
    try {
      const profiles = await fetchCastProfiles();
      const sections = cast.map((c, i) => {
        const full: Character | null = profiles[i]?.character || null;
        const align = ALIGNMENT_META[c.alignment]?.label || 'Unclassified';
        const lines = [
          `${i + 1}. ${c.name.toUpperCase()}`,
          `   Alignment: ${align}${c.roleType ? ` · Archetype: ${c.roleType}` : ''}`,
          ...(c.note.trim() ? [`   Your note: ${c.note.trim()}`] : []),
        ];
        if (full) {
          if (full.personality) lines.push(`   Personality: ${full.personality}`);
          if (full.backstory) lines.push('', '   BACKSTORY', ...wrap(full.backstory, 72).map(l => `   ${l}`));
          if (full.proDescription) lines.push('', '   WHY CAST THEM', ...wrap(full.proDescription, 72).map(l => `   ${l}`));
          if (full.storyHooks.length) {
            lines.push('', '   STORY HOOKS');
            full.storyHooks.forEach((h, k) => lines.push(`   ${k + 1}. ${h}`));
          }
          if (full.powers.length) lines.push('', `   POWERS: ${full.powers.join(', ')}`);
          if (full.shows.length) {
            lines.push('', `   APPEARANCES: ${full.shows.map(s => `${s.showName}${s.vas?.length ? ` (${s.vas.slice(0, 2).join(', ')})` : ''}`).join(' · ')}`);
          }
        } else {
          lines.push('   (full profile not yet available)');
        }
        return lines.join('\n');
      });
      const text = [
        'STORY CAST — FULL BIBLE',
        '========================',
        '',
        sections.join('\n\n' + '─'.repeat(48) + '\n\n'),
        '',
        `— ${cast.length} characters cast from The Animated Casting Vault`,
      ].join('\n');
      copyText(text, `Full bible copied (${cast.length} profiles)`);
    } catch {
      toast.error('Could not build the full bible');
    }
    setCopyingBible(false);
  };

  const downloadBible = async () => {
    if (cast.length === 0 || copyingBible) return;
    setCopyingBible(true);
    try {
      const profiles = await fetchCastProfiles();
      const md: string[] = [
        '# Story Cast',
        '',
        `_Generated ${new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })} · ${cast.length} characters · The Animated Casting Vault_`,
        '',
      ];
      cast.forEach((c, i) => {
        const full: Character | null = profiles[i]?.character || null;
        const align = ALIGNMENT_META[c.alignment]?.label || 'Unclassified';
        md.push(`## ${i + 1}. ${c.name}`, '');
        md.push(`**Alignment:** ${align}${c.roleType ? ` · **Archetype:** ${c.roleType}` : ''}`);
        if (c.note.trim()) md.push(`**Your note:** ${c.note.trim()}`);
        md.push('');
        if (full) {
          if (full.personality) md.push(`> ${full.personality}`, '');
          if (full.backstory) md.push('### Backstory', '', full.backstory, '');
          if (full.proDescription) md.push('### Why cast them', '', full.proDescription, '');
          if (full.storyHooks.length) {
            md.push('### Story hooks', '');
            full.storyHooks.forEach((h, k) => md.push(`${k + 1}. ${h}`));
            md.push('');
          }
          if (full.powers.length) md.push(`**Powers:** ${full.powers.join(', ')}`, '');
          if (full.shows.length) {
            md.push(`**Appearances:** ${full.shows.map(s => `${s.showName}${s.vas?.length ? ` (voiced by ${s.vas.slice(0, 2).join(', ')})` : ''}`).join(' · ')}`, '');
          }
        }
        md.push('---', '');
      });
      const blob = new Blob([md.join('\n')], { type: 'text/markdown;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `story-cast-${new Date().toISOString().slice(0, 10)}.md`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast.success(`Story bible downloaded (${cast.length} profiles)`);
    } catch {
      toast.error('Could not build the story bible file');
    }
    setCopyingBible(false);
  };

  return (
    <>
      <Sheet open={castingOpen} onOpenChange={setCastingOpen}>
        <SheetContent
          side="right"
          className="flex w-full flex-col gap-0 border-zinc-800 bg-zinc-950 p-0 text-zinc-200 sm:max-w-md"
        >
          <SheetHeader className="border-b border-zinc-800/70 px-4 py-3">
            <SheetTitle className="flex items-center gap-2 font-serif text-base text-zinc-100">
              <ScrollText className="h-4 w-4 text-amber-400" /> Casting Desk
            </SheetTitle>
            <SheetDescription className="text-xs text-zinc-500">
              Your shortlist for the story you are writing. Notes stay on this device.
            </SheetDescription>
          </SheetHeader>

          {cast.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
              <div className="flex h-14 w-14 items-center justify-center rounded-full border border-dashed border-zinc-700">
                <ScrollText className="h-6 w-6 text-zinc-600" />
              </div>
              <p className="text-sm font-medium text-zinc-400">No one is cast yet</p>
              <p className="max-w-[260px] text-xs leading-relaxed text-zinc-500">
                Browse the vault and hit <span className="font-semibold text-amber-400">+</span> on any character to pin them here while you shape your story.
              </p>
            </div>
          ) : (
            <>
              <div className="scrollbar-thin flex-1 overflow-y-auto px-3 py-3">
                <ul className="space-y-2.5">
                  {cast.map((c, i) => (
                    <li key={c.slug} className="rounded-lg border border-zinc-800 bg-zinc-900/50 p-2.5">
                      <div className="flex items-start gap-2.5">
                        <button
                          type="button"
                          onClick={() => { setCastingOpen(false); openCharacter(c.slug); }}
                          className="h-12 w-12 shrink-0 overflow-hidden rounded-md bg-zinc-800"
                          aria-label={`Open ${c.name}`}
                        >
                          {c.imagePath ? (
                             
                            <CastThumb src={c.imagePath} name={c.name} />
                          ) : (
                            <Monogram name={c.name} />
                          )}
                        </button>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="truncate text-[13px] font-semibold text-zinc-100">{c.name}</span>
                            <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', ALIGNMENT_META[c.alignment]?.dot || 'bg-zinc-500')} />
                          </div>
                          {c.roleType && <p className="truncate text-[10.5px] text-zinc-500">{c.roleType}</p>}
                        </div>
                        <div className="flex shrink-0 flex-col gap-0.5">
                          <button type="button" aria-label="Move up" disabled={i === 0} onClick={() => moveCast(c.slug, -1)}
                            className="rounded p-1 text-zinc-500 hover:text-amber-300 disabled:opacity-25">
                            <ArrowUp className="h-3.5 w-3.5" />
                          </button>
                          <button type="button" aria-label="Move down" disabled={i === cast.length - 1} onClick={() => moveCast(c.slug, 1)}
                            className="rounded p-1 text-zinc-500 hover:text-amber-300 disabled:opacity-25">
                            <ArrowDown className="h-3.5 w-3.5" />
                          </button>
                        </div>
                        <button type="button" aria-label={`Remove ${c.name}`} onClick={() => removeFromCast(c.slug)}
                          className="shrink-0 rounded p-1.5 text-zinc-500 hover:text-rose-400">
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                      <textarea
                        value={c.note}
                        onChange={e => updateCastNote(c.slug, e.target.value)}
                        placeholder="Role in your story… (e.g. the reluctant mentor, Act II betrayal)"
                        rows={2}
                        className="mt-2 w-full resize-none rounded-md border border-zinc-800 bg-zinc-950/60 px-2.5 py-1.5 text-[11.5px] leading-relaxed text-zinc-300 placeholder:text-zinc-600 focus:border-amber-500/40 focus:outline-none"
                      />
                    </li>
                  ))}
                </ul>

                {/* writers' room check — deterministic chemistry readout */}
                {chemistry && !costarsLoading && (
                  <section aria-label="Cast chemistry" className="mt-4 rounded-lg border border-zinc-800 bg-zinc-900/40 p-3">
                    <h3 className="mb-2.5 flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.18em] text-amber-500/90">
                      <FlaskConical className="h-3.5 w-3.5" /> Writers' room check
                    </h3>
                    <div className="mb-2.5 flex flex-wrap items-center gap-1.5">
                      {Object.entries(chemistry.alignments)
                        .filter(([, n]) => n > 0)
                        .map(([k, n]) => (
                          <span key={k} className="flex items-center gap-1 rounded-full border border-zinc-700/80 bg-zinc-900/70 px-2 py-0.5 text-[10px] text-zinc-300">
                            <span className={cn('h-1.5 w-1.5 rounded-full', ALIGNMENT_META[k]?.dot || 'bg-zinc-500')} />
                            {n} {(ALIGNMENT_META[k]?.label || k).toLowerCase()}
                          </span>
                        ))}
                      {Object.entries(chemistry.franchises)
                        .filter(([, n]) => n > 0)
                        .map(([k, n]) => (
                          <span key={k} className="rounded-full border border-zinc-700/80 bg-zinc-900/70 px-2 py-0.5 text-[10px] text-zinc-400">
                            {n} {k}
                          </span>
                        ))}
                    </div>
                    {chemistry.sharedPairs.length > 0 && (
                      <p className="mb-1.5 text-[10.5px] leading-relaxed text-zinc-500">
                        <span className="text-zinc-400">Canon ties:</span>{' '}
                        {chemistry.sharedPairs
                          .slice(0, 3)
                          .map(p => `${p.a.split(' / ')[0]} ↔ ${p.b.split(' / ')[0]}`)
                          .join(' · ')}
                        {chemistry.sharedPairs.length > 3 && ` +${chemistry.sharedPairs.length - 3} more`}
                      </p>
                    )}
                    {chemistry.advice.length > 0 && (
                      <ul className="space-y-1.5">
                        {chemistry.advice.map((a, i) => (
                          <li key={i} className="flex gap-2 text-[11px] leading-relaxed text-zinc-400">
                            <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-amber-500/70" aria-hidden />
                            {a}
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>
                )}

                {/* co-star suggestions */}
                <section aria-label="Suggested co-stars" className="mt-4">
                  <h3 className="mb-2 flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.18em] text-amber-500/90">
                    <Users2 className="h-3.5 w-3.5" /> Scene partners for this cast
                  </h3>
                  {costarsLoading && (
                    <p className="flex items-center gap-2 px-1 py-2 text-[11px] text-zinc-500">
                      <Loader2 className="h-3 w-3 animate-spin" /> Finding canon co-stars…
                    </p>
                  )}
                  {!costarsLoading && costars.length === 0 && costarError && (
                    <div className="flex items-center justify-between gap-2 px-1 py-2">
                      <p className="text-[11px] leading-relaxed text-zinc-500">{costarError}</p>
                      <button
                        type="button"
                        onClick={fetchCostars}
                        className="shrink-0 rounded-md border border-zinc-700 px-2 py-1 text-[10.5px] font-semibold text-zinc-300 transition-colors hover:border-amber-400/60 hover:text-amber-300"
                      >
                        Retry
                      </button>
                    </div>
                  )}
                  {!costarsLoading && costars.length === 0 && !costarError && (
                    <p className="px-1 py-2 text-[11px] leading-relaxed text-zinc-600">
                      No shared-title co-stars found — your cast spans separate shows.
                    </p>
                  )}
                  {costars.length > 0 && (
                    <div className="scrollbar-thin flex gap-2 overflow-x-auto pb-1">
                      {costars.slice(0, 10).map(s => (
                        <div
                          key={s.slug}
                          className="flex w-[104px] shrink-0 flex-col items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900/40 p-2"
                        >
                          <button
                            type="button"
                            onClick={() => { setCastingOpen(false); openCharacter(s.slug); }}
                            className="h-14 w-14 overflow-hidden rounded-md bg-zinc-800"
                            aria-label={`Open ${s.name}`}
                          >
                            {s.hasImage && s.imagePath ? (
                               
                              <CastThumb src={s.imagePath} name={s.name} />
                            ) : (
                              <Monogram name={s.name} />
                            )}
                          </button>
                          <span className="line-clamp-2 min-h-[24px] text-center text-[10px] font-medium leading-tight text-zinc-300">
                            {s.name}
                          </span>
                          <span className="line-clamp-1 text-center text-[9px] leading-tight text-zinc-600" title={s.sharedShows.join(', ')}>
                            {s.sharedShows[0] || ''}
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              useLibrary.getState().addToCast({
                                slug: s.slug, name: s.name, imagePath: s.imagePath,
                                alignment: s.alignment, roleType: s.roleType, shows: [], aliases: [],
                              } as any);
                              toast.success(`${s.name} joined your cast`);
                            }}
                            className="flex h-6 w-full items-center justify-center gap-1 rounded-md border border-amber-500/30 bg-amber-500/10 text-[9.5px] font-semibold text-amber-300 transition-colors hover:bg-amber-500/20"
                          >
                            <Plus className="h-3 w-3" /> Add
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              </div>

              <div className="space-y-2 border-t border-zinc-800/70 px-4 py-3">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => forgePremise()}
                    className="flex h-9 flex-1 items-center justify-center gap-1.5 rounded-lg bg-amber-500 text-xs font-semibold text-zinc-950 transition-colors hover:bg-amber-400"
                  >
                    <Sparkles className="h-3.5 w-3.5" /> Forge a premise
                  </button>
                  <button
                    type="button"
                    onClick={copyFullBible}
                    disabled={copyingBible}
                    className="flex h-9 flex-1 items-center justify-center gap-1.5 rounded-lg border border-amber-500/40 text-xs font-semibold text-amber-300 transition-colors hover:bg-amber-500/10 disabled:opacity-60"
                  >
                    {copyingBible ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <BookOpen className="h-3.5 w-3.5" />}
                    {copyingBible ? 'Binding…' : 'Copy full bible'}
                  </button>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={copyBible}
                    className="flex h-8 flex-1 items-center justify-center gap-1.5 rounded-lg border border-zinc-700 text-[11px] font-semibold text-zinc-300 transition-colors hover:border-zinc-500 hover:text-zinc-100"
                  >
                    <Copy className="h-3 w-3" /> Quick cast list
                  </button>
                  <button
                    type="button"
                    onClick={downloadBible}
                    disabled={copyingBible}
                    aria-label="Download story bible as Markdown file"
                    className="flex h-8 items-center justify-center gap-1.5 rounded-lg border border-zinc-700 px-3 text-[11px] font-semibold text-zinc-300 transition-colors hover:border-amber-500/50 hover:text-amber-200 disabled:opacity-60"
                  >
                    <Download className="h-3 w-3" /> .md
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (!confirmClear) { setConfirmClear(true); setTimeout(() => setConfirmClear(false), 2500); return; }
                      clearCast(); setConfirmClear(false);
                    }}
                    className={cn(
                      'flex h-8 items-center gap-1.5 rounded-lg border px-3 text-[11px] font-semibold transition-colors',
                      confirmClear
                        ? 'border-rose-500/60 bg-rose-500/15 text-rose-300'
                        : 'border-zinc-700 text-zinc-400 hover:text-rose-300'
                    )}
                  >
                    <Trash2 className="h-3 w-3" /> {confirmClear ? 'Sure?' : 'Clear'}
                  </button>
                </div>
              </div>
            </>
          )}
        </SheetContent>
      </Sheet>

      {/* premise forge dialog */}
      <Dialog open={premiseOpen} onOpenChange={setPremiseOpen}>
        <DialogContent className="max-h-[85vh] overflow-y-auto border-zinc-800 bg-zinc-950 p-0 text-zinc-200 sm:max-w-lg">
          <VisuallyHidden><DialogTitle>Premise Forge</DialogTitle></VisuallyHidden>
          <DialogDescription asChild>
            <div className="sr-only">Story premises generated from your cast</div>
          </DialogDescription>
          <div className="p-5">
            <div className="mb-1 flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-amber-400" />
              <h2 className="font-serif text-lg font-bold text-zinc-50">Premise Forge</h2>
            </div>
            <p className="mb-4 text-[11.5px] text-zinc-500">
              Three sparks for a story starring your cast of {cast.length}. Steal freely, break everything.
            </p>
            {premiseLoading && (
              <div className="flex items-center justify-center gap-2 py-10 text-sm text-zinc-500">
                <Loader2 className="h-4 w-4 animate-spin text-amber-400" /> Forging premises…
              </div>
            )}
            {!premiseLoading && premises.length > 0 && (
              <div className="space-y-3">
                {premises.map((p, i) => (
                  <div key={i} className="group relative rounded-lg border border-zinc-800 bg-zinc-900/50 p-3.5 pr-10">
                    <span className="mb-1.5 flex h-5 w-5 items-center justify-center rounded-full border border-amber-500/40 bg-amber-500/10 text-[10px] font-bold text-amber-300">
                      {i + 1}
                    </span>
                    <p className="text-[13px] leading-relaxed text-zinc-200">{p}</p>
                    <button
                      type="button"
                      aria-label={`Copy premise ${i + 1}`}
                      onClick={() => copyText(p, 'Premise copied')}
                      className="absolute right-2.5 top-2.5 rounded p-1.5 text-zinc-500 opacity-0 transition-opacity hover:text-amber-300 focus-visible:opacity-100 group-hover:opacity-100"
                    >
                      <Copy className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
                {premiseSource === 'local' && (
                  <p className="text-[10.5px] leading-relaxed text-zinc-600">
                    Forged locally from this cast's own story hooks — the AI muse is busy writing backstories right now, try again later for fresh sparks.
                  </p>
                )}
              </div>
            )}
            {!premiseLoading && premises.length === 0 && premiseError && (
              <div className="flex flex-col items-center gap-2 py-8">
                <p className="text-sm text-zinc-400">{premiseError}</p>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => forgePremise()}
                  className="border-zinc-700 bg-zinc-900/60 text-zinc-300 hover:border-amber-400/60 hover:text-amber-300"
                >
                  Retry
                </Button>
              </div>
            )}
            {!premiseLoading && premises.length === 0 && !premiseError && (
              <p className="py-8 text-center text-sm text-zinc-500">The forge came up empty — try again.</p>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** naive word-wrap for plain-text exports */
function wrap(text: string, width: number): string[] {
  const out: string[] = [];
  for (const paragraph of text.split('\n')) {
    let line = '';
    for (const word of paragraph.split(/\s+/)) {
      if ((line + ' ' + word).trim().length > width) { out.push(line.trim()); line = word; }
      else line = `${line} ${word}`;
    }
    if (line.trim()) out.push(line.trim());
    if (!paragraph) out.push('');
  }
  return out;
}
