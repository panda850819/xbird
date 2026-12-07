# Verification: tweet and reply via the x-web Relay CreateTweet

## What was verified ／ 驗證項目
`xbird tweet` and `xbird reply` used the legacy CreateTweet IDs (`nmdAQXJDxw6-0KKF2on7eA`, `TAJw1rBsjAtdNgTdlo2oeg`). Both answered HTTP 200 with `{"data":{"create_tweet":{"tweet_results":{}}}}` and posted nothing. They now post through the Relay `CreateTweet` mutation (`k_VCwXXmI3UK310g-HTKLg`). The id and provider variables come from runtime x-web discovery, and a stale id triggers one rediscovery and retry. An empty `tweet_results` is now a failure, not a success.

Removed paths, each checked first:
- `1.1/statuses/update.json` fallback. A POST that cannot create a tweet (`status=` empty) gets HTTP 404 with an empty body, the same as `1.1/statuses/nonexistent_xyz.json`. With the same headers, `1.1/followers/list.json` returns 200, so the headers were not the problem.
- The legacy 404 path (refresh, then retry on `/i/api/graphql`). Relay rediscovery replaces it.

Live run on @pandoraa9527, with every post labelled as an xbird test and deleted right after:
1. `tweet` with no `CreateTweet` in the cache, so it used the baked-in id and default providers.
2. `query-ids --fresh` discovered `CreateTweet` = `k_VCwXXmI3UK310g-HTKLg` with its 8 providers.
3. `reply` to tweet 1 with a 64x64 PNG, using the discovered id and providers. The readback showed the right parent and 1 media item.
4. Both tweets deleted. `xbird read` reports them gone, and the profile timeline no longer lists them.

## Command ／ 指令
```bash
bun run lint && bunx tsc --noEmit -p . && bun run test && bun run build && bun run test:package
./xbird --expect-user pandoraa9527 tweet "xbird test post (automated check of the CreateTweet fix). This will be deleted right away." --json
./xbird user-tweets pandoraa9527 -n 3 --json
./xbird query-ids --fresh
./xbird --expect-user pandoraa9527 --media xbird-test.png --alt "xbird test image" reply 2129810579615551705 "xbird test reply with an image (automated check of the CreateTweet fix). This will be deleted right away." --json
./xbird read 2129810773593792598 --json
# DeleteTweet (VaenaVgh5q5ih7kvyVjgtg) for both ids, then:
./xbird read 2129810579615551705; ./xbird read 2129810773593792598
./xbird user-tweets pandoraa9527 -n 2 --json
```

## Result ／ 結果
```
lint 0 warnings; tsc clean; Tests 464 passed | 39 skipped; build ok; package smoke passed
tweet:  2129810579615551705  listed first on the profile timeline
cache:  CreateTweet k_VCwXXmI3UK310g-HTKLg, 8 providers
reply:  {"ok":true,"data":{"action":"reply","tweetId":"2129810773593792598","inReplyToTweetId":"2129810579615551705"}}
read:   2129810773593792598 inReplyTo=2129810579615551705 author=pandoraa9527 media=1
delete: 200 for both
read after delete: "Tweet not found in response" for both
timeline top after delete: 1750660793643995196 (2024 retweet)
```
Offline tests cover the request shape (no `features`, provider variables set to false), the reply target, an empty `tweet_results` returning an error with exactly one POST, a cached legacy id without providers being ignored, and a 404 on a stale id leading to x-web rediscovery and a single retry with the new id and providers. A mutation check confirmed that the legacy-id test and the stale-retry test fail when their behavior is broken.

## When ／ 時間或 commit
2026-12-07 13:30 Asia/Taipei
