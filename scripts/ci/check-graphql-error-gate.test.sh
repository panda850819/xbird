#!/usr/bin/env bash
set -euo pipefail
unset GITHUB_ACTIONS

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
checker="${script_dir}/check-graphql-error-gate.sh"
fixture_root="$(mktemp -d)"
trap 'rm -rf "$fixture_root"' EXIT

passed=0
failed=0
case_no=0

new_repo() {
  case_no=$((case_no + 1))
  repo="${fixture_root}/case-${case_no}"
  mkdir -p "$repo/src/lib"
  git -C "$repo" init --quiet
  git -C "$repo" config user.name fixture
  git -C "$repo" config user.email fixture@example.invalid
  git -C "$repo" config commit.gpgsign false
  printf 'export const base = 1;\n' >"${repo}/src/lib/base.ts"
  git -C "$repo" add -A
  git -C "$repo" commit --quiet -m base
  git -C "$repo" branch -M main
  git -C "$repo" checkout --quiet -b pr
}

put() {
  mkdir -p "$(dirname "${repo}/$1")"
  printf '%s' "$2" >"${repo}/$1"
}

commit_on() {
  git -C "$repo" add -A
  git -C "$repo" commit --quiet --allow-empty -m "$1"
}

# expect <name> <want-exit> <want-warning-count> [pattern...]
expect() {
  local name="$1" want="$2" want_warnings="$3" output status warnings pattern ok=1
  shift 3
  set +e
  output="$(cd "$repo" && bash "$checker" --base main ${extra_args[@]+"${extra_args[@]}"} 2>&1)"
  status=$?
  set -e
  warnings="$(printf '%s\n' "$output" | grep -c '^::warning ' || true)"
  [ "$status" = "$want" ] || ok=0
  [ "$warnings" = "$want_warnings" ] || ok=0
  for pattern in "$@"; do
    printf '%s\n' "$output" | grep -Fq -- "$pattern" || ok=0
  done
  if [ "$ok" -eq 1 ]; then
    passed=$((passed + 1))
    printf 'ok   %s\n' "$name"
  else
    failed=$((failed + 1))
    printf 'FAIL %s (exit %s, want %s; warnings %s, want %s)\n%s\n' \
      "$name" "$status" "$want" "$warnings" "$want_warnings" "$output" | sed '2,$s/^/     | /'
  fi
}
extra_args=()

fail_fast_read='export async function read(response: Response) {
  const data = (await response.json()) as { data?: { user?: unknown }; errors?: Array<{ message: string }> };
  if (data.errors && data.errors.length > 0) {
    return { success: false as const, error: data.errors.map((e) => e.message).join(", ") };
  }
  return { success: true as const, user: data.data?.user };
}
'

usable_data_read='export async function read(response: Response) {
  const data = (await response.json()) as { data?: { tweet?: unknown }; errors?: Array<{ message: string }> };
  if (data.errors && data.errors.length > 0) {
    const hasUsableData = Boolean(data.data?.tweet);
    if (!hasUsableData) {
      return { success: false as const, error: data.errors.map((e) => e.message).join(", ") };
    }
  }
  return { success: true as const, data: data.data ?? {} };
}
'

parsed_first_read='export async function read(response: Response) {
  const data = (await response.json()) as { data?: { lists?: unknown[] }; errors?: Array<{ message: string }> };
  const lists = data.data?.lists ?? [];
  if (lists.length === 0 && data.errors && data.errors.length > 0) {
    return { success: false as const, error: data.errors.map((e) => e.message).join(", ") };
  }
  return { success: true as const, lists };
}
'

instructions_guard_read='export async function read(response: Response) {
  const data = (await response.json()) as { data?: { instructions?: unknown[] }; errors?: Array<{ message: string }> };
  const instructions = data.data?.instructions;
  if (data.errors && data.errors.length > 0) {
    const message = data.errors.map((e) => e.message).join(", ");
    if (!instructions) {
      return { success: false as const, error: message };
    }
  }
  return { success: true as const, instructions };
}
'

optional_chain_throw_read='export async function read(response: Response) {
  const json = (await response.json()) as { data?: unknown; errors?: Array<{ message: string }> };
  if (json.errors?.length) {
    throw new Error(json.errors.map((e) => e.message).join("; "));
  }
  return json.data;
}
'

log_only_read='export async function read(response: Response) {
  const data = (await response.json()) as { data?: unknown; errors?: Array<{ message: string }> };
  if (data.errors && data.errors.length > 0) {
    console.warn("partial graphql errors", data.errors);
  }
  return { success: true as const, data: data.data };
}
'

new_repo
put src/lib/reader.ts "$fail_fast_read"
commit_on pr
expect "errors-only gate returning success: false warns with file and new line" 0 1 \
  "::warning file=src/lib/reader.ts,line=3::" "Parse first" "hasUsableData" "twitter-client-lists.ts" "warn-only"

new_repo
put src/lib/reader.ts "$optional_chain_throw_read"
commit_on pr
expect "json.errors?.length gate that throws warns" 0 1 "::warning file=src/lib/reader.ts,line=3::"

new_repo
put src/lib/reader.ts "$usable_data_read"
commit_on pr
expect "errors gate that checks hasUsableData first stays quiet" 0 0 "graphql-error-gate: PASS"

new_repo
put src/lib/reader.ts "$parsed_first_read"
commit_on pr
expect "gate conditioned on parsed lists stays quiet" 0 0 "PASS"

new_repo
put src/lib/reader.ts "$instructions_guard_read"
commit_on pr
expect "errors gate with nested instructions check stays quiet" 0 0 "PASS"

new_repo
put src/lib/reader.ts "$log_only_read"
commit_on pr
expect "errors gate that only logs stays quiet" 0 0 "PASS"

new_repo
put src/lib/reader.ts "$fail_fast_read"
commit_on base-gate
git -C "$repo" checkout --quiet main
git -C "$repo" merge --quiet --ff-only pr
git -C "$repo" checkout --quiet pr
put src/lib/reader.ts "// header
${fail_fast_read}export const extra = 2;
"
commit_on pr
expect "pre-existing gate outside the diff stays quiet" 0 0 "PASS"

new_repo
put src/lib/reader.ts '// line 1
// line 2
// line 3
'
commit_on base-file
git -C "$repo" checkout --quiet main
git -C "$repo" merge --quiet --ff-only pr
git -C "$repo" checkout --quiet pr
put src/lib/reader.ts "// line 1
// line 2
// line 3
${fail_fast_read}"
commit_on pr
expect "warning line is the line number in the new file" 0 1 "::warning file=src/lib/reader.ts,line=6::"

new_repo
put src/lib/twitter-client-posting.ts "$fail_fast_read"
commit_on pr
expect "posting client is excluded" 0 0 "PASS"

new_repo
put tests/reader.test.ts "$fail_fast_read"
put scripts/reader.ts "$fail_fast_read"
put src/lib/reader.js "$fail_fast_read"
commit_on pr
expect "paths outside src/**/*.ts are ignored" 0 0 "PASS"

new_repo
put src/lib/a.ts "$fail_fast_read"
put src/commands/nested/b.ts "$optional_chain_throw_read"
put src/lib/c.ts "$usable_data_read"
commit_on pr
expect "each offending file warns once, safe file stays quiet" 0 2 \
  "file=src/lib/a.ts,line=3" "file=src/commands/nested/b.ts,line=3" "WARN (2 added"

new_repo
put src/lib/reader.ts "$fail_fast_read"
commit_on pr
git -C "$repo" branch feature
git -C "$repo" checkout --quiet main
extra_args=(--head feature)
expect "--head scans another ref without checking it out" 0 1 "file=src/lib/reader.ts,line=3" "main...feature"
extra_args=()

new_repo
commit_on pr
expect "PR with no changes passes" 0 0 "PASS"

new_repo
output="$(cd "$repo" && bash "$checker" --base origin/missing 2>&1)" && status=0 || status=$?
if [ "$status" = 2 ] && printf '%s\n' "$output" | grep -Fq "fetch-depth: 0"; then
  passed=$((passed + 1)); printf 'ok   %s\n' "unknown base ref exits 2 with a fetch hint"
else
  failed=$((failed + 1)); printf 'FAIL %s (exit %s)\n%s\n' "unknown base ref exits 2 with a fetch hint" "$status" "$output"
fi

output="$(cd "$repo" && bash "$checker" 2>&1)" && status=0 || status=$?
if [ "$status" = 2 ] && printf '%s\n' "$output" | grep -Fq "usage:"; then
  passed=$((passed + 1)); printf 'ok   %s\n' "missing --base prints usage"
else
  failed=$((failed + 1)); printf 'FAIL %s (exit %s)\n%s\n' "missing --base prints usage" "$status" "$output"
fi

printf '\n%s passed, %s failed\n' "$passed" "$failed"
[ "$failed" -eq 0 ]
