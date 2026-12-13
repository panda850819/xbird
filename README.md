# xbird

`xbird` is an unofficial, script-friendly CLI for using X from the terminal. It reuses your browser session and talks to X's web GraphQL API, so you can read, search, publish, and organize posts without opening the website.

## What it does

- Read posts, replies, and full conversation threads
- Search posts, mentions, and user timelines
- View your home timeline, bookmarks, likes, lists, followers, and following
- Publish posts and replies, including media uploads
- Fetch Explore news and trending topics
- Emit JSON for shell scripts, automations, and agents
- Refresh rotating GraphQL query IDs at runtime

## Disclaimer

`xbird` uses X's **undocumented** web GraphQL API and browser-cookie authentication. X can change endpoints, query IDs, rate limits, or anti-automation behavior at any time. Expect occasional breakage.

Retweeting is not supported: X silently discards retweets that lack the web client's signed `x-client-transaction-id` header.

## Requirements

- [Bun](https://bun.sh/) 1.2 or newer
- An active X session in Safari, Chrome, or Firefox, or explicit `auth_token` and `ct0` cookies

## Install and quickstart

Install globally from GitHub with Bun:

```bash
bun add -g github:panda850819/xbird
```

Verify the installation and browser-cookie authentication:

```bash
xbird --version
xbird check
xbird whoami
```

Run directly from a local checkout:

```bash
git clone https://github.com/panda850819/xbird.git
cd xbird
bun install
bun run dev whoami
```

The installed `xbird` executable uses Bun as its runtime.

## CLI quickstart

```bash
# Read a post by URL or ID
xbird read https://x.com/user/status/1234567890123456789
xbird 1234567890123456789 --json

# Search and browse timelines
xbird search "from:example" -n 10
xbird home --following -n 20
xbird user-tweets @example -n 20
xbird user-tweets @example --since 24h --exclude-replies --exclude-retweets --json

# Read a conversation with bounded pagination
xbird replies 1234567890123456789 --max-pages 3
xbird thread 1234567890123456789 --max-pages 3 --json

# Work with saved content
xbird bookmarks -n 20 --json
xbird likes -n 20
xbird lists

# Preview, publish, or reply
xbird --dry-run --expect-user @example tweet "hello from xbird"
xbird --expect-user @example tweet "hello from xbird"
xbird reply 1234567890123456789 "hello"
xbird tweet "photo" --media image.png --alt "Description"

# Like or unlike one or more tweets
xbird --expect-user @example like 1234567890123456789 https://x.com/user/status/9876543210987654321
xbird unlike 1234567890123456789

# Followers take a handle, not a numeric user ID
xbird followers --user @example -n 20

# Refresh rotating GraphQL query IDs after a query-ID failure (crawls X's web bundles, ~20 s)
xbird query-ids --fresh
```

Use bounded counts or `--max-pages` before reaching for `--all`. For mutations, use `--expect-user @handle` to reject credentials for the wrong account. Run `xbird --help` or `xbird <command> --help` for the complete command reference.

## JSON and exit codes

`--json` returns one stable envelope on stdout. Diagnostics remain on stderr:

```json
{
  "ok": true,
  "data": [],
  "meta": {
    "partial": false,
    "nextCursor": null
  }
}
```

Errors use `{ "ok": false, "error": { "code", "message" }, "meta" }`. Partial pagination failures may also include the data already fetched and exit with code `5`. Rate-limit errors include `meta.rateLimit.retryAfterSeconds` when X provides `Retry-After`.

| Exit | Meaning |
| ---: | --- |
| `0` | Success |
| `1` | Runtime failure |
| `2` | Invalid usage |
| `3` | Authentication required or account mismatch |
| `4` | Capability unavailable |
| `5` | Partial result |
| `6` | Rate limited |

### Public read fallback (FxEmbed)

`read`, `thread`, `replies`, and `user-tweets` fall back to the public [FxEmbed](https://github.com/FxEmbed/FxEmbed) API (`api.fxtwitter.com`, no login) when X answers `AUTHENTICATION_REQUIRED` (locked or logged-out account), `RATE_LIMITED`, or when no cookies are found. Any other X error, and every successful X read, never touches FxEmbed. Search, other timelines, and all write commands have no fallback.

JSON output marks where the data came from in `meta.source` (`"x"` or `"fxembed"`); human output prints a `Source:` line on stderr. FxEmbed data leaves `conversationId`, `article`, and `_raw` unset, and a repost appears as the original post (FxEmbed does not return the repost's own id). If the fallback fails too, the message keeps the X error first and the error code and exit code are X's (for example `AUTHENTICATION_REQUIRED`, exit 3), with the FxEmbed error only appended to the message. A tweet id that is not all digits never reaches FxEmbed. Set `XBIRD_FXEMBED=0` to turn the fallback off.

## Authentication

`xbird` uses your existing X web session. Credentials are resolved in this order:

1. `--auth-token` and `--ct0`
2. `AUTH_TOKEN` and `CT0`, with `TWITTER_AUTH_TOKEN` and `TWITTER_CT0` as fallbacks
3. Browser cookies from Safari, Chrome, Arc, or Firefox through `@steipete/sweet-cookie`

Choose a browser explicitly when needed:

```bash
xbird --cookie-source firefox whoami
xbird --cookie-source chrome --chrome-profile Default whoami
xbird --cookie-source arc whoami
```

## Local MCP server

`xbird` includes an experimental read-only MCP stdio server for local AI clients. It exposes only `x_search`, `x_read`, `x_thread`, and `x_replies`; posting, following, bookmark mutation, DMs, and arbitrary shell execution are intentionally not available.

Run it directly:

```bash
xbird-mcp
# or from a checkout
bun run mcp
```

A typical stdio MCP client configuration can launch the installed executable without opening a network port:

```json
{
  "mcpServers": {
    "xbird": {
      "command": "xbird-mcp"
    }
  }
}
```

Authentication is resolved inside the local xbird process from the same environment variables or browser cookies used by the CLI. The MCP tool results never intentionally include `auth_token`, `ct0`, or the cookie header. The server supports the current `2026-07-28` MCP protocol and the legacy `2025-11-25` initialize handshake for local-client compatibility.

## Configuration

Precedence is CLI flags, environment variables, project config, then global config.

- Global: `~/.config/xbird/config.json5`
- Project: `./.xbirdrc.json5`

```json5
{
  cookieSource: ["arc"],
  firefoxProfile: "default-release",
  cookieTimeoutMs: 30000,
  timeoutMs: 20000,
  quoteDepth: 1,
}
```

Environment variables include:

- `XBIRD_TIMEOUT_MS`
- `XBIRD_COOKIE_TIMEOUT_MS`
- `XBIRD_QUOTE_DEPTH`
- `XBIRD_FXEMBED=0` to turn off the public FxEmbed read fallback
- `XBIRD_FXEMBED_RETRY_MS` caps the total wait across FxEmbed timeline retries on upstream 404/5xx (default `41000`; `0` disables retries)
- `XBIRD_DISABLE_LIVE_WRITES=1` to block `tweet`, `reply`, `unbookmark`, `like`, `unlike`, and media uploads while still allowing `--dry-run`
- `XBIRD_QUERY_IDS_CACHE`
- `XBIRD_FEATURES_CACHE`
- `XBIRD_VIEWER_CACHE` to move the cached `whoami` identity (default `~/.config/xbird/viewer-cache.json`, 24 h TTL, keyed by a hash of the auth token)

## Library

Install the GraphQL client directly from GitHub:

```bash
bun add github:panda850819/xbird
```

Then import it by its package name:

```ts
import { TwitterClient, resolveCredentials } from '@panda850819/xbird';

const { cookies, warnings } = await resolveCredentials({ cookieSource: 'safari' });
if (!cookies.authToken || !cookies.ct0) {
  throw new Error(warnings.join('; '));
}

const client = new TwitterClient({ cookies, timeoutMs: 20_000 });
const result = await client.search('from:example', 20);
if (!result.success) {
  throw new Error(result.error);
}
```

## Agent skill

The package includes an [Agent Skills](https://agentskills.io/) compatible `xbird` skill. It teaches agents when to use the CLI or TypeScript library, how to protect cookies, how to bound pagination, and when external mutations require confirmation.

Install it as a Pi package:

```bash
pi install git:github.com/panda850819/xbird
```

Then invoke it explicitly when needed:

```text
/skill:xbird read this X thread and summarize it
```

Agents may also load [`skills/xbird/SKILL.md`](skills/xbird/SKILL.md) directly. The detailed library guide lives at [`skills/xbird/references/library.md`](skills/xbird/references/library.md).

## Development

```bash
bun install
bun run dev --help
bun run build
bun run test
bun run lint
```

`bun run build` produces both `dist/` and a standalone `./xbird` Bun binary.

## Origin and license

`xbird` is derived from Peter Steinberger's MIT-licensed `bird` project. The original copyright notice is preserved in [`LICENSE`](LICENSE).
