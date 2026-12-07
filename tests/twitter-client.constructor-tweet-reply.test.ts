import { rm, writeFile } from 'node:fs/promises';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runtimeQueryIds } from '../src/lib/runtime-query-ids.js';
import { TwitterClient } from '../src/lib/twitter-client.js';
import { validCookies } from './twitter-client-fixtures.js';

vi.hoisted(() => {
  process.env.XBIRD_QUERY_IDS_CACHE = `${process.env.TMPDIR ?? '/tmp'}/xbird-create-tweet-test-${process.pid}.json`;
});

const originalFetch = global.fetch;

const writeQueryIdCache = async (cache: Record<string, unknown>) => {
  await writeFile(
    runtimeQueryIds.cachePath,
    JSON.stringify({
      fetchedAt: new Date().toISOString(),
      ttlMs: 60_000,
      ids: {},
      discovery: { pages: [], bundles: [] },
      ...cache,
    }),
  );
  runtimeQueryIds.clearMemory();
};

afterEach(async () => {
  global.fetch = originalFetch;
  vi.restoreAllMocks();
  await rm(runtimeQueryIds.cachePath, { force: true });
  runtimeQueryIds.clearMemory();
});

afterAll(async () => {
  await rm(runtimeQueryIds.cachePath, { force: true });
});

describe('TwitterClient constructor', () => {
  it('should throw if authToken is missing', () => {
    expect(
      () =>
        new TwitterClient({
          cookies: { authToken: null, ct0: 'test', cookieHeader: null, source: null },
        }),
    ).toThrow('Both authToken and ct0 cookies are required');
  });

  it('should throw if ct0 is missing', () => {
    expect(
      () =>
        new TwitterClient({
          cookies: { authToken: 'test', ct0: null, cookieHeader: null, source: null },
        }),
    ).toThrow('Both authToken and ct0 cookies are required');
  });

  it('should create client with valid cookies', () => {
    const client = new TwitterClient({ cookies: validCookies });
    expect(client).toBeInstanceOf(TwitterClient);
  });
});

const created = (restId: string) => ({
  ok: true,
  status: 200,
  json: async () => ({ data: { create_tweet: { tweet_results: { rest_id: restId, result: { rest_id: restId } } } } }),
});

describe('TwitterClient tweet', () => {
  let mockFetch: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    mockFetch = vi.fn();
    global.fetch = mockFetch;
  });

  const requestOf = (index: number) => {
    const [url, options] = mockFetch.mock.calls[index] as [string, { method: string; body: string }];
    return { path: new URL(url).pathname, method: options.method, body: JSON.parse(options.body) };
  };

  it('posts through the Relay CreateTweet mutation and returns the new tweet id', async () => {
    mockFetch.mockResolvedValueOnce(created('1234567890'));

    const client = new TwitterClient({ cookies: validCookies });
    const result = await client.tweet('Hello world!', ['111', '222']);

    expect(result).toEqual({ success: true, tweetId: '1234567890' });
    expect(mockFetch).toHaveBeenCalledTimes(1);
    const { path, method, body } = requestOf(0);
    expect(path).toBe('/i/api/graphql/k_VCwXXmI3UK310g-HTKLg/CreateTweet');
    expect(method).toBe('POST');
    expect(body.queryId).toBe('k_VCwXXmI3UK310g-HTKLg');
    expect(body.features).toBeUndefined();
    expect(body.variables).toMatchObject({
      tweet_text: 'Hello world!',
      media: {
        media_entities: [
          { media_id: '111', tagged_users: [] },
          { media_id: '222', tagged_users: [] },
        ],
        possibly_sensitive: false,
      },
      semantic_annotation_ids: [],
      __relay_internal__pv__xclientsfeaturesappviewerisloggedinrelayprovider: false,
    });
    expect(body.variables.reply).toBeUndefined();
  });

  it('treats an empty tweet_results as a failure and does not post again', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ data: { create_tweet: { tweet_results: {} } } }),
    });

    const client = new TwitterClient({ cookies: validCookies });
    const result = await client.tweet('Hello world!');

    expect(result.success).toBe(false);
    expect(result.error).toContain('empty create_tweet.tweet_results');
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('ignores a legacy CreateTweet id cached without Relay providers', async () => {
    await writeQueryIdCache({ ids: { CreateTweet: 'LEGACY' } });
    mockFetch.mockResolvedValueOnce(created('1'));

    const client = new TwitterClient({ cookies: validCookies });
    await client.tweet('Hello world!');

    expect(requestOf(0).path).toBe('/i/api/graphql/k_VCwXXmI3UK310g-HTKLg/CreateTweet');
  });

  it('re-discovers a stale CreateTweet id from the x-web bundles and posts once more', async () => {
    await writeQueryIdCache({
      fetchedAt: new Date(0).toISOString(),
      ids: { CreateTweet: 'STALE' },
      providers: { CreateTweet: ['__relay_internal__pv__old'] },
    });
    const assets: Record<string, string> = {
      'https://x.com/?lang=en': '<script src="https://abs.twimg.com/x-web/x-web/entry-client-abc.js">',
      'https://abs.twimg.com/x-web/x-web/entry-client-abc.js': 'import("./assets/op.js")',
      'https://abs.twimg.com/x-web/x-web/assets/op.js':
        'params:{id:`FRESH`,metadata:{},name:`CreateTweet`,operationKind:`mutation`,text:null,providedVariables:{__relay_internal__pv__new:E}}',
    };
    mockFetch.mockImplementation(async (url: string) => {
      if (url in assets) {
        return new Response(assets[url]);
      }
      if (url.includes('/STALE/')) {
        return { ok: false, status: 404, text: async () => '' };
      }
      if (url.includes('/FRESH/')) {
        return created('42');
      }
      return new Response('not found', { status: 404 });
    });

    const client = new TwitterClient({ cookies: validCookies });
    const result = await client.tweet('Hello world!');

    expect(result).toEqual({ success: true, tweetId: '42' });
    const posts = mockFetch.mock.calls.flatMap(([url], i) => (String(url).includes('/CreateTweet') ? [i] : []));
    expect(posts.map((i) => requestOf(i).path)).toEqual([
      '/i/api/graphql/STALE/CreateTweet',
      '/i/api/graphql/FRESH/CreateTweet',
    ]);
    const retried = requestOf(posts[1] as number).body.variables;
    expect(retried.__relay_internal__pv__new).toBe(false);
    expect(retried.__relay_internal__pv__old).toBeUndefined();
  });

  it('surfaces GraphQL errors with their codes', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ errors: [{ message: 'Status is a duplicate.', code: 187 }] }),
    });

    const client = new TwitterClient({ cookies: validCookies });
    const result = await client.tweet('Test');

    expect(result).toEqual({ success: false, error: 'Status is a duplicate. (187)' });
  });

  it('surfaces HTTP errors', async () => {
    mockFetch.mockResolvedValueOnce({ ok: false, status: 403, text: async () => 'Forbidden' });

    const client = new TwitterClient({ cookies: validCookies });
    const result = await client.tweet('Test');

    expect(result.success).toBe(false);
    expect(result.error).toContain('HTTP 403');
  });

  it('surfaces network errors', async () => {
    mockFetch.mockRejectedValueOnce(new Error('Network error'));

    const client = new TwitterClient({ cookies: validCookies });
    const result = await client.tweet('Test');

    expect(result).toEqual({ success: false, error: 'Network error' });
  });
});

describe('TwitterClient reply', () => {
  it('sends the reply target in the Relay variables', async () => {
    const mockFetch = vi.fn().mockResolvedValueOnce(created('9876543210'));
    global.fetch = mockFetch;

    const client = new TwitterClient({ cookies: validCookies });
    const result = await client.reply('This is a reply', '1234567890');

    expect(result).toEqual({ success: true, tweetId: '9876543210' });
    const body = JSON.parse((mockFetch.mock.calls[0] as [string, { body: string }])[1].body);
    expect(body.variables.tweet_text).toBe('This is a reply');
    expect(body.variables.reply).toEqual({ in_reply_to_tweet_id: '1234567890', exclude_reply_user_ids: [] });
  });
});
