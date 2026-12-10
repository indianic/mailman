/**
 * Every global mailman install on the machine.
 *
 * A machine can carry more than one Node, each with its own global packages:
 * Homebrew's node and an nvm node, say. The AI tools start mailman through
 * whichever `mailman` comes first on *their* PATH, and the terminal through
 * whichever comes first on the shell's — not always the same one. Then
 * `mailman update` upgrades the terminal's copy and every Claude session keeps
 * running the other. This finds all of them, so update can upgrade each and
 * status can say which one the AI tools actually use.
 */
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getPackageName } from '../version.js';

export interface Install {
  /** The Node prefix: /opt/homebrew, ~/.nvm/versions/node/v20.20.0 … */
  prefix: string;
  /** Where the package lives. */
  dir: string;
  version: string;
  /** That Node's own npm, which is what updates this install. */
  npm?: string;
}

/** Node prefixes worth looking in: the common system ones, every nvm and volta node, and the running one. */
export const SYSTEM_PREFIXES = ['/opt/homebrew', '/usr/local', '/usr'];

export function candidatePrefixes(
  home: string = os.homedir(),
  execPath: string = process.execPath,
  system: string[] = SYSTEM_PREFIXES,
): string[] {
  // An explicit list (path-delimited; empty = look nowhere) replaces the
  // search. Tests set it empty so update can never touch a real install.
  const override = process.env.MAILMAN_INSTALL_PREFIXES;
  if (override !== undefined) return override.split(path.delimiter).filter(Boolean);
  const prefixes = [...system, path.dirname(path.dirname(execPath))];
  for (const base of [path.join(home, '.nvm', 'versions', 'node'), path.join(home, '.volta', 'tools', 'image', 'node')]) {
    try {
      for (const v of readdirSync(base)) prefixes.push(path.join(base, v));
    } catch {
      // not installed
    }
  }
  return [...new Set(prefixes)];
}

function real(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

/** Each distinct global install under the given prefixes, with its version. */
export function findInstalls(prefixes: string[] = candidatePrefixes(), pkg: string = getPackageName()): Install[] {
  const seen = new Set<string>();
  const installs: Install[] = [];
  for (const prefix of prefixes) {
    const dir = path.join(prefix, 'lib', 'node_modules', ...pkg.split('/'));
    const manifest = path.join(dir, 'package.json');
    if (!existsSync(manifest)) continue;
    const key = real(dir);
    if (seen.has(key)) continue;
    seen.add(key);
    let version = 'unknown';
    try {
      version = (JSON.parse(readFileSync(manifest, 'utf8')) as { version?: string }).version ?? 'unknown';
    } catch {
      // unreadable manifest: still an install worth naming
    }
    const npm = path.join(prefix, 'bin', 'npm');
    installs.push({ prefix, dir, version, ...(existsSync(npm) ? { npm } : {}) });
  }
  return installs;
}

/** The install a running mailman was started from, given its script path (process.argv[1]). */
export function installOf(scriptPath: string | undefined, installs: Install[]): Install | undefined {
  if (!scriptPath) return undefined;
  const script = real(scriptPath);
  return installs.find((i) => script.startsWith(real(i.dir) + path.sep));
}

/** A one-line warning when the installs disagree, or undefined when there is one version. */
export function installsWarning(installs: Install[]): string | undefined {
  const versions = new Set(installs.map((i) => i.version));
  if (installs.length < 2 || versions.size < 2) return undefined;
  return (
    `${installs.length} global mailman installs on different versions (${installs.map((i) => `${i.version} in ${i.prefix}`).join('; ')}). ` +
    'The terminal and your AI tools may each run a different one. `mailman update` upgrades them all.'
  );
}
