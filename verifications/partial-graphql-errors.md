# Verification: GraphQL reads keep parsed data when X adds field errors

## What was verified ／ 驗證項目
Six reads (home, list timeline, search, news, following, followers) returned failure whenever the response carried a top-level `errors` array, even when X also returned the full page (as with the banner `DecodeException` fixed for lists in #20). They now parse first and fail on `errors` only when the timeline is missing, the rule likes, bookmarks, user-tweets and tweet detail already used.

Offline: `tests/twitter-client.partial-graphql-errors.test.ts` runs each read against a synthetic page plus a field error (must succeed with the parsed item) and against an errors-only body (must fail). Against `main`'s `src/` (code stashed, new test kept), all six "keeps the parsed page" cases fail and all six "fails when X returns only errors" cases pass.

Live: read-only smoke of every touched command on this branch's binary and on the installed `main` binary. X attached no field errors to these reads during the run, so the live check shows no regression only. `bookmarks` returns an empty list on both binaries, so this account has no bookmarks. That path was not changed.

## Command ／ 指令
```bash
git stash push src && bunx vitest run tests/twitter-client.partial-graphql-errors.test.ts; git stash pop
bun run lint && npx tsc --noEmit -p . && bun run test && bun run build
./xbird <command> --json | jq '{ok, n: (.data|length), partial: (.meta.partial // false)}'   # branch
xbird  <command> --json | jq '{ok, n: (.data|length), partial: (.meta.partial // false)}'   # installed main 5f1e6bae
```

## Result ／ 結果
```
# main src/, new tests
× home / list timeline / search / news / following / followers keeps the parsed page when X adds field errors
✓ home / list timeline / search / news / following / followers fails when X returns only errors
Tests  6 failed | 6 passed (12)

# this branch
lint: Found 0 warnings and 0 errors.
Test Files  58 passed | 2 skipped (60)
     Tests  486 passed | 39 skipped (525)
build: ok

command                                   branch                         main
bookmarks -n 5                            ok n=0  partial=false          ok n=0  partial=false
home -n 5                                 ok n=5  partial=false          ok n=5  partial=false
home --following -n 5                     ok n=5  partial=false          ok n=5  partial=false
list-timeline 2129795030705434769 -n 5    ok n=5  partial=false          ok n=5  partial=false
news -n 5                                 ok n=5  partial=false          ok n=5  partial=false
search nasa -n 5                          ok n=5  partial=false          ok n=5  partial=false
following -n 5                            ok n=50 partial=false          ok n=50 partial=false
followers --user nasa -n 5                ok n=70 partial=false          ok n=70 partial=false
```
All commands exit 0 with empty stderr. No mutation command was run.

## When ／ 時間或 commit
2026-12-07 15:10 Asia/Taipei, branch `fix/partial-graphql-errors` off `5f1e6ba`
