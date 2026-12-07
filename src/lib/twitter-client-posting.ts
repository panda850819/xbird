import type { AbstractConstructor, Mixin, TwitterClientBase } from './twitter-client-base.js';
import { TWITTER_API_BASE } from './twitter-client-constants.js';
import type { CreateTweetResponse, TweetResult } from './twitter-client-types.js';

export interface TwitterClientPostingMethods {
  tweet(text: string, mediaIds?: string[]): Promise<TweetResult>;
  reply(text: string, replyToTweetId: string, mediaIds?: string[]): Promise<TweetResult>;
}

export function withPosting<TBase extends AbstractConstructor<TwitterClientBase>>(
  Base: TBase,
): Mixin<TBase, TwitterClientPostingMethods> {
  abstract class TwitterClientPosting extends Base {
    // biome-ignore lint/complexity/noUselessConstructor lint/suspicious/noExplicitAny: TS mixin constructor requirement.
    constructor(...args: any[]) {
      super(...args);
    }

    /**
     * Post a new tweet
     */
    async tweet(text: string, mediaIds?: string[]): Promise<TweetResult> {
      return this.createTweet(text, mediaIds);
    }

    /**
     * Reply to an existing tweet
     */
    async reply(text: string, replyToTweetId: string, mediaIds?: string[]): Promise<TweetResult> {
      return this.createTweet(text, mediaIds, { in_reply_to_tweet_id: replyToTweetId, exclude_reply_user_ids: [] });
    }

    private async createTweet(
      text: string,
      mediaIds: string[] | undefined,
      reply?: { in_reply_to_tweet_id: string; exclude_reply_user_ids: string[] },
    ): Promise<TweetResult> {
      await this.ensureClientUserId();
      const variables = {
        tweet_text: text,
        ...(reply ? { reply } : {}),
        media: {
          media_entities: (mediaIds ?? []).map((id) => ({ media_id: id, tagged_users: [] })),
          possibly_sensitive: false,
        },
        semantic_annotation_ids: [],
      };

      return this.withRelayQuery<TweetResult>('CreateTweet', async ({ queryId, providers }) => {
        try {
          const response = await this.fetchWithTimeout(`${TWITTER_API_BASE}/${queryId}/CreateTweet`, {
            method: 'POST',
            headers: { ...this.getHeaders(), referer: 'https://x.com/compose/post' },
            body: JSON.stringify({
              variables: { ...variables, ...Object.fromEntries(providers.map((name) => [name, false])) },
              queryId,
            }),
          });

          if (!response.ok) {
            const body = await response.text();
            return {
              success: false,
              error: this.formatHttpError(response, body),
              staleQuery: response.status === 404 || response.status === 422,
            };
          }

          const data = (await response.json()) as CreateTweetResponse;
          if (data.errors && data.errors.length > 0) {
            const error = data.errors
              .map((e) => (typeof e.code === 'number' ? `${e.message} (${e.code})` : e.message))
              .join(', ');
            return { success: false, error, staleQuery: error.includes('must be defined') };
          }

          const tweetId = data.data?.create_tweet?.tweet_results?.rest_id;
          if (tweetId) {
            return { success: true, tweetId };
          }
          // A retired query ID answers 200 with empty tweet_results and posts nothing.
          return {
            success: false,
            error:
              'X did not confirm the tweet (empty create_tweet.tweet_results). Run `xbird query-ids --fresh` and check your profile before retrying.',
          };
        } catch (error) {
          return { success: false, error: error instanceof Error ? error.message : String(error) };
        }
      });
    }
  }

  return TwitterClientPosting;
}
