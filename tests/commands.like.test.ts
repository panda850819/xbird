import { Command } from 'commander';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CliContext } from '../src/cli/shared.js';
import { registerLikeCommands } from '../src/commands/like.js';
import { extractTweetId } from '../src/lib/extract-tweet-id.js';

const originalFetch = global.fetch;

afterEach(() => {
  global.fetch = originalFetch;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

function setup() {
  vi.stubEnv('XBIRD_DISABLE_LIVE_WRITES', '');
  const printed: unknown[] = [];
  const failures: Array<{ message: string; options: unknown }> = [];
  const program = new Command();
  program.option('--dry-run').option('--expect-user <handle>');
  const ctx = {
    resolveTimeoutFromOptions: () => undefined,
    resolveCredentialsFromOptions: async () => ({
      cookies: { authToken: 'auth', ct0: 'ct0', cookieHeader: 'auth_token=auth; ct0=ct0' },
      warnings: [],
    }),
    extractTweetId,
    isJson: () => true,
    printJson: (data: unknown) => printed.push(data),
    p: () => '',
    fail: (message: string, options: unknown) => {
      failures.push({ message, options });
      throw new Error(`fail: ${message}`);
    },
  } as unknown as CliContext;
  registerLikeCommands(program, ctx);
  return { program, printed, failures };
}

describe('like commands', () => {
  it('likes every tweet ID and URL given', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ data: { favorite_tweet: 'Done' } })));
    global.fetch = fetchMock as unknown as typeof fetch;
    const { program, printed } = setup();

    await program.parseAsync(['node', 'xbird', 'like', '111', 'https://x.com/someone/status/222', '--json']);

    expect(printed).toEqual([{ action: 'like', succeeded: ['111', '222'] }]);
    const sent = fetchMock.mock.calls.map(
      (call) => JSON.parse((call as unknown as [string, RequestInit])[1].body as string).variables.tweet_id,
    );
    expect(sent).toEqual(['111', '222']);
  });

  it('reports a partial result when X does not confirm one unlike', async () => {
    global.fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: { unfavorite_tweet: 'Done' } })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: {} }))) as unknown as typeof fetch;
    const { program, failures } = setup();

    await expect(program.parseAsync(['node', 'xbird', 'unlike', '111', '222', '--json'])).rejects.toThrow('fail:');

    expect(failures).toHaveLength(1);
    expect(failures[0]?.options).toMatchObject({
      code: 'PARTIAL_RESULT',
      data: { succeeded: ['111'], failed: [{ tweetId: '222' }] },
    });
  });

  it('dry run sends nothing and echoes the parsed IDs', async () => {
    const fetchMock = vi.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
    const { program, printed } = setup();

    await program.parseAsync([
      'node',
      'xbird',
      '--dry-run',
      '--expect-user',
      '@me',
      'like',
      'https://x.com/a/status/333',
      '444',
      '--json',
    ]);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(printed).toEqual([{ dryRun: true, action: 'like', tweetIds: ['333', '444'], expectedUser: 'me' }]);
  });
});
