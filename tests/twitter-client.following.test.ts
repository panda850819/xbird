import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TwitterClient } from '../src/lib/twitter-client.js';
import { validCookies } from './twitter-client-fixtures.js';

const originalFetch = global.fetch;

afterEach(() => {
  global.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe('TwitterClient following', () => {
  let mockFetch: ReturnType<typeof vi.fn>;

  const makeUserResult = (id: string, username: string, name = username) => ({
    __typename: 'User',
    rest_id: id,
    is_blue_verified: true,
    legacy: {
      screen_name: username,
      name,
      description: `bio-${id}`,
      followers_count: 10,
      friends_count: 5,
      profile_image_url_https: `https://example.com/${id}.jpg`,
      created_at: '2024-01-01T00:00:00Z',
    },
  });

  beforeEach(() => {
    mockFetch = vi.fn();
    global.fetch = mockFetch as unknown as typeof fetch;
  });

  it('fetches following users and filters invalid entries', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        data: {
          user: {
            result: {
              timeline: {
                timeline: {
                  instructions: [
                    {
                      type: 'TimelineAddEntries',
                      entries: [
                        {
                          content: {
                            itemContent: {
                              user_results: {
                                result: makeUserResult('1', 'alpha', 'Alpha'),
                              },
                            },
                          },
                        },
                        {
                          content: {
                            itemContent: {
                              user_results: {
                                result: { __typename: 'User', rest_id: '2' },
                              },
                            },
                          },
                        },
                        {
                          content: {
                            itemContent: {
                              user_results: {
                                result: { __typename: 'TimelineUser' },
                              },
                            },
                          },
                        },
                      ],
                    },
                  ],
                },
              },
            },
          },
        },
      }),
    });

    const client = new TwitterClient({ cookies: validCookies });
    const clientPrivate = client as unknown as TwitterClient & { getFollowingQueryIds: () => Promise<string[]> };
    clientPrivate.getFollowingQueryIds = async () => ['test'];

    const result = await client.getFollowing('123', 2);

    expect(result.success).toBe(true);
    expect(result.users?.length).toBe(1);
    expect(result.users?.[0].username).toBe('alpha');
    expect(result.users?.[0].followersCount).toBe(10);
    expect(result.users?.[0].followingCount).toBe(5);
    expect(result.users?.[0].isBlueVerified).toBe(true);
    expect(result.users?.[0].profileImageUrl).toBe('https://example.com/1.jpg');
    expect(result.users?.[0].createdAt).toBe('2024-01-01T00:00:00Z');
    const [url] = mockFetch.mock.calls[0];
    expect(String(url)).toContain('/Following?');
  });

  it('refreshes query IDs after 404s', async () => {
    mockFetch.mockResolvedValueOnce({ ok: false, status: 404, text: async () => 'nope' }).mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        data: {
          user: {
            result: {
              timeline: {
                timeline: {
                  instructions: [
                    {
                      entries: [
                        {
                          content: {
                            itemContent: {
                              user_results: {
                                result: makeUserResult('1', 'alpha', 'Alpha'),
                              },
                            },
                          },
                        },
                      ],
                    },
                  ],
                },
              },
            },
          },
        },
      }),
    });

    const client = new TwitterClient({ cookies: validCookies });
    const clientPrivate = client as unknown as TwitterClient & {
      getFollowingQueryIds: () => Promise<string[]>;
      refreshQueryIds: () => Promise<void>;
    };
    clientPrivate.getFollowingQueryIds = async () => ['test'];
    let refreshed = false;
    clientPrivate.refreshQueryIds = async () => {
      refreshed = true;
    };

    const result = await client.getFollowing('123', 1);

    expect(refreshed).toBe(true);
    expect(result.success).toBe(true);
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('returns the GraphQL error after repeated Following 404s (no REST fallback)', async () => {
    mockFetch
      .mockResolvedValueOnce({ ok: false, status: 404, text: async () => 'nope' })
      .mockResolvedValueOnce({ ok: false, status: 404, text: async () => 'still nope' });

    const client = new TwitterClient({ cookies: validCookies });
    const clientPrivate = client as unknown as TwitterClient & { getFollowingQueryIds: () => Promise<string[]> };
    clientPrivate.getFollowingQueryIds = async () => ['test'];

    const result = await client.getFollowing('123', 1);

    expect(result.success).toBe(false);
    expect(result.error).toContain('HTTP 404');
    expect(mockFetch).toHaveBeenCalledTimes(2);
    for (const call of mockFetch.mock.calls) {
      expect(String(call[0])).toContain('/Following?');
    }
  });
});
