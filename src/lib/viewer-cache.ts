import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import type { CurrentUserResult } from './twitter-client-types.js';

type CurrentUser = NonNullable<CurrentUserResult['user']>;

const VIEWER_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

type ViewerCacheFile = { tokenSha256: string; cachedAt: string; user: CurrentUser };

function cachePath(): string | null {
  const override = process.env.XBIRD_VIEWER_CACHE?.trim();
  if (override) {
    return path.resolve(override);
  }
  if (process.env.NODE_ENV === 'test') {
    return null;
  }
  return path.join(homedir(), '.config', 'xbird', 'viewer-cache.json');
}

const hashToken = (authToken: string): string => createHash('sha256').update(authToken).digest('hex');

export async function readCachedViewer(authToken: string): Promise<CurrentUser | null> {
  const file = cachePath();
  if (!file) {
    return null;
  }
  try {
    const cached = JSON.parse(await readFile(file, 'utf8')) as Partial<ViewerCacheFile>;
    const user = cached.user;
    const ageMs = Date.now() - Date.parse(cached.cachedAt ?? '');
    if (cached.tokenSha256 !== hashToken(authToken) || !(ageMs < VIEWER_CACHE_TTL_MS) || !user?.id || !user.username) {
      return null;
    }
    return { id: user.id, username: user.username, name: user.name || user.username };
  } catch {
    return null;
  }
}

export async function writeCachedViewer(authToken: string, user: CurrentUser): Promise<void> {
  const file = cachePath();
  if (!file) {
    return;
  }
  const contents: ViewerCacheFile = { tokenSha256: hashToken(authToken), cachedAt: new Date().toISOString(), user };
  try {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, `${JSON.stringify(contents)}\n`, 'utf8');
  } catch {}
}
