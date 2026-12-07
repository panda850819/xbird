import type { Command } from 'commander';
import type { CliContext } from '../cli/shared.js';
import { normalizeHandle } from '../lib/normalize-handle.js';
import { TwitterClient } from '../lib/twitter-client.js';
import type { TwitterUser } from '../lib/twitter-client-types.js';

const NUMERIC_ID_REGEX = /^\d+$/;

export function registerUserCommands(program: Command, ctx: CliContext): void {
  program
    .command('following')
    .description('Get users that you (or another user) follow')
    .option('--user <userId>', 'User ID to get following for (defaults to current user)')
    .option('-n, --count <number>', 'Number of users to fetch per page', '20')
    .option('--cursor <cursor>', 'Cursor for pagination (from previous response)')
    .option('--all', 'Fetch all users (paginate automatically)')
    .option('--max-pages <number>', 'Stop after N pages when using --all')
    .option('--json', 'Output as JSON')
    .action(
      async (cmdOpts: {
        user?: string;
        count?: string;
        cursor?: string;
        all?: boolean;
        maxPages?: string;
        json?: boolean;
      }) => {
        const opts = program.opts();
        const timeoutMs = ctx.resolveTimeoutFromOptions(opts);
        const count = Number.parseInt(cmdOpts.count || '20', 10);
        const maxPages = cmdOpts.maxPages ? Number.parseInt(cmdOpts.maxPages, 10) : undefined;

        const usePagination = cmdOpts.all || cmdOpts.cursor;
        if (maxPages !== undefined && !cmdOpts.all) {
          ctx.fail(`--max-pages requires --all.`);
        }
        if (maxPages !== undefined && (!Number.isFinite(maxPages) || maxPages <= 0)) {
          ctx.fail(`Invalid --max-pages. Expected a positive integer.`);
        }

        const { cookies, warnings } = await ctx.resolveCredentialsFromOptions(opts);

        for (const warning of warnings) {
          console.error(`${ctx.p('warn')}${warning}`);
        }

        if (!cookies.authToken || !cookies.ct0) {
          ctx.fail(`Missing required credentials`);
        }

        const client = new TwitterClient({ cookies, timeoutMs });

        let userId = cmdOpts.user;
        if (!userId) {
          const currentUser = await client.getCurrentUser();
          if (!currentUser.success || !currentUser.user?.id) {
            ctx.fail(`Failed to get current user: ${currentUser.error || 'Unknown error'}`);
          }
          userId = currentUser.user.id;
        }

        if (cmdOpts.all) {
          // Fetch all pages
          const allUsers: TwitterUser[] = [];
          const seen = new Set<string>();
          let cursor: string | undefined = cmdOpts.cursor;
          let pageNum = 0;
          let nextCursor: string | undefined;

          while (true) {
            pageNum++;
            if (!cmdOpts.json) {
              console.error(`${ctx.p('info')}Fetching page ${pageNum}...`);
            }

            const result = await client.getFollowing(userId, count, cursor);

            if (!result.success || !result.users) {
              ctx.fail(`Failed to fetch following: ${result.error}`);
            }

            let added = 0;
            for (const user of result.users) {
              if (!seen.has(user.id)) {
                seen.add(user.id);
                allUsers.push(user);
                added += 1;
              }
            }

            const pageCursor = result.nextCursor;
            if (!pageCursor || result.users.length === 0 || added === 0 || pageCursor === cursor) {
              nextCursor = undefined;
              break;
            }

            if (maxPages && pageNum >= maxPages) {
              nextCursor = pageCursor;
              break;
            }

            cursor = pageCursor;

            // Rate limit: wait between pages to avoid overwhelming the API
            await new Promise((resolve) => setTimeout(resolve, 1000));
          }

          if (cmdOpts.json) {
            ctx.printJson(
              { users: allUsers, nextCursor: nextCursor ?? null },
              { nextCursor: nextCursor ?? null, pagesFetched: pageNum },
            );
          } else {
            console.error(`${ctx.p('info')}Total: ${allUsers.length} users`);
            if (nextCursor) {
              console.error(`${ctx.p('info')}Stopped at --max-pages. Use --cursor to continue.`);
              console.error(`${ctx.p('info')}Next cursor: ${nextCursor}`);
            }
            for (const user of allUsers) {
              console.log(`@${user.username} (${user.name})`);
              if (user.description) {
                console.log(`  ${user.description.slice(0, 100)}${user.description.length > 100 ? '...' : ''}`);
              }
              if (user.followersCount !== undefined) {
                console.log(`  ${ctx.p('info')}${user.followersCount.toLocaleString()} followers`);
              }
              console.log('──────────────────────────────────────────────────');
            }
          }
        } else {
          // Single page fetch
          const result = await client.getFollowing(userId, count, cmdOpts.cursor);

          if (result.success && result.users) {
            if (cmdOpts.json) {
              if (usePagination) {
                ctx.printJson(
                  { users: result.users, nextCursor: result.nextCursor ?? null },
                  { nextCursor: result.nextCursor ?? null, pagesFetched: 1 },
                );
              } else {
                ctx.printJson(result.users, { pagesFetched: 1 });
              }
            } else {
              if (result.users.length === 0) {
                console.log('No users found.');
              } else {
                for (const user of result.users) {
                  console.log(`@${user.username} (${user.name})`);
                  if (user.description) {
                    console.log(`  ${user.description.slice(0, 100)}${user.description.length > 100 ? '...' : ''}`);
                  }
                  if (user.followersCount !== undefined) {
                    console.log(`  ${ctx.p('info')}${user.followersCount.toLocaleString()} followers`);
                  }
                  console.log('──────────────────────────────────────────────────');
                }
                if (result.nextCursor) {
                  console.error(`${ctx.p('info')}Next cursor: ${result.nextCursor}`);
                }
              }
            }
          } else {
            ctx.fail(`Failed to fetch following: ${result.error}`);
          }
        }
      },
    );

  program
    .command('followers')
    .description('Get users that follow you (or another user)')
    .option('--user <handle>', 'Handle to get followers for, e.g. @nasa (defaults to current user)')
    .option('-n, --count <number>', 'Number of users to fetch per page', '20')
    .option('--cursor <cursor>', 'Cursor for pagination (from previous response)')
    .option('--all', 'Fetch all users (paginate automatically)')
    .option('--max-pages <number>', 'Stop after N pages when using --all')
    .option('--json', 'Output as JSON')
    .action(
      async (cmdOpts: {
        user?: string;
        count?: string;
        cursor?: string;
        all?: boolean;
        maxPages?: string;
        json?: boolean;
      }) => {
        const opts = program.opts();
        const timeoutMs = ctx.resolveTimeoutFromOptions(opts);
        const count = Number.parseInt(cmdOpts.count || '20', 10);
        const maxPages = cmdOpts.maxPages ? Number.parseInt(cmdOpts.maxPages, 10) : undefined;

        const usePagination = cmdOpts.all || cmdOpts.cursor;
        if (maxPages !== undefined && !cmdOpts.all) {
          ctx.fail(`--max-pages requires --all.`);
        }
        if (maxPages !== undefined && (!Number.isFinite(maxPages) || maxPages <= 0)) {
          ctx.fail(`Invalid --max-pages. Expected a positive integer.`);
        }

        let screenName: string | null = null;
        if (cmdOpts.user !== undefined) {
          if (NUMERIC_ID_REGEX.test(cmdOpts.user.trim())) {
            ctx.fail(`followers --user takes a handle (e.g. @nasa), not a numeric user ID.`);
          }
          screenName = normalizeHandle(cmdOpts.user);
          if (!screenName) {
            ctx.fail(`Invalid --user handle. Expected something like @nasa (letters, digits, underscore; max 15).`);
          }
        }

        const { cookies, warnings } = await ctx.resolveCredentialsFromOptions(opts);

        for (const warning of warnings) {
          console.error(`${ctx.p('warn')}${warning}`);
        }

        if (!cookies.authToken || !cookies.ct0) {
          ctx.fail(`Missing required credentials`);
        }

        const client = new TwitterClient({ cookies, timeoutMs });

        if (!screenName) {
          const currentUser = await client.getCurrentUser();
          if (!currentUser.success || !currentUser.user?.username) {
            ctx.fail(`Failed to get current user: ${currentUser.error || 'Unknown error'}`);
          }
          screenName = currentUser.user.username;
        }

        if (cmdOpts.all) {
          // Fetch all pages
          const allUsers: TwitterUser[] = [];
          const seen = new Set<string>();
          let cursor: string | undefined = cmdOpts.cursor;
          let pageNum = 0;
          let nextCursor: string | undefined;

          while (true) {
            pageNum++;
            if (!cmdOpts.json) {
              console.error(`${ctx.p('info')}Fetching page ${pageNum}...`);
            }

            const result = await client.getFollowers(screenName, count, cursor);

            if (!result.success || !result.users) {
              ctx.fail(`Failed to fetch followers: ${result.error}`);
            }

            let added = 0;
            for (const user of result.users) {
              if (!seen.has(user.id)) {
                seen.add(user.id);
                allUsers.push(user);
                added += 1;
              }
            }

            const pageCursor = result.nextCursor;
            if (!pageCursor || result.users.length === 0 || added === 0 || pageCursor === cursor) {
              nextCursor = undefined;
              break;
            }

            if (maxPages && pageNum >= maxPages) {
              nextCursor = pageCursor;
              break;
            }

            cursor = pageCursor;

            // Rate limit: wait between pages to avoid overwhelming the API
            await new Promise((resolve) => setTimeout(resolve, 1000));
          }

          if (cmdOpts.json) {
            ctx.printJson(
              { users: allUsers, nextCursor: nextCursor ?? null },
              { nextCursor: nextCursor ?? null, pagesFetched: pageNum },
            );
          } else {
            console.error(`${ctx.p('info')}Total: ${allUsers.length} users`);
            if (nextCursor) {
              console.error(`${ctx.p('info')}Stopped at --max-pages. Use --cursor to continue.`);
              console.error(`${ctx.p('info')}Next cursor: ${nextCursor}`);
            }
            for (const user of allUsers) {
              console.log(`@${user.username} (${user.name})`);
              if (user.description) {
                console.log(`  ${user.description.slice(0, 100)}${user.description.length > 100 ? '...' : ''}`);
              }
              if (user.followersCount !== undefined) {
                console.log(`  ${ctx.p('info')}${user.followersCount.toLocaleString()} followers`);
              }
              console.log('──────────────────────────────────────────────────');
            }
          }
        } else {
          // Single page fetch
          const result = await client.getFollowers(screenName, count, cmdOpts.cursor);

          if (result.success && result.users) {
            if (cmdOpts.json) {
              if (usePagination) {
                ctx.printJson(
                  { users: result.users, nextCursor: result.nextCursor ?? null },
                  { nextCursor: result.nextCursor ?? null, pagesFetched: 1 },
                );
              } else {
                ctx.printJson(result.users, { pagesFetched: 1 });
              }
            } else {
              if (result.users.length === 0) {
                console.log('No users found.');
              } else {
                for (const user of result.users) {
                  console.log(`@${user.username} (${user.name})`);
                  if (user.description) {
                    console.log(`  ${user.description.slice(0, 100)}${user.description.length > 100 ? '...' : ''}`);
                  }
                  if (user.followersCount !== undefined) {
                    console.log(`  ${ctx.p('info')}${user.followersCount.toLocaleString()} followers`);
                  }
                  console.log('──────────────────────────────────────────────────');
                }
                if (result.nextCursor) {
                  console.error(`${ctx.p('info')}Next cursor: ${result.nextCursor}`);
                }
              }
            }
          } else {
            ctx.fail(`Failed to fetch followers: ${result.error}`);
          }
        }
      },
    );

  program
    .command('likes')
    .description('Get your liked tweets')
    .option('-n, --count <number>', 'Number of likes to fetch', '20')
    .option('--all', 'Fetch all likes (paged)')
    .option('--max-pages <number>', 'Stop after N pages when using --all')
    .option('--cursor <string>', 'Resume pagination from a cursor')
    .option('--json', 'Output as JSON')
    .option('--json-full', 'Output as JSON with full raw API response in _raw field')
    .action(
      async (cmdOpts: {
        count?: string;
        json?: boolean;
        jsonFull?: boolean;
        all?: boolean;
        maxPages?: string;
        cursor?: string;
      }) => {
        const opts = program.opts();
        const timeoutMs = ctx.resolveTimeoutFromOptions(opts);
        const quoteDepth = ctx.resolveQuoteDepthFromOptions(opts);
        const count = Number.parseInt(cmdOpts.count || '20', 10);
        const maxPages = cmdOpts.maxPages ? Number.parseInt(cmdOpts.maxPages, 10) : undefined;

        const { cookies, warnings } = await ctx.resolveCredentialsFromOptions(opts);

        for (const warning of warnings) {
          console.error(`${ctx.p('warn')}${warning}`);
        }

        if (!cookies.authToken || !cookies.ct0) {
          ctx.fail(`Missing required credentials`);
        }

        const usePagination = cmdOpts.all || cmdOpts.cursor;
        if (maxPages !== undefined && !usePagination) {
          ctx.fail(`--max-pages requires --all or --cursor.`);
        }
        if (!usePagination && (!Number.isFinite(count) || count <= 0)) {
          ctx.fail(`Invalid --count. Expected a positive integer.`);
        }
        if (maxPages !== undefined && (!Number.isFinite(maxPages) || maxPages <= 0)) {
          ctx.fail(`Invalid --max-pages. Expected a positive integer.`);
        }

        const client = new TwitterClient({ cookies, timeoutMs, quoteDepth });
        const includeRaw = cmdOpts.jsonFull ?? false;
        const timelineOptions = { includeRaw };
        const paginationOptions = { includeRaw, maxPages, cursor: cmdOpts.cursor };
        const result = usePagination
          ? await client.getAllLikes(paginationOptions)
          : await client.getLikes(count, timelineOptions);

        if (result.success) {
          const isJson = Boolean(cmdOpts.json || cmdOpts.jsonFull);
          ctx.printTweetsResult(result, {
            json: isJson,
            usePagination: Boolean(usePagination),
            emptyMessage: 'No liked tweets found.',
          });
        } else {
          ctx.failWithTweets(`Failed to fetch likes: ${result.error}`, result, {
            usePagination: Boolean(usePagination),
          });
        }
      },
    );

  program
    .command('whoami')
    .description('Show which Twitter account the current credentials belong to')
    .option('--json', 'Output as a stable JSON envelope')
    .action(async () => {
      const opts = program.opts();
      const timeoutMs = ctx.resolveTimeoutFromOptions(opts);
      const quoteDepth = ctx.resolveQuoteDepthFromOptions(opts);

      const { cookies, warnings } = await ctx.resolveCredentialsFromOptions(opts);

      for (const warning of warnings) {
        console.error(`${ctx.p('warn')}${warning}`);
      }

      if (!cookies.authToken || !cookies.ct0) {
        ctx.fail(`Missing required credentials`);
      }

      if (cookies.source) {
        console.error(`${ctx.l('source')}${cookies.source}`);
      }

      const client = new TwitterClient({ cookies, timeoutMs, quoteDepth });
      const result = await client.getCurrentUser({ fresh: true });

      const credentialSource = cookies.source ?? 'env/auto-detected cookies';

      if (result.success && result.user) {
        if (ctx.isJson()) {
          ctx.printJson({
            user: result.user,
            engine: 'graphql',
            credentialSource,
          });
          return;
        }
        console.log(`${ctx.l('user')}@${result.user.username} (${result.user.name})`);
        console.log(`${ctx.l('userId')}${result.user.id}`);
        console.log(`${ctx.l('engine')}graphql`);
        console.log(`${ctx.l('credentials')}${credentialSource}`);
      } else {
        ctx.fail(`Failed to determine current user: ${result.error ?? 'Unknown error'}`);
      }
    });
}
