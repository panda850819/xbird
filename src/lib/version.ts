import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

declare const __dirname: string | undefined;

export const FALLBACK_VERSION = 'unknown';
const REF_PREFIX_REGEX = /^ref:\s*/i;
const LINE_SPLIT_REGEX = /\r?\n/;
const GITDIR_REGEX = /gitdir:\s*(.+)\s*$/i;

function readPackageVersionFromJsonFile(candidate: string): string | null {
  try {
    const raw = fs.readFileSync(candidate, 'utf8');
    const json = JSON.parse(raw) as { version?: unknown } | null;
    if (json && typeof json.version === 'string' && json.version.trim().length > 0) {
      return json.version.trim();
    }
    return null;
  } catch {
    return null;
  }
}

function readVersionFromTextFile(candidate: string): string | null {
  try {
    const raw = fs.readFileSync(candidate, 'utf8').trim();
    return raw.length > 0 ? raw : null;
  } catch {
    return null;
  }
}

function resolveStartDir(importMetaUrl?: string): string {
  if (typeof importMetaUrl === 'string' && importMetaUrl.trim().length > 0) {
    try {
      return path.dirname(fileURLToPath(importMetaUrl));
    } catch {
      // ignore
    }
  }

  if (typeof __dirname === 'string' && __dirname.length > 0) {
    return __dirname;
  }

  return process.cwd();
}

export function resolvePackageVersion(importMetaUrl?: string): string {
  const injected = typeof process === 'undefined' ? '' : (process.env.XBIRD_VERSION ?? '').trim();
  if (injected.length > 0) {
    return injected;
  }

  let dir = resolveStartDir(importMetaUrl);
  for (let i = 0; i < 10; i += 1) {
    const version =
      readPackageVersionFromJsonFile(path.join(dir, 'package.json')) ??
      readVersionFromTextFile(path.join(dir, 'VERSION'));
    if (version) {
      return version;
    }

    const parent = path.dirname(dir);
    if (parent === dir) {
      break;
    }
    dir = parent;
  }

  return FALLBACK_VERSION;
}

function resolveNearestPackageRoot(startDir: string): string | null {
  let dir = startDir;
  for (let i = 0; i < 10; i += 1) {
    if (readPackageVersionFromJsonFile(path.join(dir, 'package.json'))) {
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      break;
    }
    dir = parent;
  }
  return null;
}

function truncateSha(sha: string, length: number = 8): string {
  const trimmed = sha.trim();
  if (!trimmed) {
    return '';
  }
  if (trimmed.length <= length) {
    return trimmed;
  }
  return trimmed.slice(0, length);
}

// A linked worktree's git dir holds its own HEAD; branch refs and packed-refs
// live in the shared git dir named by its `commondir` file.
function refStoreDirs(gitDir: string): string[] {
  try {
    const common = fs.readFileSync(path.join(gitDir, 'commondir'), 'utf8').trim();
    if (common) {
      return [gitDir, path.resolve(gitDir, common)];
    }
  } catch {
    // not a linked worktree
  }
  return [gitDir];
}

function readRefSha(refsDir: string, ref: string): string | null {
  try {
    const sha = truncateSha(fs.readFileSync(path.join(refsDir, ref), 'utf8'));
    if (sha.length > 0) {
      return sha;
    }
  } catch {
    // fall through to packed-refs
  }

  try {
    const packed = fs.readFileSync(path.join(refsDir, 'packed-refs'), 'utf8');
    for (const line of packed.split(LINE_SPLIT_REGEX)) {
      if (!line || line.startsWith('#') || line.startsWith('^')) {
        continue;
      }
      const [shaRaw, refName] = line.split(' ');
      if (refName?.trim() === ref) {
        const sha = truncateSha(shaRaw ?? '');
        return sha.length > 0 ? sha : null;
      }
    }
  } catch {
    // ignore
  }

  return null;
}

function resolveGitShaFromGitDir(gitDir: string): string | null {
  const headPath = path.join(gitDir, 'HEAD');
  let head = '';
  try {
    head = fs.readFileSync(headPath, 'utf8').trim();
  } catch {
    return null;
  }

  if (!head) {
    return null;
  }
  if (!head.startsWith('ref:')) {
    const sha = truncateSha(head);
    return sha.length > 0 ? sha : null;
  }

  const ref = head.replace(REF_PREFIX_REGEX, '').trim();
  if (!ref) {
    return null;
  }

  for (const refsDir of refStoreDirs(gitDir)) {
    const sha = readRefSha(refsDir, ref);
    if (sha) {
      return sha;
    }
  }

  return null;
}

export function resolveGitSha(importMetaUrl?: string): string | null {
  const injected = typeof process === 'undefined' ? '' : (process.env.XBIRD_GIT_SHA ?? '').trim();
  if (injected.length > 0) {
    return truncateSha(injected);
  }

  let dir = resolveStartDir(importMetaUrl);
  const packageRoot = resolveNearestPackageRoot(dir);
  for (let i = 0; i < 10; i += 1) {
    const dotGit = path.join(dir, '.git');
    try {
      const stat = fs.statSync(dotGit);
      if (stat.isDirectory()) {
        const sha = resolveGitShaFromGitDir(dotGit);
        if (sha) {
          return sha;
        }
      } else if (stat.isFile()) {
        const txt = fs.readFileSync(dotGit, 'utf8');
        const match = GITDIR_REGEX.exec(txt);
        const gitDir = match?.[1]?.trim();
        if (gitDir) {
          const resolved = path.isAbsolute(gitDir) ? gitDir : path.resolve(dir, gitDir);
          const sha = resolveGitShaFromGitDir(resolved);
          if (sha) {
            return sha;
          }
        }
      }
    } catch {
      // ignore
    }

    if (packageRoot && dir === packageRoot) {
      break;
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      break;
    }
    dir = parent;
  }

  return null;
}

export function formatVersionLine(importMetaUrl?: string): string {
  const version = resolvePackageVersion(importMetaUrl);
  const sha = resolveGitSha(importMetaUrl);
  return sha ? `${version} (${sha})` : version;
}

export function getCliVersion(): string {
  return formatVersionLine(import.meta.url);
}
