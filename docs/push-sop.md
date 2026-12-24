# Push-drain SOP (GitHub vault backup)

Single source of truth: `.github-push-ledger.json` (never hand-edit; use
`scripts/push-ledger.py`). Target: `sergey9519546/The-Animated-Casting-Vault`,
branch `main`. Transport: GitHub MCP `push_files` (content moves inline
through agent context — batch size is a context budget, not a bandwidth
issue).

## The loop (for any draining agent: subagent, cron steward, or main agent)

1. Claim the next batch:
   `cd /home/z/my-project && python3 scripts/push-ledger.py claim --ttl-min 10`
   — prints a JSON array of claimed paths (≤15 files, ≤250KB total; a single
   oversized file goes alone). Empty array = ledger drained, report DONE.
   Claims expire back into pending after 10 minutes — if you crash, nothing is
   lost. Claim exactly ONE batch at a time.
2. Read each file COMPLETELY with the Read tool:
   `/home/z/my-project/<path>`. Files longer than 2000 lines need multiple
   Read calls (offset/limit) until every line is in hand. NEVER truncate,
   paraphrase, or "fix" content — byte-exact is mandatory (shard parts are
   SHA-256 verified on restore; one altered character corrupts the backup).
   Shard parts (`.b64`) are pure ASCII, wrapped at 1000 chars/line.
   NEVER read file bytes through Bash (`cat`, `sed -n`, `head`, `grep`):
   the Bash output pipeline silently strips `[m` and `[h` sequences
   (e.g. `const [minVotes` displays as `const inVotes`, `grid-cols-[minmax(`
   as `grid-cols-inmax(`) — the output LOOKS fine but the bytes you would
   type into a push are corrupted. The Read tool is byte-trustworthy; Bash
   output is not (verify any suspicion with `od -c`).
3. Push the whole batch in ONE `push_files` call:
   `owner=sergey9519546`, `repo=The-Animated-Casting-Vault`,
   `branch=main`, `message="vault backup: batch (<n> files)"`.
   Each file object: `{path: <path>, content: <exact content>}` — strip the
   line-number prefixes the Read tool shows; preserve every blank line,
   indent, trailing spaces, and the final newline.
4. On success, immediately confirm:
   `python3 scripts/push-ledger.py confirm <path> <path> ...`
   (all batch paths). This is what advances the ledger — a push without
   confirm gets re-pushed next run (harmless, idempotent).
5. On failure: `python3 scripts/push-ledger.py fail <path> "<error>"` for
   each path in the batch, then STOP pushing and report loudly.

## Budget rules

- Stop BEFORE risking truncation: if you have pushed ~3 batches or ~600KB,
  or any single read+push round feels heavy, stop after the last confirm.
- A confirmed batch is never lost; an unconfirmed push is only wasted work.
- Never split a batch into multiple push_files calls (one commit per batch
  keeps history readable). Never merge batches.

## Absolute rules

- Never edit project files; never run bun; never touch the dev server or
  port 3000; never run `bun run build`; never write test files.
- Do not re-run `scripts/build-shards.py` or `push-ledger.py init` — the
  manifests and pending list are frozen for this drain.
- No emojis. Report failures loudly, never silently skip.
