import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRuntimeQueryIdStore } from '../src/lib/runtime-query-ids.js';

describe('runtime-query-ids', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.XBIRD_QUERY_IDS_CACHE;
  });

  it('refreshes IDs by scanning discovered bundles and persists cache', async () => {
    const cacheDir = path.join(os.tmpdir(), `xbird-test-${randomUUID()}`);
    await mkdir(cacheDir, { recursive: true });
    const cachePath = path.join(cacheDir, 'query-ids.json');

    const html = `
      <html>
        <script src="https://abs.twimg.com/responsive-web/client-web/main.test.js"></script>
      </html>
    `;
    const js = [
      `e.exports={queryId:"AAA",operationName:"CreateTweet"}`,
      `e.exports={queryId:"BBB",operationName:"CreateRetweet"}`,
      `e.exports={queryId:"CCC",operationName:"FavoriteTweet"}`,
      `e.exports={queryId:"DDD",operationName:"TweetDetail"}`,
      `e.exports={queryId:"EEE",operationName:"SearchTimeline"}`,
      `e.exports={queryId:"FFF",operationName:"UserArticlesTweets"}`,
    ].join('\n');

    const fetchMock = vi.fn(async (url: string | URL) => {
      const asString = String(url);
      if (asString.startsWith('https://x.com/')) {
        return new Response(html, { status: 200 });
      }
      if (asString.startsWith('https://abs.twimg.com/')) {
        return new Response(js, { status: 200 });
      }
      return new Response('not found', { status: 404 });
    });

    vi.stubGlobal('fetch', fetchMock);

    const store = createRuntimeQueryIdStore({
      cachePath,
      ttlMs: 1000,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    const info = await store.refresh(
      ['CreateTweet', 'CreateRetweet', 'FavoriteTweet', 'TweetDetail', 'SearchTimeline', 'UserArticlesTweets'],
      { force: true },
    );

    expect(info?.snapshot.ids.CreateTweet).toBe('AAA');
    expect(info?.snapshot.ids.TweetDetail).toBe('DDD');
    expect(info?.cachePath).toBe(cachePath);

    const raw = await readFile(cachePath, 'utf8');
    const parsed = JSON.parse(raw) as { ids?: Record<string, string> };
    expect(parsed.ids?.SearchTimeline).toBe('EEE');
  });

  it('uses env cache path override and returns fresh snapshot without refreshing', async () => {
    const cacheDir = path.join(os.tmpdir(), `xbird-test-${randomUUID()}`);
    await mkdir(cacheDir, { recursive: true });
    const cachePath = path.join(cacheDir, 'query-ids-cache.json');
    process.env.XBIRD_QUERY_IDS_CACHE = cachePath;

    const snapshot = {
      fetchedAt: new Date().toISOString(),
      ttlMs: 60_000,
      ids: { CreateTweet: 'AAA' },
      discovery: { pages: ['https://x.com/'], bundles: ['main.js'] },
    };
    await writeFile(cachePath, JSON.stringify(snapshot), 'utf8');

    const fetchMock = vi.fn();
    const store = createRuntimeQueryIdStore({ fetchImpl: fetchMock as unknown as typeof fetch });
    const info = await store.refresh(['CreateTweet']);

    expect(store.cachePath).toBe(cachePath);
    expect(info?.snapshot.ids.CreateTweet).toBe('AAA');
    expect(fetchMock).not.toHaveBeenCalled();

    store.clearMemory();
  });

  it('returns current snapshot when refresh finds no matching operations', async () => {
    const cacheDir = path.join(os.tmpdir(), `xbird-test-${randomUUID()}`);
    await mkdir(cacheDir, { recursive: true });
    const cachePath = path.join(cacheDir, 'query-ids.json');

    const snapshot = {
      fetchedAt: new Date(0).toISOString(),
      ttlMs: 1,
      ids: { CreateTweet: 'AAA' },
      discovery: { pages: ['https://x.com/'], bundles: ['main.test.js'] },
    };
    await writeFile(cachePath, JSON.stringify(snapshot), 'utf8');

    const html = `<script src="https://abs.twimg.com/responsive-web/client-web/main.test.js"></script>`;
    const js = 'console.log("no ops here")';

    const fetchMock = vi.fn(async (url: string | URL) => {
      const asString = String(url);
      if (asString.startsWith('https://x.com/')) {
        return new Response(html, { status: 200 });
      }
      if (asString.startsWith('https://abs.twimg.com/')) {
        return new Response(js, { status: 200 });
      }
      return new Response('not found', { status: 404 });
    });

    const store = createRuntimeQueryIdStore({
      cachePath,
      ttlMs: 1,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    const info = await store.refresh(['CreateTweet']);
    expect(info?.snapshot.ids.CreateTweet).toBe('AAA');
  });

  it('throws when no bundles can be discovered', async () => {
    const cacheDir = path.join(os.tmpdir(), `xbird-test-${randomUUID()}`);
    await mkdir(cacheDir, { recursive: true });
    const cachePath = path.join(cacheDir, 'query-ids.json');

    const fetchMock = vi.fn(async () => new Response('nope', { status: 500 }));

    const store = createRuntimeQueryIdStore({
      cachePath,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    await expect(store.refresh(['CreateTweet'], { force: true })).rejects.toThrow(
      'No client bundles discovered; x.com layout may have changed.',
    );
  });

  it('skips a refresh within maxAttemptAgeMs of a failed attempt, even with no cache yet', async () => {
    const cacheDir = path.join(os.tmpdir(), `xbird-test-${randomUUID()}`);
    await mkdir(cacheDir, { recursive: true });
    const cachePath = path.join(cacheDir, 'query-ids.json');
    const fetchMock = vi.fn(async () => new Response('<html>no bundles</html>', { status: 200 }));
    const fetchImpl = fetchMock as unknown as typeof fetch;

    const first = createRuntimeQueryIdStore({ cachePath, fetchImpl });
    await expect(first.refresh(['Following'], { maxAttemptAgeMs: 60_000 })).rejects.toThrow(
      'No client bundles discovered',
    );
    const callsAfterFirst = fetchMock.mock.calls.length;
    expect(callsAfterFirst).toBeGreaterThan(0);

    const second = createRuntimeQueryIdStore({ cachePath, fetchImpl });
    await second.refresh(['Following'], { maxAttemptAgeMs: 60_000 });
    expect(fetchMock.mock.calls.length).toBe(callsAfterFirst);
    expect(await second.getQueryId('Following')).toBeNull();

    await expect(second.refresh(['Following'], { force: true })).rejects.toThrow('No client bundles discovered');
    expect(fetchMock.mock.calls.length).toBeGreaterThan(callsAfterFirst);
  });

  it('keeps cached IDs when a refresh attempt fails', async () => {
    const cacheDir = path.join(os.tmpdir(), `xbird-test-${randomUUID()}`);
    await mkdir(cacheDir, { recursive: true });
    const cachePath = path.join(cacheDir, 'query-ids.json');
    await writeFile(
      cachePath,
      JSON.stringify({
        fetchedAt: new Date(0).toISOString(),
        ttlMs: 1000,
        ids: { Following: 'OLD' },
        discovery: { pages: [], bundles: [] },
      }),
      'utf8',
    );
    const fetchMock = vi.fn(async () => new Response('<html>no bundles</html>', { status: 200 }));

    const store = createRuntimeQueryIdStore({ cachePath, fetchImpl: fetchMock as unknown as typeof fetch });
    await expect(store.refresh(['Following'], { maxAttemptAgeMs: 60_000 })).rejects.toThrow(
      'No client bundles discovered',
    );
    const calls = fetchMock.mock.calls.length;
    await store.refresh(['Following'], { maxAttemptAgeMs: 60_000 });

    expect(fetchMock.mock.calls.length).toBe(calls);
    expect(await store.getQueryId('Following')).toBe('OLD');
  });

  describe('Relay operations from the x-web bundles', () => {
    const XWEB = 'https://abs.twimg.com/x-web/x-web/';
    const relayOp = (id: string, name: string, providers?: string[]) =>
      `params:{id:\`${id}\`,metadata:{},name:\`${name}\`,operationKind:\`query\`,text:null${
        providers ? `,providedVariables:{${providers.map((p, i) => `${p}:v${i}`).join(',')}}` : ''
      }}`;
    const site = (files: Record<string, string>) =>
      vi.fn(async (url: string | URL) => {
        const body = files[String(url)];
        return body === undefined ? new Response('not found', { status: 404 }) : new Response(body);
      });
    const tempCache = async () => {
      const cacheDir = path.join(os.tmpdir(), `xbird-test-${randomUUID()}`);
      await mkdir(cacheDir, { recursive: true });
      return path.join(cacheDir, 'query-ids.json');
    };
    const requested = (fetchMock: ReturnType<typeof vi.fn>) => fetchMock.mock.calls.map(([url]) => String(url));

    it('crawls home -> entry -> manifest -> op chunk and stores ids with provider names', async () => {
      const fetchMock = site({
        'https://x.com/?lang=en': `<script src="${XWEB}entry-client-logged-out-h1.js"></script>`,
        [`${XWEB}entry-client-logged-out-h1.js`]: 'const m=()=>import("./assets/manifest.js")',
        [`${XWEB}assets/manifest.js`]: 'm.f||(m.f=["assets/other.js","assets/ops.js"])',
        [`${XWEB}assets/other.js`]: 'nothing here',
        [`${XWEB}assets/ops.js`]: [
          relayOp('F1', 'followersQuery', ['__relay_internal__pv__a', '__relay_internal__pv__b']),
          relayOp('G1', 'genericTimelineQuery'),
          relayOp('X1', 'unrelatedQuery', ['__relay_internal__pv__c']),
        ].join(';'),
      });
      const cachePath = await tempCache();
      const store = createRuntimeQueryIdStore({ cachePath, fetchImpl: fetchMock as unknown as typeof fetch });

      const info = await store.refresh(['followersQuery', 'genericTimelineQuery'], { force: true });

      expect(info?.snapshot.ids).toEqual({ followersQuery: 'F1', genericTimelineQuery: 'G1' });
      expect(info?.snapshot.providers).toEqual({
        followersQuery: ['__relay_internal__pv__a', '__relay_internal__pv__b'],
        genericTimelineQuery: [],
      });
      expect(requested(fetchMock).some((url) => url.includes('responsive-web'))).toBe(false);
      const reloaded = createRuntimeQueryIdStore({ cachePath, fetchImpl: fetchMock as unknown as typeof fetch });
      expect((await reloaded.getSnapshotInfo())?.snapshot.providers?.followersQuery).toHaveLength(2);
    });

    it('stops crawling once every requested operation is found', async () => {
      const fetchMock = site({
        'https://x.com/?lang=en': `<script src="${XWEB}entry-client-h2.js"></script>`,
        [`${XWEB}entry-client-h2.js`]: '"assets/ops.js","assets/manifest.js"',
        [`${XWEB}assets/ops.js`]: relayOp('F2', 'followersQuery'),
        [`${XWEB}assets/manifest.js`]: '"assets/deep1.js","assets/deep2.js"',
      });
      const store = createRuntimeQueryIdStore({
        cachePath: await tempCache(),
        fetchImpl: fetchMock as unknown as typeof fetch,
      });

      const info = await store.refresh(['followersQuery'], { force: true });

      expect(info?.snapshot.ids.followersQuery).toBe('F2');
      expect(requested(fetchMock).filter((url) => url.includes('/deep'))).toEqual([]);
    });

    it('does not crawl the x-web bundles for a refresh of legacy operations only', async () => {
      const fetchMock = vi.fn(async (url: string | URL) =>
        String(url).startsWith('https://x.com/')
          ? new Response(`<script src="https://abs.twimg.com/responsive-web/client-web/main.js"></script>`)
          : new Response('e.exports={queryId:"AAA",operationName:"CreateTweet"}'),
      );
      const store = createRuntimeQueryIdStore({
        cachePath: await tempCache(),
        fetchImpl: fetchMock as unknown as typeof fetch,
      });

      await store.refresh(['CreateTweet'], { force: true });

      expect(requested(fetchMock).some((url) => url.includes('/x-web/'))).toBe(false);
    });

    it('still returns Relay ids when the legacy bundle scan finds no bundles', async () => {
      const cachePath = await tempCache();
      await writeFile(
        cachePath,
        JSON.stringify({
          fetchedAt: new Date(0).toISOString(),
          ttlMs: 1000,
          ids: { CreateTweet: 'OLD', Likes: 'KEEP' },
          discovery: { pages: [], bundles: [] },
        }),
        'utf8',
      );
      const fetchMock = site({
        'https://x.com/?lang=en': `<script src="${XWEB}entry-client-h3.js"></script>`,
        [`${XWEB}entry-client-h3.js`]: relayOp('F3', 'followersQuery'),
      });
      const store = createRuntimeQueryIdStore({ cachePath, fetchImpl: fetchMock as unknown as typeof fetch });

      const info = await store.refresh(['CreateTweet', 'followersQuery'], { force: true });

      expect(info?.snapshot.ids).toEqual({ Likes: 'KEEP', followersQuery: 'F3' });
    });
  });
});
