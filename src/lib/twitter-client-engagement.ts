import type { AbstractConstructor, Mixin, TwitterClientBase } from './twitter-client-base.js';
import { TWITTER_API_BASE } from './twitter-client-constants.js';
import type { MutationResult } from './twitter-client-types.js';

export interface TwitterClientEngagementMethods {
  like(tweetId: string): Promise<MutationResult>;
  unlike(tweetId: string): Promise<MutationResult>;
}

type FavoriteOperation = 'FavoriteTweet' | 'UnfavoriteTweet';

const RESULT_FIELD: Record<FavoriteOperation, string> = {
  FavoriteTweet: 'favorite_tweet',
  UnfavoriteTweet: 'unfavorite_tweet',
};

const ALREADY_FAVORITED = 139;

export function withEngagement<TBase extends AbstractConstructor<TwitterClientBase>>(
  Base: TBase,
): Mixin<TBase, TwitterClientEngagementMethods> {
  abstract class TwitterClientEngagement extends Base {
    // biome-ignore lint/complexity/noUselessConstructor lint/suspicious/noExplicitAny: TS mixin constructor requirement.
    constructor(...args: any[]) {
      super(...args);
    }

    async like(tweetId: string): Promise<MutationResult> {
      return this.favoriteMutation('FavoriteTweet', tweetId);
    }

    async unlike(tweetId: string): Promise<MutationResult> {
      return this.favoriteMutation('UnfavoriteTweet', tweetId);
    }

    private async favoriteMutation(operation: FavoriteOperation, tweetId: string): Promise<MutationResult> {
      const post = async () => {
        const queryId = await this.getQueryId(operation);
        return this.fetchWithTimeout(`${TWITTER_API_BASE}/${queryId}/${operation}`, {
          method: 'POST',
          headers: { ...this.getHeaders(), referer: `https://x.com/i/status/${tweetId}` },
          body: JSON.stringify({ variables: { tweet_id: tweetId }, queryId }),
        });
      };

      try {
        let response = await post();
        if (response.status === 404) {
          await this.refreshQueryIds();
          response = await post();
        }
        if (!response.ok) {
          return { success: false, error: this.formatHttpError(response, await response.text()) };
        }

        const data = (await response.json()) as {
          data?: Record<string, unknown>;
          errors?: Array<{ message: string; code?: number }>;
        };
        if (data.data?.[RESULT_FIELD[operation]] === 'Done') {
          return { success: true };
        }
        if (data.errors?.some((e) => e.code === ALREADY_FAVORITED)) {
          return { success: true };
        }
        if (data.errors && data.errors.length > 0) {
          return { success: false, error: data.errors.map((e) => e.message).join(', ') };
        }
        return { success: false, error: `X did not confirm ${operation} (no ${RESULT_FIELD[operation]} in response)` };
      } catch (error) {
        return { success: false, error: error instanceof Error ? error.message : String(error) };
      }
    }
  }

  return TwitterClientEngagement;
}
