import { NextResponse } from 'next/server';
import { ledgerBoards } from '@/lib/ledger';

export const dynamic = 'force-dynamic';

/**
 * The Ledger — deterministic canon analytics, zero LLM. Every episode in the
 * vault carries an IMDb rating and a linked cast sheet, so the boards answer
 * three questions straight off the graph, no generation involved:
 *
 *   1. Draws a Crowd — which named characters' episodes run above their own
 *      shows' baselines (rating magnets), and the counterweights below it
 *   2. Proven Duos — pairs with real shared screen time, ranked by how well
 *      their shared episodes rate
 *   3. Story Patterns That Pay — episode-tagged tropes measured against the
 *      whole rated corpus
 *
 * The computation lives in lib/ledger (the shared index — the same numbers
 * also feed the character dossiers, so a page's delta can never disagree with
 * the board that ranked it). This route keeps a 5-minute serialized-response
 * pin on top of the index cache — the boards are expensive to serialize, not
 * to compute.
 */
let ledgerCache: string | null = null;
let ledgerAt = 0;

export async function GET() {
  try {
    if (ledgerCache && Date.now() - ledgerAt < 300_000) {
      return new NextResponse(ledgerCache, { headers: { 'content-type': 'application/json' } });
    }
    const body = await ledgerBoards();
    const serialized = JSON.stringify(body);
    ledgerCache = serialized;
    ledgerAt = Date.now();
    return new NextResponse(serialized, { headers: { 'content-type': 'application/json' } });
  } catch (e) {
    console.error('[ledger]', e);
    return NextResponse.json({ error: 'ledger unavailable' }, { status: 503 });
  }
}
