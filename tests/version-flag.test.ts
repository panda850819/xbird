import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { getCliVersion } from '../src/lib/version.js';

const cliPath = join(import.meta.dirname, '..', 'src', 'cli.ts');

describe('version flags', () => {
  it.each(['-v', '-V', '--version'])('%s prints the version and exits 0', (flag) => {
    const result = spawnSync(cliPath, [flag], { encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } });
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe(getCliVersion());
  });

  it('help lists -v, --version', () => {
    const result = spawnSync(cliPath, ['--help'], { encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } });
    expect(result.stdout).toContain('-v, --version');
  });
});
