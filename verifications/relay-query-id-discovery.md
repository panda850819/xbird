# Verification: runtime discovery of Relay query IDs and provider variables

## What was verified ／ 驗證項目
The query-ID store now finds X's Relay persisted-query IDs, and the `providedVariables` each one needs, in the x-web bundles: home page, then `entry-client*.js`, then every `assets/*.js` chunk it reaches. It stops once every requested op is found. The hardcoded `RELAY_QUERY_IDS` / `REQUIRED_RELAY_PROVIDER_VARIABLES` stay as the fallback.

Checked against live X, using a temp cache (`XBIRD_QUERY_IDS_CACHE` under the session scratchpad, not `~/.config/xbird`):
1. `query-ids --fresh` no longer fails with "No client bundles discovered". It lists `followersQuery` and `genericTimelineQuery` with the current IDs and 9 providers each.
2. The discovered `followersQuery` provider names match `REQUIRED_RELAY_PROVIDER_VARIABLES` exactly.
3. Recovery: the temp cache got a wrong `followersQuery` ID (`AAAAAAAAAAAAAAAAAAAAAA`), only 3 of the 9 providers, and a `lastAttemptAt` 2 h old. `followers --user nasa` got a 404, ran discovery, retried once and returned users. The cache was rewritten with the real ID and 9 providers.
4. Control: the same wrong ID with a `lastAttemptAt` under 1 h old returns the 404 without crawling, because the 1 h refresh rate limit applies.

## Command ／ 指令
```bash
bun run lint && bun run test && bun run build && bun run test:package
export XBIRD_QUERY_IDS_CACHE=<scratchpad>/live/qid.json
time bun --no-env-file src/cli.ts query-ids --fresh
bun --no-env-file <scratchpad>/live/time-crawl.ts      # 3x store.refresh(['followersQuery','genericTimelineQuery'], { force: true })
# edit qid.json: followersQuery -> AAAAAAAAAAAAAAAAAAAAAA, providers -> first 3, lastAttemptAt -> now - 2h
time bun --no-env-file src/cli.ts followers --user nasa --json
# edit qid.json again: followersQuery -> AAAAAAAAAAAAAAAAAAAAAA (lastAttemptAt now recent)
bun --no-env-file src/cli.ts followers --user nasa --json
```

## Result ／ 結果
```
lint clean; Tests 471 passed | 39 skipped; build + package smoke passed

query-ids --fresh (real 19.36 s, includes the legacy page scan and feature overrides):
ops: 2
  genericTimelineQuery: RxN79tmBzl_syiit0utIBw (providers: 9)
  followersQuery: GiHMXSqwRCO_44xgE_VZww (providers: 9)

Relay-only crawl, concurrency 32, early stop:
run 1  17990 ms  428 fetches  followersProviders 9  sameAsHardcoded true
run 2  29125 ms  452 fetches  followersProviders 9  sameAsHardcoded true
run 3  31209 ms  458 fetches  followersProviders 9  sameAsHardcoded true

recovery: before AAAAAAAAAAAAAAAAAAAAAA / 3 providers
          followers exit 0, ok true, 70 users (real 19.35 s)
          after  GiHMXSqwRCO_44xgE_VZww / 9 providers
          rerun on the final commit: ok true, 70 users (real 15.06 s), cache -> GiHMXSqwRCO_44xgE_VZww / 9
control:  {"ok":false,"error":{"code":"RUNTIME_ERROR","message":"Failed to fetch followers: HTTP 404: {\"message\":\"Query not found\"}"}}
```
Early stop cut the crawl to about 430 to 460 of the roughly 900 chunks. Wall time ran from 18 s to 31 s across three back-to-back runs. All three made a similar number of fetches, so the spread comes from network or CDN response time, not from how much was crawled.

## When ／ 時間或 commit
2026-12-07 13:05 Asia/Taipei
