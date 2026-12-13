import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CliContext } from '../src/cli/shared.js';
import { registerUserTweetsCommand } from '../src/commands/user-tweets.js';
import type { CliResultMeta } from '../src/lib/cli-contract.js';
import { exitCodeForError } from '../src/lib/cli-contract.js';
import { FXEMBED_API_BASE } from '../src/lib/fxembed-client.js';
import { TwitterClient } from '../src/lib/twitter-client.js';
import type { TweetData } from '../src/lib/twitter-client-types.js';
import {
  filterUserTweets,
  isRetweet,
  judgeCompleteness,
  parseSince,
  reachedSince,
} from '../src/lib/user-tweets-window.js';

const HANDLE = 'alice';
const SINCE = '2026-12-10T00:00:00Z';
const SINCE_MS = Date.parse(SINCE);
const X_CURSOR = /"cursor":"([^"]+)"/;

/** One timeline post; `rtOf` makes it a repost of that author's post dated `rtAt`. */
type Post = { id: string; at: string; replyTo?: string; rtOf?: string; rtAt?: string };

const PIN_OLD: Post = { id: '100', at: '2026-11-01T08:00:00Z' };
const PAGE1: Post[] = [
  { id: '210', at: '2026-12-12T08:00:00Z' },
  { id: '209', at: '2026-12-11T09:00:00Z', rtOf: 'bob', rtAt: '2026-11-05T00:00:00Z' },
  { id: '208', at: '2026-12-11T08:00:00Z', replyTo: '999' },
  { id: '207', at: '2026-12-10T12:00:00Z' },
];
const PAGE2: Post[] = [
  { id: '206', at: '2026-12-10T06:00:00Z' },
  { id: '205', at: '2026-12-09T08:00:00Z' },
  { id: '204', at: '2026-12-08T08:00:00Z' },
];
const PAGE3: Post[] = [{ id: '203', at: '2026-12-07T08:00:00Z' }];

/** X's created_at format, e.g. `Wed Nov 25 12:30:28 +0000 2026`. */
function xDate(iso: string): string {
  const d = new Date(iso);
  const day = d.toUTCString().slice(0, 3);
  const [, date, month, year, time] = d.toUTCString().split(' ');
  return `${day} ${month} ${date} ${time} +0000 ${year}`;
}

const xTweetResult = (post: Post) => ({
  __typename: 'Tweet',
  rest_id: post.id,
  core: { user_results: { result: { rest_id: '1', legacy: { screen_name: HANDLE, name: 'Alice' } } } },
  legacy: {
    full_text: post.rtOf ? `RT @${post.rtOf}: original ${post.id}` : `post ${post.id}`,
    created_at: xDate(post.at),
    conversation_id_str: post.replyTo ?? post.id,
    ...(post.replyTo ? { in_reply_to_status_id_str: post.replyTo } : {}),
  },
});

const xEntry = (post: Post) => ({
  entryId: `tweet-${post.id}`,
  content: {
    entryType: 'TimelineTimelineItem',
    itemContent: { itemType: 'TimelineTweet', tweet_results: { result: xTweetResult(post) } },
  },
});

function xPage(posts: Post[], cursor: string | undefined, pin?: Post) {
  const entries: unknown[] = posts.map(xEntry);
  if (cursor) {
    entries.push({ entryId: `cursor-bottom-${cursor}`, content: { cursorType: 'Bottom', value: cursor } });
  }
  const instructions: unknown[] = [];
  if (pin) {
    instructions.push({ type: 'TimelinePinEntry', entry: xEntry(pin) });
  }
  instructions.push({ type: 'TimelineAddEntries', entries });
  return { data: { user: { result: { timeline: { timeline: { instructions } } } } } };
}

const fxStatus = (post: Post) => ({
  id: post.rtOf ? `9${post.id}` : post.id,
  text: `post ${post.id}`,
  author: { id: post.rtOf ? '2' : '1', screen_name: post.rtOf ?? HANDLE, name: post.rtOf ?? 'Alice' },
  created_at: xDate(post.rtOf ? (post.rtAt ?? post.at) : post.at),
  replying_to: post.replyTo ? { screen_name: 'carol', status: post.replyTo } : null,
});

const fxPage = (posts: Post[], cursor: string | undefined, pin?: Post) =>
  JSON.stringify({
    code: 200,
    results: [...(pin ? [pin] : []), ...posts].map(fxStatus),
    cursor: { bottom: cursor ?? null },
  });

type Timeline = { pin?: Post; pages: Array<{ posts: Post[]; cursor?: string }> };

const DEFAULT_TIMELINE: Timeline = {
  pin: PIN_OLD,
  pages: [
    { posts: PAGE1, cursor: 'P2' },
    { posts: PAGE2, cursor: 'P3' },
    { posts: PAGE3, cursor: 'P4' },
  ],
};

/** Routes X UserTweets and FxEmbed statuses requests to `timeline`, counting pages served per source. */
function stubFetch(timeline: Timeline) {
  const served = { x: 0, fxembed: 0 };
  const pageFor = (cursor: string | null) =>
    cursor === null ? 0 : timeline.pages.findIndex((_, i) => timeline.pages[i - 1]?.cursor === cursor);
  const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith(FXEMBED_API_BASE)) {
      const index = pageFor(new URL(url).searchParams.get('cursor'));
      const page = timeline.pages[index];
      served.fxembed += 1;
      return new Response(fxPage(page.posts, page.cursor, index === 0 ? timeline.pin : undefined), { status: 200 });
    }
    const request = decodeURIComponent(url) + (typeof init?.body === 'string' ? init.body : '');
    const cursor = X_CURSOR.exec(request)?.[1] ?? null;
    const index = pageFor(cursor);
    const page = timeline.pages[index];
    served.x += 1;
    const body = xPage(page.posts, page.cursor, index === 0 ? timeline.pin : undefined);
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  });
  vi.stubGlobal('fetch', fetchMock);
  return served;
}

type Printed = { ids: string[]; nextCursor?: string; meta?: CliResultMeta; usePagination: boolean };

function createContext(printed: Printed[], hasCookies: boolean): CliContext {
  const cookies = hasCookies ? { authToken: 'auth', ct0: 'ct0' } : { authToken: '', ct0: '' };
  return {
    resolveTimeoutFromOptions: () => undefined,
    resolveQuoteDepthFromOptions: () => 1,
    resolveCredentialsFromOptions: async () => ({
      cookies: { ...cookies, cookieHeader: 'auth_token=auth; ct0=ct0' },
      warnings: [],
    }),
    p: (kind: string) => `[${kind}] `,
    colors: { command: (t: string) => t, muted: (t: string) => t, section: (t: string) => t },
    printTweetsResult: (
      result: { tweets?: TweetData[]; nextCursor?: string },
      opts: { meta?: CliResultMeta; usePagination: boolean },
    ) => {
      printed.push({
        ids: (result.tweets ?? []).map((t) => t.id),
        nextCursor: result.nextCursor,
        meta: opts.meta,
        usePagination: opts.usePagination,
      });
    },
    fail: (message: string, options: { code?: Parameters<typeof exitCodeForError>[1] } = {}): never =>
      process.exit(exitCodeForError(message, options.code)),
    failWithTweets: (message: string): never => process.exit(exitCodeForError(message)),
  } as unknown as CliContext;
}

async function runUserTweets(args: string[], source: 'x' | 'fxembed'): Promise<Printed> {
  const printed: Printed[] = [];
  const program = new Command();
  registerUserTweetsCommand(program, createContext(printed, source === 'x'));
  await program.parseAsync(['node', 'xbird', 'user-tweets', HANDLE, '--delay', '0', '--json', ...args]);
  expect(printed).toHaveLength(1);
  return printed[0];
}

const post = (id: string, at: string, extra: Partial<TweetData> = {}): TweetData => ({
  id,
  text: `post ${id}`,
  author: { username: HANDLE, name: 'Alice' },
  createdAt: at,
  ...extra,
});

describe('parseSince', () => {
  const now = Date.parse('2026-12-13T00:00:00Z');

  it.each([
    ['2026-12-10T00:00:00Z', SINCE_MS],
    ['2026-12-10', SINCE_MS],
    ['1796860800', SINCE_MS],
    ['1796860800000', SINCE_MS],
    ['24h', now - 86_400_000],
    ['7d', now - 7 * 86_400_000],
    ['30m', now - 1_800_000],
  ])('reads %s', (raw, expected) => {
    expect(parseSince(raw, now)).toEqual({ ok: true, ms: expected });
  });

  it.each(['yesterday', '', '24x', '12/10/2026'])('rejects %j', (raw) => {
    expect(parseSince(raw, now)).toMatchObject({ ok: false });
  });
});

describe('user-tweets window rules', () => {
  it('treats RT @ text and another author as reposts, case-insensitively on the handle', () => {
    expect(isRetweet(post('1', SINCE, { text: 'RT @bob: hi' }), HANDLE)).toBe(true);
    expect(isRetweet(post('1', SINCE, { author: { username: 'bob', name: 'Bob' } }), HANDLE)).toBe(true);
    expect(isRetweet(post('1', SINCE), 'ALICE')).toBe(false);
  });

  it('drops posts without a parseable date once --since is set', () => {
    const { tweets, dropped } = filterUserTweets([post('1', ''), post('2', 'garbage'), post('3', SINCE)], {
      handle: HANDLE,
      sinceMs: SINCE_MS,
    });
    expect(tweets.map((t) => t.id)).toEqual(['3']);
    expect(dropped).toEqual({ retweets: 0, replies: 0, beforeSince: 2 });
  });

  it('does not let a lone old first post prove the window passed when reading from the top', () => {
    const unflaggedOldPin = post('1', '2026-01-01T00:00:00Z');
    const opts = { handle: HANDLE, sinceMs: SINCE_MS };
    expect(reachedSince([unflaggedOldPin], { ...opts, fromTop: true })).toBe(false);
    expect(reachedSince([unflaggedOldPin, post('2', '2026-12-12T00:00:00Z')], { ...opts, fromTop: true })).toBe(false);
    expect(reachedSince([unflaggedOldPin], { ...opts, fromTop: false })).toBe(true);
  });

  it('ignores flagged pins and reposts as evidence', () => {
    const opts = { handle: HANDLE, sinceMs: SINCE_MS, fromTop: true };
    const newest = post('5', '2026-12-12T00:00:00Z');
    const flaggedOldPin = post('1', '2026-01-01T00:00:00Z', { isPinned: true });
    const oldRepost = post('2', '2026-01-01T00:00:00Z', { author: { username: 'bob', name: 'Bob' } });
    expect(reachedSince([flaggedOldPin, newest, oldRepost], opts)).toBe(false);
    expect(reachedSince([flaggedOldPin, newest, post('3', '2026-12-01T00:00:00Z')], opts)).toBe(true);
  });

  it('reports count when the -n limit cut paging short', () => {
    const tweets = [post('2', '2026-12-12T00:00:00Z'), post('1', '2026-12-11T00:00:00Z')];
    const base = { tweets, handle: HANDLE, sinceMs: SINCE_MS, fromTop: true };
    expect(judgeCompleteness({ ...base, nextCursor: 'C', countLimit: 2 })).toMatchObject({
      complete: false,
      stopReason: 'count',
    });
    expect(judgeCompleteness({ ...base, nextCursor: 'C', countLimit: 200 })).toMatchObject({
      complete: false,
      stopReason: 'max-pages',
    });
    expect(judgeCompleteness({ ...base, countLimit: 200 })).toEqual({
      since: '2026-12-10T00:00:00.000Z',
      complete: true,
      stopReason: 'timeline-end',
    });
    expect(judgeCompleteness({ ...base, countLimit: 2 })).toMatchObject({
      complete: true,
      stopReason: 'timeline-end',
    });
    expect(judgeCompleteness({ ...base, nextCursor: 'C', stalled: true, countLimit: 2 })).toMatchObject({
      complete: false,
      stopReason: 'count',
    });
    expect(judgeCompleteness({ ...base, nextCursor: 'C', stalled: true, countLimit: 200 })).toMatchObject({
      complete: false,
      stopReason: 'stalled',
    });
  });
});

describe.each(['x', 'fxembed'] as const)('user-tweets --since via %s', (source) => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit ${code}`);
    }) as never);
    vi.spyOn(TwitterClient.prototype, 'getUserIdByUsername').mockResolvedValue({
      success: true,
      userId: '1',
      username: HANDLE,
      name: 'Alice',
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('pages past the window start, drops the old pin, reposts and replies, and stops there', async () => {
    const served = stubFetch(DEFAULT_TIMELINE);

    const out = await runUserTweets(['--since', SINCE, '--exclude-replies', '--exclude-retweets'], source);

    expect(served[source]).toBe(2);
    expect(out.ids).toEqual(['210', '207', '206']);
    expect(out.nextCursor).toBe('P3');
    expect(out.usePagination).toBe(true);
    expect(out.meta).toEqual({
      source,
      window: { since: '2026-12-10T00:00:00.000Z', complete: true, stopReason: 'reached-since' },
      dropped: { retweets: 1, replies: 1, beforeSince: 3 },
    });
  });

  it('keeps a pinned post that falls inside the window', async () => {
    stubFetch({ ...DEFAULT_TIMELINE, pin: { id: '300', at: '2026-12-12T23:00:00Z' } });

    const out = await runUserTweets(['--since', SINCE, '--exclude-replies', '--exclude-retweets'], source);

    expect(out.ids).toEqual(['300', '210', '207', '206']);
    expect(out.meta?.window?.complete).toBe(true);
  });

  it('keeps reposts and replies without the exclude flags', async () => {
    stubFetch(DEFAULT_TIMELINE);

    const out = await runUserTweets(['--since', SINCE], source);

    const repostId = source === 'x' ? '209' : '9209';
    const kept = source === 'x' ? ['210', repostId, '208', '207', '206'] : ['210', '208', '207', '206'];
    expect(out.ids).toEqual(kept);
    expect(out.meta?.dropped).toEqual({ retweets: 0, replies: 0, beforeSince: source === 'x' ? 3 : 4 });
  });

  it('marks the window incomplete when --max-pages runs out first', async () => {
    const served = stubFetch(DEFAULT_TIMELINE);

    const out = await runUserTweets(['--since', SINCE, '--max-pages', '1', '--exclude-retweets'], source);

    expect(served[source]).toBe(1);
    expect(out.ids).toEqual(['210', '208', '207']);
    expect(out.nextCursor).toBe('P2');
    expect(out.meta?.window).toEqual({ since: '2026-12-10T00:00:00.000Z', complete: false, stopReason: 'max-pages' });
  });

  it('marks the window complete when the timeline ends inside it', async () => {
    const served = stubFetch({ pin: PIN_OLD, pages: [{ posts: PAGE1, cursor: 'P2' }, { posts: PAGE2.slice(0, 1) }] });

    const out = await runUserTweets(['--since', SINCE, '--exclude-replies', '--exclude-retweets'], source);

    expect(served[source]).toBe(2);
    expect(out.ids).toEqual(['210', '207', '206']);
    expect(out.meta?.window).toMatchObject({ complete: true, stopReason: 'timeline-end' });
  });

  const WINDOW_FLAGS = ['--since', SINCE, '--exclude-replies', '--exclude-retweets'];
  const HEAD: Post[] = [
    { id: '210', at: '2026-12-12T08:00:00Z' },
    { id: '207', at: '2026-12-10T12:00:00Z' },
  ];

  it.each([
    ['an empty page', [] as Post[]],
    ['a page of posts already read', HEAD.slice(0, 1)],
  ])('keeps paging past %s that carries a fresh cursor', async (_label, middle) => {
    const served = stubFetch({
      pages: [
        { posts: HEAD, cursor: 'P2' },
        { posts: middle, cursor: 'P3' },
        { posts: PAGE2, cursor: 'P4' },
      ],
    });

    const out = await runUserTweets(WINDOW_FLAGS, source);

    expect(served[source]).toBe(3);
    expect(out.ids).toEqual(['210', '207', '206']);
    expect(out.meta?.window).toMatchObject({ complete: true, stopReason: 'reached-since' });
  });

  it('marks the window incomplete when only empty pages remain before --max-pages', async () => {
    stubFetch({
      pages: [
        { posts: HEAD, cursor: 'P2' },
        { posts: [], cursor: 'P3' },
        { posts: [], cursor: 'P4' },
        { posts: PAGE2 },
      ],
    });

    const out = await runUserTweets([...WINDOW_FLAGS, '--max-pages', '3'], source);

    expect(out.ids).toEqual(['210', '207']);
    expect(out.nextCursor).toBe('P4');
    expect(out.meta?.window).toMatchObject({ complete: false, stopReason: 'max-pages' });
  });

  it('marks the window incomplete when the source repeats the cursor it was given', async () => {
    const served = stubFetch({
      pages: [
        { posts: HEAD, cursor: 'P2' },
        { posts: [], cursor: 'P2' },
      ],
    });

    const out = await runUserTweets(WINDOW_FLAGS, source);

    expect(served[source]).toBe(2);
    expect(out.ids).toEqual(['210', '207']);
    expect(out.nextCursor).toBe('P2');
    expect(out.meta?.window).toMatchObject({ complete: false, stopReason: 'stalled' });
  });

  it('keeps the pre-existing empty-page stop when --since is not given', async () => {
    const served = stubFetch({
      pages: [{ posts: HEAD, cursor: 'P2' }, { posts: [], cursor: 'P3' }, { posts: PAGE2 }],
    });

    const out = await runUserTweets(['-n', '60'], source);

    expect(served[source]).toBe(source === 'x' ? 2 : 3);
    expect(out.nextCursor).toBeUndefined();
    expect(out.meta).toEqual({ source });
  });

  it('reports count when an explicit -n stops reading first', async () => {
    stubFetch(DEFAULT_TIMELINE);

    const out = await runUserTweets(['--since', SINCE, '-n', '3'], source);

    expect(out.meta?.window).toMatchObject({ complete: false, stopReason: 'count' });
  });

  it.each([
    ['with', WINDOW_FLAGS],
    ['without', ['--since', SINCE]],
  ])('reports timeline-end when an explicit -n is reached on the last page, %s the exclude flags', async (_label, flags) => {
    stubFetch({
      pages: [
        {
          posts: [
            { id: '210', at: '2026-12-12T08:00:00Z' },
            { id: '209', at: '2026-12-11T09:00:00Z' },
            { id: '207', at: '2026-12-10T12:00:00Z' },
          ],
        },
      ],
    });

    const out = await runUserTweets([...flags, '-n', '2'], source);

    expect(out.ids).toEqual(['210', '209', '207']);
    expect(out.nextCursor).toBeUndefined();
    expect(out.meta?.window).toMatchObject({ complete: true, stopReason: 'timeline-end' });
  });

  it('keeps the page that reaches an explicit -n whole and reports count when another page follows', async () => {
    const served = stubFetch({
      pages: [
        {
          posts: [
            { id: '210', at: '2026-12-12T08:00:00Z' },
            { id: '209', at: '2026-12-11T09:00:00Z' },
            { id: '207', at: '2026-12-10T12:00:00Z' },
          ],
          cursor: 'P2',
        },
        { posts: PAGE2 },
      ],
    });

    const out = await runUserTweets([...WINDOW_FLAGS, '-n', '2'], source);

    expect(served[source]).toBe(1);
    expect(out.ids).toEqual(['210', '209', '207']);
    expect(out.nextCursor).toBe('P2');
    expect(out.meta?.window).toMatchObject({ complete: false, stopReason: 'count' });
  });

  it('does not report timeline-end when the page that reaches -n repeats its cursor', async () => {
    const served = stubFetch({
      pages: [
        { posts: HEAD, cursor: 'P2' },
        { posts: [{ id: '209', at: '2026-12-11T09:00:00Z' }], cursor: 'P2' },
      ],
    });

    const out = await runUserTweets([...WINDOW_FLAGS, '-n', '3', '--max-pages', '2'], source);

    expect(served[source]).toBe(2);
    expect(out.ids).toEqual(['210', '207', '209']);
    expect(out.nextCursor).toBe('P2');
    expect(out.meta?.window).toMatchObject({ complete: false, stopReason: 'count' });
  });

  it.each([
    20, 22,
  ])('resumes from nextCursor after count with nothing skipped, %i posts a page plus an old pin', async (pageSize) => {
    const STEP_MS = 15 * 60_000;
    const posts: Post[] = [];
    for (let i = 0; i < 9 * 96; i += 1) {
      const at = SINCE_MS + 7 * 86_400_000 - 60_000 - i * STEP_MS;
      posts.push({ id: String(1_000_000 - i), at: new Date(at).toISOString() });
    }
    const pages = [];
    for (let start = 0; start < posts.length; start += pageSize) {
      const next = start + pageSize < posts.length ? `C${start + pageSize}` : undefined;
      pages.push({ posts: posts.slice(start, start + pageSize), cursor: next });
    }
    stubFetch({ pin: PIN_OLD, pages });
    const inWindow = posts.filter((p) => Date.parse(p.at) >= SINCE_MS).map((p) => p.id);

    const read = new Set<string>();
    const stops: string[] = [];
    let cursor: string | undefined;
    do {
      const out = await runUserTweets([...WINDOW_FLAGS, ...(cursor ? ['--cursor', cursor] : [])], source);
      for (const id of out.ids) {
        read.add(id);
      }
      stops.push(out.meta?.window?.stopReason ?? 'none');
      cursor = out.meta?.window?.stopReason === 'count' ? out.nextCursor : undefined;
    } while (cursor);

    expect(inWindow).toHaveLength(672);
    expect(stops).toEqual(['count', 'count', 'count', 'reached-since']);
    expect([...read].sort()).toEqual([...inWindow].sort());
  });

  it('adds no window or dropped meta without the new flags', async () => {
    stubFetch(DEFAULT_TIMELINE);

    const out = await runUserTweets(['-n', '3'], source);

    expect(out.meta).toEqual({ source });
    expect(out.usePagination).toBe(false);
    expect(out.ids).toHaveLength(3);
  });

  it('filters without --since and leaves the window meta out', async () => {
    stubFetch(DEFAULT_TIMELINE);

    const out = await runUserTweets(['-n', '5', '--exclude-replies', '--exclude-retweets'], source);

    expect(out.ids).toEqual(['100', '210', '207']);
    expect(out.meta).toEqual({ source, dropped: { retweets: 1, replies: 1, beforeSince: 0 } });
  });

  it('rejects an unreadable --since as invalid usage', async () => {
    stubFetch(DEFAULT_TIMELINE);

    await expect(runUserTweets(['--since', 'yesterday'], source)).rejects.toThrow('exit 2');
  });
});
