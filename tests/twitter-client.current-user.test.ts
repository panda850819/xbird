import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TwitterClient } from '../src/lib/twitter-client.js';
import { validCookies } from './twitter-client-fixtures.js';

const originalFetch = global.fetch;

afterEach(() => {
  global.fetch = originalFetch;
  vi.restoreAllMocks();
});

const page = (html: string) => ({ ok: true, status: 200, text: async () => html });

describe('TwitterClient getCurrentUser', () => {
  let mockFetch: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    mockFetch = vi.fn();
    global.fetch = mockFetch as unknown as typeof fetch;
  });

  it('reads the viewer from the settings page in a single request', async () => {
    mockFetch.mockResolvedValueOnce(page('"viewerId":"424242","viewerScreenName":"me_handle"'));

    const client = new TwitterClient({ cookies: validCookies });
    const result = await client.getCurrentUser();

    expect(result).toEqual({ success: true, user: { id: '424242', username: 'me_handle', name: 'me_handle' } });
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(String(mockFetch.mock.calls[0]?.[0])).toBe('https://x.com/settings/account');
  });

  it('prefers viewerId/viewerScreenName over other users on the page', async () => {
    mockFetch.mockResolvedValueOnce(
      page(
        '<a href="/i/connect_people?user_id=111">x</a>' +
          String.raw`value:"{\"core\":{\"name\":\"Other\",\"screen_name\":\"someone_else\"}}` +
          String.raw`{\"core\":{\"created_at_ms\":1,\"name\":\"Me Myself\",\"screen_name\":\"me_handle\"}}"` +
          '"viewerFollowingCount":3,"viewerId":"424242","viewerScreenName":"me_handle"',
      ),
    );

    const client = new TwitterClient({ cookies: validCookies });
    const result = await client.getCurrentUser();

    expect(result).toEqual({
      success: true,
      user: { id: '424242', username: 'me_handle', name: 'Me Myself' },
    });
  });

  it('falls back to plain screen_name/user_id fields when viewer fields are absent', async () => {
    mockFetch.mockResolvedValueOnce(page('<html>"screen_name":"fallback","user_id":"999"</html>'));

    const client = new TwitterClient({ cookies: validCookies });
    const result = await client.getCurrentUser();

    expect(result.success).toBe(true);
    expect(result.user?.username).toBe('fallback');
    expect(result.user?.id).toBe('999');
  });

  it('does not combine an unlinked HTML username with the twid user ID', async () => {
    mockFetch.mockResolvedValueOnce(page('<html>"screen_name":"route-name","name":"Route Name"</html>'));

    const client = new TwitterClient({ cookies: { ...validCookies, userId: '999' } });
    const result = await client.getCurrentUser();

    expect(result.success).toBe(false);
    expect(result.error).toContain('Could not parse settings page');
    expect(mockFetch.mock.calls[0]?.[1]).toMatchObject({
      headers: expect.objectContaining({ cookie: expect.any(String) }),
    });
  });

  it('surfaces HTTP errors from the settings page', async () => {
    mockFetch.mockResolvedValueOnce({ ok: false, status: 401, text: async () => 'Unauthorized' });

    const client = new TwitterClient({ cookies: validCookies });
    const result = await client.getCurrentUser();

    expect(result).toEqual({ success: false, error: 'HTTP 401 (settings page)' });
  });

  it('surfaces fetch errors', async () => {
    mockFetch.mockRejectedValueOnce(new Error('settings boom'));

    const client = new TwitterClient({ cookies: validCookies });
    const result = await client.getCurrentUser();

    expect(result).toEqual({ success: false, error: 'settings boom' });
  });
});

describe('TwitterClient getCurrentUser viewer cache', () => {
  let mockFetch: ReturnType<typeof vi.fn>;
  let cachePath: string;

  beforeEach(async () => {
    mockFetch = vi.fn(async () => page('"viewerId":"424242","viewerScreenName":"me_handle"'));
    global.fetch = mockFetch as unknown as typeof fetch;
    const dir = path.join(os.tmpdir(), `xbird-viewer-${randomUUID()}`);
    await mkdir(dir, { recursive: true });
    cachePath = path.join(dir, 'viewer-cache.json');
    process.env.XBIRD_VIEWER_CACHE = cachePath;
  });

  afterEach(() => {
    delete process.env.XBIRD_VIEWER_CACHE;
  });

  it('reuses the viewer across clients with the same auth token', async () => {
    const first = await new TwitterClient({ cookies: validCookies }).getCurrentUser();
    const second = await new TwitterClient({ cookies: validCookies }).getCurrentUser();

    expect(second).toEqual(first);
    expect(second.user?.username).toBe('me_handle');
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(await readFile(cachePath, 'utf8')).not.toContain(validCookies.authToken);
  });

  it('fetches again with fresh: true and for a different auth token', async () => {
    await new TwitterClient({ cookies: validCookies }).getCurrentUser();
    await new TwitterClient({ cookies: validCookies }).getCurrentUser({ fresh: true });
    await new TwitterClient({ cookies: { ...validCookies, authToken: 'other-token' } }).getCurrentUser();

    expect(mockFetch).toHaveBeenCalledTimes(3);
  });

  it('refetches once the cached viewer is older than a day, so a renamed handle is picked up', async () => {
    await new TwitterClient({ cookies: validCookies }).getCurrentUser();
    const cached = JSON.parse(await readFile(cachePath, 'utf8')) as { cachedAt: string };
    cached.cachedAt = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
    await writeFile(cachePath, JSON.stringify(cached), 'utf8');
    mockFetch.mockImplementationOnce(async () => page('"viewerId":"424242","viewerScreenName":"renamed"'));

    const result = await new TwitterClient({ cookies: validCookies }).getCurrentUser();

    expect(result.user?.username).toBe('renamed');
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('does not cache a failed lookup', async () => {
    mockFetch.mockImplementationOnce(async () => ({ ok: false, status: 401, text: async () => '' }));

    const failed = await new TwitterClient({ cookies: validCookies }).getCurrentUser();
    const retried = await new TwitterClient({ cookies: validCookies }).getCurrentUser();

    expect(failed.success).toBe(false);
    expect(retried.success).toBe(true);
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });
});
