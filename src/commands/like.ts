import type { Command } from 'commander';
import type { CliContext } from '../cli/shared.js';
import { stripLeadingAt, verifyExpectedAccount } from '../lib/account-safety.js';
import { TwitterClient } from '../lib/twitter-client.js';
import { checkMutationSafety } from '../lib/write-safety.js';

const LIKE_ACTIONS = {
  like: { description: 'Like tweets', verb: 'like', done: 'Liked' },
  unlike: { description: 'Remove likes from tweets', verb: 'unlike', done: 'Unliked' },
} as const;

type LikeAction = keyof typeof LIKE_ACTIONS;

export function registerLikeCommands(program: Command, ctx: CliContext): void {
  for (const action of Object.keys(LIKE_ACTIONS) as LikeAction[]) {
    registerLikeAction(program, ctx, action);
  }
}

function registerLikeAction(program: Command, ctx: CliContext, action: LikeAction): void {
  const { description, verb, done } = LIKE_ACTIONS[action];
  program
    .command(action)
    .description(description)
    .argument('<tweet-id-or-url...>', `Tweet IDs or URLs to ${verb}`)
    .option('--json', 'Output as a stable JSON envelope')
    .action(async (tweetIdOrUrls: string[]) => {
      const opts = program.opts();
      const safety = checkMutationSafety(opts);
      if (!safety.ok) {
        ctx.fail(safety.error);
      }
      const tweetIds = tweetIdOrUrls.map((input) => ctx.extractTweetId(input));
      if (safety.dryRun) {
        if (ctx.isJson()) {
          ctx.printJson({
            dryRun: true,
            action,
            tweetIds,
            ...(opts.expectUser ? { expectedUser: stripLeadingAt(String(opts.expectUser)) } : {}),
          });
          return;
        }
        for (const tweetId of tweetIds) {
          console.log(`${ctx.p('info')}Dry run: would ${verb} ${tweetId}`);
        }
        if (opts.expectUser) {
          console.log(`Expected account: @${stripLeadingAt(String(opts.expectUser))}`);
        }
        return;
      }
      const timeoutMs = ctx.resolveTimeoutFromOptions(opts);
      const { cookies, warnings } = await ctx.resolveCredentialsFromOptions(opts);
      for (const warning of warnings) {
        console.error(`${ctx.p('warn')}${warning}`);
      }
      if (!cookies.authToken || !cookies.ct0) {
        ctx.fail('Missing required credentials', { code: 'AUTHENTICATION_REQUIRED' });
      }

      const client = new TwitterClient({ cookies, timeoutMs });
      const account = await verifyExpectedAccount(client, opts.expectUser);
      if (!account.ok) {
        ctx.fail(account.error, { code: 'AUTHENTICATION_REQUIRED' });
      }
      const succeeded: string[] = [];
      const failed: Array<{ tweetId: string; error: string }> = [];

      for (const tweetId of tweetIds) {
        const result = await client[action](tweetId);
        if (result.success) {
          succeeded.push(tweetId);
          if (!ctx.isJson()) {
            console.log(`${ctx.p('ok')}${done} ${tweetId}`);
          }
        } else {
          failed.push({ tweetId, error: result.error });
          if (!ctx.isJson()) {
            console.error(`${ctx.p('err')}Failed to ${verb} ${tweetId}: ${result.error}`);
          }
        }
      }

      if (failed.length > 0) {
        ctx.fail(`One or more tweets could not be ${verb}d`, {
          code: succeeded.length > 0 ? 'PARTIAL_RESULT' : undefined,
          data: { succeeded, failed },
          meta: { partial: succeeded.length > 0 },
        });
      }
      if (ctx.isJson()) {
        ctx.printJson({ action, succeeded });
      }
    });
}
