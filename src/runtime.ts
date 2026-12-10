/**
 * Which mailman versions are running on this machine right now.
 *
 * Every Claude account and project starts its own mailman server, and a
 * server keeps the code it started with until its session ends. After an
 * update, sessions left open keep running the old version against the same
 * shared data — different behaviour from one window to the next, and an old
 * version can drop fields a new one saved. Each server therefore leaves a
 * small marker file (servers/<pid>.json) while it runs, so get_status and
 * `mailman update` can name the sessions that need a restart.
 *
 * One file per server, not one shared list: separate processes writing one
 * JSON file would lose each other's updates.
 */
import { promises as fs, rmSync } from 'node:fs';
import path from 'node:path';
import { getConfigDir } from './config/paths.js';
import { getPackageVersion } from './version.js';
import { debugLog } from './logging.js';

export interface RunningServer {
  pid: number;
  version: string;
  startedAt: string;
  /** The script it was started from (process.argv[1]), so status can say which install the AI tools use. */
  script?: string;
}

function serversDir(): string {
  return path.join(getConfigDir(), 'servers');
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM: alive, owned by someone else.
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Record this server; the marker is removed on exit. Never throws. */
export async function registerServer(): Promise<void> {
  const file = path.join(serversDir(), `${process.pid}.json`);
  const entry: RunningServer = {
    pid: process.pid,
    version: getPackageVersion(),
    startedAt: new Date().toISOString(),
    ...(process.argv[1] ? { script: process.argv[1] } : {}),
  };
  try {
    await fs.mkdir(serversDir(), { recursive: true, mode: 0o700 });
    await fs.writeFile(file, JSON.stringify(entry), { mode: 0o600 });
    process.on('exit', () => {
      try {
        rmSync(file, { force: true });
      } catch {
        // best effort — a stale marker is pruned by the next reader
      }
    });
  } catch (err) {
    debugLog('runtime: could not record running server', { message: err instanceof Error ? err.message : String(err) });
  }
}

/** Every mailman server running on this machine; markers of dead ones are cleared on the way. */
export async function listRunningServers(): Promise<RunningServer[]> {
  let names: string[];
  try {
    names = await fs.readdir(serversDir());
  } catch {
    return [];
  }
  const servers: RunningServer[] = [];
  for (const name of names.filter((n) => /^\d+\.json$/.test(n))) {
    const file = path.join(serversDir(), name);
    try {
      const entry = JSON.parse(await fs.readFile(file, 'utf8')) as RunningServer;
      if (typeof entry.pid === 'number' && isAlive(entry.pid)) servers.push(entry);
      else await fs.rm(file, { force: true });
    } catch {
      await fs.rm(file, { force: true }).catch(() => undefined);
    }
  }
  return servers.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
}

export interface VersionReport {
  /** The version answering this call. */
  version: string;
  /** Running servers by version, newest version first. */
  running: Array<{ version: string; count: number; pids: number[] }>;
  /** Set when not every running server is on `latest`. */
  warning?: string;
}

function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.-]/).map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split(/[.-]/).map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  }
  return 0;
}

/** This server's version, every running one, and a warning naming the out-of-date ones. */
export async function versionReport(latest: string = getPackageVersion()): Promise<VersionReport> {
  const servers = await listRunningServers();
  const byVersion = new Map<string, number[]>();
  for (const s of servers) byVersion.set(s.version, [...(byVersion.get(s.version) ?? []), s.pid]);
  const running = [...byVersion.entries()]
    .map(([version, pids]) => ({ version, count: pids.length, pids }))
    .sort((a, b) => compareVersions(b.version, a.version));
  const newest = [latest, ...running.map((r) => r.version)].sort(compareVersions).pop()!;
  const old = running.filter((r) => compareVersions(r.version, newest) < 0);
  const count = old.reduce((n, r) => n + r.count, 0);
  return {
    version: getPackageVersion(),
    running,
    ...(old.length > 0
      ? {
          warning:
            `${count} mailman session(s) still run an older version (${old.map((r) => r.version).join(', ')}; newest is ${newest}). ` +
            'Restart those Claude sessions so every account on this machine behaves the same.',
        }
      : {}),
  };
}
