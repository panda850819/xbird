import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fxEmbedRetryBudgetMs, shouldFallBackToFxEmbed } from '../src/cli/fxembed-fallback.js';
import type { CliContext } from '../src/cli/shared.js';
import { registerReadCommands } from '../src/commands/read.js';
import { registerUserTweetsCommand } from '../src/commands/user-tweets.js';
import type { CliErrorCode, CliResultMeta } from '../src/lib/cli-contract.js';
import { exitCodeForError } from '../src/lib/cli-contract.js';
import { FXEMBED_DEFAULT_RETRY_BUDGET_MS, FxEmbedClient } from '../src/lib/fxembed-client.js';
import { TwitterClient } from '../src/lib/twitter-client.js';
import type { TweetData } from '../src/lib/twitter-client-types.js';

const LOCKED =
  'Authorization: Denied by access control: To protect our users from spam and other malicious activity, this account is temporarily locked.';
const RATE_LIMITED = 'HTTP 429; Retry-After: 60: Rate limit exceeded';
const NOT_FOUND = 'Tweet not found in response';

const tweet = (id: string): TweetData => ({ id, text: `t${id}`, author: { username: 'a', name: 'A' } });

type Captured = {
  json: Array<{ data: unknown; meta?: CliResultMeta }>;
  failures: string[];
  codes: Array<CliErrorCode | undefined>;
  stderr: string[];
};

function createContext(captured: Captured, cookies = { authToken: 'auth', ct0: 'ct0' }): CliContext {
  return {
    resolveTimeoutFromOptions: () => undefined,
    resolveQuoteDepthFromOptions: () => 1,
    extractTweetId: (input: string) => input,
    resolveCredentialsFromOptions: async () => ({
      cookies: { ...cookies, cookieHeader: 'auth_token=auth; ct0=ct0' },
      warnings: [],
    }),
    p: (kind: string) => `[${kind}] `,
    colors: { command: (t: string) => t, muted: (t: string) => t, section: (t: string) => t },
    printJson: (data: unknown, meta?: CliResultMeta) => captured.json.push({ data, meta }),
    printTweets: () => undefined,
    printTweetsResult: (
      result: { tweets?: TweetData[] },
      opts: { json: boolean; meta?: CliResultMeta; usePagination: boolean },
    ) => {
      if (opts.json) {
        captured.json.push({ data: result.tweets, meta: opts.meta });
      }
    },
    fail: (message: string, options: { code?: CliErrorCode; meta?: CliResultMeta } = {}): never => {
      captured.failures.push(message);
      captured.codes.push(options.code);
      return process.exit(exitCodeForError(message, options.code));
    },
    failWithTweets: (
      message: string,
      result: { tweets?: TweetData[] },
      options: { code?: CliErrorCode } = {},
    ): never => {
      const code = (result.tweets?.length ?? 0) > 0 ? 'PARTIAL_RESULT' : options.code;
      captured.failures.push(message);
      captured.codes.push(code);
      return process.exit(exitCodeForError(message, code));
    },
  } as unknown as CliContext;
}

async function run(args: string[], captured: Captured, cookies?: { authToken: string; ct0: string }) {
  const program = new Command();
  const ctx = createContext(captured, cookies);
  registerReadCommands(program, ctx);
  registerUserTweetsCommand(program, ctx);
  await program.parseAsync(['node', 'xbird', ...args]);
}

describe('shouldFallBackToFxEmbed', () => {
  it('switches only for auth or rate-limit failures', () => {
    expect(shouldFallBackToFxEmbed(LOCKED)).toBe(true);
    expect(shouldFallBackToFxEmbed(RATE_LIMITED)).toBe(true);
    expect(shouldFallBackToFxEmbed('Missing required credentials')).toBe(true);
    expect(shouldFallBackToFxEmbed(NOT_FOUND)).toBe(false);
    expect(shouldFallBackToFxEmbed('HTTP 500: upstream')).toBe(false);
    expect(shouldFallBackToFxEmbed('HTTP 404')).toBe(false);
    expect(shouldFallBackToFxEmbed(undefined)).toBe(false);
  });
});

describe('FxEmbed read fallback', () => {
  let captured: Captured;

  beforeEach(() => {
    captured = { json: [], failures: [], codes: [], stderr: [] };
    vi.spyOn(console, 'error').mockImplementation((line: string) => {
      captured.stderr.push(line);
    });
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit ${code}`);
    }) as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('read: X success never calls FxEmbed and reports source x', async () => {
    vi.spyOn(TwitterClient.prototype, 'getTweet').mockResolvedValue({ success: true, tweet: tweet('1') });
    const fx = vi.spyOn(FxEmbedClient.prototype, 'getTweet');

    await run(['read', '1', '--json'], captured);

    expect(fx).not.toHaveBeenCalled();
    expect(captured.json).toEqual([{ data: tweet('1'), meta: { source: 'x' } }]);
  });

  it.each([
    ['AUTHENTICATION_REQUIRED', LOCKED],
    ['RATE_LIMITED', RATE_LIMITED],
  ])('read: X %s switches to FxEmbed with source fxembed', async (_code, error) => {
    vi.spyOn(TwitterClient.prototype, 'getTweet').mockResolvedValue({ success: false, error });
    const fx = vi.spyOn(FxEmbedClient.prototype, 'getTweet').mockResolvedValue({ success: true, tweet: tweet('1') });

    await run(['read', '1', '--json'], captured);

    expect(fx).toHaveBeenCalledWith('1');
    expect(captured.json).toEqual([{ data: tweet('1'), meta: { source: 'fxembed' } }]);
    expect(captured.stderr.join('\n')).toContain('falling back to FxEmbed');
  });

  it('read: other X errors do not switch', async () => {
    vi.spyOn(TwitterClient.prototype, 'getTweet').mockResolvedValue({ success: false, error: NOT_FOUND });
    const fx = vi.spyOn(FxEmbedClient.prototype, 'getTweet');

    await expect(run(['read', '1', '--json'], captured)).rejects.toThrow('exit 1');

    expect(fx).not.toHaveBeenCalled();
    expect(captured.failures).toEqual([`Failed to read tweet: ${NOT_FOUND}`]);
  });

  it('read: XBIRD_FXEMBED=0 keeps the X error', async () => {
    vi.stubEnv('XBIRD_FXEMBED', '0');
    vi.spyOn(TwitterClient.prototype, 'getTweet').mockResolvedValue({ success: false, error: LOCKED });
    const fx = vi.spyOn(FxEmbedClient.prototype, 'getTweet');

    await expect(run(['read', '1', '--json'], captured)).rejects.toThrow('exit 3');

    expect(fx).not.toHaveBeenCalled();
  });

  it('read: no cookies goes straight to FxEmbed', async () => {
    const x = vi.spyOn(TwitterClient.prototype, 'getTweet');
    vi.spyOn(FxEmbedClient.prototype, 'getTweet').mockResolvedValue({ success: true, tweet: tweet('1') });

    await run(['read', '1', '--json'], captured, { authToken: '', ct0: '' });

    expect(x).not.toHaveBeenCalled();
    expect(captured.json[0]?.meta).toEqual({ source: 'fxembed' });
  });

  it('read: no cookies with the fallback off still fails on credentials', async () => {
    vi.stubEnv('XBIRD_FXEMBED', '0');
    const fx = vi.spyOn(FxEmbedClient.prototype, 'getTweet');

    await expect(run(['read', '1'], captured, { authToken: '', ct0: '' })).rejects.toThrow('exit 3');

    expect(fx).not.toHaveBeenCalled();
    expect(captured.failures).toEqual(['Missing required credentials']);
  });

  it('read: a failed fallback reports both errors and keeps the X exit code', async () => {
    vi.spyOn(TwitterClient.prototype, 'getTweet').mockResolvedValue({ success: false, error: LOCKED });
    vi.spyOn(FxEmbedClient.prototype, 'getTweet').mockResolvedValue({ success: false, error: 'FxEmbed: HTTP 503' });

    await expect(run(['read', '1'], captured)).rejects.toThrow('exit 3');

    expect(captured.failures[0]).toContain(LOCKED);
    expect(captured.failures[0]).toContain('FxEmbed fallback failed: FxEmbed: HTTP 503');
  });

  it('read: human output names the source on stderr', async () => {
    vi.spyOn(TwitterClient.prototype, 'getTweet').mockResolvedValue({ success: false, error: LOCKED });
    vi.spyOn(FxEmbedClient.prototype, 'getTweet').mockResolvedValue({ success: true, tweet: tweet('1') });
    const program = new Command();
    const ctx = createContext(captured);
    (ctx as unknown as { getOutput: () => object }).getOutput = () => ({ plain: true, emoji: false, color: false });
    registerReadCommands(program, ctx);

    await program.parseAsync(['node', 'xbird', 'read', '1']);

    expect(captured.stderr).toContain('[info] Source: FxEmbed (public, no login)');
  });

  it('user-tweets: a locked lookup switches to the FxEmbed timeline', async () => {
    vi.spyOn(TwitterClient.prototype, 'getUserIdByUsername').mockResolvedValue({ success: false, error: LOCKED });
    const xTimeline = vi.spyOn(TwitterClient.prototype, 'getUserTweetsPaged');
    const fx = vi
      .spyOn(FxEmbedClient.prototype, 'getUserTweets')
      .mockResolvedValue({ success: true, tweets: [tweet('1'), tweet('2')] });

    await run(['user-tweets', '@a', '-n', '5', '--json'], captured);

    expect(xTimeline).not.toHaveBeenCalled();
    expect(fx).toHaveBeenCalledWith('a', 5, { maxPages: undefined, cursor: undefined, pageDelayMs: 1000 });
    expect(captured.json).toEqual([{ data: [tweet('1'), tweet('2')], meta: { source: 'fxembed' } }]);
  });

  it('user-tweets: a rate-limited timeline page switches too', async () => {
    vi.spyOn(TwitterClient.prototype, 'getUserIdByUsername').mockResolvedValue({
      success: true,
      userId: '42',
      username: 'a',
    });
    vi.spyOn(TwitterClient.prototype, 'getUserTweetsPaged').mockResolvedValue({ success: false, error: RATE_LIMITED });
    vi.spyOn(FxEmbedClient.prototype, 'getUserTweets').mockResolvedValue({ success: true, tweets: [tweet('1')] });

    await run(['user-tweets', 'a', '--json'], captured);

    expect(captured.json[0]?.meta).toEqual({ source: 'fxembed' });
  });

  it('user-tweets: X success reports source x without touching FxEmbed', async () => {
    vi.spyOn(TwitterClient.prototype, 'getUserIdByUsername').mockResolvedValue({
      success: true,
      userId: '42',
      username: 'a',
    });
    vi.spyOn(TwitterClient.prototype, 'getUserTweetsPaged').mockResolvedValue({ success: true, tweets: [tweet('1')] });
    const fx = vi.spyOn(FxEmbedClient.prototype, 'getUserTweets');

    await run(['user-tweets', 'a', '--json'], captured);

    expect(fx).not.toHaveBeenCalled();
    expect(captured.json[0]?.meta).toEqual({ source: 'x' });
  });

  it('thread and replies: locked X switches to the FxEmbed conversation', async () => {
    vi.spyOn(TwitterClient.prototype, 'getThread').mockResolvedValue({ success: false, error: LOCKED });
    vi.spyOn(TwitterClient.prototype, 'getRepliesPaged').mockResolvedValue({ success: false, error: RATE_LIMITED });
    const fxThread = vi
      .spyOn(FxEmbedClient.prototype, 'getThread')
      .mockResolvedValue({ success: true, tweets: [tweet('1')] });
    const fxReplies = vi
      .spyOn(FxEmbedClient.prototype, 'getReplies')
      .mockResolvedValue({ success: true, tweets: [tweet('2')], nextCursor: 'next' });

    await run(['thread', '1', '--json'], captured);
    await run(['replies', '1', '--max-pages', '2', '--json'], captured);

    expect(fxThread).toHaveBeenCalledWith('1', {});
    expect(fxReplies).toHaveBeenCalledWith('1', { maxPages: 2, cursor: undefined, pageDelayMs: 1000 });
    expect(captured.json.map((entry) => entry.meta)).toEqual([{ source: 'fxembed' }, { source: 'fxembed' }]);
  });

  it('thread: X success never calls FxEmbed', async () => {
    vi.spyOn(TwitterClient.prototype, 'getThread').mockResolvedValue({ success: true, tweets: [tweet('1')] });
    const fx = vi.spyOn(FxEmbedClient.prototype, 'getThread');

    await run(['thread', '1', '--json'], captured);

    expect(fx).not.toHaveBeenCalled();
    expect(captured.json[0]?.meta).toEqual({ source: 'x' });
  });
  type Failing = 'read' | 'user-tweets' | 'thread' | 'replies';

  function failXAndFxEmbed(command: Failing, xError: string, fxError: string) {
    const fxFailure = { success: false as const, error: fxError };
    switch (command) {
      case 'read':
        vi.spyOn(TwitterClient.prototype, 'getTweet').mockResolvedValue({ success: false, error: xError });
        vi.spyOn(FxEmbedClient.prototype, 'getTweet').mockResolvedValue(fxFailure);
        return ['read', '1', '--json'];
      case 'user-tweets':
        vi.spyOn(TwitterClient.prototype, 'getUserIdByUsername').mockResolvedValue({ success: false, error: xError });
        vi.spyOn(FxEmbedClient.prototype, 'getUserTweets').mockResolvedValue(fxFailure);
        return ['user-tweets', 'a', '--json'];
      case 'thread':
        vi.spyOn(TwitterClient.prototype, 'getThread').mockResolvedValue({ success: false, error: xError });
        vi.spyOn(FxEmbedClient.prototype, 'getThread').mockResolvedValue(fxFailure);
        return ['thread', '1', '--json'];
      case 'replies':
        vi.spyOn(TwitterClient.prototype, 'getReplies').mockResolvedValue({ success: false, error: xError });
        vi.spyOn(FxEmbedClient.prototype, 'getReplies').mockResolvedValue(fxFailure);
        return ['replies', '1', '--json'];
    }
  }

  const COMMANDS: Failing[] = ['read', 'user-tweets', 'thread', 'replies'];

  it.each(COMMANDS)('%s: X auth + FxEmbed 429 keeps AUTHENTICATION_REQUIRED (exit 3)', async (command) => {
    const args = failXAndFxEmbed(command, LOCKED, 'FxEmbed: HTTP 429');

    await expect(run(args, captured)).rejects.toThrow('exit 3');

    expect(captured.codes).toEqual(['AUTHENTICATION_REQUIRED']);
    expect(captured.failures[0]).toContain(`${LOCKED}; FxEmbed fallback failed: FxEmbed: HTTP 429`);
  });

  it.each(COMMANDS)('%s: X 429 + FxEmbed 500 keeps RATE_LIMITED (exit 6)', async (command) => {
    const args = failXAndFxEmbed(command, RATE_LIMITED, 'FxEmbed: HTTP 500');

    await expect(run(args, captured)).rejects.toThrow('exit 6');

    expect(captured.codes).toEqual(['RATE_LIMITED']);
    expect(captured.failures[0]).toContain('FxEmbed fallback failed: FxEmbed: HTTP 500');
  });

  it.each([
    'read',
    'user-tweets',
    'thread',
  ])('%s: no cookies + FxEmbed 429 reports AUTHENTICATION_REQUIRED (exit 3)', async (command) => {
    const args = failXAndFxEmbed(command as Failing, LOCKED, 'FxEmbed: HTTP 429');

    await expect(run(args, captured, { authToken: '', ct0: '' })).rejects.toThrow('exit 3');

    expect(captured.codes).toEqual(['AUTHENTICATION_REQUIRED']);
    expect(captured.failures[0]).toContain('Missing required credentials; FxEmbed fallback failed: FxEmbed: HTTP 429');
  });

  it.each(['..', '.', '', 'abc1'])('read/thread: id %j never reaches FxEmbed and keeps the X error', async (id) => {
    vi.spyOn(TwitterClient.prototype, 'getTweet').mockResolvedValue({ success: false, error: LOCKED });
    vi.spyOn(TwitterClient.prototype, 'getThread').mockResolvedValue({ success: false, error: LOCKED });
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const fxTweet = vi.spyOn(FxEmbedClient.prototype, 'getTweet');
    const fxThread = vi.spyOn(FxEmbedClient.prototype, 'getThread');

    await expect(run(['read', id, '--json'], captured)).rejects.toThrow('exit 3');
    await expect(run(['thread', id, '--json'], captured)).rejects.toThrow('exit 3');
    await expect(run(['read', id, '--json'], captured, { authToken: '', ct0: '' })).rejects.toThrow('exit 3');

    expect(fxTweet).not.toHaveBeenCalled();
    expect(fxThread).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(captured.failures).toEqual([
      `Failed to read tweet: ${LOCKED}`,
      `Failed to fetch thread: ${LOCKED}`,
      'Missing required credentials',
    ]);
  });

  it('user-tweets: XBIRD_FXEMBED_RETRY_MS=0 gives up after one statuses request', async () => {
    vi.stubEnv('XBIRD_FXEMBED_RETRY_MS', '0');
    const fetchSpy = vi.fn(async () => new Response('', { status: 500 }));
    vi.stubGlobal('fetch', fetchSpy);

    await expect(run(['user-tweets', 'a', '--json'], captured, { authToken: '', ct0: '' })).rejects.toThrow('exit 3');

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(captured.failures[0]).toContain('FxEmbed fallback failed: FxEmbed: HTTP 500');
  });
});

describe('fxEmbedRetryBudgetMs', () => {
  it('reads XBIRD_FXEMBED_RETRY_MS and keeps the default for anything else', () => {
    expect(fxEmbedRetryBudgetMs({})).toBe(FXEMBED_DEFAULT_RETRY_BUDGET_MS);
    expect(fxEmbedRetryBudgetMs({ XBIRD_FXEMBED_RETRY_MS: '5000' })).toBe(5000);
    expect(fxEmbedRetryBudgetMs({ XBIRD_FXEMBED_RETRY_MS: '0' })).toBe(0);
    expect(fxEmbedRetryBudgetMs({ XBIRD_FXEMBED_RETRY_MS: '-1' })).toBe(FXEMBED_DEFAULT_RETRY_BUDGET_MS);
    expect(fxEmbedRetryBudgetMs({ XBIRD_FXEMBED_RETRY_MS: 'soon' })).toBe(FXEMBED_DEFAULT_RETRY_BUDGET_MS);
  });
});
