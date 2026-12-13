import type { Command } from 'commander';
import { canFallBackToFxEmbed, createFxEmbedClient, readWithFxEmbedFallback } from '../cli/fxembed-fallback.js';
import { parsePaginationFlags } from '../cli/pagination.js';
import type { CliContext } from '../cli/shared.js';
import { formatStatsLine } from '../lib/output.js';
import { TwitterClient } from '../lib/twitter-client.js';

export function registerReadCommands(program: Command, ctx: CliContext): void {
  program
    .command('read')
    .description('Read/fetch a tweet by ID or URL')
    .argument('<tweet-id-or-url>', 'Tweet ID or URL to read')
    .option('--json', 'Output as JSON')
    .option('--json-full', 'Output as JSON with full raw API response in _raw field')
    .action(async (tweetIdOrUrl: string, cmdOpts: { json?: boolean; jsonFull?: boolean }) => {
      const opts = program.opts();
      const timeoutMs = ctx.resolveTimeoutFromOptions(opts);
      const quoteDepth = ctx.resolveQuoteDepthFromOptions(opts);

      const tweetId = ctx.extractTweetId(tweetIdOrUrl);

      const { cookies, warnings } = await ctx.resolveCredentialsFromOptions(opts);

      for (const warning of warnings) {
        console.error(`${ctx.p('warn')}${warning}`);
      }

      const includeRaw = cmdOpts.jsonFull ?? false;
      const json = Boolean(cmdOpts.json || cmdOpts.jsonFull);
      const { result, source, code } = await readWithFxEmbedFallback({
        ctx,
        hasCredentials: Boolean(cookies.authToken && cookies.ct0),
        enabled: canFallBackToFxEmbed(tweetId),
        json,
        fromX: () => new TwitterClient({ cookies, timeoutMs, quoteDepth }).getTweet(tweetId, { includeRaw }),
        fromFxEmbed: () => createFxEmbedClient({ timeoutMs, quoteDepth }).getTweet(tweetId),
      });

      if (result.success && result.tweet) {
        if (json) {
          ctx.printJson(result.tweet, { source });
        } else {
          ctx.printTweets([result.tweet], { showSeparator: false });
          console.log(formatStatsLine(result.tweet, ctx.getOutput()));
        }
      } else {
        ctx.fail(`Failed to read tweet: ${result.error}`, { code, meta: { source } });
      }
    });

  program
    .command('replies')
    .description('List replies to a tweet (by ID or URL)')
    .argument('<tweet-id-or-url>', 'Tweet ID or URL')
    .option('--all', 'Fetch all replies (paged)')
    .option('--max-pages <number>', 'Fetch N pages (implies pagination)')
    .option('--delay <ms>', 'Delay in ms between page fetches', '1000')
    .option('--cursor <string>', 'Resume pagination from a cursor')
    .option('--json', 'Output as JSON')
    .option('--json-full', 'Output as JSON with full raw API response in _raw field')
    .action(
      async (
        tweetIdOrUrl: string,
        cmdOpts: {
          all?: boolean;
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
        const tweetId = ctx.extractTweetId(tweetIdOrUrl);

        const pagination = parsePaginationFlags(cmdOpts, { maxPagesImpliesPagination: true, includeDelay: true });
        if (!pagination.ok) {
          ctx.fail(`${pagination.error}`);
        }

        const { cookies, warnings } = await ctx.resolveCredentialsFromOptions(opts);

        for (const warning of warnings) {
          console.error(`${ctx.p('warn')}${warning}`);
        }

        const includeRaw = cmdOpts.jsonFull ?? false;
        const isJson = Boolean(cmdOpts.json || cmdOpts.jsonFull);
        const paging = pagination.usePagination
          ? { maxPages: pagination.maxPages, cursor: pagination.cursor, pageDelayMs: pagination.pageDelayMs }
          : {};
        const { result, source, code } = await readWithFxEmbedFallback({
          ctx,
          hasCredentials: Boolean(cookies.authToken && cookies.ct0),
          enabled: canFallBackToFxEmbed(tweetId),
          json: isJson,
          fromX: () => {
            const client = new TwitterClient({ cookies, timeoutMs, quoteDepth });
            return pagination.usePagination
              ? client.getRepliesPaged(tweetId, { includeRaw, ...paging })
              : client.getReplies(tweetId, { includeRaw });
          },
          fromFxEmbed: () => createFxEmbedClient({ timeoutMs, quoteDepth }).getReplies(tweetId, paging),
        });

        if (!result.success) {
          ctx.failWithTweets(`Failed to fetch replies: ${result.error}`, result, {
            usePagination: pagination.usePagination,
            code,
            meta: { source },
          });
        }
        ctx.printTweetsResult(result, {
          json: isJson,
          usePagination: pagination.usePagination,
          meta: { source },
          emptyMessage: 'No replies found.',
        });

        if (result.nextCursor && !isJson) {
          console.error(`${ctx.p('info')}More replies available. Use --cursor "${result.nextCursor}" to continue.`);
        }
      },
    );

  program
    .command('thread')
    .description('Show the full conversation thread containing the tweet')
    .argument('<tweet-id-or-url>', 'Tweet ID or URL')
    .option('--all', 'Fetch all thread tweets (paged)')
    .option('--max-pages <number>', 'Fetch N pages (implies pagination)')
    .option('--delay <ms>', 'Delay in ms between page fetches', '1000')
    .option('--cursor <string>', 'Resume pagination from a cursor')
    .option('--json', 'Output as JSON')
    .option('--json-full', 'Output as JSON with full raw API response in _raw field')
    .action(
      async (
        tweetIdOrUrl: string,
        cmdOpts: {
          all?: boolean;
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
        const tweetId = ctx.extractTweetId(tweetIdOrUrl);

        const pagination = parsePaginationFlags(cmdOpts, { maxPagesImpliesPagination: true, includeDelay: true });
        if (!pagination.ok) {
          ctx.fail(`${pagination.error}`);
        }

        const { cookies, warnings } = await ctx.resolveCredentialsFromOptions(opts);

        for (const warning of warnings) {
          console.error(`${ctx.p('warn')}${warning}`);
        }

        const includeRaw = cmdOpts.jsonFull ?? false;
        const isJson = Boolean(cmdOpts.json || cmdOpts.jsonFull);
        const paging = pagination.usePagination
          ? { maxPages: pagination.maxPages, cursor: pagination.cursor, pageDelayMs: pagination.pageDelayMs }
          : {};
        const { result, source, code } = await readWithFxEmbedFallback({
          ctx,
          hasCredentials: Boolean(cookies.authToken && cookies.ct0),
          enabled: canFallBackToFxEmbed(tweetId),
          json: isJson,
          fromX: () => {
            const client = new TwitterClient({ cookies, timeoutMs, quoteDepth });
            return pagination.usePagination
              ? client.getThreadPaged(tweetId, { includeRaw, ...paging })
              : client.getThread(tweetId, { includeRaw });
          },
          fromFxEmbed: () => createFxEmbedClient({ timeoutMs, quoteDepth }).getThread(tweetId, paging),
        });

        if (!result.success) {
          ctx.failWithTweets(`Failed to fetch thread: ${result.error}`, result, {
            usePagination: pagination.usePagination,
            code,
            meta: { source },
          });
        }
        ctx.printTweetsResult(result, {
          json: isJson,
          usePagination: pagination.usePagination,
          meta: { source },
          emptyMessage: 'No thread tweets found.',
        });

        if (result.nextCursor && !isJson) {
          console.error(
            `${ctx.p('info')}More thread tweets available. Use --cursor "${result.nextCursor}" to continue.`,
          );
        }
      },
    );
}
