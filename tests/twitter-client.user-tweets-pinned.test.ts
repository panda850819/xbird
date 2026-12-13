import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TwitterClient } from '../src/lib/twitter-client.js';
import { validCookies } from './twitter-client-fixtures.js';

const PINNED_ID = '2125619044640592189';
const fixtureUrl = new URL('./fixtures/user-tweets-pinned.json', import.meta.url);

// biome-ignore lint/suspicious/noExplicitAny: fixture is raw X GraphQL JSON.
type RawResponse = any;

const loadFixture = (): RawResponse => JSON.parse(readFileSync(fixtureUrl, 'utf8'));
const instructionsOf = (response: RawResponse) => response.data.user.result.timeline.timeline.instructions;
const addEntriesOf = (response: RawResponse) =>
  instructionsOf(response).find((instruction: { type: string }) => instruction.type === 'TimelineAddEntries').entries;
const pinEntryOf = (response: RawResponse) =>
  instructionsOf(response).find((instruction: { type: string }) => instruction.type === 'TimelinePinEntry').entry;

const ok = (body: RawResponse) => ({ ok: true, status: 200, json: async () => body });

const originalFetch = global.fetch;

describe('TwitterClient getUserTweets pinned post', () => {
  let mockFetch: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    mockFetch = vi.fn();
    global.fetch = mockFetch as unknown as typeof fetch;
  });

  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('includes the TimelinePinEntry post first and marks only it isPinned', async () => {
    mockFetch.mockResolvedValueOnce(ok(loadFixture()));

    const result = await new TwitterClient({ cookies: validCookies }).getUserTweets('1280854634938482688', 5);

    expect(result.success).toBe(true);
    expect(result.tweets?.map((t) => [t.id, t.isPinned])).toEqual([
      [PINNED_ID, true],
      ['2125567797656977783', undefined],
      ['2125561070404428270', undefined],
    ]);
    expect(result.tweets?.[0].text).toContain('New baby on the way');
    expect(result.tweets?.[0].author.username).toBe('mattpocockuk');
  });

  it('keeps a single pinned copy when the post also appears in the timeline entries', async () => {
    const response = loadFixture();
    addEntriesOf(response).unshift(structuredClone(pinEntryOf(response)));
    mockFetch.mockResolvedValueOnce(ok(response));

    const result = await new TwitterClient({ cookies: validCookies }).getUserTweets('1280854634938482688', 5);

    const pinnedCopies = result.tweets?.filter((t) => t.id === PINNED_ID) ?? [];
    expect(pinnedCopies).toHaveLength(1);
    expect(pinnedCopies[0].isPinned).toBe(true);
    expect(result.tweets).toHaveLength(3);
  });

  it('does not add the pinned post again on a later page', async () => {
    const page2 = loadFixture();
    const page2Entries = addEntriesOf(page2);
    page2Entries.splice(0, 2, structuredClone(pinEntryOf(page2)));
    page2Entries[0].entryId = 'tweet-2125000000000000001';
    page2Entries[0].content.itemContent.tweet_results.result.rest_id = '2125000000000000001';
    page2Entries.pop();
    mockFetch.mockResolvedValueOnce(ok(loadFixture())).mockResolvedValueOnce(ok(page2));

    const result = await new TwitterClient({ cookies: validCookies }).getUserTweetsPaged('1280854634938482688', 40, {
      maxPages: 2,
      pageDelayMs: 0,
    });

    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(result.tweets?.filter((t) => t.id === PINNED_ID)).toHaveLength(1);
    expect(result.tweets?.filter((t) => t.isPinned).map((t) => t.id)).toEqual([PINNED_ID]);
    expect(result.tweets?.at(-1)?.id).toBe('2125000000000000001');
  });

  it('returns only the pinned post at -n 1 and keeps the page cursor', async () => {
    mockFetch.mockResolvedValueOnce(ok(loadFixture()));

    const result = await new TwitterClient({ cookies: validCookies }).getUserTweets('1280854634938482688', 1);

    expect(result.tweets?.map((t) => [t.id, t.isPinned])).toEqual([[PINNED_ID, true]]);
    expect(result.nextCursor).toBe('DAABCgABG4Bottom');
  });

  it('returns the newest timeline post at -n 1 when there is no pin entry', async () => {
    const response = loadFixture();
    const instructions = instructionsOf(response);
    instructions.splice(
      instructions.findIndex((instruction: { type: string }) => instruction.type === 'TimelinePinEntry'),
      1,
    );
    mockFetch.mockResolvedValueOnce(ok(response));

    const result = await new TwitterClient({ cookies: validCookies }).getUserTweets('1280854634938482688', 1);

    expect(result.tweets?.map((t) => [t.id, t.isPinned])).toEqual([['2125567797656977783', undefined]]);
    expect(result.nextCursor).toBe('DAABCgABG4Bottom');
  });

  it('ignores the pin entry when resuming from a cursor', async () => {
    mockFetch.mockResolvedValueOnce(ok(loadFixture()));

    const result = await new TwitterClient({ cookies: validCookies }).getUserTweetsPaged('1280854634938482688', 5, {
      cursor: 'DAABCgABG4Bottom',
      pageDelayMs: 0,
    });

    expect(result.tweets?.some((t) => t.id === PINNED_ID || t.isPinned)).toBe(false);
  });
});
