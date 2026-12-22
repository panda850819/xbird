# xbird

`xbird` is an unofficial CLI for X. It reuses your browser session and calls X's web GraphQL API, so you can read, search, publish, and organize posts from the terminal.

## What it does

- Read posts, replies, and full conversation threads
- Search posts, mentions, and user timelines
- View your home timeline, bookmarks, likes, lists, followers, and following
- Publish posts and replies, including media uploads
- Fetch Explore news and trending topics
- Print JSON for scripts and agents
- Refresh GraphQL query IDs at runtime when X rotates them

## Disclaimer

X does not document its web GraphQL API. X can change endpoints, query IDs, rate limits, or anti-automation behavior at any time, so expect occasional breakage. `xbird` cannot retweet. X silently discards retweets that lack the web client's signed `x-client-transaction-id` header.

## Requirements

- [Bun](https://bun.sh/) 1.2 or newer, to install and run `xbird`
- An X session in Safari, Chrome, or Firefox, or your own `auth_token` and `ct0` cookie values

## Install and quickstart

Install `xbird` globally from GitHub:

```bash
bun add -g github:panda850819/xbird
```

Check the installation and your X session:

```bash
xbird --version
xbird check
xbird whoami
```

To run from a local checkout instead:

```bash
git clone https://github.com/panda850819/xbird.git
cd xbird
bun install
bun run dev whoami
```

## Common commands

```bash
# Read a post by URL or ID
xbird read https://x.com/user/status/1234567890123456789
xbird 1234567890123456789 --json

# Search and browse timelines
xbird search "from:example" -n 10
xbird home --following -n 20
xbird user-tweets @example -n 20
xbird user-tweets @example --since 24h --exclude-replies --exclude-retweets --json

# Read a conversation, at most 3 pages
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

# Refresh GraphQL query IDs after a query-ID failure (crawls X's web bundles, ~20 s)
xbird query-ids --fresh
```

Try `-n` or `--max-pages` before `--all`. When a command writes to X, pass `--expect-user @handle` so that `xbird` rejects credentials for the wrong account. For every command and flag, run `xbird --help` or `xbird <command> --help`.

## JSON and exit codes

`--json` prints one JSON object in a stable format on stdout. Diagnostics go to stderr.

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

Errors use `{ "ok": false, "error": { "code", "message" }, "meta" }`. If pagination fails partway, the error may include the data already fetched, and the exit code is `5`. Rate-limit errors include `meta.rateLimit.retryAfterSeconds` when X sends `Retry-After`.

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

`read`, `thread`, `replies`, and `user-tweets` can fall back to the public [FxEmbed](https://github.com/FxEmbed/FxEmbed) API (`api.fxtwitter.com`), which needs no login. `xbird` calls FxEmbed only when it finds no cookies, or when X answers `AUTHENTICATION_REQUIRED` (locked or logged-out account) or `RATE_LIMITED`. Search, other timelines, and all write commands have no fallback. Set `XBIRD_FXEMBED=0` to turn the fallback off.

- **Source.** JSON output sets `meta.source` to `"x"` or `"fxembed"`. Human output prints a `Source:` line on stderr.
- **Missing data.** FxEmbed results leave `conversationId`, `article`, and `_raw` unset. A repost appears as the original post, because FxEmbed does not return the repost's own ID.
- **Errors.** If FxEmbed fails too, the error code and exit code are still X's, for example `AUTHENTICATION_REQUIRED` and exit `3`. The message puts the X error first and appends the FxEmbed error.
- **Post IDs.** `xbird` never sends FxEmbed a post ID that is not all digits.

## Authentication

`xbird` looks for credentials in this order:

1. `--auth-token` and `--ct0`
2. `AUTH_TOKEN` and `CT0`, with `TWITTER_AUTH_TOKEN` and `TWITTER_CT0` as fallbacks
3. Browser cookies from Safari, Chrome, Arc, or Firefox through `@steipete/sweet-cookie`

To choose the browser yourself, pass `--cookie-source`:

```bash
xbird --cookie-source firefox whoami
xbird --cookie-source chrome --chrome-profile Default whoami
xbird --cookie-source arc whoami
```

## Local MCP server

`xbird-mcp` is an experimental, read-only MCP stdio server for local AI clients. It has four tools: `x_search`, `x_read`, `x_thread`, and `x_replies`. By design, it cannot post, follow, change bookmarks, send DMs, or run shell commands.

Run the server:

```bash
xbird-mcp
# or from a checkout
bun run mcp
```

To let an MCP client start the server, add it to the client's configuration. The server opens no network port.

```json
{
  "mcpServers": {
    "xbird": {
      "command": "xbird-mcp"
    }
  }
}
```

The server reads the same environment variables and browser cookies as the CLI. Tool results are designed not to include `auth_token`, `ct0`, or the cookie header. The server supports MCP protocol `2026-07-28` and the older `2025-11-25` initialize handshake.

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
- `XBIRD_FXEMBED_RETRY_MS` to cap the total wait, in milliseconds, when `xbird` retries an FxEmbed timeline after a 404 or 5xx response (default `41000`, and `0` disables retries)
- `XBIRD_DISABLE_LIVE_WRITES=1` to block `tweet`, `reply`, `unbookmark`, `like`, `unlike`, and media uploads. `--dry-run` still works.
- `XBIRD_QUERY_IDS_CACHE`
- `XBIRD_FEATURES_CACHE`
- `XBIRD_VIEWER_CACHE` to move the cached `whoami` identity (default `~/.config/xbird/viewer-cache.json`). The cache lasts 24 hours and is keyed by a hash of the auth token.

## Library

Add the GraphQL client to your project from GitHub:

```bash
bun add github:panda850819/xbird
```

Import it by its package name:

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

The package includes an `xbird` skill in the [Agent Skills](https://agentskills.io/) format. The skill tells agents when to use the CLI or the TypeScript library, how to protect cookies, how to limit pagination, and when to ask before they change anything on X.

Install it as a Pi package:

```bash
pi install git:github.com/panda850819/xbird
```

Then invoke it:

```text
/skill:xbird read this X thread and summarize it
```

Agents can also load [`skills/xbird/SKILL.md`](skills/xbird/SKILL.md) directly. The library guide is [`skills/xbird/references/library.md`](skills/xbird/references/library.md).

## Development

```bash
bun install
bun run dev --help
bun run build
bun run test
bun run lint
```

`bun run build` writes `dist/` and a standalone `./xbird` binary.

## Origin and license

`xbird` is derived from Peter Steinberger's MIT-licensed `bird` project. The original copyright notice is preserved in [`LICENSE`](LICENSE).
