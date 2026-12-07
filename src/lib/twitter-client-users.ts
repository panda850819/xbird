import { type RuntimeQueryIdSnapshot, runtimeQueryIds } from './runtime-query-ids.js';
import {
  type AbstractConstructor,
  type Mixin,
  QUERY_ID_REFRESH_INTERVAL_MS,
  type TwitterClientBase,
} from './twitter-client-base.js';
import {
  RELAY_QUERY_IDS,
  REQUIRED_RELAY_PROVIDER_VARIABLES,
  SETTINGS_NAME_REGEX,
  SETTINGS_SCREEN_NAME_REGEX,
  SETTINGS_USER_ID_REGEX,
  SETTINGS_VIEWER_ID_REGEX,
  SETTINGS_VIEWER_SCREEN_NAME_REGEX,
  TWITTER_API_BASE,
} from './twitter-client-constants.js';
import { buildFollowingFeatures } from './twitter-client-features.js';
import type { CurrentUserOptions, CurrentUserResult, FollowingResult } from './twitter-client-types.js';
import {
  extractCursorFromInstructions,
  parseRelayUserTimeline,
  parseUsersFromInstructions,
  type RelayTimelineInstruction,
} from './twitter-client-utils.js';
import { readCachedViewer, writeCachedViewer } from './viewer-cache.js';

type RelayTimeline = { id?: string; timeline?: { instructions?: RelayTimelineInstruction[] } };
type RelayOperationName = keyof typeof RELAY_QUERY_IDS;

function relayQuery(snapshot: RuntimeQueryIdSnapshot | undefined, operation: RelayOperationName) {
  return {
    queryId: snapshot?.ids[operation] ?? RELAY_QUERY_IDS[operation],
    providers: snapshot?.providers?.[operation] ?? REQUIRED_RELAY_PROVIDER_VARIABLES,
  };
}

export interface TwitterClientUserMethods {
  getCurrentUser(options?: CurrentUserOptions): Promise<CurrentUserResult>;
  getFollowing(userId: string, count?: number, cursor?: string): Promise<FollowingResult>;
  getFollowers(screenName: string, count?: number, cursor?: string): Promise<FollowingResult>;
}

export function withUsers<TBase extends AbstractConstructor<TwitterClientBase>>(
  Base: TBase,
): Mixin<TBase, TwitterClientUserMethods> {
  abstract class TwitterClientUsers extends Base {
    // biome-ignore lint/complexity/noUselessConstructor lint/suspicious/noExplicitAny: TS mixin constructor requirement.
    constructor(...args: any[]) {
      super(...args);
    }

    private async getFollowingQueryIds(): Promise<string[]> {
      const primary = await this.getQueryId('Following');
      // Older IDs stay as 404 fallbacks.
      return Array.from(new Set([primary, 'mWYeougg_ocJS2Vr1Vt28w', 'BEkNpEt5pNETESoqMsTEGA']));
    }

    /**
     * Fetch the account associated with the current cookies
     */
    async getCurrentUser(options: CurrentUserOptions = {}): Promise<CurrentUserResult> {
      if (!options.fresh) {
        const cached = await readCachedViewer(this.authToken);
        if (cached) {
          return { success: true, user: cached };
        }
      }
      const result = await this.fetchCurrentUserFromSettingsPage();
      if (result.success && result.user) {
        await writeCachedViewer(this.authToken, result.user);
      }
      return result;
    }

    private async fetchCurrentUserFromSettingsPage(): Promise<CurrentUserResult> {
      let lastError: string | undefined;

      // X removed the REST account endpoints (account/settings.json, verify_credentials.json);
      // the authenticated settings page is the remaining source for the viewer.
      const profilePages = ['https://x.com/settings/account'];
      for (const page of profilePages) {
        try {
          const response = await this.fetchWithTimeout(page, {
            headers: {
              cookie: this.cookieHeader,
              'user-agent': this.userAgent,
            },
          });

          if (!response.ok) {
            lastError = `HTTP ${response.status} (settings page)`;
            continue;
          }

          const html = await response.text();
          const viewerId = SETTINGS_VIEWER_ID_REGEX.exec(html)?.[1];
          const viewerScreenName = SETTINGS_VIEWER_SCREEN_NAME_REGEX.exec(html)?.[1];
          const hasViewer = Boolean(viewerId && viewerScreenName);

          const username = hasViewer ? viewerScreenName : SETTINGS_SCREEN_NAME_REGEX.exec(html)?.[1];
          const userId = hasViewer ? viewerId : SETTINGS_USER_ID_REGEX.exec(html)?.[1];
          const name = hasViewer
            ? viewerDisplayName(html, viewerScreenName as string)
            : SETTINGS_NAME_REGEX.exec(html)?.[1]?.replace(/\\"/g, '"');

          if (username && userId) {
            return {
              success: true,
              user: {
                id: userId,
                username,
                name: name || username,
              },
            };
          }

          lastError = 'Could not parse settings page for user info';
        } catch (error) {
          lastError = error instanceof Error ? error.message : String(error);
        }
      }

      return {
        success: false,
        error: lastError ?? 'Unknown error fetching current user',
      };
    }

    /**
     * Get users that a user is following
     */
    async getFollowing(userId: string, count = 20, cursor?: string): Promise<FollowingResult> {
      const variables: Record<string, unknown> = {
        userId,
        count,
        includePromotedContent: false,
      };

      if (cursor) {
        variables.cursor = cursor;
      }

      const features = buildFollowingFeatures();

      const tryOnce = async () => {
        let lastError: string | undefined;
        let had404 = false;
        const queryIds = await this.getFollowingQueryIds();

        for (const queryId of queryIds) {
          try {
            const { response, getError } = await this.fetchGraphqlRead({
              queryId,
              operation: 'Following',
              variables,
              features,
            });

            if (response.status === 404) {
              had404 = true;
              lastError = `HTTP ${response.status}`;
              continue;
            }

            if (!response.ok) {
              const text = await response.text();
              return { success: false as const, error: this.formatHttpError(response, text, getError), had404 };
            }

            const data = (await response.json()) as {
              data?: {
                user?: {
                  result?: {
                    timeline?: {
                      timeline?: {
                        instructions?: Array<{ type?: string; entries?: Array<unknown> }>;
                      };
                    };
                  };
                };
              };
              errors?: Array<{ message: string }>;
            };

            if (data.errors && data.errors.length > 0) {
              return { success: false as const, error: data.errors.map((e) => e.message).join(', '), had404 };
            }

            const instructions = data.data?.user?.result?.timeline?.timeline?.instructions;
            const users = parseUsersFromInstructions(instructions);
            const nextCursor = extractCursorFromInstructions(
              instructions as Array<{ entries?: Array<{ content?: unknown }> }> | undefined,
            );

            return { success: true as const, users, nextCursor, had404 };
          } catch (error) {
            lastError = error instanceof Error ? error.message : String(error);
          }
        }

        return { success: false as const, error: lastError ?? 'Unknown error fetching following', had404 };
      };

      const firstAttempt = await tryOnce();
      if (firstAttempt.success) {
        return { success: true, users: firstAttempt.users, nextCursor: firstAttempt.nextCursor };
      }

      if (firstAttempt.had404) {
        await this.refreshQueryIds();
        const secondAttempt = await tryOnce();
        if (secondAttempt.success) {
          return { success: true, users: secondAttempt.users, nextCursor: secondAttempt.nextCursor };
        }

        return { success: false, error: secondAttempt.error };
      }

      return { success: false, error: firstAttempt.error };
    }

    /**
     * Get users that follow a user. `cursor` is the opaque `nextCursor` of a previous page.
     */
    async getFollowers(screenName: string, count = 20, cursor?: string): Promise<FollowingResult> {
      let operation: RelayOperationName;
      let variables: Record<string, unknown>;
      if (cursor) {
        const separator = cursor.indexOf(':');
        if (separator <= 0) {
          return { success: false, error: 'Invalid followers cursor. Pass the nextCursor from a previous page.' };
        }
        operation = 'genericTimelineQuery';
        variables = { timelineId: cursor.slice(0, separator), count, cursor: cursor.slice(separator + 1) };
      } else {
        operation = 'followersQuery';
        variables = { screenName, count };
      }

      const fetchPage = async ({
        queryId,
        providers,
      }: ReturnType<typeof relayQuery>): Promise<FollowingResult & { staleQuery?: boolean }> => {
        const params = new URLSearchParams({
          variables: JSON.stringify({ ...variables, ...Object.fromEntries(providers.map((name) => [name, false])) }),
        });

        try {
          const response = await this.fetchWithTimeout(
            `${TWITTER_API_BASE}/${queryId}/${operation}?${params.toString()}`,
            { method: 'GET', headers: this.getHeaders() },
          );

          if (!response.ok) {
            const text = await response.text();
            return {
              success: false,
              error: this.formatHttpError(response, text),
              staleQuery: response.status === 404 || response.status === 422,
            };
          }

          const data = (await response.json()) as {
            data?: {
              user_result_by_screen_name?: { result?: { followers_timeline?: RelayTimeline } };
              timeline?: RelayTimeline;
            };
            errors?: Array<{ message: string }>;
          };

          if (data.errors && data.errors.length > 0) {
            const error = data.errors.map((e) => e.message).join(', ');
            return { success: false, error, staleQuery: error.includes('must be defined') };
          }

          const timeline = cursor
            ? data.data?.timeline
            : data.data?.user_result_by_screen_name?.result?.followers_timeline;
          const { users, nextCursor } = parseRelayUserTimeline(timeline?.timeline?.instructions);
          return {
            success: true,
            users,
            nextCursor: nextCursor && timeline?.id ? `${timeline.id}:${nextCursor}` : undefined,
          };
        } catch (error) {
          return { success: false, error: error instanceof Error ? error.message : String(error) };
        }
      };

      const cached = relayQuery((await runtimeQueryIds.getSnapshotInfo())?.snapshot, operation);
      const { staleQuery, ...first } = await fetchPage(cached);
      if (!staleQuery) {
        return first;
      }

      const refreshed = await runtimeQueryIds
        .refresh(Object.keys(RELAY_QUERY_IDS), { maxAttemptAgeMs: QUERY_ID_REFRESH_INTERVAL_MS })
        .catch(() => null);
      const discovered = relayQuery(refreshed?.snapshot, operation);
      if (discovered.queryId === cached.queryId && discovered.providers.join() === cached.providers.join()) {
        return first;
      }
      const { staleQuery: _, ...retried } = await fetchPage(discovered);
      return retried;
    }
  }

  return TwitterClientUsers;
}

const SCREEN_NAME_REGEX = /^\w+$/;

/** Display name from the viewer's escaped user JSON: \"name\":\"…\",\"screen_name\":\"<handle>\" */
function viewerDisplayName(html: string, screenName: string): string | undefined {
  if (!SCREEN_NAME_REGEX.test(screenName)) {
    return undefined;
  }
  const match = new RegExp(`\\\\"name\\\\":\\\\"([^"\\\\]*)\\\\",\\\\"screen_name\\\\":\\\\"${screenName}\\\\"`).exec(
    html,
  );
  return match?.[1] || undefined;
}
