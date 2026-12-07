# Verification: `--version` keeps the sha on a linked-worktree branch (#28)

## What was verified ／ 驗證項目
On a branch checked out in a linked worktree, `xbird --version` printed only `0.1.0`: the worktree git dir's `HEAD` names `refs/heads/<branch>`, but branch refs and `packed-refs` live in the shared git dir named by `commondir`. `resolveGitSha` now looks up refs in the worktree git dir, then in the `commondir` store. Regular clones and detached worktrees resolve as before.

Offline: new test in `tests/version.test.ts` builds a linked-worktree layout (loose ref, then packed-refs only). It fails against `main`'s `src/` and passes on this branch.

Live: run from this branch's linked worktree (`/Users/panda/pangpang/wt/xbird-worktree-sha`).

## Command ／ 指令
```bash
./src/cli.ts -v                     # before the fix, same worktree
git stash push src && bunx vitest run tests/version.test.ts; git stash pop
./src/cli.ts -v; git rev-parse --short=8 HEAD
bun run lint && bunx tsc --noEmit && bun run test
```

## Result ／ 結果
```
# before
0.1.0

# main src/, new test
× resolves a linked worktree branch through the commondir ref store
Tests  1 failed | 15 passed (16)

# this branch
0.1.0 (7e5f7167)
7e5f7167
Found 0 warnings and 0 errors.
Test Files  59 passed | 2 skipped (61)
     Tests  491 passed | 39 skipped (530)
```

## When ／ 時間或 commit
Live run on base main 7e5f7167 with the uncommitted fix, later committed as a659e7ed (branch fix/28-worktree-version-sha)
