# Verification: which legacy GraphQL reads still need Relay

## What was verified ／ 驗證項目
A live sweep on 2026-12-07 (binary 72a1fa09) found one failing read and four that returned `ok: true` with `[]`. Each one was checked against X's own x-web Relay query with the same cookies, or against data known to exist.

| Command (legacy op) | Verdict | Evidence |
| --- | --- | --- |
| `lists --member-of` (ListMemberships) | Broken in xbird, fixed here | HTTP 200 with 4 lists plus 4 errors. Every error path ends in `list.default_banner_media_results.result` (DecodeException), a banner field xbird does not read. xbird threw away the whole response because `errors` was non-empty. |
| `lists` (ListOwnerships) | Works. The account has no lists | Relay `listsManagementQuery` returns only the `OwnedSubscribedListsEmptyPrompt` ("you have not created or followed any lists yet"). |
| `bookmarks` (Bookmarks) | Works. The account has no bookmarks | Relay `BookmarkTimeline` returns `instructions: []`. |
| `list-timeline` (ListLatestTweetsTimeline) | Works | List 2129795030705434769 (6 members) returns 5 tweets (ScienceNews, ScienceMagazine, NobelPrize, NASA). The list from the first sweep (1404491005658431489) is just empty. |
| `mentions` for own account (SearchTimeline) | Works. The account has no mentions | Relay `notificationsQuery` with `timelineType: Mentions` returns only a cursor entry. `mentions --user nasa` returns data through the same path. |

Relay is not a fix for ListMemberships. X's own `listsMembershipsQuery` returns the same banner DecodeException errors (5 for `screenName: nasa`) next to valid data. So the fix is the error handling: the list fetchers now fail on `errors` only when no list was parsed. Tweet detail already uses this rule. ListOwnerships shares the parser and the list object, so it gets the same rule. That case cannot be shown live because the account owns no lists.

Mutations (tweet, reply, like, retweet, bookmark, unbookmark) were not called live and stay unverified.

## Command ／ 指令
```bash
bun run lint && bunx tsc --noEmit && bun run test && bun run build
bunx vitest run tests/twitter-client.lists.memberships.test.ts   # with and without the src change
./xbird lists --member-of --json
./xbird lists --json
bun --no-env-file src/cli.ts list-timeline 2129795030705434769 -n 5 --json
```
Relay ground truth came from direct GETs to `https://x.com/i/api/graphql/<id>/<op>`, with provider variables set to `false`: `listsManagementQuery` hwys3GjIJBJiTQc0Gzv3pw, `BookmarkTimeline` C1cNL-heWLrMIsiygywT1g, `listsMembershipsQuery` hD-dD7PTjz1Z_aEQQGlBaA, `notificationsQuery` mlGUfKWuNK5ccfuI3vg4RA.

## Result ／ 結果
```
before: lists --member-of -> ok:false "BadRequest: com.twitter.strato.serialization.DecodeException" x4
after:  lists --member-of -> ok:true, 4 lists, each with id and name
        lists             -> ok:true, 0 lists (matches Relay empty prompt)
new test "returns lists when X adds field errors for list banners": fails on base, passes with fix
Test Files 55 passed | 2 skipped; Tests 473 passed | 39 skipped; lint, tsc, build clean
```

## When ／ 時間或 commit
2026-12-07, branch `feat/relay-legacy-migration` on top of 72a1fa09.
