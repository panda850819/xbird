# Changelog

All notable changes to `xbird` are documented here.

## 0.1.0 — Unreleased

### Added

- Bun-native `xbird` CLI and TypeScript library for X's web GraphQL API.
- Browser-cookie authentication for Safari, Chrome, Arc, and Firefox.
- Commands for posts, replies, threads, search, mentions, home timelines, user timelines, bookmarks, likes, lists, followers, following, news, and trending topics.
- Posting, replying, unbookmarking, liking, unliking, and media uploads with alt text.
- Stable JSON envelopes, typed error codes, dedicated exit codes, partial-result metadata, and rate-limit metadata.
- Plain output mode for human-readable scripts and agents.
- Bounded cursor pagination and resumable cursors.
- Runtime refresh and caching for rotating GraphQL query IDs and feature flags.
- Long-form Notes and Articles parsing, quoted posts, and media metadata.
- Agent Skills-compatible usage guide in `skills/xbird`.
- Mutation safeguards with `XBIRD_DISABLE_LIVE_WRITES`, `--dry-run`, and `--expect-user`.
- Bun launcher isolation from working-directory `.env` files.
- Public FxEmbed read fallback for `read`, `thread`, `replies`, and `user-tweets` when X answers `AUTHENTICATION_REQUIRED` or `RATE_LIMITED`, or no cookies exist; `meta.source` reports `x` or `fxembed`, and `XBIRD_FXEMBED=0` turns it off.
- `user-tweets --since <time>` pages back until past the window start and keeps only posts inside it; `--exclude-replies` and `--exclude-retweets` drop replies and reposts. `meta.window` reports `{ since, complete, stopReason }` and `meta.dropped` counts what each filter removed. An old pinned post neither ends paging early nor lands in the result, on X and FxEmbed alike. With `--since`, a page with no new posts but a fresh cursor keeps paging instead of ending the read, and a source that repeats its cursor reports `stopReason: stalled` with `complete: false`; only a missing cursor counts as `timeline-end`. With `--since`, `-n` never cuts a page: the page that reaches it is kept whole (the result can run past `-n`), so resuming from `nextCursor` after `stopReason: count` skips nothing. Reaching `-n` on the timeline's last page reports `timeline-end` with `complete: true`.
- Bun build, lint, unit-test, package-installation smoke, live-test, and standalone-binary workflows.
