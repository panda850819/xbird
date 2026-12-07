# Verification: followers via the x-web Relay followersQuery

## What was verified ／ 驗證項目
`followers` now uses X's x-web Relay operations instead of the retired GraphQL `Followers` operation (all its IDs returned 404) and the REST `1.1/followers/list.json` fallback:
- First page: `followersQuery`, keyed by `screenName`.
- Next pages: `genericTimelineQuery`, keyed by timeline ID and cursor.

The CLI takes `--user <handle>` (`nasa` or `@nasa`) and rejects numeric IDs.

Checked against live X with the session cookies:
1. **Correctness**: the default (own account) result equals REST `followers/list.json`, same users in the same order.
2. **Pagination**: `--cursor <nextCursor>` returns a new page with zero overlap with page 1. `--all --max-pages 2` returns 70 + 50 users with no duplicates.
3. **Numeric `--user`**: rejected before any request.
4. **Errors**: HTTP 429 surfaces as `RATE_LIMITED` with the server message.

## Command ／ 指令
```bash
bun run test && bun run lint && bunx tsc --noEmit && bun run build && bun run test:package
bun --no-env-file src/cli.ts followers --json
bun --no-env-file src/cli.ts followers --user @NASA --all --max-pages 1 --json      # -> meta.nextCursor
bun --no-env-file src/cli.ts followers --user @NASA --cursor "<nextCursor>" --json
bun --no-env-file src/cli.ts followers --user nasa --all --max-pages 2 --json
bun --no-env-file src/cli.ts followers --user 11348282
```

## Result ／ 結果
```
Tests 465 passed | 39 skipped; lint, tsc, build, package smoke clean
self: 10 users; same list & order as REST followers/list.json: True
fields: description, id, isBlueVerified, name, profileImageUrl, username
NASA page1=70 page2=50 overlap=0
--all --max-pages 2 = 120 users, 0 duplicates
  (vs separate calls: 68/70 and 48/50 common, first 20 in identical order; the
   rest is NASA gaining followers between requests)
numeric: ❌ followers --user takes a handle (e.g. @nasa), not a numeric user ID.
rate limit: {"code":"RATE_LIMITED","message":"Failed to fetch followers: HTTP 429: Rate limit exceeded"}
```
The Relay response has no follower/following counts or created_at, so those optional fields are now absent.

## When ／ 時間或 commit
2026-12-07 12:33 Asia/Taipei
