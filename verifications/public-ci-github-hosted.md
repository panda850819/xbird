# Verification: public CI on GitHub-hosted runners

## What was verified ／ 驗證項目
`.github/workflows/ci.yml` job `test` now runs on `ubuntu-latest` for every event instead of the lab `[self-hosted, lab, public-isolated]` runner (Panda, 2026-12-14: public repos stay on GitHub-hosted). The job name and steps are unchanged, so the ruleset's required check still matches. The workflow no longer mentions `self-hosted` or `public-isolated`, and it passes actionlint.

## Command ／ 指令
```bash
rg -n 'public-isolated|self-hosted' .github
actionlint -shellcheck= .github/workflows/ci.yml
```

## Result ／ 結果
```
rg: no matches (exit 1)
actionlint: no findings (exit 0)
```
The PR's own CI run is the live check: job `test` reports a `GitHub Actions <n>` runner name, not `panda-lab-pub-xbird`.

## When ／ 時間或 commit
2026-12-14 23:40 Asia/Taipei
