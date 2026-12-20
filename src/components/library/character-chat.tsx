'use client';

import { useEffect, useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import { Loader2, MessageCircle, Send, X } from 'lucide-react';

/**
 * In-Character Chat — step into a scene with the character, grounded in
 * their 26-field story bible. The LLM speaks ONLY from the dossier's voice
 * print (theVoice / theMask / theLie), so a character without a completed
 * bible never gets a generic chatbot wearing their name.
 *
 * Quota honesty: the writing room shares the z-ai pool with the pipeline.
 * A dry window surfaces as a 429 and renders an explicit "ink is dry"
 * state with the next refill time — never a silent dead button.
 */

interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

const SUGGESTIONS = [
  'What do you want that you can\'t admit?',
  'Tell me about your worst day.',
  'What would make you break your one rule?',
];

// the honest dry-window state — no schedule promise: refill times have
// proven unpredictable, so it reads as "later", not a fake timetable
const DRY_NOTE = 'The writing room\'s ink is dry for now — the AI quota window is spent. Your conversation is kept right here.';

export function InCharacterChat({ slug, name, voice }: { slug: string; name: string; voice?: string }) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const logRef = useRef<HTMLDivElement>(null);

  const send = async (text: string) => {
    const content = text.trim();
    if (!content || busy) return;
    setError(null);
    setInput('');
    const next: ChatMessage[] = [...messages, { role: 'user', content }];
    setMessages(next);
    setBusy(true);
    try {
      const res = await fetch('/api/character-chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ slug, messages: next }),
      });
      const data = await res.json().catch(() => ({}) as any);
      if (!res.ok) {
        setError(res.status === 429 ? DRY_NOTE : (data?.error || 'The scene went quiet. Try again.'));
        return;
      }
      if (typeof data.reply === 'string' && data.reply.trim()) {
        setMessages(m => [...m, { role: 'assistant', content: data.reply.trim() }]);
      } else {
        setError('The character stayed silent. Try rephrasing.');
      }
    } catch {
      setError('The scene went quiet. Try again.');
    } finally {
      setBusy(false);
    }
  };

  // keep the newest line in view — the log is its own scroll region
  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, busy]);

  return (
    <div>
      <SectionTitleRow name={name} />
      <p className="text-[11px] text-zinc-500">
        A live scene with {name}, spoken strictly from their dossier&apos;s voice print
        {voice ? ' — cadence, mask, and all.' : '.'}
      </p>

      <div className="mt-2.5 rounded-lg border border-zinc-800 bg-zinc-900/40 p-3 sm:p-3.5">
        {/* message log — fixed max height with its own scroll (custom scrollbar
            styled in globals.css alongside the app's other scroll regions) */}
        <div
          ref={logRef}
          role="log"
          aria-live="polite"
          aria-label={`Conversation with ${name}`}
          className={cn(
            'max-h-64 space-y-2.5 overflow-y-auto pr-1',
            messages.length === 0 && 'flex min-h-16 flex-col items-center justify-center gap-1.5 text-center'
          )}
        >
          {messages.length === 0 && (
            <p className="px-4 text-[12px] italic leading-relaxed text-zinc-500">
              {voice
                ? `“${voice.length > 120 ? `${voice.slice(0, 120)}…` : voice}”`
                : `${name} is waiting for your opening line.`}
            </p>
          )}
          {messages.map((m, i) => (
            <div
              key={i}
              className={cn('flex', m.role === 'user' ? 'justify-end' : 'justify-start')}
            >
              <p
                className={cn(
                  'max-w-[85%] rounded-lg px-3 py-2 text-[12.5px] leading-relaxed',
                  m.role === 'user'
                    ? 'rounded-br-sm border border-amber-500/25 bg-amber-500/[0.08] text-amber-100/90'
                    : 'rounded-bl-sm border border-zinc-700/70 bg-zinc-900 text-zinc-200'
                )}
              >
                <span className="sr-only">{m.role === 'user' ? 'You: ' : `${name}: `}</span>
                {m.content}
              </p>
            </div>
          ))}
          {busy && (
            <div className="flex items-center gap-2 pl-1 text-[11px] text-zinc-500" role="status">
              <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
              {name} is choosing their words…
            </div>
          )}
        </div>

        {error && (
          <p role="alert" className="mt-2 rounded-md border border-rose-500/25 bg-rose-500/[0.07] px-2.5 py-1.5 text-[11.5px] leading-snug text-rose-300">
            {error}
          </p>
        )}

        {messages.length === 0 && (
          <div className="mt-2.5 flex flex-wrap gap-1.5">
            {SUGGESTIONS.map(s => (
              <button
                key={s}
                type="button"
                disabled={busy}
                onClick={() => void send(s)}
                className="rounded-full border border-zinc-700/70 bg-zinc-900/70 px-2.5 py-1 text-[11px] text-zinc-400 transition-colors hover:border-amber-500/40 hover:text-amber-200 disabled:opacity-50"
              >
                {s}
              </button>
            ))}
          </div>
        )}

        <form
          className="mt-2.5 flex gap-2"
          onSubmit={e => {
            e.preventDefault();
            void send(input);
          }}
        >
          <label htmlFor={`chat-${slug}`} className="sr-only">
            Say something to {name}
          </label>
          <input
            id={`chat-${slug}`}
            value={input}
            maxLength={400}
            onChange={e => setInput(e.target.value)}
            placeholder={`Say something to ${name.split(' ')[0]}…`}
            autoComplete="off"
            className="min-h-[40px] flex-1 rounded-md border border-zinc-700/70 bg-zinc-950/60 px-3 py-2 text-[12.5px] text-zinc-100 placeholder:text-zinc-600 focus:border-amber-500/50 focus:outline-none"
          />
          <button
            type="submit"
            disabled={busy || !input.trim()}
            aria-label={`Send to ${name}`}
            className="flex min-h-[40px] items-center justify-center gap-1.5 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 text-[11px] font-semibold uppercase tracking-[0.12em] text-amber-300 transition-colors hover:bg-amber-500/20 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Send className="h-3.5 w-3.5" aria-hidden />
            <span className="hidden sm:inline">Send</span>
          </button>
        </form>

        {messages.length > 0 && (
          <button
            type="button"
            onClick={() => { setMessages([]); setError(null); }}
            className="mt-2 inline-flex items-center gap-1 text-[10.5px] text-zinc-600 transition-colors hover:text-zinc-400"
          >
            <X className="h-3 w-3" aria-hidden />
            Clear the scene
          </button>
        )}
      </div>
    </div>
  );
}

function SectionTitleRow({ name }: { name: string }) {
  return (
    <p className="mb-1 flex items-center gap-1.5 text-[12px] font-bold uppercase tracking-[0.14em] text-zinc-400">
      <MessageCircle className="h-3.5 w-3.5 text-amber-500/90" aria-hidden />
      In Character
      <span className="font-normal normal-case tracking-normal text-zinc-600">— talk with {name}</span>
    </p>
  );
}
