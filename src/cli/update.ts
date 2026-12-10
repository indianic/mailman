import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { intro, outro } from '@clack/prompts';
import { section, detail, fail } from './tree.js';
import { getPackageName, getPackageVersion } from '../version.js';
import { detectPackageManager, installGlobalCommand } from './pkg-manager.js';
import { repinTicker } from '../scheduler/ticker-install.js';
import { versionReport } from '../runtime.js';
import { findInstalls, installOf, type Install } from './installs.js';
import path from 'node:path';

/**
 * Bring another Node's global install up to `version` with that Node's own
 * npm (and its node first on PATH, so npm runs on the Node it belongs to).
 */
async function updateOtherInstall(install: Install, version: string): Promise<void> {
  if (!install.npm) throw new Error(`no npm next to ${install.prefix}`);
  const bin = path.join(install.prefix, 'bin');
  await execFileAsync(install.npm, ['install', '-g', `${PKG}@${version}`], {
    env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}` },
  });
}

const execFileAsync = promisify(execFile);
const PKG = getPackageName();

/**
 * `mailman update` (alias: `upgrade`) — check the registry for a newer
 * version and update the global install in place, using whichever package
 * manager installed it (npm or pnpm; yarn too). The package name comes from
 * package.json, so the public build checks npmjs and the internal build's
 * @indianic scope routing in ~/.npmrc sends it to the private registry —
 * no --registry flag either way.
 */
export async function runUpdate(_args: string[]): Promise<void> {
  intro('mailman — update');
  const current = getPackageVersion();

  let latest: string;
  try {
    const { stdout } = await execFileAsync('npm', ['view', PKG, 'version']);
    latest = stdout.trim().split('\n').pop()!.trim();
  } catch (err) {
    fail(`Couldn't reach the registry to check for updates: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
    return;
  }

  section('versions');
  detail(`installed   ${current}`);
  detail(`latest      ${latest}`);

  // Other Nodes' global installs (Homebrew vs nvm …): the AI tools may start
  // one of those, so "this one is current" is not "mailman is up to date".
  const installs = findInstalls();
  const self = installOf(process.argv[1], installs);
  const others = installs.filter((i) => i !== self && i.version !== latest);
  const updateOthers = async (): Promise<number> => {
    let failed = 0;
    for (const other of others) {
      try {
        await updateOtherInstall(other, latest);
        detail(`also        ${other.prefix}: ${other.version} → ${latest}`);
      } catch (err) {
        failed++;
        fail(
          `${other.prefix} is still ${other.version}: ${err instanceof Error ? err.message : String(err)}\n` +
            `Update it with: ${other.npm ?? path.join(other.prefix, 'bin', 'npm')} install -g ${PKG}@${latest}`,
        );
      }
    }
    return failed;
  };

  if (latest === current) {
    const failed = await updateOthers();
    if (failed > 0) process.exitCode = 1;
    outro(
      others.length === 0
        ? `Already up to date (${current}).`
        : failed === 0
          ? `This install was already ${current}; updated ${others.length} other install(s). Restart every open Claude session (all accounts).`
          : `This install is ${current}, but ${failed} other install(s) could not be updated — see above.`,
    );
    return;
  }

  const pm = detectPackageManager();
  const global = installGlobalCommand(pm, `${PKG}@${latest}`);
  // Update this install with the npm that owns it. The `npm` on PATH may
  // belong to another Node (nvm loads lazily and goes first), and would put a
  // second copy there instead of upgrading this one.
  const ownNpm = pm === 'npm' && self?.npm ? self.npm : undefined;
  const cmd = ownNpm ?? global.cmd;
  const args = global.args;
  detail(`via         ${cmd}`);
  try {
    await execFileAsync(
      cmd,
      args,
      ownNpm && self
        ? { env: { ...process.env, PATH: `${path.join(self.prefix, 'bin')}${path.delimiter}${process.env.PATH ?? ''}` } }
        : {},
    );
  } catch (err) {
    fail(`${cmd} ${args.join(' ')} failed: ${err instanceof Error ? err.message : String(err)}`);
    outro(`Update failed — try manually: ${cmd} ${args.join(' ')}`);
    process.exitCode = 1;
    return;
  }

  // The scheduled-send ticker is pinned to one version (T-008 #6), so it keeps
  // running the old one until it is re-pinned. A failure here is only a warning:
  // the old version still sends, and the next schedule_send re-pins it too.
  try {
    if ((await repinTicker(latest)).installed) detail(`ticker      now runs ${PKG}@${latest}`);
  } catch (err) {
    fail(`The scheduled-send ticker still runs ${current}: ${err instanceof Error ? err.message : String(err)}`);
  }

  if ((await updateOthers()) > 0) process.exitCode = 1;

  // Sessions started before this update keep the old code until they restart.
  try {
    const stale = (await versionReport(latest)).running.filter((r) => r.version !== latest);
    for (const r of stale) detail(`restart     ${r.count} session(s) still running ${r.version}`);
  } catch {
    // informational only
  }
  outro(`Updated ${current} → ${latest}. Restart every open Claude session (all accounts) so they all run ${latest}.`);
}
