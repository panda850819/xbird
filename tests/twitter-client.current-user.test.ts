import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TwitterClient } from '../src/lib/twitter-client.js';
import { validCookies } from './twitter-client-fixtures.js';

const originalFetch = global.fetch;

afterEach(() => {
  global.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe('TwitterClient getCurrentUser', () => {
  let mockFetch: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    mockFetch = vi.fn();
    global.fetch = mockFetch as unknown as typeof fetch;
  });

  it('returns mapped user details when present', async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        user_id: '12345',
        screen_name: 'tester',
        name: 'Test User',
      }),
    });

    const client = new TwitterClient({ cookies: validCookies });
    const result = await client.getCurrentUser();

    expect(result.success).toBe(true);
    expect(result.user).toEqual({ id: '12345', username: 'tester', name: 'Test User' });
    expect(mockFetch).toHaveBeenCalledWith(expect.stringContaining('account/settings'), expect.any(Object));
  });

  it('returns error when response lacks identifiers', async () => {
    mockFetch.mockImplementation(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ language: 'en' }),
      text: async () => '{"language":"en"}',
    }));

    const client = new TwitterClient({ cookies: validCookies });
    const result = await client.getCurrentUser();

    expect(result.success).toBe(false);
    expect(result.error).toContain('Could not');
  });

  it('surfaces HTTP errors', async () => {
    mockFetch.mockImplementation(async () => ({
      ok: false,
      status: 401,
      text: async () => 'Unauthorized',
    }));

    const client = new TwitterClient({ cookies: validCookies });
    const result = await client.getCurrentUser();

    expect(result.success).toBe(false);
    expect(result.error).toContain('HTTP 401');
  });

  it('uses HTML fallback when API endpoints 404', async () => {
    mockFetch
      .mockResolvedValueOnce({ ok: false, status: 404, text: async () => 'not found' })
      .mockResolvedValueOnce({ ok: false, status: 404, text: async () => 'not found' })
      .mockResolvedValueOnce({ ok: false, status: 404, text: async () => 'not found' })
      .mockResolvedValueOnce({ ok: false, status: 404, text: async () => 'not found' })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => '<html>"screen_name":"fallback","user_id":"999"</html>',
      });

    const client = new TwitterClient({ cookies: validCookies });
    const result = await client.getCurrentUser();

    expect(result.success).toBe(true);
    expect(result.user?.username).toBe('fallback');
    expect(result.user?.id).toBe('999');
    expect(mockFetch).toHaveBeenCalledTimes(5);
  });

  it('prefers viewerId/viewerScreenName from the settings page over other users', async () => {
    const notFound = { ok: false, status: 404, text: async () => 'not found' };
    mockFetch
      .mockResolvedValueOnce(notFound)
      .mockResolvedValueOnce(notFound)
      .mockResolvedValueOnce(notFound)
      .mockResolvedValueOnce(notFound)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () =>
          '<a href="/i/connect_people?user_id=111">x</a>' +
          String.raw`value:"{\"core\":{\"name\":\"Other\",\"screen_name\":\"someone_else\"}}` +
          String.raw`{\"core\":{\"created_at_ms\":1,\"name\":\"Me Myself\",\"screen_name\":\"me_handle\"}}"` +
          '"viewerFollowingCount":3,"viewerId":"424242","viewerScreenName":"me_handle"',
      });

    const client = new TwitterClient({ cookies: validCookies });
    const result = await client.getCurrentUser();

    expect(result).toEqual({
      success: true,
      user: { id: '424242', username: 'me_handle', name: 'Me Myself' },
    });
  });

  it('does not combine an unlinked HTML username with the twid user ID', async () => {
    mockFetch
      .mockResolvedValueOnce({ ok: false, status: 404, text: async () => 'not found' })
      .mockResolvedValueOnce({ ok: false, status: 404, text: async () => 'not found' })
      .mockResolvedValueOnce({ ok: false, status: 404, text: async () => 'not found' })
      .mockResolvedValueOnce({ ok: false, status: 404, text: async () => 'not found' })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => '<html>"screen_name":"route-name","name":"Route Name"</html>',
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => '<html>"screen_name":"route-name","name":"Route Name"</html>',
      });

    const client = new TwitterClient({ cookies: { ...validCookies, userId: '999' } });
    const result = await client.getCurrentUser();

    expect(result.success).toBe(false);
    expect(mockFetch.mock.calls[0]?.[1]).toMatchObject({
      headers: expect.objectContaining({ 'x-twitter-client-user-id': '999' }),
    });
  });

  it('skips an endpoint when JSON parsing fails', async () => {
    mockFetch
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => {
          throw new Error('bad json');
        },
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          user_id: '12345',
          screen_name: 'tester',
          name: 'Test User',
        }),
      });

    const client = new TwitterClient({ cookies: validCookies });
    const result = await client.getCurrentUser();

    expect(result.success).toBe(true);
    expect(result.user).toEqual({ id: '12345', username: 'tester', name: 'Test User' });
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('continues on fetch errors and still succeeds via HTML fallback', async () => {
    mockFetch
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce({ ok: false, status: 404, text: async () => 'not found' })
      .mockResolvedValueOnce({ ok: false, status: 404, text: async () => 'not found' })
      .mockResolvedValueOnce({ ok: false, status: 404, text: async () => 'not found' })
      .mockRejectedValueOnce(new Error('settings boom'))
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => '<html>"screen_name":"fallback","user_id":"999"</html>',
      });

    const client = new TwitterClient({ cookies: validCookies });
    const result = await client.getCurrentUser();

    expect(result.success).toBe(true);
    expect(result.user?.username).toBe('fallback');
    expect(result.user?.id).toBe('999');
  });
});
