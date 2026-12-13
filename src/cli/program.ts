import { Command, Option } from 'commander';
import { registerBookmarksCommand } from '../commands/bookmarks.js';
import { registerCheckCommand } from '../commands/check.js';
import { registerHelpCommand } from '../commands/help.js';
import { registerHomeCommand } from '../commands/home.js';
import { registerLikeCommands } from '../commands/like.js';
import { registerListsCommand } from '../commands/lists.js';
import { registerNewsCommand } from '../commands/news.js';
import { registerPostCommands } from '../commands/post.js';
import { registerQueryIdsCommand } from '../commands/query-ids.js';
import { registerReadCommands } from '../commands/read.js';
import { registerSearchCommands } from '../commands/search.js';
import { registerUnbookmarkCommand } from '../commands/unbookmark.js';
import { registerUserTweetsCommand } from '../commands/user-tweets.js';
import { registerUserCommands } from '../commands/users.js';
import { getCliVersion } from '../lib/version.js';
import { type CliContext, collectCookieSource } from './shared.js';

export const KNOWN_COMMANDS = new Set([
  'tweet',
  'reply',
  'query-ids',
  'read',
  'replies',
  'thread',
  'search',
  'mentions',
  'bookmarks',
  'unbookmark',
  'like',
  'unlike',
  'following',
  'followers',
  'likes',
  'lists',
  'list-timeline',
  'home',
  'user-tweets',
  'news',
  'trending',
  'help',
  'whoami',
  'check',
]);

export function createProgram(ctx: CliContext): Command {
  const program: Command = new Command();
  program.exitOverride();

  program.configureHelp({
    showGlobalOptions: true,
    styleTitle: (t) => ctx.colors.section(t),
    styleUsage: (t) => ctx.colors.description(t),
    styleCommandText: (t) => ctx.colors.command(t),
    styleCommandDescription: (t) => ctx.colors.muted(t),
    styleOptionTerm: (t) => ctx.colors.option(t),
    styleOptionText: (t) => ctx.colors.option(t),
    styleOptionDescription: (t) => ctx.colors.muted(t),
    styleArgumentTerm: (t) => ctx.colors.argument(t),
    styleArgumentText: (t) => ctx.colors.argument(t),
    styleArgumentDescription: (t) => ctx.colors.muted(t),
    styleSubcommandTerm: (t) => ctx.colors.command(t),
    styleSubcommandText: (t) => ctx.colors.command(t),
    styleSubcommandDescription: (t) => ctx.colors.muted(t),
    styleDescriptionText: (t) => ctx.colors.muted(t),
  });

  const collect = (value: string, previous: string[] = []): string[] => {
    previous.push(value);
    return previous;
  };

  program.addHelpText(
    'beforeAll',
    () =>
      `${ctx.colors.banner('xbird')} ${ctx.colors.muted(getCliVersion())} ${ctx.colors.subtitle(
        '— unofficial, script-friendly X CLI',
      )}`,
  );

  program
    .name('xbird')
    .description('Read, search, publish, and organize X posts via the web GraphQL API')
    .version(getCliVersion(), '-v, --version', 'output the version number')
    .addOption(new Option('-V').hideHelp())
    .on('option:V', () => {
      process.stdout.write(`${getCliVersion()}\n`);
      process.exit(0);
    });

  const formatExample = (command: string, description: string): string =>
    `${ctx.colors.command(`  ${command}`)}\n${ctx.colors.muted(`    ${description}`)}`;

  program.addHelpText(
    'afterAll',
    () =>
      `\n${ctx.colors.section('Examples')}\n${[
        formatExample('xbird whoami', 'Show the logged-in account via GraphQL cookies'),
        formatExample('xbird --firefox-profile default-release whoami', 'Use Firefox profile cookies'),
        formatExample('xbird tweet "hello from xbird"', 'Send a tweet'),
        formatExample(
          'xbird 1234567890123456789 --json',
          'Read a tweet (ID or URL shorthand for `read`) and print JSON',
        ),
      ].join('\n\n')}\n\n${ctx.colors.section('Shortcuts')}\n${[
        formatExample('xbird <tweet-id-or-url> [--json]', 'Shorthand for `xbird read <tweet-id-or-url>`'),
      ].join('\n\n')}\n\n${ctx.colors.section('JSON Output')}\n${ctx.colors.muted(
        `  Add ${ctx.colors.option('--json')} to any command for a stable ${ctx.colors.argument('{ ok, data/error, meta }')} envelope`,
      )}\n${ctx.colors.muted(
        `  Add ${ctx.colors.option('--json-full')} to include raw API response in ${ctx.colors.argument('_raw')} field (tweet commands only)`,
      )}\n${ctx.colors.muted(`  (Run ${ctx.colors.command('xbird <command> --help')} to see per-command flags.)`)}`,
  );

  program.addHelpText(
    'afterAll',
    () =>
      `\n\n${ctx.colors.section('Config')}\n${ctx.colors.muted(
        `  Reads ${ctx.colors.argument('~/.config/xbird/config.json5')} and ${ctx.colors.argument('./.xbirdrc.json5')} (JSON5)`,
      )}\n${ctx.colors.muted(
        `  Supports: chromeProfile, firefoxProfile, cookieSource, cookieTimeoutMs, timeoutMs, quoteDepth`,
      )}\n\n${ctx.colors.section('Env')}\n${ctx.colors.muted(
        `  ${ctx.colors.option('NO_COLOR')}, ${ctx.colors.option('XBIRD_TIMEOUT_MS')}, ${ctx.colors.option('XBIRD_COOKIE_TIMEOUT_MS')}, ${ctx.colors.option('XBIRD_QUOTE_DEPTH')}, ${ctx.colors.option('XBIRD_DISABLE_LIVE_WRITES')}, ${ctx.colors.option('XBIRD_FXEMBED')}=0, ${ctx.colors.option('XBIRD_FXEMBED_RETRY_MS')}`,
      )}`,
  );

  program
    .option('--auth-token <token>', 'Twitter auth_token cookie')
    .option('--ct0 <token>', 'Twitter ct0 cookie')
    .option('--chrome-profile <name>', 'Chrome profile name for cookie extraction', ctx.config.chromeProfile)
    .option('--firefox-profile <name>', 'Firefox profile name for cookie extraction', ctx.config.firefoxProfile)
    .option('--cookie-timeout <ms>', 'Cookie extraction timeout in milliseconds (keychain/OS helpers)')
    .option('--cookie-source <source>', 'Cookie source for browser cookie extraction (repeatable)', collectCookieSource)
    .option('--media <path>', 'Attach media file (repeatable, up to 4 images or 1 video)', collect)
    .option('--alt <text>', 'Alt text for the corresponding --media (repeatable)', collect)
    .option('--dry-run', 'Preview mutation commands without contacting X')
    .option('--expect-user <handle>', 'Require this authenticated account for mutation commands')
    .option('--timeout <ms>', 'Request timeout in milliseconds')
    .option('--quote-depth <depth>', 'Max quoted tweet depth (default: 1; 0 disables)')
    .option('--plain', 'Plain output (stable, no emoji, no color)')
    .option('--no-emoji', 'Disable emoji output')
    .option('--no-color', 'Disable ANSI colors (or set NO_COLOR)');

  program.hook('preAction', (_thisCommand, actionCommand) => {
    ctx.applyOutputFromCommand(actionCommand);
  });

  registerHelpCommand(program, ctx);
  registerQueryIdsCommand(program, ctx);
  registerPostCommands(program, ctx);
  registerReadCommands(program, ctx);
  registerSearchCommands(program, ctx);
  registerBookmarksCommand(program, ctx);
  registerUnbookmarkCommand(program, ctx);
  registerLikeCommands(program, ctx);
  registerListsCommand(program, ctx);
  registerHomeCommand(program, ctx);
  registerUserCommands(program, ctx);
  registerUserTweetsCommand(program, ctx);
  registerNewsCommand(program, ctx);
  registerCheckCommand(program, ctx);

  return program;
}
