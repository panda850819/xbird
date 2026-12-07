# Verification: drop dead REST fallbacks

## What was verified ／ 驗證項目
Removed REST fallbacks that X no longer serves, after probing each one live with the session cookies (2026-12-07):

| Endpoint | Live status | Change |
|---|---|---|
| `account/settings.json` (x.com, api.twitter.com) | 404 | removed from `getCurrentUser` |
| `account/verify_credentials.json` (x.com, api.twitter.com) | 404 | removed from `getCurrentUser` |
| `twitter.com/settings/account` | 301 to x.com | removed (duplicate of the x.com page) |
| `1.1/friends/list.json` (x.com, api.twitter.com) | 404 | removed `getFollowingViaRest` |
| `1.1/users/show.json` (x.com 403, api.twitter.com 404) | dead | removed from `getUserIdByUsername`; its 404 was misreported as "User @x not found" |

Kept: `1.1/followers/list.json` (still 200 and currently the only working followers path), plus `statuses/update.json` and media upload (write paths, not probed with real writes).

`getCurrentUser` now makes one request (the settings page) instead of five. Tests that exercised the removed paths were rewritten to cover the settings-page behaviour and the no-REST-fallback error path.

## Command ／ 指令
```bash
bun run test
bun run lint
bun --no-env-file src/cli.ts whoami --plain
bun --no-env-file src/cli.ts following -n 2 --plain
bun --no-env-file src/cli.ts followers -n 2 --plain
bun --no-env-file src/cli.ts likes -n 2 --plain
bun --no-env-file src/cli.ts user-tweets nasa -n 1 --plain
bun --no-env-file src/cli.ts following --user 11348282 -n 1 --plain
```

## Result ／ 結果
```
Test Files  54 passed | 2 skipped (56)
     Tests  456 passed | 39 skipped (495)
lint: Found 0 warnings and 0 errors.
whoami          user: @pandoraa9527 (pandora)
following       @YukiYuk… (YukiYuki)
followers       @ramuyng124579 (…)
likes           @YukiYuk… (YukiYuki):
user-tweets     @NASA (NASA):
following --user 11348282   @NASAHubble (Hubble)
```

## When ／ 時間或 commit
2026-12-07 11:55 Asia/Taipei
