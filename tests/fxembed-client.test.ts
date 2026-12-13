import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  FXEMBED_API_BASE,
  FXEMBED_DEFAULT_RETRY_BUDGET_MS,
  FXEMBED_STATUSES_RETRY_DELAYS_MS,
  FxEmbedClient,
  type FxEmbedStatus,
  fxEmbedRetryDelays,
  mapFxEmbedStatus,
  salvageFxEmbedStatuses,
} from '../src/lib/fxembed-client.js';

const fixture = (name: string): string => readFileSync(new URL(`./fixtures/fxembed/${name}`, import.meta.url), 'utf8');

const statusBody = fixture('status.json');
const page1Body = fixture('statuses-page1.json');
const page2Body = fixture('statuses-page2.json');
const conversationBody = fixture('conversation.json');

function jsonResponse(body: string, init: ResponseInit = {}): Response {
  return new Response(body, { status: 200, headers: { 'content-type': 'application/json' }, ...init });
}

/** A response whose stream delivers `body` and then dies, like a dropped connection. */
function brokenStreamResponse(body: string): Response {
  const bytes = new TextEncoder().encode(body);
  let pulls = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulls += 1;
      if (pulls === 1) {
        controller.enqueue(bytes);
        return;
      }
      controller.error(new Error('socket hang up'));
    },
  });
  return new Response(stream, { status: 200 });
}

function clientFor(routes: Record<string, () => Response>) {
  const calls: string[] = [];
  const fetchImpl = vi.fn(async (input: string) => {
    const url = input;
    calls.push(url);
    const path = url.slice(FXEMBED_API_BASE.length);
    const route = routes[path];
    if (!route) {
      return new Response('not found', { status: 404 });
    }
    return route();
  }) as unknown as typeof fetch;
  return { client: new FxEmbedClient({ fetchImpl, sleep: async () => undefined }), calls };
}

describe('mapFxEmbedStatus', () => {
  it('maps a real FxEmbed status, including its quote, onto TweetData', () => {
    const { status } = JSON.parse(statusBody) as { status: FxEmbedStatus };
    const tweet = mapFxEmbedStatus(status, 1);

    expect(tweet).toMatchObject({
      id: '2131687977688641734',
      author: { username: '0xTodd', name: '0xTodd' },
      authorId: '779201879913803776',
      createdAt: 'Sat Dec 12 09:49:53 +0000 2026',
      replyCount: 18,
      retweetCount: 0,
      likeCount: 16,
      inReplyToStatusId: undefined,
      media: undefined,
    });
    expect(tweet?.text).toContain('GPT 的人性又回来不少');
    expect(tweet?.quotedTweet).toMatchObject({ id: '2131633917119914050', author: { username: 'penny777' } });
    expect(tweet?.quotedTweet?.quotedTweet).toBeUndefined();
  });

  it('leaves fields FxEmbed does not expose explicitly undefined', () => {
    const { status } = JSON.parse(statusBody) as { status: FxEmbedStatus };
    const tweet = mapFxEmbedStatus(status, 0);

    expect(tweet).toHaveProperty('conversationId', undefined);
    expect(tweet).toHaveProperty('article', undefined);
    expect(tweet).not.toHaveProperty('_raw');
    expect(tweet?.quotedTweet).toBeUndefined();
  });

  it('maps photos, videos and gifs', () => {
    const tweet = mapFxEmbedStatus({
      id: '1',
      text: 'media',
      author: { screen_name: 'a' },
      media: {
        all: [
          { type: 'photo', url: 'https://pbs.twimg.com/p.jpg', width: 943, height: 784 },
          {
            type: 'video',
            url: 'https://video.twimg.com/v.mp4',
            thumbnail_url: 'https://pbs.twimg.com/v.jpg',
            width: 1280,
            height: 720,
            duration: 12.5,
          },
          { type: 'gif', url: 'https://video.twimg.com/g.mp4', thumbnail_url: 'https://pbs.twimg.com/g.jpg' },
          { type: 'unknown', url: 'https://example.com/x' },
        ],
      },
    });

    expect(tweet?.author.name).toBe('a');
    expect(tweet?.media).toEqual([
      { type: 'photo', url: 'https://pbs.twimg.com/p.jpg', width: 943, height: 784 },
      {
        type: 'video',
        url: 'https://pbs.twimg.com/v.jpg',
        videoUrl: 'https://video.twimg.com/v.mp4',
        width: 1280,
        height: 720,
        durationMs: 12500,
      },
      {
        type: 'animated_gif',
        url: 'https://pbs.twimg.com/g.jpg',
        videoUrl: 'https://video.twimg.com/g.mp4',
        width: undefined,
        height: undefined,
        durationMs: undefined,
      },
    ]);
  });

  it('rejects statuses without id, author or text', () => {
    expect(mapFxEmbedStatus({ text: 'x', author: { screen_name: 'a' } })).toBeUndefined();
    expect(mapFxEmbedStatus({ id: '1', text: 'x' })).toBeUndefined();
    expect(mapFxEmbedStatus({ id: '1', author: { screen_name: 'a' } })).toBeUndefined();
    expect(mapFxEmbedStatus(null)).toBeUndefined();
  });
});

describe('salvageFxEmbedStatuses', () => {
  it('keeps every complete status before the cut point', () => {
    const full = JSON.parse(page1Body) as { results: FxEmbedStatus[] };
    const cutInsideFourth = page1Body.indexOf(`"id": "${full.results[3]?.id}"`) + 10;

    const salvaged = salvageFxEmbedStatuses(page1Body.slice(0, cutInsideFourth));

    expect(salvaged.results.map((s) => s.id)).toEqual(full.results.slice(0, 3).map((s) => s.id));
    expect(salvaged.cursor).toBeUndefined();
  });

  it('handles braces and escaped quotes inside strings', () => {
    const text = '{"results":[{"id":"1","text":"a } \\" { b"},{"id":"2","text":"cut';
    expect(salvageFxEmbedStatuses(text).results).toEqual([{ id: '1', text: 'a } " { b' }]);
  });

  it('returns nothing when the results array never started', () => {
    expect(salvageFxEmbedStatuses('{"code":200,"res').results).toEqual([]);
  });
});

describe('FxEmbedClient', () => {
  it('reads one status', async () => {
    const { client, calls } = clientFor({ '/status/2131687977688641734': () => jsonResponse(statusBody) });

    const result = await client.getTweet('2131687977688641734');

    expect(result.success).toBe(true);
    expect(result.tweet?.id).toBe('2131687977688641734');
    expect(calls).toEqual([`${FXEMBED_API_BASE}/status/2131687977688641734`]);
  });

  it('reports HTTP and JSON errors with an FxEmbed prefix', async () => {
    const { client } = clientFor({ '/status/9': () => jsonResponse('<html>') });

    expect(await client.getTweet('404')).toEqual({ success: false, error: 'FxEmbed: HTTP 404' });
    expect(await client.getTweet('9')).toEqual({ success: false, error: 'FxEmbed: invalid JSON response' });
  });

  it('pages the profile timeline by cursor and stops at the limit', async () => {
    const { client, calls } = clientFor({
      '/profile/0xTodd/statuses?count=20': () => jsonResponse(page1Body),
      '/profile/0xTodd/statuses?count=20&cursor=CURSOR_PAGE_2': () => jsonResponse(page2Body),
    });

    const result = await client.getUserTweets('0xTodd', 15, { maxPages: 3 });

    expect(result.success).toBe(true);
    expect(result.tweets).toHaveLength(15);
    expect(result.nextCursor).toBeUndefined();
    expect(calls).toHaveLength(2);
    expect(new Set(result.tweets?.map((t) => t.id)).size).toBe(15);
  });

  it('returns the next cursor when maxPages stops early', async () => {
    const { client } = clientFor({ '/profile/0xTodd/statuses?count=20': () => jsonResponse(page1Body) });

    const result = await client.getUserTweets('0xTodd', 20);

    expect(result.success).toBe(true);
    expect(result.tweets).toHaveLength(10);
    expect(result.nextCursor).toBe('CURSOR_PAGE_2');
  });

  it('salvages a statuses page whose stream drops mid-body', async () => {
    const cut = page1Body.slice(0, Math.floor(page1Body.length / 2));
    const { client } = clientFor({ '/profile/0xTodd/statuses?count=20': () => brokenStreamResponse(cut) });

    const result = await client.getUserTweets('0xTodd', 20);

    expect(result.success).toBe(true);
    expect(result.tweets?.length).toBeGreaterThan(0);
    expect(result.tweets?.length).toBeLessThan(10);
    expect(result.nextCursor).toBeUndefined();
  });

  it('salvages a body shorter than its Content-Length', async () => {
    const cut = page1Body.slice(0, Math.floor(page1Body.length / 2));
    const { client } = clientFor({
      '/profile/0xTodd/statuses?count=20': () =>
        jsonResponse(cut, { headers: { 'content-length': String(Buffer.byteLength(page1Body)) } }),
    });

    const result = await client.getUserTweets('0xTodd', 20);

    expect(result.success).toBe(true);
    expect(result.tweets?.length).toBeGreaterThan(0);
  });

  it('fails a truncated page that holds no complete status', async () => {
    const { client } = clientFor({
      '/profile/0xTodd/statuses?count=20': () => brokenStreamResponse('{"code":200,"results":[{"id":"1'),
    });

    expect(await client.getUserTweets('0xTodd', 20)).toMatchObject({
      success: false,
      error: 'FxEmbed: truncated statuses response with no complete items',
    });
  });

  it('keeps earlier pages when a later page fails', async () => {
    const { client } = clientFor({ '/profile/0xTodd/statuses?count=20': () => jsonResponse(page1Body) });

    const result = await client.getUserTweets('0xTodd', 40, { maxPages: 2 });

    expect(result.success).toBe(false);
    expect(result.tweets).toHaveLength(10);
    expect(result.nextCursor).toBe('CURSOR_PAGE_2');
  });

  it('retries statuses 404/5xx bursts with backoff, then succeeds', async () => {
    const replies = [new Response('', { status: 404 }), new Response('', { status: 500 }), jsonResponse(page1Body)];
    const sleeps: number[] = [];
    const fetchImpl = vi.fn(
      async () => replies.shift() ?? new Response('', { status: 500 }),
    ) as unknown as typeof fetch;
    const client = new FxEmbedClient({ fetchImpl, sleep: async (ms) => void sleeps.push(ms) });

    const result = await client.getUserTweets('0xTodd', 5);

    expect(result.success).toBe(true);
    expect(result.tweets).toHaveLength(5);
    expect(sleeps).toEqual(FXEMBED_STATUSES_RETRY_DELAYS_MS.slice(0, 2));
  });

  it('gives up after the last statuses retry and does not retry client errors', async () => {
    const { client, calls } = clientFor({});
    expect(await client.getUserTweets('gone', 5)).toMatchObject({ success: false, error: 'FxEmbed: HTTP 404' });
    expect(calls).toHaveLength(FXEMBED_STATUSES_RETRY_DELAYS_MS.length + 1);

    const { client: badRequest, calls: badCalls } = clientFor({
      '/profile/x/statuses?count=20': () => new Response('', { status: 400 }),
    });
    expect(await badRequest.getUserTweets('x', 5)).toMatchObject({ success: false, error: 'FxEmbed: HTTP 400' });
    expect(badCalls).toHaveLength(1);
  });

  it('builds a thread from the conversation, oldest first and deduplicated', async () => {
    const { client } = clientFor({ '/conversation/2131687977688641734': () => jsonResponse(conversationBody) });

    const result = await client.getThread('2131687977688641734');

    expect(result.success).toBe(true);
    expect(result.tweets?.map((t) => t.id)).toEqual([
      '2131687977688641734',
      '2131689890631110987',
      '2131690234933059784',
      '2131754669966082389',
      '2131762650585739690',
      '2131849845619241120',
    ]);
  });

  it('returns only direct replies', async () => {
    const { client } = clientFor({ '/conversation/2131687977688641734': () => jsonResponse(conversationBody) });

    const result = await client.getReplies('2131687977688641734');

    expect(result.tweets?.map((t) => t.id)).toEqual([
      '2131849845619241120',
      '2131754669966082389',
      '2131690234933059784',
      '2131689890631110987',
    ]);
    expect(result.tweets?.every((t) => t.inReplyToStatusId === '2131687977688641734')).toBe(true);
  });

  it('passes a conversation cursor through', async () => {
    const { client, calls } = clientFor({ '/conversation/1?cursor=abc': () => jsonResponse(conversationBody) });

    await client.getReplies('1', { cursor: 'abc' });

    expect(calls).toEqual([`${FXEMBED_API_BASE}/conversation/1?cursor=abc`]);
  });

  it('turns network errors into failures', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('ECONNRESET');
    }) as unknown as typeof fetch;
    const client = new FxEmbedClient({ fetchImpl });

    expect(await client.getThread('1')).toEqual({ success: false, error: 'FxEmbed: ECONNRESET', tweets: undefined });
  });
});

describe('fxEmbedRetryDelays', () => {
  it('cuts the backoff schedule to the budget', () => {
    expect(fxEmbedRetryDelays(FXEMBED_DEFAULT_RETRY_BUDGET_MS)).toEqual(FXEMBED_STATUSES_RETRY_DELAYS_MS);
    expect(FXEMBED_DEFAULT_RETRY_BUDGET_MS).toBe(41_000);
    expect(fxEmbedRetryDelays(10_000)).toEqual([3_000, 6_000, 1_000]);
    expect(fxEmbedRetryDelays(0)).toEqual([]);
    expect(fxEmbedRetryDelays(1_000_000)).toEqual(FXEMBED_STATUSES_RETRY_DELAYS_MS);
  });

  it('FxEmbedClient waits only within retryBudgetMs', async () => {
    const sleeps: number[] = [];
    const fetchImpl = vi.fn(async () => new Response('', { status: 500 })) as unknown as typeof fetch;
    const client = new FxEmbedClient({ fetchImpl, retryBudgetMs: 10_000, sleep: async (ms) => void sleeps.push(ms) });

    expect(await client.getUserTweets('a', 5)).toMatchObject({ success: false, error: 'FxEmbed: HTTP 500' });
    expect(sleeps).toEqual([3_000, 6_000, 1_000]);
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });
});

describe('FxEmbedClient tweet id guard', () => {
  it.each(['..', '.', '', 'abc1', '1/../2'])('rejects %j without a request', async (id) => {
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    const client = new FxEmbedClient({ fetchImpl, sleep: async () => undefined });

    for (const result of [await client.getTweet(id), await client.getThread(id), await client.getReplies(id)]) {
      expect(result).toMatchObject({ success: false, error: `FxEmbed: invalid tweet id ${JSON.stringify(id)}` });
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
