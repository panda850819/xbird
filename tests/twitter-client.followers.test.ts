import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TwitterClient } from '../src/lib/twitter-client.js';
import { validCookies } from './twitter-client-fixtures.js';

const originalFetch = global.fetch;

afterEach(() => {
  global.fetch = originalFetch;
  vi.restoreAllMocks();
});

const userEntry = (id: string, screenName: string, wrapInVisibility = false) => {
  const user = {
    __typename: 'User',
    rest_id: id,
    core: { name: `Name ${id}`, screen_name: screenName },
    avatar: { image_url: `https://example.com/${id}.jpg` },
    profile_bio: { description: `bio-${id}` },
    verification: { is_blue_verified: id === '1' },
    privacy: { protected: false },
  };
  return {
    entry_id: `user-${id}`,
    sort_index: '1',
    content: {
      __typename: 'TimelineTimelineItem',
      content: {
        __typename: 'TimelineUser',
        user_results: {
          rest_id: id,
          result: wrapInVisibility ? { __typename: 'UserWithVisibilityResults', user } : user,
        },
      },
    },
  };
};

const cursorEntry = (cursorType: 'Bottom' | 'Top', value: string) => ({
  entry_id: `cursor-${cursorType.toLowerCase()}-0`,
  content: { __typename: 'TimelineTimelineCursor', cursor_type: cursorType, value },
});

const timeline = (id: string, entries: unknown[]) => ({
  id,
  timeline: {
    id,
    instructions: [
      { __typename: 'TimelineClearCache' },
      { __typename: 'TimelineAddEntries', entries },
      { __typename: 'TimelineTerminateTimeline' },
    ],
  },
});

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });

describe('TwitterClient getFollowers', () => {
  let mockFetch: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    mockFetch = vi.fn();
    global.fetch = mockFetch as unknown as typeof fetch;
  });

  const requestOf = (call: number) => {
    const url = new URL(String(mockFetch.mock.calls[call][0]));
    return { path: url.pathname, variables: JSON.parse(url.searchParams.get('variables') as string) };
  };

  it('fetches the first page by screen name and returns a composite cursor', async () => {
    mockFetch.mockResolvedValueOnce(
      ok({
        data: {
          user_result_by_screen_name: {
            result: {
              followers_timeline: timeline('TL1', [
                cursorEntry('Top', '-1|top'),
                userEntry('1', 'alpha'),
                userEntry('2', 'beta', true),
                cursorEntry('Bottom', '0|bottom1'),
              ]),
            },
          },
        },
      }),
    );

    const client = new TwitterClient({ cookies: validCookies });
    const result = await client.getFollowers('nasa', 20);

    expect(result).toEqual({
      success: true,
      users: [
        {
          id: '1',
          username: 'alpha',
          name: 'Name 1',
          description: 'bio-1',
          isBlueVerified: true,
          profileImageUrl: 'https://example.com/1.jpg',
        },
        {
          id: '2',
          username: 'beta',
          name: 'Name 2',
          description: 'bio-2',
          isBlueVerified: false,
          profileImageUrl: 'https://example.com/2.jpg',
        },
      ],
      nextCursor: 'TL1:0|bottom1',
    });

    const { path, variables } = requestOf(0);
    expect(path).toBe('/i/api/graphql/GiHMXSqwRCO_44xgE_VZww/followersQuery');
    expect(variables.screenName).toBe('nasa');
    expect(variables.count).toBe(20);
    expect(variables.__relay_internal__pv__timelineuserbioautotranslationrelayprovider).toBe(false);
  });

  it('fetches the next page by timeline id and bottom cursor', async () => {
    mockFetch.mockResolvedValueOnce(
      ok({ data: { timeline: timeline('TL1', [userEntry('3', 'gamma'), cursorEntry('Bottom', '0|bottom2')]) } }),
    );

    const client = new TwitterClient({ cookies: validCookies });
    const result = await client.getFollowers('nasa', 20, 'TL1:0|bottom1');

    expect(result.success).toBe(true);
    expect(result.users?.map((u) => u.username)).toEqual(['gamma']);
    expect(result.nextCursor).toBe('TL1:0|bottom2');

    const { path, variables } = requestOf(0);
    expect(path).toBe('/i/api/graphql/RxN79tmBzl_syiit0utIBw/genericTimelineQuery');
    expect(variables).toMatchObject({ timelineId: 'TL1', cursor: '0|bottom1', count: 20 });
    expect(variables.__relay_internal__pv__xclientsfeaturesappviewerisloggedinrelayprovider).toBe(false);
  });

  it('rejects a cursor without a timeline id and sends no request', async () => {
    const client = new TwitterClient({ cookies: validCookies });
    const result = await client.getFollowers('nasa', 20, 'legacy-cursor');

    expect(result.success).toBe(false);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('surfaces HTTP errors', async () => {
    mockFetch.mockResolvedValueOnce({ ok: false, status: 422, text: async () => 'must be defined' });

    const client = new TwitterClient({ cookies: validCookies });
    const result = await client.getFollowers('nasa', 20);

    expect(result.success).toBe(false);
    expect(result.error).toContain('HTTP 422');
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('surfaces GraphQL errors in a 200 response', async () => {
    mockFetch.mockResolvedValueOnce(ok({ errors: [{ message: 'bad' }] }));

    const client = new TwitterClient({ cookies: validCookies });
    const result = await client.getFollowers('nasa', 20);

    expect(result).toEqual({ success: false, error: 'bad' });
  });

  it('returns zero users and no cursor for an unknown user', async () => {
    mockFetch.mockResolvedValueOnce(ok({ data: { user_result_by_screen_name: {} } }));

    const client = new TwitterClient({ cookies: validCookies });
    const result = await client.getFollowers('nobody_here', 20);

    expect(result).toEqual({ success: true, users: [], nextCursor: undefined });
  });
});
