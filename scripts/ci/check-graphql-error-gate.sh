#!/usr/bin/env bash
set -euo pipefail

EXCLUDED_PATH="src/lib/twitter-client-posting.ts"
BLOCK_SCAN_LIMIT=15
FIX_HINT="GraphQL read fails on data.errors before parsing; X adds partial/field errors (e.g. banner DecodeException) to valid responses. Parse first and fail on errors only when nothing usable was parsed (see hasUsableData in src/lib/twitter-client-tweet-detail.ts and lists.length === 0 in src/lib/twitter-client-lists.ts)."

usage() {
  printf 'usage: check-graphql-error-gate.sh --base <ref> [--head <ref>]\n' >&2
  printf '  warns on lines added in <base>...<head> (default HEAD) under src/**/*.ts\n' >&2
  printf '  that fail a GraphQL read on errors before checking parsed data; always exits 0\n' >&2
  exit 2
}

base=""
head="HEAD"
while [ $# -gt 0 ]; do
  case "$1" in
    --base)
      [ $# -ge 2 ] || usage
      base="$2"
      shift 2
      ;;
    --base=*)
      base="${1#--base=}"
      shift
      ;;
    --head)
      [ $# -ge 2 ] || usage
      head="$2"
      shift 2
      ;;
    --head=*)
      head="${1#--head=}"
      shift
      ;;
    -h | --help) usage ;;
    *)
      printf 'graphql-error-gate: unknown argument: %s\n' "$1" >&2
      usage
      ;;
  esac
done
[ -n "$base" ] || usage
[ -n "$head" ] || usage

fatal() {
  printf 'graphql-error-gate: ERROR: %s\n' "$1" >&2
  exit 2
}

git rev-parse --verify --quiet "${base}^{commit}" >/dev/null \
  || fatal "base ref '${base}' not found; fetch it first (git fetch origin <base-branch>, or actions/checkout with fetch-depth: 0)"
git rev-parse --verify --quiet "${head}^{commit}" >/dev/null \
  || fatal "head ref '${head}' not found"
git merge-base "$base" "$head" >/dev/null 2>&1 \
  || fatal "no merge base between '${base}' and '${head}'; the clone is too shallow (use fetch-depth: 0)"

errors_term_re='[A-Za-z_$][A-Za-z0-9_$.?]*errors((\?\.|\.)length)?([[:space:]]*(>|>=|!==|!=)[[:space:]]*0)?'

# An errors-only condition names nothing but `<x>.errors` / `<x>.errors.length > 0`
# joined by && / || / ! / parentheses, so no parsed data takes part in the decision.
is_errors_only_gate() {
  local line="$1" cond rest
  [[ "$line" =~ ^[[:space:]]*(\}[[:space:]]*else[[:space:]]+)?if[[:space:]]*\((.*)\)[[:space:]]*\{?[[:space:]]*$ ]] || return 1
  cond="${BASH_REMATCH[2]}"
  [[ "$cond" =~ errors ]] || return 1
  rest="$(printf '%s' "$cond" | LC_ALL=C sed -E "s/${errors_term_re}//g" | LC_ALL=C tr -d '[:space:]()!&|')"
  [ -z "$rest" ]
}

# Prints the gate block of file content $1 from its `if` line $2 to the matching
# close brace, capped at BLOCK_SCAN_LIMIT lines.
gate_block() {
  printf '%s\n' "$1" | awk -v start="$2" -v limit="$BLOCK_SCAN_LIMIT" '
    NR < start { next }
    NR >= start + limit { exit }
    {
      print
      line = $0
      opens = gsub(/\{/, "{", line)
      closes = gsub(/\}/, "}", line)
      depth += opens - closes
      if (NR == start && opens == 0) { exit }
      if (NR > start && depth <= 0) { exit }
    }'
}

# A block fails before parsing when it returns success: false or throws without
# first checking parsed data: a usable/parsed flag, or a nested `if` whose
# condition is about something other than the errors.
block_fails_before_parsing() {
  local body line
  body="$(printf '%s\n' "$1" | sed '1d')"
  printf '%s\n' "$body" | grep -Eq 'success:[[:space:]]*false|(^|[^A-Za-z0-9_])throw([^A-Za-z0-9_]|$)' || return 1
  printf '%s\n' "$body" | grep -Eiq 'usable|parsed' && return 1
  while IFS= read -r line || [ -n "$line" ]; do
    if [[ "$line" =~ (^|[^A-Za-z0-9_])if[[:space:]]*\((.*)\) ]] && ! [[ "${BASH_REMATCH[2]}" =~ [Ee]rror|message ]]; then
      return 1
    fi
  done <<BODY
$body
BODY
  return 0
}

range="${base}...${head}"
diff_output="$(git diff --unified=0 --no-renames --no-color "$range" -- 'src/**/*.ts' ":(exclude)${EXCLUDED_PATH}")" \
  || fatal "git diff ${range} failed"

warnings=0
current_path=""
current_content=""
new_line=0
while IFS= read -r line || [ -n "$line" ]; do
  case "$line" in
    '+++ /dev/null')
      current_path=""
      ;;
    '+++ b/'*)
      current_path="${line#+++ b/}"
      current_content="$(git show "${head}:${current_path}")" || fatal "git show ${head}:${current_path} failed"
      ;;
    '@@ '*)
      [[ "$line" =~ ^@@\ -[0-9,]+\ \+([0-9]+) ]] && new_line="${BASH_REMATCH[1]}"
      ;;
    '+'*)
      if [ -n "$current_path" ]; then
        if is_errors_only_gate "${line#+}" \
          && block_fails_before_parsing "$(gate_block "$current_content" "$new_line")"; then
          printf '::warning file=%s,line=%s::%s\n' "$current_path" "$new_line" "$FIX_HINT"
          warnings=$((warnings + 1))
        fi
      fi
      new_line=$((new_line + 1))
      ;;
  esac
done <<DIFF
$diff_output
DIFF

if [ "$warnings" -eq 0 ]; then
  printf 'graphql-error-gate: PASS (no added GraphQL read fails on errors before parsing in %s)\n' "$range"
else
  printf 'graphql-error-gate: WARN (%s added GraphQL read(s) fail on errors before parsing in %s; warn-only)\n' "$warnings" "$range"
fi
exit 0
