# Verification: `xbird -v` prints the version (#26)

## What was verified ／ 驗證項目
`xbird -v` failed with `error: unknown option '-v'` (exit 2) because Commander only registers `-V, --version` by default. The version flag is now `-v, --version`, with a hidden `-V` kept for compatibility. All three print the version and exit 0; help lists `-v, --version`.

## Command ／ 指令
```bash
xbird -v; echo "exit=$?"                     # installed main 44c00c4a
for f in -v -V --version; do ./src/cli.ts $f; echo "exit=$?"; done
./src/cli.ts help | sed -n 6,7p
bun run lint && bunx tsc --noEmit && bun run test
```

## Result ／ 結果
```
# installed main
error: unknown option '-v'
exit=2

# this branch
0.1.0
exit=0
0.1.0
exit=0
0.1.0
exit=0
Options:
  -v, --version                              output the version number

Found 0 warnings and 0 errors.
Test Files  59 passed | 2 skipped (61)
     Tests  490 passed | 39 skipped (529)
```

## When ／ 時間或 commit
2026-12-07 16:20 Asia/Taipei, branch commit d590b6b6 on main 44c00c4a
