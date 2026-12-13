import { type CliErrorCode, classifyCliError, type ReadSource } from '../lib/cli-contract.js';
import { FXEMBED_DEFAULT_RETRY_BUDGET_MS, FxEmbedClient, isFxEmbedTweetId } from '../lib/fxembed-client.js';
import type { CliContext } from './shared.js';

export const MISSING_CREDENTIALS = 'Missing required credentials';
const NON_NEGATIVE_INTEGER = /^\d+$/;

/** `XBIRD_FXEMBED=0` turns the public FxEmbed read fallback off. */
export function isFxEmbedFallbackEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.XBIRD_FXEMBED !== '0';
}

/** `XBIRD_FXEMBED_RETRY_MS` caps the total statuses backoff; anything but a non-negative integer keeps the default. */
export function fxEmbedRetryBudgetMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.XBIRD_FXEMBED_RETRY_MS?.trim() ?? '';
  return NON_NEGATIVE_INTEGER.test(raw) ? Number.parseInt(raw, 10) : FXEMBED_DEFAULT_RETRY_BUDGET_MS;
}

export function createFxEmbedClient(options: { timeoutMs?: number; quoteDepth?: number }): FxEmbedClient {
  return new FxEmbedClient({ ...options, retryBudgetMs: fxEmbedRetryBudgetMs() });
}

/** The fallback is on, and for tweet reads the id is one FxEmbed can be asked about. */
export function canFallBackToFxEmbed(tweetId?: string): boolean {
  return isFxEmbedFallbackEnabled() && (tweetId === undefined || isFxEmbedTweetId(tweetId));
}

/** Only a locked/logged-out account or a rate limit hands a read over to FxEmbed. */
export function shouldFallBackToFxEmbed(xError: string | undefined): boolean {
  if (!xError) {
    return false;
  }
  const { code } = classifyCliError(xError);
  return code === 'AUTHENTICATION_REQUIRED' || code === 'RATE_LIMITED';
}

type ReadResult = { success: boolean; error?: string };

/**
 * Run a read against X and, when X refuses for auth/rate-limit reasons (or
 * no cookies exist), against FxEmbed. Returns the result plus its source.
 * A failed fallback keeps the X error first in the message and returns the
 * X error's `code`, which callers pass to `fail` so the exit code is X's.
 */
export async function readWithFxEmbedFallback<R extends ReadResult>(opts: {
  ctx: CliContext;
  hasCredentials: boolean;
  enabled: boolean;
  json: boolean;
  fromX: () => Promise<R>;
  fromFxEmbed: () => Promise<R>;
}): Promise<{ result: R; source: ReadSource; code?: CliErrorCode }> {
  const { ctx } = opts;
  let xError = MISSING_CREDENTIALS;
  if (opts.hasCredentials) {
    const result = await opts.fromX();
    if (result.success || !opts.enabled || !shouldFallBackToFxEmbed(result.error)) {
      announceSource(ctx, 'x', opts.json, result.success);
      return { result, source: 'x' };
    }
    xError = result.error ?? xError;
  } else if (!opts.enabled) {
    ctx.fail(MISSING_CREDENTIALS);
  }

  console.error(`${ctx.p('warn')}X read unavailable (${xError}); falling back to FxEmbed.`);
  const result = await opts.fromFxEmbed();
  announceSource(ctx, 'fxembed', opts.json, result.success);
  if (result.success) {
    return { result, source: 'fxembed' };
  }
  return {
    result: { ...result, error: `${xError}; FxEmbed fallback failed: ${result.error}` },
    source: 'fxembed',
    code: classifyCliError(xError).code,
  };
}

function announceSource(ctx: CliContext, source: ReadSource, json: boolean, success: boolean): void {
  if (json || !success) {
    return;
  }
  const label = source === 'x' ? 'X (logged-in GraphQL)' : 'FxEmbed (public, no login)';
  console.error(`${ctx.p('info')}Source: ${label}`);
}
