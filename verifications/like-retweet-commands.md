# Verification: like and unlike commands (retweet left out)

## What was verified ／ 驗證項目
`xbird like` and `xbird unlike` take one or more tweet IDs or URLs. They post the legacy `FavoriteTweet` (`lI07N6Otwv1PhnEgXILM7A`) and `UnfavoriteTweet` (`ZYKSe-w7KEslx3JhSIk5LA`) mutations with `{tweet_id}`. A like counts as done only when the response field says `"Done"`. A repeat like (error 139, "already favorited") counts as success. A 200 with no confirming field counts as failure. `--dry-run`, `--expect-user`, and `XBIRD_DISABLE_LIVE_WRITES` behave as they do for `unbookmark`.

Every result was checked by reading `legacy.favorited` / `favorite_count` back from `xbird read --json-full`, not by trusting the HTTP status.

Retweet is not in this PR. The evidence, on the same test tweet:
- Legacy `CreateRetweet` (`ojPdsZsimiJrUGLR1sjUtA`) returns `{"create_retweet":{"retweet_results":{}}}` and changes nothing. This is the same dead 200 that legacy CreateTweet gave.
- Relay `CreateRetweet` (`lBRHQaQKWQwF0eaGzH209w`, `{tweetId}`, found by crawling 1373 x-web chunks) returns a `rest_id`, and a second call 404s as a duplicate. Even so, `retweeted` stays false, `retweet_count` stays 0, the retweeters timeline is empty, the `UserRepostsTimeline` omits it, and `xbird read <rest_id>` says not found. The same result came from `api.x.com/graphql` and from a `fetch` inside the logged-in browser page that had the full cookie jar and a random transaction id.
- Clicking Repost in the browser UI on the same tweet gave `retweeted True 1` right away. The browser request had the same variables. The only remaining difference was a 94-char signed `x-client-transaction-id` from the x-web signer module (`tc()` → lazy chunk, obfuscated). xbird sends 32 random hex chars. X accepts that for CreateTweet and FavoriteTweet but silently discards the retweet.
- Every retweet made while testing was undone with Relay `retweetButtonUnretweetMutation` (`TSIYEnua4u_yleM5nrWzFw`) or with the browser's Undo repost.

The legacy `CreateRetweet` entry is removed from the query-id tables because it is proven dead. `UnfavoriteTweet` takes its place.

## Command ／ 指令
```bash
bun run lint && bunx tsc --noEmit -p . && bun run test && bun run build && bun run test:package
./xbird --expect-user pandoraa9527 tweet "xbird test, will be deleted" --json   # (run via src/cli.ts)
./xbird read <id> --json-full    # read legacy.favorited / favorite_count / retweeted after every step
./xbird --expect-user pandoraa9527 like https://x.com/pandoraa9527/status/2129828357986775246 --json
./xbird --plain --expect-user pandoraa9527 like 2129828357986775246          # repeat like
./xbird --expect-user pandoraa9527 unlike 2129828357986775246 --json
./xbird --plain --dry-run --expect-user pandoraa9527 like 2129828357986775246 2129810579615551705
./xbird --plain --expect-user pandoraa9527 like 1                             # missing tweet
# DeleteTweet (VaenaVgh5q5ih7kvyVjgtg) on the test tweet, then:
./xbird --plain read 2129828357986775246
./xbird user-tweets pandoraa9527 -n 2 --json
```

## Result ／ 結果
```
lint 0 warnings; tsc clean; Tests 474 passed | 39 skipped; build ok; package smoke passed
test tweet: 2129828357986775246 (@pandoraa9527, own tweet only)
state before:  favorited False 0
like --json:   {"ok":true,"data":{"action":"like","succeeded":["2129828357986775246"]}}
state:         favorited True 1
repeat like:   [ok] Liked 2129828357986775246, exit 0
unlike --json: {"ok":true,"data":{"action":"unlike","succeeded":["2129828357986775246"]}}
state:         favorited False 0
dry run:       would like 2129828357986775246 / would like 2129810579615551705, no request sent
like 1:        [err] Failed to like 1: _Missing: Tweet record for tweetId: '1' not found, exit 1
retweet probes: legacy -> empty retweet_results; Relay -> rest_id 2129828483732041779 / 2129828681308905648 /
                2129829523688714295 / 2129829601220387286, none visible; browser UI -> retweeted True 1
cleanup:       every retweet undone (final state retweeted False 0); test tweet deleted (200);
               `xbird read` -> "Tweet not found in response"; profile top is 1750660793643995196 (2024 RT)
```
Offline tests cover the request shape for both operations, "Done" as success, error 139 as success, a 200 with `data: {}` as failure, an X error message, a 404 retry, an HTTP error, multiple IDs and URLs through the CLI, a partial failure envelope, and dry run with no network. A mutation check (an unconfirmed 200 forced to success) failed both the client test and the CLI test.

## When ／ 時間或 commit
2026-12-07 14:55 Asia/Taipei
