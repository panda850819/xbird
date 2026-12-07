import { afterEach, describe, expect, it, vi } from 'vitest';
import { TwitterClient } from '../src/lib/twitter-client.js';
import { validCookies } from './twitter-client-fixtures.js';

const originalFetch = global.fetch;

afterEach(() => {
  global.fetch = originalFetch;
  vi.restoreAllMocks();
});

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function mockFetch(...responses: Response[]) {
  const fetchMock = vi.fn();
  for (const response of responses) {
    fetchMock.mockResolvedValueOnce(response);
  }
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

describe('TwitterClient like/unlike', () => {
  it('likes a tweet through FavoriteTweet with tweet_id', async () => {
    const fetchMock = mockFetch(jsonResponse({ data: { favorite_tweet: 'Done' } }));
    const client = new TwitterClient({ cookies: validCookies });

    expect(await client.like('2129828357986775246')).toEqual({ success: true });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url.endsWith('/FavoriteTweet')).toBe(true);
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string).variables).toEqual({ tweet_id: '2129828357986775246' });
  });

  it('unlikes a tweet through UnfavoriteTweet with tweet_id', async () => {
    const fetchMock = mockFetch(jsonResponse({ data: { unfavorite_tweet: 'Done' } }));
    const client = new TwitterClient({ cookies: validCookies });

    expect(await client.unlike('42')).toEqual({ success: true });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url.endsWith('/UnfavoriteTweet')).toBe(true);
    expect(JSON.parse(init.body as string).variables).toEqual({ tweet_id: '42' });
  });

  it('treats a repeat like (error 139) as already liked', async () => {
    mockFetch(
      jsonResponse({
        data: {},
        errors: [{ code: 139, message: 'Authorization: Actor (uid: 1) has already favorited tweet (tweetId: 42)' }],
      }),
    );
    const client = new TwitterClient({ cookies: validCookies });

    expect(await client.like('42')).toEqual({ success: true });
  });

  it('fails when X answers 200 without confirming the like', async () => {
    mockFetch(jsonResponse({ data: {} }));
    const client = new TwitterClient({ cookies: validCookies });

    const result = await client.like('42');
    expect(result.success).toBe(false);
  });

  it('fails with the X error message for a missing tweet', async () => {
    mockFetch(
      jsonResponse({
        data: {},
        errors: [{ code: 144, message: "_Missing: Tweet record for tweetId: '1' not found" }],
      }),
    );
    const client = new TwitterClient({ cookies: validCookies });

    expect(await client.like('1')).toEqual({
      success: false,
      error: "_Missing: Tweet record for tweetId: '1' not found",
    });
  });

  it('retries once after a 404 on the query ID', async () => {
    const fetchMock = mockFetch(new Response('', { status: 404 }), jsonResponse({ data: { favorite_tweet: 'Done' } }));
    const client = new TwitterClient({ cookies: validCookies });

    expect(await client.like('42')).toEqual({ success: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('reports HTTP errors', async () => {
    mockFetch(new Response('rate limited', { status: 429 }));
    const client = new TwitterClient({ cookies: validCookies });

    const result = await client.unlike('42');
    expect(result).toEqual({ success: false, error: 'HTTP 429: rate limited' });
  });
});
