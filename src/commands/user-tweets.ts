import type { Command } from 'commander';
import { canFallBackToFxEmbed, createFxEmbedClient, readWithFxEmbedFallback } from '../cli/fxembed-fallback.js';
import { parseNonNegativeIntFlag, parsePositiveIntFlag } from '../cli/pagination.js';
import type { CliContext } from '../cli/shared.js';
import { normalizeHandle } from '../lib/normalize-handle.js';
import { type SearchResult, TwitterClient } from '../lib/twitter-client.js';
import type { TweetData } from '../lib/twitter-client-types.js';
import { filterUserTweets, judgeCompleteness, parseSince, reachedSince } from '../lib/user-tweets-window.js';

/** With --since and no -n, read up to the run's safety cap (10 pages of 20). */
const SINCE_DEFAULT_COUNT = 200;

export function registerUserTweetsCommand(program: Command, ctx: CliContext): void {
  const formatExample = (cmd: string, desc: string): string =>
    `  ${ctx.colors.command(cmd)}\n    ${ctx.colors.muted(desc)}`;

  program
    .command('user-tweets')
    .description("Get tweets from a user's profile timeline")
    .argument('<handle>', 'Username to fetch tweets from (e.g., @example or example)')
    .option('-n, --count <number>', 'Number of tweets to fetch', '20')
    .option('--max-pages <number>', 'Stop after N pages (max: 10)')
    .option('--delay <ms>', 'Delay in ms between page fetches', '1000')
    .option('--cursor <string>', 'Resume pagination from a cursor')
    .option(
      '--since <time>',
      'Page back until past this time and keep only posts at or after it (ISO 8601, epoch s/ms, or 30m/24h/7d); -n then defaults to 200 and stops at the end of the page that reaches it',
    )
    .option('--exclude-replies', 'Drop replies')
    .option('--exclude-retweets', 'Drop reposts')
    .option('--json', 'Output as JSON')
    .option('--json-full', 'Output as JSON with full raw API response in _raw field')
    .addHelpText(
      'after',
      () =>
        `\n${ctx.colors.section('Command Examples')}\n${[
          formatExample('xbird user-tweets @example', 'Get recent tweets from a user'),
          formatExample('xbird user-tweets example -n 10', 'Get 10 tweets (@ is optional)'),
          formatExample('xbird user-tweets @example -n 50', 'Fetch 50 tweets (paged)'),
          formatExample('xbird user-tweets @example --max-pages 3 -n 200', 'Safety cap (max 3 pages)'),
          formatExample('xbird user-tweets @example --json', 'Output as JSON'),
          formatExample('xbird user-tweets @example --cursor "DAABCg..."', 'Resume from cursor'),
          formatExample(
            'xbird user-tweets @example --since 24h --exclude-replies --exclude-retweets --json',
            'Own posts from the last 24h; meta.window.complete says whether the window was fully read',
          ),
        ].join('\n')}`,
    )
    .action(
      async (
        handle: string,
        cmdOpts: {
          count?: string;
          maxPages?: string;
          delay?: string;
          cursor?: string;
          since?: string;
          excludeReplies?: boolean;
          excludeRetweets?: boolean;
          json?: boolean;
          jsonFull?: boolean;
        },
        command: Command,
      ) => {
        const opts = program.opts();
        const timeoutMs = ctx.resolveTimeoutFromOptions(opts);
        const quoteDepth = ctx.resolveQuoteDepthFromOptions(opts);

        let sinceMs: number | undefined;
        if (cmdOpts.since !== undefined) {
          const since = parseSince(cmdOpts.since);
          if (!since.ok) {
            ctx.fail(since.error, { code: 'INVALID_USAGE' });
          }
          sinceMs = since.ms;
        }
        const countGiven = command.getOptionValueSource('count') === 'cli';
        const count =
          sinceMs !== undefined && !countGiven ? SINCE_DEFAULT_COUNT : Number.parseInt(cmdOpts.count || '20', 10);

        const maxPagesParsed = parsePositiveIntFlag(cmdOpts.maxPages, '--max-pages');
        if (!maxPagesParsed.ok) {
          ctx.fail(`${maxPagesParsed.error}`, { code: 'INVALID_USAGE' });
        }
        const maxPages = maxPagesParsed.value;

        const delayParsed = parseNonNegativeIntFlag(cmdOpts.delay, '--delay', 1000);
        if (!delayParsed.ok) {
          ctx.fail(`${delayParsed.error}`, { code: 'INVALID_USAGE' });
        }
        const pageDelayMs = delayParsed.value;

        // Validate inputs
        if (!Number.isFinite(count) || count <= 0) {
          ctx.fail(`Invalid --count. Expected a positive integer.`, { code: 'INVALID_USAGE' });
        }
        const pageSize = 20;
        const hardMaxPages = 10;
        const hardMaxTweets = pageSize * hardMaxPages;
        if (count > hardMaxTweets) {
          ctx.fail(
            `Invalid --count. Max ${hardMaxTweets} tweets per run (safety cap: ${hardMaxPages} pages). Use --cursor to continue.`,
            { code: 'INVALID_USAGE' },
          );
        }
        if (maxPages !== undefined && maxPages > hardMaxPages) {
          ctx.fail(`Invalid --max-pages. Expected a positive integer (max: ${hardMaxPages}).`, {
            code: 'INVALID_USAGE',
          });
        }

        // Normalize handle (strip @ if present)
        const username = normalizeHandle(handle);
        if (!username) {
          ctx.fail(`Invalid handle: ${handle}`, { code: 'INVALID_USAGE' });
        }

        const { cookies, warnings } = await ctx.resolveCredentialsFromOptions(opts);

        for (const warning of warnings) {
          console.error(`${ctx.p('warn')}${warning}`);
        }

        const includeRaw = cmdOpts.jsonFull ?? false;
        const isJson = Boolean(cmdOpts.json || cmdOpts.jsonFull);
        const wantsPaginationOutput =
          Boolean(cmdOpts.cursor) || maxPages !== undefined || count > pageSize || sinceMs !== undefined;
        const fromTop = !cmdOpts.cursor;
        let profileHandle = username;
        const stopWhen =
          sinceMs === undefined
            ? undefined
            : (tweets: TweetData[]) => reachedSince(tweets, { handle: profileHandle, sinceMs, fromTop });

        const fromX = async (): Promise<SearchResult> => {
          const client = new TwitterClient({ cookies, timeoutMs, quoteDepth });
          console.error(`${ctx.p('info')}Looking up @${username}...`);
          const userLookup = await client.getUserIdByUsername(username);
          if (!userLookup.success || !userLookup.userId) {
            return { success: false, error: userLookup.error || `Could not find user @${username}` };
          }
          profileHandle = userLookup.username ?? username;
          const displayName = userLookup.name
            ? `${userLookup.name} (@${userLookup.username})`
            : `@${userLookup.username}`;
          console.error(`${ctx.p('info')}Fetching tweets from ${displayName}...`);
          return client.getUserTweetsPaged(userLookup.userId, count, {
            includeRaw,
            maxPages,
            cursor: cmdOpts.cursor,
            pageDelayMs,
            stopWhen,
          });
        };

        const { result, source, code } = await readWithFxEmbedFallback({
          ctx,
          hasCredentials: Boolean(cookies.authToken && cookies.ct0),
          enabled: canFallBackToFxEmbed(),
          json: isJson,
          fromX,
          fromFxEmbed: () =>
            createFxEmbedClient({ timeoutMs, quoteDepth }).getUserTweets(username, count, {
              maxPages,
              cursor: cmdOpts.cursor,
              pageDelayMs,
              stopWhen,
            }),
        });

        const filtering = sinceMs !== undefined || cmdOpts.excludeReplies || cmdOpts.excludeRetweets;
        const filtered = filtering
          ? filterUserTweets(result.tweets ?? [], {
              handle: profileHandle,
              sinceMs,
              excludeReplies: cmdOpts.excludeReplies,
              excludeRetweets: cmdOpts.excludeRetweets,
            })
          : undefined;
        const windowMeta =
          sinceMs === undefined
            ? undefined
            : result.success
              ? judgeCompleteness({
                  tweets: result.tweets,
                  nextCursor: result.nextCursor,
                  stalled: result.stalled,
                  handle: profileHandle,
                  sinceMs,
                  fromTop,
                  countLimit: count,
                })
              : { since: new Date(sinceMs).toISOString(), complete: false, stopReason: 'error' as const };
        const meta = {
          source,
          ...(windowMeta ? { window: windowMeta } : {}),
          ...(filtered ? { dropped: filtered.dropped } : {}),
        };
        const output = filtered ? { ...result, tweets: filtered.tweets } : result;

        if (output.success) {
          ctx.printTweetsResult(output, {
            json: isJson,
            usePagination: wantsPaginationOutput,
            emptyMessage: `No tweets found for @${username}.`,
            meta,
          });

          if (windowMeta && !windowMeta.complete && !isJson) {
            console.error(
              `${ctx.p('warn')}Stopped (${windowMeta.stopReason}) before reaching ${windowMeta.since}; older posts in the window may be missing.`,
            );
          }

          if (result.nextCursor && !isJson) {
            console.error(`${ctx.p('info')}More tweets available. Use --cursor "${result.nextCursor}" to continue.`);
          }
        } else {
          ctx.failWithTweets(`Failed to fetch tweets: ${output.error}`, output, {
            usePagination: wantsPaginationOutput,
            code,
            meta,
          });
        }
      },
    );
}
