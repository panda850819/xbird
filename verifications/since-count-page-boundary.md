# Verification: `user-tweets --since` keeps the page that reaches `-n` whole

## What was verified ／ 驗證項目
With `--since`, `-n` (default 200) is checked between pages on both the X path and the FxEmbed path: the page that reaches it is kept whole, so `nextCursor` resumes with nothing skipped. `stopReason: count` and `complete: false` are unchanged; the result can run past `-n` by up to one page. Without `--since` the binary's output is unchanged.

Offline: `tests/user-tweets-since.test.ts` reproduces digest#13 QA (672 posts in a 7-day window, 20 or 22 posts a page plus an old pin, resume by `nextCursor` until `reached-since`) on X and FxEmbed; the union equals the window. On the 83e2307 source these tests fail (one post missing at 20 a page, dozens at 22).

digest#13 QA scenarios end to end: digest 9eff98a CLI with `XBIRD_BIN` pointing at the real compiled `xbird` under a fetch stub (no network).

No-flag regression: main 83e2307 binary vs this binary, stdout + stderr + exit code compared byte for byte over every fixture x {X, FxEmbed} x 20 argument sets without `--since`.

## Command ／ 指令
```bash
bun run lint && bunx tsc --noEmit && bun run test && bun run build
node run-stub.mjs <digest-9eff98a> <xbird-bin> <out>     # main binary, then this binary
compare.sh <main-83e2307-xbird> <this-xbird>             # no --since, byte compare
```

## Result ／ 結果
```
Found 0 warnings and 0 errors.
Test Files  63 passed | 2 skipped (65)
     Tests  610 passed | 39 skipped (649)

# digest#13 stub, main 83e2307 binary: x-20-pinned missing 1 FULL, x-22-pinned missing 61 FULL,
#   x-20-pinned-inwindow missing 1 FULL, fx-20-pinned missing 1 FULL, fx-22 missing 60 FULL
# digest#13 stub, this binary: every FULL scenario missing 0 (x-22-pinned calls 10p:count/220 x3 -> reached-since)
# no --since, main 83e2307 binary vs this binary (22 fixtures x X/FxEmbed x 20 arg sets)
cases=880 diffs=0
```

## When ／ 時間或 commit
2026-12-13 21:00 Asia/Taipei, base main 83e2307 with the uncommitted change
