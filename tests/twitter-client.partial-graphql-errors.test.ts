import { rm, writeFile } from 'node:fs/promises';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runtimeQueryIds } from '../src/lib/runtime-query-ids.js';
import { TwitterClient } from '../src/lib/twitter-client.js';
import { validCookies } from './twitter-client-fixtures.js';

vi.hoisted(() => {
  process.env.XBIRD_QUERY_IDS_CACHE = `${process.env.TMPDIR ?? '/tmp'}/xbird-partial-errors-test-${process.pid}.json`;
});

const originalFetch = global.fetch;

afterAll(async () => {
  await rm(runtimeQueryIds.cachePath, { force: true });
});

afterEach(() => {
  global.fetch = originalFetch;
  vi.restoreAllMocks();
});

const fieldErrors = [
  {
    message: 'DecodeException: banner media missing',
    path: ['data', 'user', 'result', 'legacy', 'profile_banner_url'],
  },
];

const tweetEntry = {
  content: {
    itemContent: {
      tweet_results: {
        result: {
          __typename: 'Tweet',
          rest_id: '42',
          legacy: {
            full_text: 'still here',
            created_at: 'Mon Jan 06 00:00:00 +0000 2025',
            reply_count: 0,
            retweet_count: 0,
            favorite_count: 0,
            conversation_id_str: '42',
          },
          core: { user_results: { result: { legacy: { screen_name: 'author', name: 'Author' } } } },
        },
      },
    },
  },
};

const tweetInstructions = [{ type: 'TimelineAddEntries', entries: [tweetEntry] }];

const userResult = {
  __typename: 'User',
  rest_id: '7',
  core: { name: 'Seven', screen_name: 'seven' },
  legacy: { screen_name: 'seven', name: 'Seven' },
};

const userInstructions = [
  {
    type: 'TimelineAddEntries',
    entries: [
      {
        entry_id: 'user-7',
        content: {
          __typename: 'TimelineTimelineItem',
          itemContent: { user_results: { result: userResult } },
          content: { __typename: 'TimelineUser', user_results: { rest_id: '7', result: userResult } },
        },
      },
    ],
  },
];

const newsInstructions = [
  {
    type: 'TimelineAddEntries',
    entries: [
      {
        entryId: 'trend-0',
        content: {
          items: [{ item: { itemContent: { name: 'Headline survives', social_context: { text: 'News' } } } }],
        },
      },
    ],
  },
];

type Read = {
  name: string;
  data: unknown;
  kept: Record<string, unknown>;
  run: (client: TwitterClient) => Promise<unknown>;
};

const stubQueryIds = (client: TwitterClient) => {
  const clientPrivate = client as unknown as Record<string, unknown>;
  clientPrivate.getListTimelineQueryIds = async () => ['test'];
  clientPrivate.getFollowingQueryIds = async () => ['test'];
  clientPrivate.refreshQueryIds = async () => {};
  return client;
};

const reads: Read[] = [
  {
    name: 'home',
    kept: { tweets: [{ id: '42' }] },
    data: { home: { home_timeline_urt: { instructions: tweetInstructions } } },
    run: (client) => client.getHomeTimeline(1),
  },
  {
    name: 'list timeline',
    kept: { tweets: [{ id: '42' }] },
    data: { list: { tweets_timeline: { timeline: { instructions: tweetInstructions } } } },
    run: (client) => client.getListTimeline('2129795030705434769', 1),
  },
  {
    name: 'search',
    kept: { tweets: [{ id: '42' }] },
    data: { search_by_raw_query: { search_timeline: { timeline: { instructions: tweetInstructions } } } },
    run: (client) => client.search('needle', 1),
  },
  {
    name: 'news',
    kept: { items: [{ headline: 'Headline survives' }] },
    data: { timeline: { timeline: { instructions: newsInstructions } } },
    run: (client) => client.getNews(1, { tabs: ['news'] }),
  },
  {
    name: 'following',
    kept: { users: [{ username: 'seven' }] },
    data: { user: { result: { timeline: { timeline: { instructions: userInstructions } } } } },
    run: (client) => client.getFollowing('123', 1),
  },
  {
    name: 'followers',
    kept: { users: [{ username: 'seven' }] },
    data: {
      user_result_by_screen_name: {
        result: { followers_timeline: { id: 'TL1', timeline: { id: 'TL1', instructions: userInstructions } } },
      },
    },
    run: (client) => client.getFollowers('nasa', 1),
  },
];

describe('GraphQL reads with field-level errors', () => {
  let mockFetch: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    await writeFile(
      runtimeQueryIds.cachePath,
      JSON.stringify({
        fetchedAt: new Date().toISOString(),
        ttlMs: 60_000,
        ids: {},
        discovery: { pages: [], bundles: [] },
        lastAttemptAt: new Date().toISOString(),
      }),
    );
    runtimeQueryIds.clearMemory();
    mockFetch = vi.fn();
    global.fetch = mockFetch as unknown as typeof fetch;
  });

  const respond = (body: unknown) =>
    mockFetch.mockResolvedValue({ ok: true, status: 200, json: async () => body, text: async () => '' });

  it.each(reads)('$name keeps the parsed page when X adds field errors', async ({ data, kept, run }) => {
    respond({ data, errors: fieldErrors });

    const result = await run(stubQueryIds(new TwitterClient({ cookies: validCookies })));

    expect(result).toMatchObject({ success: true, ...kept });
  });

  it.each(reads)('$name fails when X returns only errors', async ({ run }) => {
    respond({ errors: fieldErrors });

    const result = await run(stubQueryIds(new TwitterClient({ cookies: validCookies })));

    expect(result).toMatchObject({ success: false });
  });
});
