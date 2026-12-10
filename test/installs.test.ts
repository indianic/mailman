import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { candidatePrefixes, findInstalls, installOf, installsWarning } from '../src/cli/installs.js';

const PKG = '@integratex/mailman';

function fakeInstall(prefix: string, version: string, withNpm = true): void {
  const dir = path.join(prefix, 'lib', 'node_modules', '@integratex', 'mailman');
  mkdirSync(path.join(dir, 'bin'), { recursive: true });
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: PKG, version }));
  writeFileSync(path.join(dir, 'bin', 'mcp-mailman.js'), '');
  if (withNpm) {
    mkdirSync(path.join(prefix, 'bin'), { recursive: true });
    writeFileSync(path.join(prefix, 'bin', 'npm'), '');
  }
}

test('installs: finds a Homebrew and an nvm install on different versions, and warns', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'mailman-installs-'));
  const brew = path.join(root, 'homebrew');
  const nvm = path.join(root, 'home', '.nvm', 'versions', 'node', 'v20.20.0');
  fakeInstall(brew, '1.13.0');
  fakeInstall(nvm, '1.14.0');

  const saved = process.env.MAILMAN_INSTALL_PREFIXES;
  delete process.env.MAILMAN_INSTALL_PREFIXES;
  const prefixes = candidatePrefixes(path.join(root, 'home'), path.join(root, 'none', 'bin', 'node'), []);
  if (saved !== undefined) process.env.MAILMAN_INSTALL_PREFIXES = saved;
  assert.ok(prefixes.includes(nvm), 'every nvm node is a candidate');

  const installs = findInstalls([brew, ...prefixes], PKG);
  assert.deepEqual(installs.map((i) => [i.prefix, i.version]), [[brew, '1.13.0'], [nvm, '1.14.0']]);
  assert.equal(installs[0].npm, path.join(brew, 'bin', 'npm'));
  assert.match(installsWarning(installs)!, /2 global mailman installs on different versions \(1\.13\.0 in .*homebrew; 1\.14\.0 in /);

  // Which install a running server came from, by its script path.
  const script = path.join(brew, 'lib', 'node_modules', '@integratex', 'mailman', 'bin', 'mcp-mailman.js');
  assert.equal(installOf(script, installs)?.prefix, brew);
  assert.equal(installOf('/elsewhere/mailman.js', installs), undefined);
});

test('installs: one install, or several on one version, is not a warning; the same dir twice counts once', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'mailman-installs-'));
  const a = path.join(root, 'a');
  const b = path.join(root, 'b');
  fakeInstall(a, '1.14.1');
  fakeInstall(b, '1.14.1', false);
  const installs = findInstalls([a, a, b], PKG);
  assert.equal(installs.length, 2);
  assert.equal(installs[1].npm, undefined);
  assert.equal(installsWarning(installs), undefined);
  assert.equal(installsWarning(findInstalls([a], PKG)), undefined);
});

test('installs: MAILMAN_INSTALL_PREFIXES replaces the search (empty = nowhere)', () => {
  const saved = process.env.MAILMAN_INSTALL_PREFIXES;
  process.env.MAILMAN_INSTALL_PREFIXES = '';
  try {
    assert.deepEqual(candidatePrefixes(), []);
    assert.deepEqual(findInstalls(), []);
  } finally {
    if (saved === undefined) delete process.env.MAILMAN_INSTALL_PREFIXES;
    else process.env.MAILMAN_INSTALL_PREFIXES = saved;
  }
});
