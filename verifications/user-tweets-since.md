# Verification: `user-tweets --since` / `--exclude-replies` / `--exclude-retweets`

## What was verified ／ 驗證項目
`user-tweets --since <time>` pages back until the timeline is past the window start (or ends, or `--max-pages` / `-n` runs out), keeps only posts at or after it, and reports `meta.window = { since, complete, stopReason }`. `--exclude-replies` / `--exclude-retweets` drop replies and reposts and `meta.dropped` counts them. An old pinned post (flagged by X, unflagged on FxEmbed) neither stops paging early nor lands in the result; a pinned post inside the window is kept. No flag: output unchanged.

Offline: `tests/user-tweets-since.test.ts` drives the real command through stubbed `fetch` on both the X GraphQL path and the FxEmbed path with one shared timeline (old pin, in-window pin, repost, reply, window start on page 2, page cap, timeline end, `-n` cap, no-flag output), plus unit tests for `--since` parsing and the stop rule.

Live (read-only, one run per account): X path for @0xTodd, FxEmbed path (no cookies) for @mattpocockuk.

## Command ／ 指令
```bash
bun run lint && bunx tsc --noEmit && bun run test && bun run build
./src/cli.ts user-tweets 0xTodd --since 7d --exclude-replies --exclude-retweets --json
HOME=<empty dir> ./src/cli.ts user-tweets mattpocockuk --since 7d --exclude-replies --exclude-retweets --json
```

## Result ／ 結果
```
Found 0 warnings and 0 errors.
Test Files  63 passed | 2 skipped (65)
     Tests  592 passed | 39 skipped (631)
[169ms] compile  xbird

# FxEmbed, @mattpocockuk (exit 0)
meta: {"source":"fxembed","window":{"since":"2026-12-06T10:06:16.072Z","complete":true,"stopReason":"reached-since"},"dropped":{"retweets":0,"replies":4,"beforeSince":15}}  tweets: 0

# X, @0xTodd (exit 3): the logged-in account is locked, X refused, FxEmbed answered HTTP 500
meta: {"source":"fxembed","window":{"since":"2026-12-06T10:05:26.358Z","complete":false,"stopReason":"error"}}
```
The X GraphQL path was not exercised live (locked account); it is covered by the fixture tests above.

## When ／ 時間或 commit
2026-12-13 10:05:26 UTC live runs on base main 838d966 with the uncommitted change
