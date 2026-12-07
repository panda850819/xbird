// biome-ignore lint/correctness/useImportExtensions: JSON module import doesn't use .js extension.
import queryIds from './query-ids.json' with { type: 'json' };

export const TWITTER_API_BASE = 'https://x.com/i/api/graphql';
export const TWITTER_GRAPHQL_POST_URL = 'https://x.com/i/api/graphql';
export const TWITTER_UPLOAD_URL = 'https://upload.twitter.com/i/media/upload.json';
export const TWITTER_MEDIA_METADATA_URL = 'https://x.com/i/api/1.1/media/metadata/create.json';
export const TWITTER_STATUS_UPDATE_URL = 'https://x.com/i/api/1.1/statuses/update.json';
export const SETTINGS_SCREEN_NAME_REGEX = /"screen_name":"([^"]+)"/;
export const SETTINGS_USER_ID_REGEX = /"user_id"\s*:\s*"(\d+)"/;
// The settings page embeds the logged-in viewer as plain JSON fields; prefer these over the
// generic screen_name/user_id matches, which can belong to other users on the page.
export const SETTINGS_VIEWER_ID_REGEX = /"viewerId"\s*:\s*"(\d+)"/;
export const SETTINGS_VIEWER_SCREEN_NAME_REGEX = /"viewerScreenName"\s*:\s*"([^"]+)"/;
export const SETTINGS_NAME_REGEX = /"name":"([^"\\]*(?:\\.[^"\\]*)*)"/;

// Query IDs rotate frequently; the values in query-ids.json are refreshed by
// scripts/update-query-ids.ts. The fallback values keep the client usable if
// the file is missing or incomplete.
export const FALLBACK_QUERY_IDS = {
  CreateTweet: 'TAJw1rBsjAtdNgTdlo2oeg',
  CreateRetweet: 'ojPdsZsimiJrUGLR1sjUtA',
  FavoriteTweet: 'lI07N6Otwv1PhnEgXILM7A',
  DeleteBookmark: 'Wlmlj2-xzyS1GN3a6cj-mQ',
  TweetDetail: '97JF30KziU00483E_8elBA',
  SearchTimeline: 'M1jEez78PEfVfbQLvlWMvQ',
  UserArticlesTweets: '8zBy9h4L90aDL02RsBcCFg',
  UserTweets: '7_KBXBpG0zBPRN6UCIV0-w',
  Bookmarks: 'RV1g3b8n_SGOHwkqKYSCFw',
  Following: 'ath0FIohYC_c3Hj3SsxoCg',
  Followers: 'kuFUYP9eV1FPoEy4N-pi7w',
  Likes: 'JR2gceKucIKcVNB_9JkhsA',
  BookmarkFolderTimeline: 'KJIQpsvxrTfRIlbaRIySHQ',
  ListOwnerships: 'wQcOSjSQ8NtgxIwvYl1lMg',
  ListMemberships: 'BlEXXdARdSeL_0KyKHHvvg',
  ListLatestTweetsTimeline: '2TemLyqrMpTeAmysdbnVqw',
  ListByRestId: 'wXzyA5vM_aVkBL9G8Vp3kw',
  HomeTimeline: 'edseUwk9sP5Phz__9TIRnA',
  HomeLatestTimeline: 'iOEZpOdfekFsxSlPQCQtPg',
  ExploreSidebar: 'lpSN4M6qpimkF4nRFPE3nQ',
  ExplorePage: 'kheAINB_4pzRDqkzG3K-ng',
  GenericTimelineById: 'uGSr7alSjR9v6QJAIaqSKQ',
  TrendHistory: 'Sj4T-jSB9pr0Mxtsc1UKZQ',
} as const;

export type OperationName = keyof typeof FALLBACK_QUERY_IDS;

export const QUERY_IDS: Record<OperationName, string> = {
  ...FALLBACK_QUERY_IDS,
  ...(queryIds as Partial<Record<OperationName, string>>),
};

export const TARGET_QUERY_ID_OPERATIONS = Object.keys(FALLBACK_QUERY_IDS) as Array<OperationName>;

// x-web Relay operations. Their IDs are not discovered at runtime yet (issue #16).
export const RELAY_QUERY_IDS = {
  followersQuery: 'GiHMXSqwRCO_44xgE_VZww',
  genericTimelineQuery: 'RxN79tmBzl_syiit0utIBw',
} as const;

// The server rejects a Relay request with 422 unless every provider variable is defined.
export const RELAY_PROVIDER_VARIABLES = {
  __relay_internal__pv__xclientsfeaturesappviewerisloggedinrelayprovider: false,
  __relay_internal__pv__xclientsfeaturestranslationgroktranslatedpostenabledrelayprovider: false,
  __relay_internal__pv__replydownvoteenabledrelayprovider: false,
  __relay_internal__pv__xclientsfeaturestweetcomponentsgrokanalyzepostrelayprovider: false,
  __relay_internal__pv__liveeventpostcontextenabledrelayprovider: false,
  __relay_internal__pv__xclientsfeaturestweetsportspostcontextenabledrelayprovider: false,
  __relay_internal__pv__xclientsfeaturestranslationnoteautotranslationenabledrelayprovider: false,
  __relay_internal__pv__xclientsfeaturestweetcomponentspostctapostctafetchenabledrelayprovider: false,
  __relay_internal__pv__timelineuserbioautotranslationrelayprovider: false,
} as const;
