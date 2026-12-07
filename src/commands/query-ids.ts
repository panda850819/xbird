import type { Command } from 'commander';
import type { CliContext } from '../cli/shared.js';
import {
  type FeatureOverrides,
  getFeatureOverridesSnapshot,
  refreshFeatureOverridesCache,
} from '../lib/runtime-features.js';
import { runtimeQueryIds } from '../lib/runtime-query-ids.js';
import { RELAY_QUERY_IDS } from '../lib/twitter-client-constants.js';

function countFeatureOverrides(overrides: FeatureOverrides): number {
  let count = 0;
  if (overrides.global) {
    count += Object.keys(overrides.global).length;
  }
  if (overrides.sets) {
    for (const setOverrides of Object.values(overrides.sets)) {
      count += Object.keys(setOverrides).length;
    }
  }
  return count;
}

export function registerQueryIdsCommand(program: Command, ctx: CliContext): void {
  program
    .command('query-ids')
    .description('Show or refresh cached Twitter GraphQL query IDs')
    .option('--json', 'Output as JSON')
    .option('--fresh', 'Force refresh (downloads X client bundles, ~15 s)', false)
    .action(async (cmdOpts: { json?: boolean; fresh?: boolean }) => {
      const operations = [
        'CreateTweet',
        'CreateRetweet',
        'FavoriteTweet',
        'TweetDetail',
        'SearchTimeline',
        'UserArticlesTweets',
        'Bookmarks',
        'Following',
        'Likes',
        ...Object.keys(RELAY_QUERY_IDS),
      ];

      if (cmdOpts.fresh) {
        console.error(`${ctx.p('info')}Refreshing GraphQL query IDs…`);
        await runtimeQueryIds.refresh(operations, { force: true });
        console.error(`${ctx.p('info')}Refreshing feature overrides…`);
        await refreshFeatureOverridesCache();
      }

      const featureSnapshot = getFeatureOverridesSnapshot();
      const info = await runtimeQueryIds.getSnapshotInfo();
      if (!info) {
        if (cmdOpts.json) {
          ctx.printJson({
            cached: false,
            cachePath: runtimeQueryIds.cachePath,
            featuresPath: featureSnapshot.cachePath,
            features: featureSnapshot.overrides,
          });
          return;
        }
        console.log(`${ctx.p('warn')}No cached query IDs yet.`);
        console.log(`${ctx.p('info')}Run: xbird query-ids --fresh`);
        console.log(`features_path: ${featureSnapshot.cachePath}`);
        return;
      }

      if (cmdOpts.json) {
        ctx.printJson({
          cached: true,
          cachePath: info.cachePath,
          fetchedAt: info.snapshot.fetchedAt,
          isFresh: info.isFresh,
          ageMs: info.ageMs,
          ids: info.snapshot.ids,
          providers: info.snapshot.providers,
          discovery: info.snapshot.discovery,
          featuresPath: featureSnapshot.cachePath,
          features: featureSnapshot.overrides,
        });
        return;
      }

      console.log(`${ctx.p('ok')}GraphQL query IDs cached`);
      console.log(`path: ${info.cachePath}`);
      console.log(`fetched_at: ${info.snapshot.fetchedAt}`);
      console.log(`fresh: ${info.isFresh ? 'yes' : 'no'}`);
      console.log(`ops: ${Object.keys(info.snapshot.ids).length}`);
      for (const [name, id] of Object.entries(info.snapshot.ids)) {
        const providers = info.snapshot.providers?.[name];
        console.log(`  ${name}: ${id}${providers ? ` (providers: ${providers.length})` : ''}`);
      }
      console.log(`features_path: ${featureSnapshot.cachePath}`);
      console.log(`features: ${countFeatureOverrides(featureSnapshot.overrides)}`);
    });
}
