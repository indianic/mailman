import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { saveTemplateTool, removeTemplateTool } from '../src/tools/save-template.js';
import { listTemplatesTool } from '../src/tools/list-templates.js';
import { draftEmailTool } from '../src/tools/draft-email.js';
import { updateSettingsTool } from '../src/tools/update-settings.js';
import { getSettingsTool } from '../src/tools/get-settings.js';
import { configureAccount } from '../src/accounts.js';
import { updateSettings } from '../src/settings.js';
import { getConfigDir } from '../src/config/paths.js';
import { registerServer, listRunningServers, versionReport } from '../src/runtime.js';
import { buildInstructions } from '../src/instructions.js';
import { houseStyleGuide } from '../src/mail/house-style.js';
import { HouseStyleSchema } from '../src/config/schema.js';
import { getPackageVersion } from '../src/version.js';
import { withIsolatedConfig } from './support/isolate.js';

const parse = (res: { content: Array<{ text: string }> }) => JSON.parse(res.content[0].text);
const keys = async (args: Record<string, unknown> = {}) =>
  parse(await listTemplatesTool.handler(args)).templates.map((t: { key: string }) => t.key) as string[];

async function withAccount(fn: () => Promise<void>): Promise<void> {
  await withIsolatedConfig(async () => {
    await configureAccount({
      alias: 'w',
      email: 'me@example.com',
      method: 'app-password',
      credentials: { user: 'me@example.com', pass: 'aaaa bbbb cccc dddd' },
    });
    await updateSettings((s) => ({ ...s, autoSend: false, desktopNotifications: false }));
    await fn();
  });
}

// ── Templates ──────────────────────────────────────────────────────────────

test('save_template: a machine template is listed for everyone and usable by draft_email', async () => {
  await withAccount(async () => {
    const saved = parse(
      await saveTemplateTool.handler({ key: 'Client-Weekly', subjectPrefix: 'Weekly update:', hint: 'Done, next, blockers.' }),
    );
    assert.equal(saved.saved.key, 'client-weekly');
    assert.ok((await keys()).includes('client-weekly'), 'machine templates show in the default core view');

    const listed = parse(await listTemplatesTool.handler({ search: 'client-weekly' })).templates[0];
    assert.equal(listed.source, 'machine');

    const draft = parse(await draftEmailTool.handler({ to: 'a@b.com', subject: 'Acme', body: 'Done.', bodyType: 'text', template: 'client-weekly' }));
    assert.equal(draft.preview.subject, 'Weekly update: Acme');
  });
});

test('save_template / remove_template: a built-in can be replaced, hidden and restored; fwd cannot', async () => {
  await withAccount(async () => {
    await saveTemplateTool.handler({ key: 'fyi', subjectPrefix: 'For info:', hint: 'One line.' });
    const fyi = parse(await listTemplatesTool.handler({ search: 'fyi' })).templates.find((t: { key: string }) => t.key === 'fyi');
    assert.equal(fyi.subjectPrefix, 'For info:');

    assert.equal(parse(await removeTemplateTool.handler({ key: 'fyi' })).outcome, 'deleted');
    const restored = parse(await listTemplatesTool.handler({ search: 'fyi' })).templates.find((t: { key: string }) => t.key === 'fyi');
    assert.equal(restored.subjectPrefix, 'FYI:');

    assert.equal(parse(await removeTemplateTool.handler({ key: 'fyi' })).outcome, 'hidden');
    assert.ok(!(await keys({ all: true })).includes('fyi'));
    const refused = parse(await draftEmailTool.handler({ to: 'a@b.com', body: 'x', template: 'fyi' }));
    assert.equal(refused.code, 'INVALID_INPUT');

    assert.equal(parse(await removeTemplateTool.handler({ key: 'fwd' })).code, 'INVALID_INPUT');
    assert.equal(parse(await saveTemplateTool.handler({ key: 'fwd', hint: 'x' })).code, 'INVALID_INPUT');
    assert.equal(parse(await saveTemplateTool.handler({ key: 'bad key!', hint: 'x' })).code, 'INVALID_INPUT');
  });
});

test('list_templates returns the house style rules', async () => {
  await withAccount(async () => {
    const res = parse(await listTemplatesTool.handler({}));
    assert.match(res.houseStyle, /Do not write a greeting or a sign-off/);
  });
});

// ── Settings tools ─────────────────────────────────────────────────────────

test('update_settings: a partial house style keeps the other fields; the default signature sets and clears', async () => {
  await withAccount(async () => {
    const res = parse(await updateSettingsTool.handler({ houseStyle: { greeting: 'Hello', headerPalette: null } }));
    assert.equal(res.houseStyle.greeting, 'Hello');
    assert.equal(res.houseStyle.headerPalette, null);
    assert.equal(res.houseStyle.signOff, 'Regards,');

    assert.equal(parse(await updateSettingsTool.handler({ houseStyle: { colour: 1 } })).code, 'INVALID_INPUT');

    await updateSettingsTool.handler({ defaultSignature: '<b>Kalpesh</b>' });
    const got = parse(await getSettingsTool.handler({}));
    assert.equal(got.defaultSignature, '<b>Kalpesh</b>');
    await updateSettingsTool.handler({ defaultSignature: null });
    assert.equal(parse(await getSettingsTool.handler({})).defaultSignature, null);
  });
});

// ── Running versions ───────────────────────────────────────────────────────

test('runtime: this server is listed; a dead one is cleared; an older live one is named', async () => {
  await withIsolatedConfig(async () => {
    await registerServer();
    const dir = path.join(getConfigDir(), 'servers');
    // A server that has exited without removing its marker.
    await fs.writeFile(path.join(dir, '999999.json'), JSON.stringify({ pid: 999999, version: '1.0.0', startedAt: '2026-01-01T00:00:00Z' }));
    // A live process (our parent) still on an older version.
    await fs.writeFile(
      path.join(dir, `${process.ppid}.json`),
      JSON.stringify({ pid: process.ppid, version: '0.9.0', startedAt: '2026-01-02T00:00:00Z' }),
    );

    const running = await listRunningServers();
    assert.deepEqual(running.map((s) => s.pid).sort(), [process.pid, process.ppid].sort());
    await assert.rejects(fs.access(path.join(dir, '999999.json')));

    const report = await versionReport();
    assert.equal(report.version, getPackageVersion());
    assert.match(report.warning!, /1 mailman session\(s\) still run an older version \(0\.9\.0/);
  });
});

test('runtime: no warning when every session runs the same version', async () => {
  await withIsolatedConfig(async () => {
    await registerServer();
    const report = await versionReport();
    assert.equal(report.warning, undefined);
    assert.deepEqual(report.running.map((r) => r.version), [getPackageVersion()]);
  });
});

// ── Server instructions ────────────────────────────────────────────────────

test('instructions tell every account about shared contacts, update_contact and the house style', () => {
  const text = buildInstructions(houseStyleGuide(HouseStyleSchema.parse({})));
  assert.match(text, /every Claude account and every project on this machine/);
  assert.match(text, /update_contact/);
  assert.match(text, /Never guess an address/);
  assert.match(text, /Do not write a greeting or a sign-off/);
});
