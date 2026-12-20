/**
 * The vault's footer — sticks to the bottom of the viewport on short pages
 * (the app shell is a flex column, so mt-auto pins it) and is pushed down
 * naturally once content overflows. Semantic <footer>, safe-area aware.
 */
export function VaultFooter() {
  return (
    <footer className="mt-auto border-t border-zinc-900/80 bg-zinc-950 pb-[env(safe-area-inset-bottom)]">
      <div className="mx-auto flex w-full max-w-[1600px] flex-col gap-2 px-4 py-5 sm:px-6 md:flex-row md:items-center md:justify-between">
        <p className="text-[11px] leading-relaxed text-zinc-600">
          <span className="font-serif text-[12px] font-semibold text-zinc-400">The Animated Casting Vault</span>
          <span className="mx-2 text-zinc-800" aria-hidden>·</span>
          a research library of DC &amp; Marvel animated characters, episodes, tropes and casting lore
        </p>
        <p className="text-[10.5px] leading-relaxed text-zinc-700">
          Portraits via Behind The Voice Actors · tropes via TV Tropes · built as a writers&rsquo; room tool
        </p>
      </div>
    </footer>
  );
}
