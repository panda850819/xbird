import type { Command } from 'commander';
import { isFxEmbedFallbackEnabled, readWithFxEmbedFallback } from '../cli/fxembed-fallback.js';
import { parseNonNegativeIntFlag, parsePositiveIntFlag } from '../cli/pagination.js';
import type { CliContext } from '../cli/shared.js';
import { FxEmbedClient } from '../lib/fxembed-client.js';
import { normalizeHandle } from '../lib/normalize-handle.js';
import { type SearchResult, TwitterClient } from '../lib/twitter-client.js';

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
          json?: boolean;
          jsonFull?: boolean;
        },
      ) => {
        const opts = program.opts();
        const timeoutMs = ctx.resolveTimeoutFromOptions(opts);
        const quoteDepth = ctx.resolveQuoteDepthFromOptions(opts);
        const count = Number.parseInt(cmdOpts.count || '20', 10);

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
        const wantsPaginationOutput = Boolean(cmdOpts.cursor) || maxPages !== undefined || count > pageSize;

        const fromX = async (): Promise<SearchResult> => {
          const client = new TwitterClient({ cookies, timeoutMs, quoteDepth });
          console.error(`${ctx.p('info')}Looking up @${username}...`);
          const userLookup = await client.getUserIdByUsername(username);
          if (!userLookup.success || !userLookup.userId) {
            return { success: false, error: userLookup.error || `Could not find user @${username}` };
          }
          const displayName = userLookup.name
            ? `${userLookup.name} (@${userLookup.username})`
            : `@${userLookup.username}`;
          console.error(`${ctx.p('info')}Fetching tweets from ${displayName}...`);
          return client.getUserTweetsPaged(userLookup.userId, count, {
            includeRaw,
            maxPages,
            cursor: cmdOpts.cursor,
            pageDelayMs,
          });
        };

        const { result, source } = await readWithFxEmbedFallback({
          ctx,
          hasCredentials: Boolean(cookies.authToken && cookies.ct0),
          enabled: isFxEmbedFallbackEnabled(),
          json: isJson,
          fromX,
          fromFxEmbed: () =>
            new FxEmbedClient({ timeoutMs, quoteDepth }).getUserTweets(username, count, {
              maxPages,
              cursor: cmdOpts.cursor,
              pageDelayMs,
            }),
        });

        if (result.success) {
          ctx.printTweetsResult(result, {
            json: isJson,
            usePagination: wantsPaginationOutput,
            emptyMessage: `No tweets found for @${username}.`,
            meta: { source },
          });

          if (result.nextCursor && !isJson) {
            console.error(`${ctx.p('info')}More tweets available. Use --cursor "${result.nextCursor}" to continue.`);
          }
        } else {
          ctx.failWithTweets(`Failed to fetch tweets: ${result.error}`, result, {
            usePagination: wantsPaginationOutput,
            meta: { source },
          });
        }
      },
    );
}
