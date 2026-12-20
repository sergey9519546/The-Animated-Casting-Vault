'use client';

/**
 * Deterministic monogram avatar for characters without a portrait.
 * Franchise-tinted gradient + initials.
 */
const DC_GRADIENTS = [
  'from-amber-500/30 via-zinc-800 to-zinc-950',
  'from-yellow-600/25 via-stone-800 to-zinc-950',
  'from-orange-600/20 via-zinc-800 to-zinc-950',
  'from-amber-700/25 via-neutral-800 to-zinc-950',
];
const MARVEL_GRADIENTS = [
  'from-rose-600/25 via-zinc-800 to-zinc-950',
  'from-red-700/20 via-stone-800 to-zinc-950',
  'from-red-900/30 via-zinc-800 to-zinc-950',
];

function hashString(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = ((h << 5) - h + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}

export function Monogram({ name, franchise, className = '' }: { name: string; franchise?: string | null; className?: string }) {
  const initials = name
    .split(' / ')[0]
    .split(/\s+/)
    .map(w => w[0])
    .filter(Boolean)
    .slice(0, 2)
    .join('')
    .toUpperCase();
  const grads = franchise === 'Marvel' ? MARVEL_GRADIENTS : DC_GRADIENTS;
  const grad = grads[hashString(name) % grads.length];
  return (
    <div className={`relative flex h-full w-full items-center justify-center bg-gradient-to-br ${grad} ${className}`}>
      <div
        aria-hidden
        className="absolute inset-0 opacity-[0.07]"
        style={{
          backgroundImage: 'repeating-linear-gradient(45deg, transparent 0 8px, currentColor 8px 9px)',
        }}
      />
      <span className="relative font-serif text-3xl font-semibold tracking-wider text-zinc-300/90 select-none">
        {initials}
      </span>
    </div>
  );
}
