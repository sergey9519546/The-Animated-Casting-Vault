'use client';

import { Filter, X, ArrowUpDown } from 'lucide-react';
import { useLibrary } from '@/store/library';
import { cn } from '@/lib/utils';
import { SHOW_META } from '@/lib/types';
import { ARCHETYPE_GROUPS } from '@/lib/archetype';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Label } from '@/components/ui/label';

const SHOW_ORDER = ['btas', 'tnba', 'beyond', 'stas', 'jl', 'jlu', 'batman2004', 'spiderman'];

export function FilterRail() {
  const {
    show, franchise, alignment, tier, roleGroup, sort, multiShowOnly, hasImageOnly, backstoryOnly, curatedOnly,
    facets, setFilter, setSort, toggleFilter, clearFilters, filtersOpen,
    query,
  } = useLibrary();

  const activeFilters =
    (show !== 'all' ? 1 : 0) + (franchise !== 'all' ? 1 : 0) + (alignment !== 'all' ? 1 : 0) +
    (tier !== 'all' ? 1 : 0) + (roleGroup !== 'all' ? 1 : 0) + (multiShowOnly ? 1 : 0) + (hasImageOnly ? 1 : 0) + (curatedOnly ? 1 : 0) + (backstoryOnly ? 1 : 0) + (query ? 1 : 0);

  return (
    <section aria-label="Filters" className={cn('border-b border-zinc-800/60 bg-zinc-950/40', filtersOpen ? 'block' : 'hidden md:block')}>
      <div className="mx-auto max-w-[1600px] space-y-3 px-4 py-3 sm:px-6">
        {/* show chips */}
        <div className="flex items-center gap-2">
          <span className="hidden shrink-0 text-[10px] font-semibold uppercase tracking-[0.15em] text-zinc-500 lg:block">Title</span>
          <div className="scrollbar-thin flex flex-1 items-center gap-1.5 overflow-x-auto pb-1">
            <Chip active={show === 'all'} onClick={() => setFilter('show', 'all')}>All titles</Chip>
            {SHOW_ORDER.map(key => {
              const count = facets?.shows?.[key];
              return (
                <Chip key={key} active={show === key} onClick={() => setFilter('show', key)} disabled={count === undefined}>
                  {SHOW_META[key]?.short || key}
                  {count !== undefined && <span className="ml-1 text-[9px] opacity-60 tabular-nums">{count}</span>}
                </Chip>
              );
            })}
          </div>
        </div>

        {/* selects + toggles */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5">
          <div className="flex items-center gap-2">
            <ArrowUpDown className="h-3.5 w-3.5 text-zinc-500" aria-hidden />
            <Select value={sort} onValueChange={v => setSort(v as any)}>
              <SelectTrigger aria-label="Sort order" className="h-8 w-[150px] border-zinc-800 bg-zinc-900/60 text-xs text-zinc-300">
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="border-zinc-800 bg-zinc-900 text-zinc-200">
                <SelectItem value="relevance">Relevance</SelectItem>
                <SelectItem value="name">Name A–Z</SelectItem>
                <SelectItem value="shows">Most appearances</SelectItem>
                <SelectItem value="tier">Role tier</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <Select value={alignment} onValueChange={v => setFilter('alignment', v)}>
            <SelectTrigger aria-label="Filter by alignment" className="h-8 w-[130px] border-zinc-800 bg-zinc-900/60 text-xs text-zinc-300">
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="border-zinc-800 bg-zinc-900 text-zinc-200">
              <SelectItem value="all">Any alignment</SelectItem>
              <SelectItem value="hero">Heroes ({facets?.alignments?.hero ?? ''})</SelectItem>
              <SelectItem value="villain">Villains ({facets?.alignments?.villain ?? ''})</SelectItem>
              <SelectItem value="antihero">Anti-heroes ({facets?.alignments?.antihero ?? ''})</SelectItem>
              <SelectItem value="neutral">Supporting / neutral ({facets?.alignments?.neutral ?? ''})</SelectItem>
            </SelectContent>
          </Select>

          <Select value={tier} onValueChange={v => setFilter('tier', v)}>
            <SelectTrigger aria-label="Filter by role size" className="h-8 w-[140px] border-zinc-800 bg-zinc-900/60 text-xs text-zinc-300">
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="border-zinc-800 bg-zinc-900 text-zinc-200">
              <SelectItem value="all">Any role size</SelectItem>
              <SelectItem value="main">Main cast ({facets?.tiers?.main ?? ''})</SelectItem>
              <SelectItem value="recurring">Recurring ({facets?.tiers?.recurring ?? ''})</SelectItem>
              <SelectItem value="guest">Guest stars ({facets?.tiers?.guest ?? ''})</SelectItem>
            </SelectContent>
          </Select>

          <Select value={roleGroup} onValueChange={v => setFilter('roleGroup', v)}>
            <SelectTrigger aria-label="Filter by archetype" className="h-8 w-[150px] border-zinc-800 bg-zinc-900/60 text-xs text-zinc-300">
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="max-h-[320px] border-zinc-800 bg-zinc-900 text-zinc-200">
              <SelectItem value="all">Any archetype</SelectItem>
              {Object.entries(facets?.roleGroups || {})
                .filter(([, n]) => n > 0)
                .sort((a, b) => b[1] - a[1])
                .map(([key, n]) => (
                  <SelectItem key={key} value={key}>
                    {ARCHETYPE_GROUPS[key] || key} ({n})
                  </SelectItem>
                ))}
            </SelectContent>
          </Select>

          <Select value={franchise} onValueChange={v => setFilter('franchise', v)}>
            <SelectTrigger aria-label="Filter by franchise" className="h-8 w-[120px] border-zinc-800 bg-zinc-900/60 text-xs text-zinc-300">
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="border-zinc-800 bg-zinc-900 text-zinc-200">
              <SelectItem value="all">DC + Marvel</SelectItem>
              <SelectItem value="DC">DC ({facets?.franchises?.DC ?? ''})</SelectItem>
              <SelectItem value="Marvel">Marvel ({facets?.franchises?.Marvel ?? ''})</SelectItem>
            </SelectContent>
          </Select>

          <div className="flex items-center gap-4">
            <Toggle label="Full profiles" checked={backstoryOnly} onChange={() => toggleFilter('backstoryOnly')} />
            <Toggle label="Multi-show only" checked={multiShowOnly} onChange={() => toggleFilter('multiShowOnly')} />
            <Toggle label="With portrait" checked={hasImageOnly} onChange={() => toggleFilter('hasImageOnly')} />
            <Toggle label="Curated picks" checked={curatedOnly} onChange={() => toggleFilter('curatedOnly')} />
          </div>

          {activeFilters > 0 && (
            <button
              type="button"
              onClick={clearFilters}
              className="ml-auto flex items-center gap-1 text-[11px] font-medium text-zinc-400 transition-colors hover:text-amber-300"
            >
              <X className="h-3 w-3" /> Clear {activeFilters} filter{activeFilters > 1 ? 's' : ''}
            </button>
          )}
          {activeFilters === 0 && (
            <span className="ml-auto hidden items-center gap-1.5 text-[11px] text-zinc-600 md:flex">
              <Filter className="h-3 w-3" /> {useLibrary.getState().total.toLocaleString()} characters indexed
            </span>
          )}
        </div>
      </div>
    </section>
  );
}

function Chip({ active, onClick, disabled, children }: { active: boolean; onClick: () => void; disabled?: boolean; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={cn(
        'shrink-0 whitespace-nowrap rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors',
        active
          ? 'border-amber-500/60 bg-amber-500/15 text-amber-300'
          : 'border-zinc-800 bg-zinc-900/50 text-zinc-400 hover:border-zinc-600 hover:text-zinc-200',
        disabled && 'cursor-not-allowed opacity-40'
      )}
    >
      {children}
    </button>
  );
}

function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: () => void }) {
  return (
    <div className="flex items-center gap-1.5">
      <Switch
        id={`toggle-${label}`}
        checked={checked}
        onCheckedChange={onChange}
        className="h-4 w-7 data-[state=checked]:bg-amber-500 data-[state=unchecked]:bg-zinc-700"
      />
      <Label htmlFor={`toggle-${label}`} className="cursor-pointer text-[11px] font-medium text-zinc-400">
        {label}
      </Label>
    </div>
  );
}
