import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { existsSync, promises as fs } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  buildCronLine,
  buildLaunchdPlist,
  buildSchtasksCreateArgs,
  getTickerStatus,
  installTickerIfNeeded,
  tickerEnv,
} from '../src/scheduler/ticker-install.js';
import { runUpdate } from '../src/cli/update.js';
import { getPackageName, getPackageVersion } from '../src/version.js';
import { withIsolatedConfig } from './support/isolate.js';

/**
 * T-008 #4 #6 #12 #20 #24: the scheduled-send ticker.
 *
 * Nothing here may reach the real crontab, the real launchd or
 * ~/Library/LaunchAgents: every test runs with a throwaway HOME and stub
 * `crontab`/`launchctl`/`schtasks`/`npm` first on PATH, and asserts that the
 * stubs are what the shell resolves before it runs anything.
 */

const PKG = getPackageName();
const SPEC = `${PKG}@${getPackageVersion()}`;
const LABEL = 'com.mcp-mailman.ticker';

interface Stubs {
  home: string;
  configDir: string;
  stubDir: string;
  /** Every stub invocation, one line each ("crontab -l", "launchctl load -w …"). */
  calls: () => Promise<string[]>;
  crontab: () => Promise<string | undefined>;
  setCrontab: (text: string, mode?: 'ok' | 'none' | 'fail') => Promise<void>;
  plistPath: string;
}

const STUBS: Record<string, string> = {
  crontab: `
if [ "$1" = "-l" ]; then
  mode=$(cat "$D/crontab.mode" 2>/dev/null || echo ok)
  if [ "$mode" = none ]; then echo "no crontab for tester" >&2; exit 1; fi
  if [ "$mode" = fail ]; then echo "crontab: some transient error" >&2; exit 1; fi
  cat "$D/crontab.current" 2>/dev/null
  exit 0
fi
if [ "$1" = "-" ]; then cat > "$D/crontab.current"; echo ok > "$D/crontab.mode"; exit 0; fi
exit 2`,
  launchctl: 'exit 0',
  schtasks: `
if [ "$1" = "/Query" ]; then
  if [ -f "$D/schtasks.task" ]; then cat "$D/schtasks.task"; exit 0; fi
  echo "ERROR: The system cannot find the file specified." >&2; exit 1
fi
if [ "$1" = "/Create" ]; then echo "$*" > "$D/schtasks.task"; exit 0; fi
exit 0`,
  npm: `
if [ "$1" = "view" ]; then echo 9.9.9; exit 0; fi
exit 0`,
};

async function withStubs(fn: (s: Stubs) => Promise<void>, env: Record<string, string> = {}): Promise<void> {
  const home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'mailman-ticker-home-')));
  const configDir = path.join(home, '.config', 'mcp-mailman');
  const stubDir = path.join(home, 'stubstate');
  const stubBin = path.join(home, 'stubbin');
  await fs.mkdir(configDir, { recursive: true });
  await fs.mkdir(stubDir, { recursive: true });
  await fs.mkdir(stubBin, { recursive: true });
  for (const [name, body] of Object.entries(STUBS)) {
    const script = `#!/bin/sh\nD='${stubDir}'\necho "${name} $*" >> "$D/calls.log"\n${body}\n`;
    await fs.writeFile(path.join(stubBin, name), script, { mode: 0o755 });
  }
  const stubPath = `${stubBin}${path.delimiter}${process.env.PATH ?? ''}`;
  for (const name of Object.keys(STUBS)) {
    const resolved = execFileSync('/bin/sh', ['-c', `command -v ${name}`], { env: { PATH: stubPath } }).toString().trim();
    assert.equal(resolved, path.join(stubBin, name), `refusing to run: ${name} does not resolve to the stub`);
  }

  const stubs: Stubs = {
    home,
    configDir,
    stubDir,
    calls: async () =>
      (await fs.readFile(path.join(stubDir, 'calls.log'), 'utf8').catch(() => '')).split('\n').filter(Boolean),
    crontab: () => fs.readFile(path.join(stubDir, 'crontab.current'), 'utf8').catch(() => undefined),
    setCrontab: async (text, mode = 'ok') => {
      await fs.writeFile(path.join(stubDir, 'crontab.current'), text);
      await fs.writeFile(path.join(stubDir, 'crontab.mode'), mode);
    },
    plistPath: path.join(home, 'Library', 'LaunchAgents', `${LABEL}.plist`),
  };

  const savedPath = process.env.PATH;
  try {
    await withIsolatedConfig(() => fn(stubs), {
      env: { HOME: home, MCP_MAILMAN_CONFIG_DIR: configDir, PATH: stubPath, npm_config_user_agent: '', ...env },
    });
  } finally {
    process.env.PATH = savedPath;
    await fs.rm(home, { recursive: true, force: true });
  }
}

async function asPlatform<T>(platform: NodeJS.Platform, fn: () => Promise<T>): Promise<T> {
  const saved = Object.getOwnPropertyDescriptor(process, 'platform')!;
  Object.defineProperty(process, 'platform', { value: platform });
  try {
    return await fn();
  } finally {
    Object.defineProperty(process, 'platform', saved);
  }
}

function managedLine(crontab: string | undefined): string {
  return (crontab ?? '').split('\n').find((l) => l.includes('# mcp-mailman-ticker')) ?? '';
}

// --- #4: a failed `crontab -l` must not wipe the user's crontab ------------

const USER_CRONTAB = '0 2 * * * /usr/local/bin/backup.sh\n30 4 * * 1 /home/tester/bin/rotate-logs\n';

test('#4 a failing `crontab -l` aborts the install with a message and writes nothing', async () => {
  await withStubs(async (s) => {
    await s.setCrontab(USER_CRONTAB, 'fail');
    const error = await asPlatform('linux', () => installTickerIfNeeded().then(() => undefined, (err: Error) => err));
    assert.equal(await s.crontab(), USER_CRONTAB, 'the user crontab must be untouched');
    assert.ok(!(await s.calls()).includes('crontab -'), 'crontab - must never run after a failed read');
    assert.match(String(error?.message), /crontab -l.*some transient error/s);
  });
});

test('#4 getTickerStatus reports a failing `crontab -l` instead of "not installed"', async () => {
  await withStubs(async (s) => {
    await s.setCrontab(USER_CRONTAB, 'fail');
    await asPlatform('linux', async () => {
      await assert.rejects(getTickerStatus(), /crontab -l/);
    });
  });
});

test('#4 "no crontab for <user>" still counts as empty, so a first install works', async () => {
  await withStubs(async (s) => {
    await s.setCrontab('', 'none');
    await asPlatform('linux', async () => {
      const status = await installTickerIfNeeded();
      assert.equal(status.installed, true);
    });
    assert.match(managedLine(await s.crontab()), /send-scheduled --due/);
  });
});

test('#4 the old crontab is backed up (0600) before mailman rewrites it', async () => {
  await withStubs(async (s) => {
    await s.setCrontab(USER_CRONTAB);
    await asPlatform('linux', () => installTickerIfNeeded());
    const backup = path.join(s.configDir, 'crontab.bak');
    assert.equal(await fs.readFile(backup, 'utf8'), USER_CRONTAB);
    assert.equal((await fs.stat(backup)).mode & 0o777, 0o600);
    const after = (await s.crontab()) ?? '';
    assert.ok(after.startsWith(USER_CRONTAB), 'existing entries are kept, in order');
  });
});

// --- #12: PATH quoted, no control characters in any cron value --------------

test('#12 a newline in an env value is refused, not written as a second crontab entry', () => {
  const hostile = '/x\n* * * * * touch /tmp/pwned #';
  assert.throws(() => buildCronLine(3, '/usr/bin', { MCP_MAILMAN_CONFIG_DIR: hostile }), /MCP_MAILMAN_CONFIG_DIR/);
  assert.throws(() => buildCronLine(3, '/usr/bin', { XDG_RUNTIME_DIR: '/run/user/1000\r' }), /XDG_RUNTIME_DIR/);
  assert.throws(() => buildCronLine(3, '/usr/bin', { DBUS_SESSION_BUS_ADDRESS: 'unix:path=/x\0' }), /DBUS/);
  assert.throws(() => buildCronLine(3, '/usr/bin\n* * * * * id', {}), /PATH/);
});

test('#12 install refuses a newline smuggled in through the environment', async () => {
  await withStubs(
    async (s) => {
      await s.setCrontab(USER_CRONTAB);
      await asPlatform('linux', async () => {
        await assert.rejects(installTickerIfNeeded(), /DBUS_SESSION_BUS_ADDRESS/);
      });
      assert.equal(await s.crontab(), USER_CRONTAB);
    },
    { DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus\n* * * * * touch /tmp/pwned #' },
  );
});

test('#12 PATH is single-quoted: a space or $(…) in the node dir runs nothing under /bin/sh', async () => {
  const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'mailman-cron-sh-')));
  try {
    const marker = path.join(tmp, 'MARKER');
    const nodeBinDir = `${tmp}/Jane Doe/n$(touch ${marker})/bin`;
    const line = buildCronLine(3, nodeBinDir, {});
    // Run exactly what cron would hand /bin/sh, up to the command, with a harmless command.
    const prefix = line.split(' ').slice(5).join(' ').split(' npx -y ')[0];
    const run = spawnSync('/bin/sh', ['-c', `${prefix} /usr/bin/printenv PATH`], { cwd: tmp });
    assert.equal(existsSync(marker), false, 'command substitution ran from the PATH value');
    assert.equal(run.status, 0, run.stderr.toString());
    assert.ok(run.stdout.toString().startsWith(`${nodeBinDir}:`), run.stdout.toString());
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('#12 a % in the node dir is escaped for cron', () => {
  const line = buildCronLine(3, '/opt/100%node/bin', {});
  assert.ok(line.includes("PATH='/opt/100\\%node/bin:"), line);
});

// --- #20: every plist string is XML-escaped --------------------------------

const hasPlutil = existsSync('/usr/bin/plutil');

test('#20 a node dir and HOME with & and < still give a valid plist', { skip: !hasPlutil && 'no plutil' }, async () => {
  const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'mailman-plist-')));
  const savedHome = process.env.HOME;
  try {
    const home = path.join(tmp, 'R&D <home>');
    process.env.HOME = home;
    const nodeBinDir = '/opt/R&D <tools>/bin';
    const file = path.join(tmp, 'ticker.plist');
    await fs.writeFile(file, buildLaunchdPlist(180, nodeBinDir, { MAILMAN_KEYSTORE: 'passphrase' }));
    execFileSync('/usr/bin/plutil', ['-lint', file]);
    const read = (key: string) => execFileSync('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', file]).toString().replace(/\n$/, '');
    assert.ok(read('EnvironmentVariables.PATH').startsWith(`${nodeBinDir}:`));
    assert.equal(read('StandardOutPath'), path.join(home, 'Library', 'Logs', 'mcp-mailman-ticker.log'));
  } finally {
    process.env.HOME = savedHome;
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

// --- #24: launchd picks up a changed plist, and the write never follows a symlink

test('#24 a changed plist is rewritten and launchd is reloaded (unload, then load)', async () => {
  await withStubs(async (s) => {
    await fs.mkdir(path.dirname(s.plistPath), { recursive: true });
    await fs.writeFile(s.plistPath, '<plist>an older mailman wrote this</plist>\n');
    await asPlatform('darwin', () => installTickerIfNeeded());
    const plist = await fs.readFile(s.plistPath, 'utf8');
    assert.ok(plist.includes(`<string>${SPEC}</string>`), 'plist is the current one');
    const calls = (await s.calls()).filter((c) => c.startsWith('launchctl'));
    assert.deepEqual(calls, [`launchctl unload ${s.plistPath}`, `launchctl load -w ${s.plistPath}`]);
  });
});

test('#24 an unchanged plist is left alone and launchd is not touched', async () => {
  await withStubs(async (s) => {
    await asPlatform('darwin', () => installTickerIfNeeded());
    const before = await fs.stat(s.plistPath);
    await fs.writeFile(path.join(s.stubDir, 'calls.log'), '');
    await asPlatform('darwin', () => installTickerIfNeeded());
    assert.deepEqual(await s.calls(), []);
    assert.equal((await fs.stat(s.plistPath)).mtimeMs, before.mtimeMs);
  });
});

test('#24 a symlink at the plist path is replaced, never written through', async () => {
  await withStubs(async (s) => {
    const victim = path.join(s.home, 'elsewhere', 'victim.plist');
    await fs.mkdir(path.dirname(victim), { recursive: true });
    await fs.mkdir(path.dirname(s.plistPath), { recursive: true });
    await fs.symlink(victim, s.plistPath);
    await asPlatform('darwin', () => installTickerIfNeeded());
    assert.equal(existsSync(victim), false, 'the write followed the symlink');
    assert.ok((await fs.lstat(s.plistPath)).isFile());
  });
});

// --- #6: the ticker runs the installed version, not whatever npm has now ----

test('#6 every ticker form runs the pinned installed version', () => {
  assert.ok(buildCronLine(3, '/opt/node/bin', {}).includes(` npx -y ${SPEC} send-scheduled --due `));
  assert.ok(buildLaunchdPlist(180, '/opt/node/bin', {}).includes(`<string>${SPEC}</string>`));
  assert.ok(buildSchtasksCreateArgs(3).includes(`npx -y ${SPEC} send-scheduled --due`));
});

test('#6 an installed unpinned cron line is re-pinned, keeping its interval and the other entries', async () => {
  await withStubs(async (s) => {
    const env = { ...tickerEnv(), MAILMAN_KEYSTORE: 'passphrase' };
    // What 1.8.0 wrote: unquoted PATH, unpinned package, every env name present.
    const old = `*/5 * * * * PATH=/opt/node/bin:/usr/bin:/bin ${Object.entries(env)
      .map(([k, v]) => `${k}='${v}'`)
      .join(' ')} npx -y ${PKG} send-scheduled --due >> ~/.mcp-mailman-ticker.log 2>&1 # mcp-mailman-ticker`;
    await s.setCrontab(`${USER_CRONTAB}${old}\n`);
    await asPlatform('linux', () => installTickerIfNeeded());
    const after = (await s.crontab()) ?? '';
    const line = managedLine(after);
    assert.ok(line.includes(` npx -y ${SPEC} send-scheduled --due `), line);
    assert.match(line, /^\*\/5 /);
    assert.match(line, /PATH='/);
    assert.ok(after.startsWith(USER_CRONTAB));
  });
});

test('#6 an installed unpinned Windows task is re-created pinned', async () => {
  await withStubs(async (s) => {
    await fs.writeFile(path.join(s.stubDir, 'schtasks.task'), `<Command>npx</Command><Arguments>-y ${PKG} send-scheduled --due</Arguments>`);
    await asPlatform('win32', () => installTickerIfNeeded());
    const task = await fs.readFile(path.join(s.stubDir, 'schtasks.task'), 'utf8');
    assert.ok(task.includes(`npx -y ${SPEC} send-scheduled --due`), task);
  });
});

test('#6 `mailman update` re-pins an installed ticker to the version it installed', async () => {
  await withStubs(async (s) => {
    await s.setCrontab(USER_CRONTAB);
    await asPlatform('linux', () => installTickerIfNeeded());
    await asPlatform('linux', () => runUpdate([]));
    const line = managedLine(await s.crontab());
    assert.ok(line.includes(` npx -y ${PKG}@9.9.9 send-scheduled --due `), line);
    assert.ok((await s.calls()).includes(`npm install -g ${PKG}@9.9.9`));
  });
});

test('#6 `mailman update` does not install a ticker that was never installed', async () => {
  await withStubs(async (s) => {
    await s.setCrontab(USER_CRONTAB);
    await asPlatform('linux', () => runUpdate([]));
    assert.equal(await s.crontab(), USER_CRONTAB);
  });
});

test('T-032 `mailman update` upgrades its own install with that install\'s npm, not the npm on PATH', async () => {
  await withStubs(async (s) => {
    // A Homebrew-like prefix holding this mailman, with its own npm that logs as "own-npm".
    const prefix = path.join(s.stubDir, 'brew');
    const dir = path.join(prefix, 'lib', 'node_modules', ...PKG.split('/'));
    await fs.mkdir(path.join(dir, 'bin'), { recursive: true });
    await fs.mkdir(path.join(prefix, 'bin'), { recursive: true });
    await fs.writeFile(path.join(dir, 'package.json'), JSON.stringify({ name: PKG, version: '1.0.0' }));
    await fs.writeFile(path.join(dir, 'bin', 'mcp-mailman.js'), '');
    await fs.writeFile(path.join(prefix, 'bin', 'npm'), `#!/bin/sh\necho "own-npm $*" >> '${s.stubDir}/calls.log'\nexit 0\n`, { mode: 0o755 });

    process.env.MAILMAN_INSTALL_PREFIXES = prefix;
    const savedArgv = process.argv[1];
    process.argv[1] = path.join(dir, 'bin', 'mcp-mailman.js');
    try {
      await asPlatform('linux', () => runUpdate([]));
    } finally {
      process.argv[1] = savedArgv;
    }
    const calls = await s.calls();
    assert.ok(calls.includes(`own-npm install -g ${PKG}@9.9.9`), calls.join('\n'));
    assert.ok(!calls.includes(`npm install -g ${PKG}@9.9.9`), 'the PATH npm (another Node) must not install a second copy');
  });
});
