import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { draftEmailTool } from '../src/tools/draft-email.js';
import { confirmSendTool } from '../src/tools/confirm-send.js';
import { configureAccount } from '../src/accounts.js';
import { updateSettings } from '../src/settings.js';
import { upsertRecipient, learnFromSent, listContacts, findContact } from '../src/contacts.js';
import { recipientsFromSent } from '../src/cli/contacts.js';
import { ImapSmtpProvider } from '../src/mail/imap-client.js';
import { withIsolatedConfig } from './support/isolate.js';

const parse = (res: { content: Array<{ text: string }> }) => JSON.parse(res.content[0].text);

async function withAccount(autoSend: boolean, fn: () => Promise<void>): Promise<void> {
  await withIsolatedConfig(async () => {
    await configureAccount({
      alias: 'w',
      email: 'me@example.com',
      method: 'app-password',
      credentials: { user: 'me@example.com', pass: 'aaaa bbbb cccc dddd' },
    });
    await updateSettings((s) => ({ ...s, autoSend, desktopNotifications: false }));
    const send = mock.method(ImapSmtpProvider.prototype, 'send', async () => ({ messageId: '<sent@example.com>' }));
    try {
      await fn();
    } finally {
      send.mock.restore();
    }
  });
}

test('a send you approved records the name, and the person is then found by it from anywhere', async () => {
  await withAccount(false, async () => {
    const draft = parse(await draftEmailTool.handler({ to: 'Priya Patel <pp@example.com>', subject: 's', body: 'Hi', bodyType: 'text' }));
    // The name is in the preview the user approves, not only the address.
    assert.deepEqual(draft.preview.recipientNames, { 'pp@example.com': 'Priya Patel' });
    assert.equal(parse(await confirmSendTool.handler({ draftId: draft.draftId, confirm: true })).sent, true);

    const saved = await findContact('pp@example.com');
    assert.equal(saved?.name, 'Priya Patel');
    assert.equal(saved?.nameFromModel, undefined);

    const byName = parse(await draftEmailTool.handler({ to: 'Priya', subject: 's', body: 'Again', bodyType: 'text' }));
    assert.deepEqual(byName.preview.to, ['pp@example.com']);
  });
});

test('an autoSent email records the name too, but as model-set: it offers, it does not pick', async () => {
  await withAccount(true, async () => {
    await upsertRecipient('pp@example.com'); // emailed before, no name
    const sent = parse(await draftEmailTool.handler({ to: 'Priya Patel <pp@example.com>', subject: 's', body: 'Hi', bodyType: 'text' }));
    assert.equal(sent.autoSent, true);
    const saved = await findContact('pp@example.com');
    assert.equal(saved?.name, 'Priya Patel');
    assert.equal(saved?.nameFromModel, true);

    const byName = parse(await draftEmailTool.handler({ to: 'Priya', subject: 's', body: 'x' }));
    assert.equal(byName.code, 'AMBIGUOUS_RECIPIENT');
  });
});

test('a send never renames a contact; an approved send naming them the same confirms a model-set name', async () => {
  await withAccount(false, async () => {
    await upsertRecipient('pp@example.com', 'Priya Patel', 'model');
    await upsertRecipient('pp@example.com', 'Someone Else', 'user');
    let c = await findContact('pp@example.com');
    assert.equal(c?.name, 'Priya Patel');
    assert.equal(c?.nameFromModel, true);

    await upsertRecipient('pp@example.com', 'priya patel', 'user');
    c = await findContact('pp@example.com');
    assert.equal(c?.nameFromModel, undefined);
    assert.equal(c?.useCount, 3);
  });
});

test('a name matches the address the user wrote to, even with no name saved', async () => {
  await withAccount(false, async () => {
    await upsertRecipient('ramesh.shah@example.com');
    const res = parse(await draftEmailTool.handler({ to: 'Ramesh', subject: 's', body: 'x', bodyType: 'text' }));
    assert.deepEqual(res.preview.to, ['ramesh.shah@example.com']);
    const full = parse(await draftEmailTool.handler({ to: 'Ramesh Shah', subject: 's', body: 'x', bodyType: 'text' }));
    assert.deepEqual(full.preview.to, ['ramesh.shah@example.com']);
  });
});

test('learnFromSent: fills a missing name, never replaces or vouches for one, adds new people unsent', async () => {
  await withAccount(false, async () => {
    await upsertRecipient('nameless@example.com');
    await upsertRecipient('named@example.com', 'Real Name', 'user');
    await upsertRecipient('flagged@example.com', 'Model Name', 'model');

    const result = await learnFromSent([
      { address: 'nameless@example.com', name: 'Anil Mehta' },
      { address: 'named@example.com', name: 'Other Name' },
      { address: 'flagged@example.com', name: 'Model Name' },
      { address: 'new@example.com', name: 'Neha Shah' },
      { address: 'handle@example.com', name: 'x@example.com' },
    ]);
    assert.deepEqual(result, { named: 1, added: 2 });

    const by = new Map((await listContacts()).map((c) => [c.email, c]));
    assert.equal(by.get('nameless@example.com')?.name, 'Anil Mehta');
    assert.equal(by.get('nameless@example.com')?.nameFromModel, true, 'a Sent-header name is unverified');
    assert.equal(by.get('new@example.com')?.nameFromModel, true);
    assert.equal(by.get('named@example.com')?.name, 'Real Name');
    assert.equal(by.get('flagged@example.com')?.nameFromModel, true);
    assert.equal(by.get('new@example.com')?.useCount, 0, 'being in Sent is not "emailed through mailman"');
    assert.equal(by.get('handle@example.com')?.name, undefined, 'an address is not a name');
  });
});

test('recipientsFromSent: quoted commas survive, own addresses are skipped, the first name wins', () => {
  const people = recipientsFromSent(
    [
      // Gmail's header split breaks a quoted name on its comma; rejoining heals it.
      { to: ['"Shah', ' Ramesh" <ramesh@example.com>', 'me@example.com'] },
      { to: ['ramesh@example.com', 'Neha <neha@example.com>'] },
      { to: ['Ramesh S <ramesh@example.com>'] },
    ],
    new Set(['me@example.com']),
  );
  assert.deepEqual(people, [
    { address: 'ramesh@example.com', name: 'Shah, Ramesh' },
    { address: 'neha@example.com', name: 'Neha' },
  ]);
});
