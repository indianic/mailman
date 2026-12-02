import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { getSettings, updateSettings, migrateDefaults, CURRENT_DEFAULTS_REVISION } from '../src/settings.js';
import { getSettingsPath } from '../src/config/paths.js';
import { DEFAULT_SETTINGS_FILE } from '../src/config/schema.js';
import { withIsolatedConfig } from './support/isolate.js';

/** A settings.json as 1.11.0 and earlier wrote it: every field, no defaultsRevision. */
function legacyFile(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    defaultAccount: 'w',
    draftTtlMinutes: 10,
    alwaysConfirm: true,
    defaultBodyType: 'html',
    desktopNotifications: true,
    emailTheme: 'polished',
    autoBccSelf: false,
    autoSend: false,
    ...overrides,
  };
}

async function writeSettings(value: unknown): Promise<void> {
  await fs.writeFile(getSettingsPath(), JSON.stringify(value));
}

test('a fresh install sends on request and keeps drafts for a day', async () => {
  await withIsolatedConfig(async () => {
    await fs.rm(getSettingsPath());
    const settings = await getSettings();
    assert.equal(settings.autoSend, true);
    assert.equal(settings.draftTtlMinutes, 1440);
    assert.equal(DEFAULT_SETTINGS_FILE.defaultsRevision, CURRENT_DEFAULTS_REVISION);
  });
});

test('an existing install on the old defaults is moved to the new ones, once, and saved', async () => {
  await withIsolatedConfig(async () => {
    await writeSettings(legacyFile());
    const settings = await getSettings();
    assert.equal(settings.autoSend, true);
    assert.equal(settings.draftTtlMinutes, 1440);
    assert.equal(settings.defaultAccount, 'w', 'everything else is kept');

    const onDisk = JSON.parse(await fs.readFile(getSettingsPath(), 'utf8'));
    assert.equal(onDisk.defaultsRevision, CURRENT_DEFAULTS_REVISION);
    assert.equal(onDisk.autoSend, true);
  });
});

test('a TTL the user chose is kept', async () => {
  await withIsolatedConfig(async () => {
    await writeSettings(legacyFile({ draftTtlMinutes: 30 }));
    assert.equal((await getSettings()).draftTtlMinutes, 30);
  });
});

test('turning autoSend off after the migration sticks', async () => {
  await withIsolatedConfig(async () => {
    await writeSettings(legacyFile());
    await getSettings();
    await updateSettings((s) => ({ ...s, autoSend: false }));
    assert.equal((await getSettings()).autoSend, false);
    assert.equal((await getSettings()).autoSend, false);
  });
});

test('an update to an old file applies the migration before the change', async () => {
  await withIsolatedConfig(async () => {
    await writeSettings(legacyFile());
    const after = await updateSettings((s) => ({ ...s, autoSend: false }));
    assert.equal(after.autoSend, false, "the user's change wins");
    assert.equal(after.draftTtlMinutes, 1440);
    assert.equal(after.defaultsRevision, CURRENT_DEFAULTS_REVISION);
  });
});

test('migrateDefaults leaves a current file alone', () => {
  const current = { ...DEFAULT_SETTINGS_FILE, autoSend: false, draftTtlMinutes: 10 };
  assert.deepEqual(migrateDefaults(current), current);
});
