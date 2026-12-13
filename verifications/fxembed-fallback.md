# Verification: FxEmbed public read fallback

## What was verified ／ 驗證項目
`read`, `thread`, `replies`, and `user-tweets` switch to FxEmbed (`api.fxtwitter.com/2`) only when X answers `AUTHENTICATION_REQUIRED`, `RATE_LIMITED`, or no cookies exist; any other X error and every X success never call FxEmbed. JSON `meta.source` is `x` or `fxembed`; human output prints `Source:` on stderr; `XBIRD_FXEMBED=0` turns the fallback off. FxEmbed JSON maps onto `TweetData` at the client boundary, including salvage of truncated statuses bodies, cursor paging, and backoff over upstream 404/5xx bursts. Fixtures are trimmed real FxEmbed responses captured 2026-12-13.

Live run used an isolated `HOME` (no browser cookies, no `~/.config/xbird`) so X was never called and the no-cookie path drove the fallback. Read-only.

## Command ／ 指令
```bash
bun run lint && bunx tsc --noEmit -p . && bun run test && bun run build && bun run test:package
bunx vitest run tests/fxembed-client.test.ts tests/commands.fxembed-fallback.test.ts
env -i PATH=… HOME=<scratch> XBIRD_DISABLE_LIVE_WRITES=1 bun --no-env-file src/cli.ts user-tweets 0xTodd -n 5 --json --cookie-source safari
env -i PATH=… HOME=<scratch> XBIRD_DISABLE_LIVE_WRITES=1 bun --no-env-file src/cli.ts read 2131687977688641734 --json --cookie-source safari
```

## Result ／ 結果
```
Found 0 warnings and 0 errors.
Test Files  61 passed | 2 skipped (63)
     Tests  528 passed | 39 skipped (567)
Package smoke passed for @panda850819/xbird@0.1.0

user-tweets rc=0  meta {"partial":false,"source":"fxembed"}  5 tweets, 0xTodd, newest 2131687977688641734
read        rc=0  meta {"partial":false,"source":"fxembed"}  2131687977688641734 likes=16 quote=2131633917119914050
stderr: X read unavailable (Missing required credentials); falling back to FxEmbed.
```
Two earlier live `user-tweets` attempts failed with `FxEmbed: HTTP 500` during an upstream burst (curl showed 404/500 on every profile for ~1 min); the retry window was widened to 3/6/12/20 s after that.

## When ／ 時間或 commit
2026-12-13 14:52 Asia/Taipei, on main a31f45f
