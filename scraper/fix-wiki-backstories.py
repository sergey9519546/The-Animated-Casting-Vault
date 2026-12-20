#!/usr/bin/env python3
"""
fix-wiki-backstories.py — integrate the raw wiki-crawl backstory dumps.

The wiki crawl (wiki-to-manifest.ts) stored each character page as a raw text
dump: leading page title + Fandom infobox ("Personal Information / Name /
Alias(es) / ... / Portrayed by <actor> / Only appearance ...") followed by the
prose bio, truncated to ~900 chars. Those dumps shipped to the UI verbatim —
tab soup, production credits (the product removed voice-actor info) and all.

This one-time transform (idempotent, safe to re-run):
  1. For every backstory that still carries infobox markers, prefer the FULLER
     bio text from scraper/data/wiki-data.json (same slug) — restoring the
     ~900-char truncation for characters the wiki covered.
  2. Strip the leading title line and infobox block; keep the prose bio.
  3. Extract the infobox's "Only appearance" value into a new
     `onlyAppearance` field (sync folds it into searchable text).
  4. Drop any residual "Portrayed by / Voiced by" label lines (VA purge).
  5. Leave curated entries untouched.

A matching sanitizer in src/lib/pipeline/sync.ts (defense in depth, same
spirit as the wiki-art gallery filter) re-strips anything that sneaks back in
via a sandbox restore or a future crawl.
"""
import json
import os
import re
import shutil
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BS_PATH = os.path.join(ROOT, 'scraper', 'data', 'backstories.json')
WD_PATH = os.path.join(ROOT, 'scraper', 'data', 'wiki-data.json')

# Infobox section headers (tab-less lines that open/close blocks)
INFOBOX_HEADERS = {
    'personal information', 'series information', 'normal', 'transformed',
    'other', 'background information', 'statistics',
}
# Body section headers that may directly follow the infobox — dropped from the
# bio's first line so the prose opens clean ("Biography\n\nArthur Reeves was…")
BODY_HEADERS = {
    'biography', 'background', 'history', 'overview', 'description',
    'early life', 'personality', 'powers and abilities', 'appearance',
    'notes', 'trivia', 'main characters', 'minor characters',
}
APPEARANCE_LABELS = {'only appearance', 'first appearance', 'only appearances'}
VA_LINE = re.compile(r'^\s*(voiced|portrayed)\s+by\b.+$', re.IGNORECASE)
# wiki quote attribution ("―Koonak to Barbara Gordon[src]") — the quote itself
# is character voice and stays; the attribution line and citation markers go
ATTRIBUTION_LINE = re.compile(r'^\s*[―—]\S.*\[(?:src|citation needed)\]\s*$', re.MULTILINE)


def is_tab(line: str) -> bool:
    return line.startswith('\t') or line.startswith(' \t')


def is_header(line: str, headers) -> bool:
    return line.strip().lower() in headers


def is_info_line(line: str) -> bool:
    return line.strip() == '' or is_tab(line) or is_header(line, INFOBOX_HEADERS)


def remove_infobox_runs(lines):
    """Drop infobox blocks anywhere in the text — a run of blank/tab/header
    lines containing at least one tab line — plus a page/section title line
    glued to the front of such a run ("Eddie G.'s Henchmen\n\n\tPersonal
    Information…"). Prose paragraphs are never touched."""
    out = []
    i = 0
    n = len(lines)
    while i < n:
        j = i
        while j < n and is_info_line(lines[j]):
            j += 1
        run = lines[i:j]
        has_tab = any(is_tab(l) for l in run)
        if has_tab and len([l for l in run if l.strip()]) >= 2:
            if out:
                prev = out[-1]
                if (prev.strip() and len(prev.strip()) < 60
                        and not prev.strip().endswith(('.', '!', '?', ':', ';'))
                        and not is_tab(prev)):
                    out.pop()
            i = j
            continue
        out.append(lines[i])
        i += 1
    return out


def strip_wiki_dump(text: str):
    """Return (clean_bio, only_appearance). Bio is '' when nothing survives."""
    if not text:
        return '', None
    lines = text.split('\n')

    # leading page-title line: a prose-looking first line immediately followed
    # by the infobox block is the wiki page title, not bio prose
    first = next((i for i, l in enumerate(lines) if l.strip()), -1)
    start = 0
    if first > -1 and not is_tab(lines[first]) and not is_header(lines[first], INFOBOX_HEADERS):
        nxt = next((j for j in range(first + 1, len(lines)) if lines[j].strip()), -1)
        if nxt > -1 and (is_tab(lines[nxt]) or is_header(lines[nxt], INFOBOX_HEADERS)):
            start = first + 1

    # walk the infobox block, harvesting "Only appearance"
    only_appearance = None
    i = start
    while i < len(lines) and is_info_line(lines[i]):
        label = lines[i].strip().lower()
        if label in APPEARANCE_LABELS:
            nxt = next((j for j in range(i + 1, len(lines)) if lines[j].strip()), -1)
            if nxt > -1 and is_tab(lines[nxt]):
                only_appearance = lines[nxt].strip()
        i += 1

    if i >= len(lines):
        return '', only_appearance

    # drop a leading body-section header line ("Biography") before the prose
    if is_header(lines[i], BODY_HEADERS):
        nxt = next((j for j in range(i + 1, len(lines)) if lines[j].strip()), -1)
        if nxt > -1 and not is_tab(lines[nxt]):
            i = nxt

    bio_lines = [l for l in remove_infobox_runs(lines[i:]) if not VA_LINE.match(l)]
    bio = '\n'.join(bio_lines).strip()
    return bio, only_appearance


def looks_like_dump(text: str) -> bool:
    if not text:
        return False
    head = text.lstrip()[:200].lower()
    # NOTE: "portrayed by" alone is NOT a dump signal — in-story prose uses
    # it legitimately ("a movie character portrayed by Matt Hagen" — Clayface's
    # film roles). Real infoboxes always carry tabs or the known headers.
    return (
        '\n\t' in text
        or '\t' in text.split('\n', 1)[0]
        or head.startswith('personal information')
        or head.startswith('series information')
        or head.startswith('normal\n')
    )


def main():
    with open(BS_PATH, encoding='utf-8') as f:
        backstories = json.load(f)
    wiki_data = {}
    if os.path.exists(WD_PATH):
        with open(WD_PATH, encoding='utf-8') as f:
            wiki_data = json.load(f)

    stats = {'cleaned': 0, 'enriched': 0, 'kept': 0, 'skipped_curated': 0, 'untouched': 0, 'deartifacted': 0}
    for slug, entry in backstories.items():
        if not isinstance(entry, dict):
            continue
        text = entry.get('backstory') or ''

        # universal artifact pass (runs on every entry, dump or not): drop
        # wiki quote-attribution lines ("―Koonak to Barbara Gordon[src]") and
        # numeric citation markers ("Gotham[3]"), keeping the prose + quotes
        if text and (ATTRIBUTION_LINE.search(text) or re.search(r'\[\d+\]', text)):
            cleaned_lines = [
                re.sub(r'\[\d+\]', '', l) for l in text.split('\n')
                if not ATTRIBUTION_LINE.match(l)
            ]
            cleaned = '\n'.join(cleaned_lines).strip()
            if cleaned and cleaned != text:
                entry['backstory'] = cleaned
                text = cleaned
                stats['deartifacted'] += 1

        if entry.get('curated'):
            if looks_like_dump(text):
                stats['skipped_curated'] += 1
            continue
        if not looks_like_dump(text):
            stats['untouched'] += 1
            continue

        # candidates: the fuller wiki-data bio (untruncated) and the stored text
        candidates = [text]
        wd = wiki_data.get(slug)
        if wd:
            for src in (wd.get('sources') or []):
                bio = src.get('bio') or ''
                if bio:
                    candidates.append(bio)

        best_bio, best_appearance = '', None
        for cand in candidates:
            bio, appearance = strip_wiki_dump(cand)
            if len(bio) > len(best_bio):
                best_bio, best_appearance = bio, appearance

        if len(best_bio) >= 60:
            if len(best_bio) > len(text) + 40:
                stats['enriched'] += 1
            else:
                stats['cleaned'] += 1
            entry['backstory'] = best_bio
            if best_appearance:
                entry['onlyAppearance'] = best_appearance
            stats['kept'] += 1
        else:
            # nothing survived stripping (infobox-only page) — drop the junk
            # rather than ship tab soup; keep whatever prose-like lines exist
            fallback = '\n'.join(
                l for l in text.split('\n')
                if l.strip() and not is_tab(l) and not is_header(l, INFOBOX_HEADERS)
                and not VA_LINE.match(l)
            ).strip()
            if len(fallback) >= 60:
                entry['backstory'] = fallback
                stats['cleaned'] += 1
            else:
                entry['backstory'] = None
                stats['cleaned'] += 1

    # atomic write + backup
    shutil.copyfile(BS_PATH, BS_PATH + '.bak-pre-filmfix')
    tmp = BS_PATH + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(backstories, f, ensure_ascii=False, indent=1)
        f.write('\n')
    os.replace(tmp, BS_PATH)

    print('backstories.json rewritten:', stats)
    residual = sum(
        1 for e in backstories.values()
        if isinstance(e, dict) and looks_like_dump(e.get('backstory') or '')
    )
    print('residual infobox dumps after fix:', residual)
    with_appearance = sum(1 for e in backstories.values() if isinstance(e, dict) and e.get('onlyAppearance'))
    print('entries with onlyAppearance:', with_appearance)


if __name__ == '__main__':
    sys.exit(main())
