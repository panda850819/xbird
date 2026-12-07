# Verification: whoami reads the viewer from the settings page

## What was verified ／ 驗證項目
`getCurrentUser` against live X (2026-12): all four REST account endpoints (`account/settings.json`, `verify_credentials.json` on x.com and api.twitter.com) return 404, and `x.com/settings/account` now embeds user JSON escaped (`\"screen_name\":\"…\"`), so the old regex fallback failed with "Could not parse settings page for user info". The page carries the viewer as plain `"viewerId"` / `"viewerScreenName"` fields; the fallback now prefers those (they cannot pick up another user shown on the page) and reads the display name from the viewer's escaped user JSON. A unit test covers a page that also contains another user's `screen_name` and `user_id`.

## Command ／ 指令
```bash
bun run test
bun run lint
bun --no-env-file src/cli.ts whoami --plain
xbird whoami   # installed binary built from main, before the fix
```

## Result ／ 結果
```
Test Files  54 passed | 2 skipped (56)
     Tests  458 passed | 39 skipped (497)
lint: Found 0 warnings and 0 errors.

# from this branch
user: @pandoraa9527 (pandora)
user_id: <redacted>
engine: graphql

# installed binary from main, before the fix
❌ Failed to determine current user: Could not parse settings page for user info
```
Before the fix, `following`, `followers`, `mentions` and `likes` without `--user` failed the same way, since they resolve the current user first.

## When ／ 時間或 commit
2026-12-07 11:43 Asia/Taipei
