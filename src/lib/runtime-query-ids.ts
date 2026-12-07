import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { RELAY_QUERY_IDS } from './twitter-client-constants.js';

const DEFAULT_CACHE_FILENAME = 'query-ids-cache.json';
const DEFAULT_TTL_MS: number = 24 * 60 * 60 * 1000;

const DISCOVERY_PAGES: string[] = [
  'https://x.com/?lang=en',
  'https://x.com/explore',
  'https://x.com/notifications',
  'https://x.com/settings/profile',
];

const BUNDLE_URL_REGEX = /https:\/\/abs\.twimg\.com\/responsive-web\/client-web(?:-legacy)?\/[A-Za-z0-9.-]+\.js/g;
const QUERY_ID_REGEX = /^[a-zA-Z0-9_-]+$/;

const XWEB_HOME_URL = 'https://x.com/?lang=en';
const XWEB_ENTRY_REGEX = /https:\/\/abs\.twimg\.com\/x-web\/x-web\/entry-client[^"']*\.js/;
const XWEB_ASSETS_BASE = 'https://abs.twimg.com/x-web/x-web/';
const XWEB_CHUNK_REGEX = /assets\/[\w-]+\.js/g;
const XWEB_CONCURRENCY = 32;
const RELAY_OPERATION_REGEX =
  /params:\{id:[`"']([\w-]+)[`"'],metadata:\{[^}]*\},name:[`"'](\w+)[`"'],operationKind:[`"']\w+[`"'],text:null(?:,providedVariables:\{([^}]*)\})?/g;
const RELAY_PROVIDER_REGEX = /(__relay_internal__pv__\w+):/g;

const OPERATION_PATTERNS = [
  {
    regex: /e\.exports=\{queryId\s*:\s*["']([^"']+)["']\s*,\s*operationName\s*:\s*["']([^"']+)["']/gs,
    operationGroup: 2,
    queryIdGroup: 1,
  },
  {
    regex: /e\.exports=\{operationName\s*:\s*["']([^"']+)["']\s*,\s*queryId\s*:\s*["']([^"']+)["']/gs,
    operationGroup: 1,
    queryIdGroup: 2,
  },
  {
    regex: /operationName\s*[:=]\s*["']([^"']+)["'](.{0,4000}?)queryId\s*[:=]\s*["']([^"']+)["']/gs,
    operationGroup: 1,
    queryIdGroup: 3,
  },
  {
    regex: /queryId\s*[:=]\s*["']([^"']+)["'](.{0,4000}?)operationName\s*[:=]\s*["']([^"']+)["']/gs,
    operationGroup: 3,
    queryIdGroup: 1,
  },
] as const;

const HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36',
  Accept: 'text/html,application/json;q=0.9,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
};

export type RuntimeQueryIdSnapshot = {
  fetchedAt: string;
  ttlMs: number;
  ids: Record<string, string>;
  providers?: Record<string, string[]>;
  discovery: {
    pages: string[];
    bundles: string[];
  };
  lastAttemptAt?: string;
};

export type RuntimeQueryIdSnapshotInfo = {
  snapshot: RuntimeQueryIdSnapshot;
  cachePath: string;
  ageMs: number;
  isFresh: boolean;
};

export type RuntimeQueryIdsOptions = {
  cachePath?: string;
  ttlMs?: number;
  fetchImpl?: typeof fetch;
};

export type RefreshOptions = {
  force?: boolean;
  maxAttemptAgeMs?: number;
};

export type RuntimeQueryIdStore = {
  cachePath: string;
  ttlMs: number;
  getSnapshotInfo: () => Promise<RuntimeQueryIdSnapshotInfo | null>;
  getQueryId: (operationName: string) => Promise<string | null>;
  refresh: (operationNames: string[], opts?: RefreshOptions) => Promise<RuntimeQueryIdSnapshotInfo | null>;
  clearMemory: () => void;
};

async function fetchText(fetchImpl: typeof fetch, url: string): Promise<string> {
  const response = await fetchImpl(url, { headers: HEADERS });
  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new Error(`HTTP ${response.status} for ${url}: ${body.slice(0, 120)}`);
  }
  return response.text();
}

function resolveDefaultCachePath(): string {
  const override = process.env.XBIRD_QUERY_IDS_CACHE;
  if (override && override.trim().length > 0) {
    return path.resolve(override.trim());
  }
  return path.join(homedir(), '.config', 'xbird', DEFAULT_CACHE_FILENAME);
}

function parseSnapshot(raw: unknown): RuntimeQueryIdSnapshot | null {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const record = raw as Record<string, unknown>;
  const fetchedAt = typeof record.fetchedAt === 'string' ? record.fetchedAt : null;
  const ttlMs = typeof record.ttlMs === 'number' && Number.isFinite(record.ttlMs) ? record.ttlMs : null;
  const ids = record.ids && typeof record.ids === 'object' ? (record.ids as Record<string, unknown>) : null;
  const discovery =
    record.discovery && typeof record.discovery === 'object' ? (record.discovery as Record<string, unknown>) : null;

  if (!fetchedAt || !ttlMs || !ids || !discovery) {
    return null;
  }
  const pages = Array.isArray(discovery.pages) ? discovery.pages : null;
  const bundles = Array.isArray(discovery.bundles) ? discovery.bundles : null;
  if (!pages || !bundles) {
    return null;
  }

  const normalizedIds: Record<string, string> = {};
  for (const [key, value] of Object.entries(ids)) {
    if (typeof value === 'string' && value.trim().length > 0) {
      normalizedIds[key] = value.trim();
    }
  }

  const providers: Record<string, string[]> = {};
  if (record.providers && typeof record.providers === 'object') {
    for (const [key, value] of Object.entries(record.providers as Record<string, unknown>)) {
      if (Array.isArray(value)) {
        providers[key] = value.filter((v) => typeof v === 'string');
      }
    }
  }

  return {
    fetchedAt,
    ttlMs,
    ...(typeof record.lastAttemptAt === 'string' ? { lastAttemptAt: record.lastAttemptAt } : {}),
    ids: normalizedIds,
    providers,
    discovery: {
      pages: pages.filter((p) => typeof p === 'string') as string[],
      bundles: bundles.filter((b) => typeof b === 'string') as string[],
    },
  };
}

async function readSnapshotFromDisk(cachePath: string): Promise<RuntimeQueryIdSnapshot | null> {
  try {
    const raw = await readFile(cachePath, 'utf8');
    return parseSnapshot(JSON.parse(raw));
  } catch {
    return null;
  }
}

async function writeSnapshotToDisk(cachePath: string, snapshot: RuntimeQueryIdSnapshot): Promise<void> {
  await mkdir(path.dirname(cachePath), { recursive: true });
  await writeFile(cachePath, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8');
}

async function discoverBundles(fetchImpl: typeof fetch): Promise<string[]> {
  const bundles = new Set<string>();
  for (const page of DISCOVERY_PAGES) {
    try {
      const html = await fetchText(fetchImpl, page);
      for (const match of html.matchAll(BUNDLE_URL_REGEX)) {
        bundles.add(match[0]);
      }
    } catch {
      // ignore discovery page failures; other pages often work
    }
  }
  const discovered = [...bundles];
  if (discovered.length === 0) {
    throw new Error('No client bundles discovered; x.com layout may have changed.');
  }
  return discovered;
}

function extractOperations(
  bundleContents: string,
  bundleLabel: string,
  targets: Set<string>,
  discovered: Map<string, { queryId: string; bundle: string }>,
): void {
  for (const pattern of OPERATION_PATTERNS) {
    pattern.regex.lastIndex = 0;
    while (true) {
      const match = pattern.regex.exec(bundleContents);
      if (match === null) {
        break;
      }
      const operationName = match[pattern.operationGroup];
      const queryId = match[pattern.queryIdGroup];
      if (!operationName || !queryId) {
        continue;
      }
      if (!targets.has(operationName)) {
        continue;
      }
      if (!QUERY_ID_REGEX.test(queryId)) {
        continue;
      }
      if (discovered.has(operationName)) {
        continue;
      }
      discovered.set(operationName, { queryId, bundle: bundleLabel });
      if (discovered.size === targets.size) {
        return;
      }
    }
  }
}

async function fetchAndExtract(
  fetchImpl: typeof fetch,
  bundleUrls: string[],
  targets: Set<string>,
): Promise<Map<string, { queryId: string; bundle: string }>> {
  const discovered = new Map<string, { queryId: string; bundle: string }>();
  const CONCURRENCY = 6;

  for (let i = 0; i < bundleUrls.length; i += CONCURRENCY) {
    const chunk = bundleUrls.slice(i, i + CONCURRENCY);
    await Promise.all(
      chunk.map(async (url) => {
        if (discovered.size === targets.size) {
          return;
        }
        const label = url.split('/').at(-1) ?? url;
        try {
          const js = await fetchText(fetchImpl, url);
          extractOperations(js, label, targets, discovered);
        } catch {
          // ignore failed bundles
        }
      }),
    );
    if (discovered.size === targets.size) {
      break;
    }
  }

  return discovered;
}

type RelayOperation = { queryId: string; providers: string[] };

async function crawlRelayOperations(
  fetchImpl: typeof fetch,
  targets: Set<string>,
): Promise<Map<string, RelayOperation>> {
  const home = await fetchText(fetchImpl, XWEB_HOME_URL);
  const entry = XWEB_ENTRY_REGEX.exec(home)?.[0];
  if (!entry) {
    throw new Error('No x-web entry bundle discovered; x.com layout may have changed.');
  }

  const found = new Map<string, RelayOperation>();
  const seen = new Set([entry]);
  const scan = async (urls: string[], next: string[]) => {
    let index = 0;
    const worker = async () => {
      while (index < urls.length && found.size < targets.size) {
        const url = urls[index++] as string;
        const js = await fetchText(fetchImpl, url).catch(() => '');
        for (const [, queryId, name, providers] of js.matchAll(RELAY_OPERATION_REGEX)) {
          if (name && queryId && targets.has(name) && !found.has(name)) {
            found.set(name, {
              queryId,
              providers: [...(providers ?? '').matchAll(RELAY_PROVIDER_REGEX)].map((m) => m[1] as string),
            });
          }
        }
        for (const [chunk] of js.matchAll(XWEB_CHUNK_REGEX)) {
          const chunkUrl = XWEB_ASSETS_BASE + chunk;
          if (!seen.has(chunkUrl)) {
            seen.add(chunkUrl);
            next.push(chunkUrl);
          }
        }
      }
    };
    await Promise.all(Array.from({ length: XWEB_CONCURRENCY }, worker));
  };

  let frontier = [entry];
  while (frontier.length > 0 && found.size < targets.size) {
    const next: string[] = [];
    await scan(frontier, next);
    frontier = next;
  }
  return found;
}

export function createRuntimeQueryIdStore(options: RuntimeQueryIdsOptions = {}): RuntimeQueryIdStore {
  const fetchImpl: typeof fetch = options.fetchImpl ?? ((input, init) => fetch(input, init));
  const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
  const cachePath = options.cachePath ? path.resolve(options.cachePath) : resolveDefaultCachePath();

  let memorySnapshot: RuntimeQueryIdSnapshot | null = null;
  let loadOnce: Promise<RuntimeQueryIdSnapshot | null> | null = null;
  let refreshInFlight: Promise<RuntimeQueryIdSnapshotInfo | null> | null = null;

  const loadSnapshot = async (): Promise<RuntimeQueryIdSnapshot | null> => {
    if (memorySnapshot) {
      return memorySnapshot;
    }
    if (!loadOnce) {
      loadOnce = (async () => {
        const fromDisk = await readSnapshotFromDisk(cachePath);
        memorySnapshot = fromDisk;
        return fromDisk;
      })();
    }
    return loadOnce;
  };

  const getSnapshotInfo = async (): Promise<RuntimeQueryIdSnapshotInfo | null> => {
    const snapshot = await loadSnapshot();
    if (!snapshot) {
      return null;
    }
    const fetchedAtMs = new Date(snapshot.fetchedAt).getTime();
    const ageMs = Number.isFinite(fetchedAtMs) ? Math.max(0, Date.now() - fetchedAtMs) : Number.POSITIVE_INFINITY;
    const effectiveTtl = Number.isFinite(snapshot.ttlMs) ? snapshot.ttlMs : ttlMs;
    const isFresh = ageMs <= effectiveTtl;
    return { snapshot, cachePath, ageMs, isFresh };
  };

  const getQueryId = async (operationName: string): Promise<string | null> => {
    const info = await getSnapshotInfo();
    if (!info) {
      return null;
    }
    return info.snapshot.ids[operationName] ?? null;
  };

  const refresh = async (
    operationNames: string[],
    opts: RefreshOptions = {},
  ): Promise<RuntimeQueryIdSnapshotInfo | null> => {
    if (refreshInFlight) {
      return refreshInFlight;
    }

    refreshInFlight = (async () => {
      const current = await getSnapshotInfo();
      const attemptAgeMs = Date.now() - Date.parse(current?.snapshot.lastAttemptAt ?? '');
      const upToDate = opts.maxAttemptAgeMs === undefined ? current?.isFresh : attemptAgeMs < opts.maxAttemptAgeMs;
      if (!opts.force && upToDate) {
        return current;
      }

      const attemptedAt = new Date().toISOString();
      const recordFailedAttempt = async () => {
        const base = current?.snapshot ?? {
          fetchedAt: new Date(0).toISOString(),
          ttlMs,
          ids: {},
          discovery: { pages: [...DISCOVERY_PAGES], bundles: [] },
        };
        memorySnapshot = { ...base, lastAttemptAt: attemptedAt };
        await writeSnapshotToDisk(cachePath, memorySnapshot);
      };

      const relayTargets = new Set(operationNames.filter((name) => Object.hasOwn(RELAY_QUERY_IDS, name)));
      const targets = new Set(operationNames.filter((name) => !relayTargets.has(name)));
      let bundleUrls: string[] = [];
      let discovered = new Map<string, { queryId: string }>();
      let relayDiscovered = new Map<string, RelayOperation>();
      try {
        if (targets.size > 0) {
          try {
            bundleUrls = await discoverBundles(fetchImpl);
            discovered = await fetchAndExtract(fetchImpl, bundleUrls, targets);
          } catch (error) {
            if (relayTargets.size === 0) {
              throw error;
            }
          }
        }
        if (relayTargets.size > 0) {
          relayDiscovered = await crawlRelayOperations(fetchImpl, relayTargets);
        }
      } catch (error) {
        await recordFailedAttempt();
        throw error;
      }
      if (discovered.size === 0 && relayDiscovered.size === 0) {
        await recordFailedAttempt();
        return getSnapshotInfo();
      }

      const ids: Record<string, string> = {};
      const providers: Record<string, string[]> = {};
      for (const [name, id] of Object.entries(current?.snapshot.ids ?? {})) {
        if (!operationNames.includes(name)) {
          ids[name] = id;
        }
      }
      for (const [name, list] of Object.entries(current?.snapshot.providers ?? {})) {
        if (!operationNames.includes(name)) {
          providers[name] = list;
        }
      }
      for (const [name, entry] of [...discovered, ...relayDiscovered]) {
        ids[name] = entry.queryId;
      }
      for (const [name, entry] of relayDiscovered) {
        providers[name] = entry.providers;
      }

      const snapshot: RuntimeQueryIdSnapshot = {
        fetchedAt: attemptedAt,
        lastAttemptAt: attemptedAt,
        ttlMs,
        ids,
        providers,
        discovery: {
          pages: [...DISCOVERY_PAGES],
          bundles: bundleUrls.map((url) => url.split('/').at(-1) ?? url),
        },
      };

      await writeSnapshotToDisk(cachePath, snapshot);
      memorySnapshot = snapshot;

      return getSnapshotInfo();
    })().finally(() => {
      refreshInFlight = null;
    });

    return refreshInFlight;
  };

  return {
    cachePath,
    ttlMs,
    getSnapshotInfo,
    getQueryId,
    refresh,
    clearMemory() {
      memorySnapshot = null;
      loadOnce = null;
    },
  };
}

export const runtimeQueryIds = createRuntimeQueryIdStore();
