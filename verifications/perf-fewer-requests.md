# Verification: fewer X requests per command

## What was verified ／ 驗證項目
Measured end to end, each command is bound by X server latency: local overhead is about 30 ms per command and process start is 20 ms, while each X request takes 0.3–1.4 s. So the only lever is sending fewer requests. A fetch-recording preload hook logged every request (path, status, bytes, ms) and the wall time for each CLI command run from source. Base (`chore/drop-dead-rest-fallbacks`) and this branch ran interleaved.

1. **Query-ID refresh rate limit.** Every GraphQL 404 used to scrape 4 x.com pages to refresh query IDs. Since the x-web migration (#16) that scrape always finds nothing, so it repeated on every run. The 404 path now refreshes only when the last attempt is over an hour old. `query-ids --fresh` still forces a refresh.
2. **Viewer cache.** Commands that need the current user downloaded the 166 KB settings page every run. The viewer is now cached for 24 h per `sha256(auth_token)`. `whoami` always reads live, and a failed lookup is never cached.
3. **Dead code.** Found with knip and ts-prune: the unused `Constructor` type and 7 type re-exports nothing imports. The public API (`src/lib/index.ts`) is unchanged. knip found no unused files or dependencies.

## Command ／ 指令
```bash
bun run test && bun run lint && bunx tsc --noEmit
# interleaved A/B, preload hook records each fetch
ab.sh b.jsonl 5 likes -n 20; ab.sh b.jsonl 5 following -n 20
ab.sh a_followers.jsonl 5 followers -n 20
```

## Result ／ 結果
```
Tests 462 passed | 39 skipped; lint and tsc clean

                 requests   wall p50 (range), 5 interleaved runs per side
following        2 -> 1     1726 (1265-2322) -> 1032 (893-1096) ms
likes            2 -> 1     2035 (746-2120)  -> 1233 (1009-2012) ms
followers        10 -> 6    6885 (6831-7162) -> 2468 (2448-2487) ms   [3 base / 2 fix clean runs, rest hit X 429]
whoami           1 -> 1     live by design
```
- Errors: every counted run returned 2xx. The 429 runs (X rate limit on Followers, on both sides) are excluded.
- Noise: untouched commands (`home`, `user-tweets`) moved by ±1 s between sessions. The request count is the robust number. Wall time is reported with ranges, and `likes` overlaps.
- `followers` still makes two retries with the same dead IDs. Skipping retries when the refresh changes nothing would touch 14 call sites to save ~0.5 s on a path that #16 replaces, so it was declined.

## When ／ 時間或 commit
2026-12-07 12:09 Asia/Taipei
