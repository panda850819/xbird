import { classifyCliError, type ReadSource } from '../lib/cli-contract.js';
import type { CliContext } from './shared.js';

export const MISSING_CREDENTIALS = 'Missing required credentials';

/** `XBIRD_FXEMBED=0` turns the public FxEmbed read fallback off. */
export function isFxEmbedFallbackEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.XBIRD_FXEMBED !== '0';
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
 * A failed fallback keeps the X error first so its code and exit code win.
 */
export async function readWithFxEmbedFallback<R extends ReadResult>(opts: {
  ctx: CliContext;
  hasCredentials: boolean;
  enabled: boolean;
  json: boolean;
  fromX: () => Promise<R>;
  fromFxEmbed: () => Promise<R>;
}): Promise<{ result: R; source: ReadSource }> {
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
  return { result: { ...result, error: `${xError}; FxEmbed fallback failed: ${result.error}` }, source: 'fxembed' };
}

function announceSource(ctx: CliContext, source: ReadSource, json: boolean, success: boolean): void {
  if (json || !success) {
    return;
  }
  const label = source === 'x' ? 'X (logged-in GraphQL)' : 'FxEmbed (public, no login)';
  console.error(`${ctx.p('info')}Source: ${label}`);
}
