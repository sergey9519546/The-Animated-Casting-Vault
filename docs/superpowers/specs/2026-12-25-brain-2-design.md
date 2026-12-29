# Brain 2.0 — The Living Brain (design)

Date: 2026-12-25. Owner: vault maintainer. Status: approved by user ("brainstorm and proceed").

## Context

The Brain is the vault's Obsidian-style knowledge graph (`src/lib/brain.ts`, `/api/brain`,
`src/components/library/brain-view.tsx`). Audit of the shipped version found eight
execution gaps; this spec upgrades the feature to close all of them. The graph data
model (node types character/trope/show; edge kinds carries/pairs/appears/plays/bond/duo)
is unchanged — the upgrade is about rendering, continuity, exploration and reach.

## Findings

1. Nodes carry portrait URLs (`imagePath`/`btvaImage`) but the canvas draws anonymous dots — wrong choice for a casting vault.
2. Positions re-seed on every payload change; the graph scrambles instead of staying one continuous space.
3. No in-place growth (expand a node's neighbors); exploration only replaces the whole canvas.
4. Parallel edges (bond + duo on the same pair) overlap into one straight line.
5. Path tracer returns an arbitrary BFS chain (first neighbor found), not the strongest.
6. No keyboard navigation, no pinch zoom, no fit-to-view.
7. Suggest does not match `sub` (franchise/series).
8. Backend nits: show weights recounted O(shows × episodes); engine + panels fused in one 1190-line file.

## Chosen approach (of A/B/C considered)

**B — the living brain.** A was visual polish only (keeps the scramble); C was a
graph library swap (rejected: dependency weight, discards proven physics, stack policy).
B keeps the existing spring physics and data model, but makes the space persistent and
explorable.

## Backend

- `brainExpand(id, limit=12)` in `src/lib/brain.ts`: the node's strongest neighbors
  (edge-weight-sorted, cap 4–24) plus all edges induced among {id ∪ neighbors}.
  Served as `GET /api/brain?mode=expand&id=<id>&limit=<n>` → `{ nodes, edges, center }`.
- `brainPath` upgrade — strongest shortest chain: one BFS from the target computes
  hop distance for all nodes; a greedy walk from the source then picks, among
  neighbors at dist−1, the highest edge weight (tie: node weight). Same complexity
  as the old BFS; strictly better chains.
- `brainSuggest`: index `sub` as secondary text; label prefix keeps precedence,
  sub matches rank in the contains bucket.
- Show node weights precomputed in the episode pass (drop the O(shows×eps) filter).

## Frontend

### `src/components/library/brain-sim.ts` (new, framework-free engine)

- Persistent position map across payload swaps: surviving nodes keep positions;
  new nodes seed near their anchor (merge/expand) or on rings (overview).
- Soft center pin: the center node springs toward (50,50) instead of teleporting.
- Curved parallel edges: per-pair kind multiplicity; quadratic bezier control
  point offset perpendicular by sibling index.
- Edge-kind mutes: muted kinds excluded from springs, draw, and reported degree.
- Portraits: URL-keyed image cache; circular clip with type-colored ring;
  initial-letter fallback; async load wakes the sim. Only character nodes.
- Pinch zoom (two-pointer), pan, drag, wheel zoom anchored at cursor.
- `fit()` / `fitIfOversized()`: bbox fit with padding; used on re-center, path trace, expand.
- `nearestInDirection(id, dx, dy)`: keyboard walk — neighbors first, global fallback.
- Same sleep/wake energy model and canvas chrome (vignette, label fade, hover dim).

### `brain-view.tsx` (rewritten shell)

- Flows kept: overview / neighborhood fetch (center, depth, types), suggest,
  path tracer, chemistry readout, proven duos, hubs chips, census pills, `?brain=` URL sync.
- New expand flow: inspector "Grow" button → `mode=expand` → merge nodes/edges
  (dedupe by id and by a|b|kind) → `sim` merge-seeds new positions → fit if oversized.
- Inspector card gains the character portrait.
- Legend becomes interactive: click an edge kind to mute/unmute it (all on by default).
- Keyboard: canvas region focusable; arrows walk selection, Enter selects,
  Shift+Enter opens the node's page, Esc clears, `+`/`-`/`0` zoom, `/` focuses search.
  An aria-live region announces the current selection.
- Auto-fit on re-center load and path trace; positions persist across all of them.

## Edge cases

- Expand of an already-present neighbor adds induced edges but never duplicates nodes/edges.
- Muted kinds do not affect path-mode drawing (path payload renders as-is).
- Portraits that fail to load fall back to the letter chip permanently (no retry storm).
- Touch: single-finger drag on a node drags it; on empty space pans; two fingers pinch.
- Suggest remains best-effort; expansion failures surface as toasts, not canvas wipes.

## Verification & sync

- `bun run lint`, dev-log inspection, then Agent Browser end-to-end pass on `/`
  (search, re-center, grow, path trace, mute a kind, keyboard walk, responsive widths).
- After local commit: re-sync the three Brain files to GitHub via the vault-data
  ingest pipeline (or `push_files` if App access is restored).
