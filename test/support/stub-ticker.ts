import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { execFileSync } from 'node:child_process';

/**
 * Run `fn` with a throwaway HOME and no-op `crontab`/`launchctl`/`schtasks`
 * first on PATH, for any test that reaches schedule_send.
 *
 * schedule_send installs the OS ticker, and installTickerIfNeeded rewrites and
 * reloads a plist whose content differs, so a test with the real HOME and PATH
 * would replace a developer's real ~/Library/LaunchAgents ticker (or crontab)
 * with one pointing at a deleted temp config dir. It refuses to run `fn` unless
 * the shell resolves each name to the stub.
 */
export async function withStubbedTicker(fn: () => Promise<void>): Promise<void> {
  const home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'mailman-stub-ticker-')));
  const stubBin = path.join(home, 'stubbin');
  await fs.mkdir(stubBin, { recursive: true });
  for (const name of ['crontab', 'launchctl', 'schtasks']) {
    await fs.writeFile(path.join(stubBin, name), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  }

  const saved = { HOME: process.env.HOME, PATH: process.env.PATH };
  const stubPath = `${stubBin}${path.delimiter}${saved.PATH ?? ''}`;
  for (const name of ['crontab', 'launchctl', 'schtasks']) {
    const resolved = execFileSync('/bin/sh', ['-c', `command -v ${name}`], { env: { PATH: stubPath } }).toString().trim();
    if (resolved !== path.join(stubBin, name)) throw new Error(`refusing to run: ${name} resolves to ${resolved}`);
  }

  process.env.HOME = home;
  process.env.PATH = stubPath;
  try {
    await fn();
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await fs.rm(home, { recursive: true, force: true });
  }
}
