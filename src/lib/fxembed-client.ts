import { paginateCursor } from './paginate-cursor.js';
import type { GetTweetResult, SearchResult, TweetData, TweetMedia } from './twitter-client-types.js';

export const FXEMBED_API_BASE = 'https://api.fxtwitter.com/2';
const DEFAULT_TIMEOUT_MS = 20_000;
const MAX_BODY_BYTES = 8 * 1024 * 1024;
const USER_AGENT = 'xbird-cli';
/** FxEmbed's statuses endpoint throws 404/5xx bursts for profiles that exist; back off before giving up. */
export const FXEMBED_STATUSES_RETRY_DELAYS_MS = [3_000, 6_000, 12_000, 20_000];
export const FXEMBED_DEFAULT_RETRY_BUDGET_MS = FXEMBED_STATUSES_RETRY_DELAYS_MS.reduce((sum, ms) => sum + ms, 0);
const TWEET_ID = /^\d+$/;

/** Only an all-digit id may go into an FxEmbed path; `.`/`..` would rewrite it. */
export function isFxEmbedTweetId(tweetId: string): boolean {
  return TWEET_ID.test(tweetId);
}

/** The statuses backoff schedule, cut so the waits add up to at most `budgetMs`. */
export function fxEmbedRetryDelays(budgetMs: number): number[] {
  const delays: number[] = [];
  let remaining = Math.max(0, budgetMs);
  for (const delayMs of FXEMBED_STATUSES_RETRY_DELAYS_MS) {
    if (remaining <= 0) {
      break;
    }
    const wait = Math.min(delayMs, remaining);
    delays.push(wait);
    remaining -= wait;
  }
  return delays;
}
const SALVAGE_CURSOR = /"cursor"\s*:\s*\{[^}]*"bottom"\s*:\s*"([^"]+)"/;
const SALVAGE_RESULTS_START = /"results"\s*:\s*\[/;

export type FxEmbedMedia = {
  type?: string;
  url?: string;
  thumbnail_url?: string;
  width?: number;
  height?: number;
  duration?: number;
};

export type FxEmbedStatus = {
  type?: string;
  id?: string;
  text?: string;
  author?: { id?: string; screen_name?: string; name?: string };
  replies?: number;
  reposts?: number;
  likes?: number;
  created_at?: string;
  replying_to?: { screen_name?: string; status?: string } | null;
  quote?: FxEmbedStatus | null;
  media?: { all?: FxEmbedMedia[] } | null;
};

type StatusBody = { status?: FxEmbedStatus };
type StatusesBody = { results?: FxEmbedStatus[]; cursor?: { bottom?: string | null } | null };
type ConversationBody = {
  status?: FxEmbedStatus;
  thread?: FxEmbedStatus[] | null;
  replies?: FxEmbedStatus[] | null;
  cursor?: { bottom?: string | null } | null;
};

export type FxEmbedClientOptions = {
  timeoutMs?: number;
  quoteDepth?: number;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  /** Total wait across statuses retries; defaults to FXEMBED_DEFAULT_RETRY_BUDGET_MS. */
  retryBudgetMs?: number;
};

export type FxEmbedPagingOptions = {
  cursor?: string;
  maxPages?: number;
  pageDelayMs?: number;
};

export type FxEmbedUserTweetsOptions = FxEmbedPagingOptions & {
  /**
   * Checked on every tweet read so far after each page; true stops paging and keeps the cursor.
   * When set, `limit` is checked between pages: the page that reaches it is kept whole,
   * so `nextCursor` resumes with nothing skipped.
   */
  stopWhen?: (tweets: TweetData[]) => boolean;
};

const MEDIA_TYPES: Record<string, TweetMedia['type']> = {
  photo: 'photo',
  video: 'video',
  gif: 'animated_gif',
};

function mapMedia(media: FxEmbedStatus['media']): TweetMedia[] | undefined {
  const mapped: TweetMedia[] = [];
  for (const item of media?.all ?? []) {
    const type = item.type ? MEDIA_TYPES[item.type] : undefined;
    if (!type || !item.url) {
      continue;
    }
    if (type === 'photo') {
      mapped.push({ type, url: item.url, width: item.width, height: item.height });
      continue;
    }
    mapped.push({
      type,
      url: item.thumbnail_url ?? item.url,
      videoUrl: item.url,
      width: item.width,
      height: item.height,
      durationMs: typeof item.duration === 'number' ? Math.round(item.duration * 1000) : undefined,
    });
  }
  return mapped.length > 0 ? mapped : undefined;
}

/**
 * Map one FxEmbed v2 status to TweetData. Fields FxEmbed does not expose
 * (conversationId, article, _raw) stay undefined. A repost maps to the
 * original status, because FxEmbed does not return the repost's own id.
 */
export function mapFxEmbedStatus(status: FxEmbedStatus | null | undefined, quoteDepth = 1): TweetData | undefined {
  const username = status?.author?.screen_name;
  if (!status?.id || !username || typeof status.text !== 'string') {
    return undefined;
  }
  return {
    id: String(status.id),
    text: status.text,
    author: { username, name: status.author?.name || username },
    authorId: status.author?.id,
    createdAt: status.created_at,
    replyCount: status.replies,
    retweetCount: status.reposts,
    likeCount: status.likes,
    conversationId: undefined,
    inReplyToStatusId: status.replying_to?.status ?? undefined,
    quotedTweet: quoteDepth > 0 ? mapFxEmbedStatus(status.quote, quoteDepth - 1) : undefined,
    media: mapMedia(status.media),
    article: undefined,
  };
}

/**
 * Recover complete status objects from a statuses body that was cut off
 * mid-stream. Decodes the `results` array one balanced object at a time
 * and stops at the first incomplete one.
 */
export function salvageFxEmbedStatuses(text: string): { results: FxEmbedStatus[]; cursor?: string } {
  const cursor = SALVAGE_CURSOR.exec(text)?.[1];
  const start = SALVAGE_RESULTS_START.exec(text);
  if (!start) {
    return { results: [], cursor };
  }
  const results: FxEmbedStatus[] = [];
  let i = start.index + start[0].length;
  while (i < text.length) {
    while (i < text.length && ' \t\r\n,'.includes(text[i] ?? '')) {
      i += 1;
    }
    if (text[i] !== '{') {
      break;
    }
    const end = findObjectEnd(text, i);
    if (end === -1) {
      break;
    }
    try {
      results.push(JSON.parse(text.slice(i, end + 1)) as FxEmbedStatus);
    } catch {
      break;
    }
    i = end + 1;
  }
  return { results, cursor };
}

function findObjectEnd(text: string, start: number): number {
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (ch === '\\') {
        i += 1;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return i;
      }
    }
  }
  return -1;
}

function invalidTweetId(tweetId: string): { success: false; error: string } {
  return { success: false, error: `FxEmbed: invalid tweet id ${JSON.stringify(tweetId)}` };
}

type BodyRead = { ok: true; text: string; complete: boolean } | { ok: false; error: string; retryable: boolean };

export class FxEmbedClient {
  private readonly timeoutMs: number;
  private readonly quoteDepth: number;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly retryDelaysMs: number[];

  constructor(options: FxEmbedClientOptions = {}) {
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.quoteDepth = options.quoteDepth ?? 1;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.sleep = options.sleep ?? (async (ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.retryDelaysMs = fxEmbedRetryDelays(options.retryBudgetMs ?? FXEMBED_DEFAULT_RETRY_BUDGET_MS);
  }

  async getTweet(tweetId: string): Promise<GetTweetResult> {
    if (!isFxEmbedTweetId(tweetId)) {
      return invalidTweetId(tweetId);
    }
    const body = await this.readJson<StatusBody>(`/status/${encodeURIComponent(tweetId)}`);
    if (!body.success) {
      return body;
    }
    const tweet = mapFxEmbedStatus(body.data.status, this.quoteDepth);
    return tweet ? { success: true, tweet } : { success: false, error: 'FxEmbed: tweet not found in response' };
  }

  /** Profile timeline without replies to others, matching X's UserTweets. */
  async getUserTweets(handle: string, limit: number, options: FxEmbedUserTweetsOptions = {}): Promise<SearchResult> {
    const pageSize = 20;
    const maxPages = options.maxPages ?? Math.max(1, Math.ceil(limit / pageSize));
    const { stopWhen } = options;
    const result = await paginateCursor<TweetData>({
      cursor: options.cursor,
      maxPages,
      pageDelayMs: options.pageDelayMs,
      sleep: this.sleep,
      getKey: (tweet) => tweet.id,
      stopWhen: stopWhen && ((tweets) => tweets.length >= limit || stopWhen(tweets)),
      fetchPage: async (cursor) => {
        const query = new URLSearchParams({ count: String(pageSize) });
        if (cursor) {
          query.set('cursor', cursor);
        }
        const page = await this.readStatusesPage(`/profile/${encodeURIComponent(handle)}/statuses?${query.toString()}`);
        if (!page.success) {
          return page;
        }
        return { success: true as const, items: this.mapAll(page.results), cursor: page.cursor };
      },
    });
    if (result.success) {
      return {
        success: true,
        tweets: stopWhen ? result.items : result.items.slice(0, limit),
        nextCursor: result.nextCursor,
        ...(result.stalled ? { stalled: true } : {}),
      };
    }
    return { success: false, error: result.error, tweets: result.items, nextCursor: result.nextCursor };
  }

  /** Every status in the conversation (root, author thread, replies), oldest first. */
  async getThread(tweetId: string, options: FxEmbedPagingOptions = {}): Promise<SearchResult> {
    const result = await this.paginateConversation(tweetId, options, (body) => [
      ...(body.thread ?? []),
      ...(body.status ? [body.status] : []),
      ...(body.replies ?? []),
    ]);
    return sortResultByTime(result);
  }

  /** Direct replies to the tweet. */
  async getReplies(tweetId: string, options: FxEmbedPagingOptions = {}): Promise<SearchResult> {
    return this.paginateConversation(tweetId, options, (body) =>
      (body.replies ?? []).filter((reply) => reply.replying_to?.status === tweetId),
    );
  }

  private async paginateConversation(
    tweetId: string,
    options: FxEmbedPagingOptions,
    pick: (body: ConversationBody) => FxEmbedStatus[],
  ): Promise<SearchResult> {
    if (!isFxEmbedTweetId(tweetId)) {
      return invalidTweetId(tweetId);
    }
    const result = await paginateCursor<TweetData>({
      cursor: options.cursor,
      maxPages: options.maxPages ?? 1,
      pageDelayMs: options.pageDelayMs,
      sleep: this.sleep,
      getKey: (tweet) => tweet.id,
      fetchPage: async (cursor) => {
        const query = new URLSearchParams();
        if (cursor) {
          query.set('cursor', cursor);
        }
        const suffix = query.size > 0 ? `?${query.toString()}` : '';
        const body = await this.readJson<ConversationBody>(`/conversation/${encodeURIComponent(tweetId)}${suffix}`);
        if (!body.success) {
          return body;
        }
        return {
          success: true as const,
          items: this.mapAll(pick(body.data)),
          cursor: body.data.cursor?.bottom ?? undefined,
        };
      },
    });
    if (result.success) {
      return { success: true, tweets: result.items, nextCursor: result.nextCursor };
    }
    return { success: false, error: result.error, tweets: result.items, nextCursor: result.nextCursor };
  }

  private mapAll(statuses: FxEmbedStatus[]): TweetData[] {
    const tweets: TweetData[] = [];
    for (const status of statuses) {
      const tweet = mapFxEmbedStatus(status, this.quoteDepth);
      if (tweet) {
        tweets.push(tweet);
      }
    }
    return tweets;
  }

  private async readStatusesPage(
    path: string,
  ): Promise<{ success: true; results: FxEmbedStatus[]; cursor?: string } | { success: false; error: string }> {
    let body = await this.readBody(path);
    for (const delayMs of this.retryDelaysMs) {
      if (body.ok || !body.retryable) {
        break;
      }
      await this.sleep(delayMs);
      body = await this.readBody(path);
    }
    if (!body.ok) {
      return { success: false, error: body.error };
    }
    if (body.complete) {
      try {
        const parsed = JSON.parse(body.text) as StatusesBody;
        return { success: true, results: parsed.results ?? [], cursor: parsed.cursor?.bottom ?? undefined };
      } catch {
        // A gzip-encoded body hides truncation from the length check; salvage below.
      }
    }
    const salvaged = salvageFxEmbedStatuses(body.text);
    if (salvaged.results.length === 0) {
      return { success: false, error: 'FxEmbed: truncated statuses response with no complete items' };
    }
    return { success: true, results: salvaged.results, cursor: salvaged.cursor };
  }

  private async readJson<T>(path: string): Promise<{ success: true; data: T } | { success: false; error: string }> {
    const body = await this.readBody(path);
    if (!body.ok) {
      return { success: false, error: body.error };
    }
    try {
      return { success: true, data: JSON.parse(body.text) as T };
    } catch {
      return { success: false, error: 'FxEmbed: invalid JSON response' };
    }
  }

  private async readBody(path: string): Promise<BodyRead> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${FXEMBED_API_BASE}${path}`, {
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      return {
        ok: false,
        error: `FxEmbed: ${error instanceof Error ? error.message : String(error)}`,
        retryable: true,
      };
    }
    if (!response.ok) {
      return {
        ok: false,
        error: `FxEmbed: HTTP ${response.status}`,
        retryable: response.status === 404 || response.status >= 500,
      };
    }
    const expected = Number.parseInt(response.headers.get('content-length') ?? '', 10);
    const chunks: Uint8Array[] = [];
    let received = 0;
    let streamBroke = false;
    const reader = response.body?.getReader();
    if (reader) {
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) {
            break;
          }
          received += value.byteLength;
          if (received > MAX_BODY_BYTES) {
            return { ok: false, error: `FxEmbed: response exceeds ${MAX_BODY_BYTES} bytes`, retryable: false };
          }
          chunks.push(value);
        }
      } catch {
        streamBroke = true;
      }
    }
    const text = new TextDecoder().decode(Buffer.concat(chunks));
    const complete = !streamBroke && !(Number.isFinite(expected) && received < expected);
    return { ok: true, text, complete };
  }
}

function sortByTime(tweets: TweetData[]): TweetData[] {
  const time = (tweet: TweetData) => (tweet.createdAt ? Date.parse(tweet.createdAt) : 0);
  return tweets.slice().sort((a, b) => time(a) - time(b));
}

function sortResultByTime(result: SearchResult): SearchResult {
  if (result.success) {
    return { ...result, tweets: sortByTime(result.tweets) };
  }
  return { ...result, tweets: result.tweets && sortByTime(result.tweets) };
}
