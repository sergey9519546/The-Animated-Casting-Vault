'use client';

import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { WikiKind } from '@/lib/vault/core';

type MarkdownViewProps = {
  content: string;
  /** Resolves a wiki target to its kind — null means unresolved (ghost). */
  resolveTarget?: (title: string) => WikiKind | null;
  onOpenWiki: (title: string) => void;
  onOpenTag: (tag: string) => void;
  className?: string;
};

// Private-use placeholders keep code spans/blocks out of link rewrites.
const CODE_BLOCK = '\uE000';
const INLINE_CODE = '\uE001';

function transform(content: string): string {
  const blocks: string[] = [];
  const inlines: string[] = [];

  let src = content.replace(/```[\s\S]*?```/g, (m) => {
    blocks.push(m);
    return `${CODE_BLOCK}${blocks.length - 1}${CODE_BLOCK}`;
  });
  src = src.replace(/`[^`\n]*`/g, (m) => {
    inlines.push(m);
    return `${INLINE_CODE}${inlines.length - 1}${INLINE_CODE}`;
  });

  // [[Target]] and [[Target|alias]] -> markdown links with wiki: scheme
  src = src.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_m, target: string, alias?: string) => {
    const t = target.trim();
    const label = (alias ?? t).trim();
    return `[${label}](wiki:${encodeURIComponent(t)})`;
  });

  // #tag -> tag links (only at line start or after whitespace)
  src = src.replace(/(^|\s)#([A-Za-z][A-Za-z0-9_-]*)/g, (_m, pre: string, tag: string) => {
    return `${pre}[#${tag}](tag:${encodeURIComponent(tag)})`;
  });

  src = src.replace(new RegExp(`${INLINE_CODE}(\\d+)${INLINE_CODE}`, 'g'), (_m, i: string) => inlines[Number(i)] ?? '');
  src = src.replace(new RegExp(`${CODE_BLOCK}(\\d+)${CODE_BLOCK}`, 'g'), (_m, i: string) => blocks[Number(i)] ?? '');
  return src;
}

export function MarkdownView({ content, resolveTarget, onOpenWiki, onOpenTag, className }: MarkdownViewProps) {
  const components: Components = {
    a: ({ href, children }) => {
      const url = typeof href === 'string' ? href : '';
      if (url.startsWith('wiki:')) {
        const title = decodeURIComponent(url.slice(5));
        const kind = resolveTarget ? resolveTarget(title) : null;
        const ghost = kind === null || kind === 'ghost';
        const tone = !ghost && kind && kind !== 'note' ? `is-${kind}` : '';
        return (
          <button
            type="button"
            className={`wiki-link ${ghost ? 'is-ghost' : tone}`}
            onClick={() => onOpenWiki(title)}
          >
            {children}
          </button>
        );
      }
      if (url.startsWith('tag:')) {
        const tag = decodeURIComponent(url.slice(4));
        return (
          <button type="button" className="wiki-tag" onClick={() => onOpenTag(tag)}>
            {children}
          </button>
        );
      }
      if (url && url !== '#') {
        return (
          <a href={url} target="_blank" rel="noreferrer">
            {children}
          </a>
        );
      }
      return <span>{children}</span>;
    },
  };

  return (
    <div className={`md-vault ${className ?? ''}`}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        // keep wiki:/tag: pseudo-schemes alive — default transform strips them
        urlTransform={(url) => url}
        components={components}
      >
        {transform(content)}
      </ReactMarkdown>
    </div>
  );
}
