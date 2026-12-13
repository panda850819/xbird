import type { TweetData } from './twitter-client-types.js';

const EPOCH_DIGITS = /^\d+$/;
const RELATIVE = /^(\d+)([mhd])$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}/;
const UNIT_MS = { m: 60_000, h: 3_600_000, d: 86_400_000 } as const;
/** Epoch values with this many digits or more are milliseconds; shorter ones are seconds. */
const EPOCH_MS_MIN_DIGITS = 12;

/** `--since` value: ISO 8601, epoch seconds or milliseconds, or a relative `30m` / `24h` / `7d` before `nowMs`. */
export function parseSince(
  raw: string,
  nowMs: number = Date.now(),
): { ok: true; ms: number } | { ok: false; error: string } {
  const value = raw.trim();
  const relative = RELATIVE.exec(value);
  if (relative) {
    const [, amount, unit] = relative;
    return { ok: true, ms: nowMs - Number(amount) * UNIT_MS[unit as keyof typeof UNIT_MS] };
  }
  if (EPOCH_DIGITS.test(value)) {
    const n = Number(value);
    return { ok: true, ms: value.length >= EPOCH_MS_MIN_DIGITS ? n : n * 1000 };
  }
  const ms = ISO_DATE.test(value) ? Date.parse(value) : Number.NaN;
  if (Number.isNaN(ms)) {
    return { ok: false, error: `Invalid --since "${raw}". Expected ISO 8601, epoch seconds/ms, or 30m / 24h / 7d.` };
  }
  return { ok: true, ms };
}

const tweetMs = (tweet: TweetData): number => (tweet.createdAt ? Date.parse(tweet.createdAt) : Number.NaN);

/**
 * X lists a repost under the reposter with `RT @` text; FxEmbed maps it to the
 * original status, so its author is someone other than the profile owner.
 */
export function isRetweet(tweet: TweetData, handle: string): boolean {
  return tweet.text.startsWith('RT @') || tweet.author.username.toLowerCase() !== handle.toLowerCase();
}

export function isReply(tweet: TweetData): boolean {
  return Boolean(tweet.inReplyToStatusId);
}

export type UserTweetsFilter = {
  /** Profile owner; reposts are recognised against it. */
  handle: string;
  sinceMs?: number;
  excludeReplies?: boolean;
  excludeRetweets?: boolean;
};

export type DroppedCounts = { retweets: number; replies: number; beforeSince: number };

/** Keeps timeline order. A tweet dropped for several reasons is counted under the first that applies. */
export function filterUserTweets(
  tweets: TweetData[],
  filter: UserTweetsFilter,
): { tweets: TweetData[]; dropped: DroppedCounts } {
  const dropped: DroppedCounts = { retweets: 0, replies: 0, beforeSince: 0 };
  const kept = tweets.filter((tweet) => {
    if (filter.excludeRetweets && isRetweet(tweet, filter.handle)) {
      dropped.retweets += 1;
      return false;
    }
    if (filter.excludeReplies && isReply(tweet)) {
      dropped.replies += 1;
      return false;
    }
    if (filter.sinceMs !== undefined && !(tweetMs(tweet) >= filter.sinceMs)) {
      dropped.beforeSince += 1;
      return false;
    }
    return true;
  });
  return { tweets: kept, dropped };
}

/**
 * Whether the timeline read so far has gone past `sinceMs`.
 *
 * Only the owner's own non-repost posts count, in timeline order: a repost
 * from FxEmbed carries the original's date. A post flagged `isPinned` never
 * counts. When reading from the top, the first counted post may be a pinned
 * post FxEmbed did not flag, so it alone proves nothing; any later post older
 * than `sinceMs` does. Resuming from a cursor has no pinned post to skip.
 */
export function reachedSince(
  tweets: TweetData[],
  opts: { handle: string; sinceMs: number; fromTop: boolean },
): boolean {
  const ordered = tweets.filter((tweet) => !tweet.isPinned && !isRetweet(tweet, opts.handle));
  const firstEvidence = opts.fromTop ? 1 : 0;
  return ordered.some((tweet, index) => index >= firstEvidence && tweetMs(tweet) < opts.sinceMs);
}

/**
 * Why paging stopped. `reached-since` and `timeline-end` (the source gave no
 * further cursor) mean every post in the window was read; `max-pages`, `count`,
 * `stalled` (the source repeated its cursor) and `error` mean older ones may be missing.
 * `count` means `-n` was reached; the page that reached it is kept whole, so
 * `nextCursor` resumes the read with nothing skipped. Reaching `-n` on the last
 * page is `timeline-end`: that page is kept whole too, so nothing is missing.
 */
export type UserTweetsStopReason = 'reached-since' | 'timeline-end' | 'max-pages' | 'count' | 'stalled' | 'error';

export type UserTweetsCompleteness = {
  /** The window start, ISO 8601 UTC. */
  since: string;
  complete: boolean;
  stopReason: UserTweetsStopReason;
};

export function judgeCompleteness(opts: {
  tweets: TweetData[];
  nextCursor?: string;
  stalled?: boolean;
  handle: string;
  sinceMs: number;
  fromTop: boolean;
  countLimit: number;
}): UserTweetsCompleteness {
  const since = new Date(opts.sinceMs).toISOString();
  if (reachedSince(opts.tweets, opts)) {
    return { since, complete: true, stopReason: 'reached-since' };
  }
  if (!opts.nextCursor && !opts.stalled) {
    return { since, complete: true, stopReason: 'timeline-end' };
  }
  if (opts.tweets.length >= opts.countLimit) {
    return { since, complete: false, stopReason: 'count' };
  }
  return { since, complete: false, stopReason: opts.stalled ? 'stalled' : 'max-pages' };
}
