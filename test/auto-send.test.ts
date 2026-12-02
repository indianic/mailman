import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { draftEmailTool } from '../src/tools/draft-email.js';
import { confirmSendTool } from '../src/tools/confirm-send.js';
import { getDraft } from '../src/drafts.js';
import { configureAccount } from '../src/accounts.js';
import { updateSettings } from '../src/settings.js';
import { summarizeActivity } from '../src/audit.js';
import { upsertRecipient, addContact } from '../src/contacts.js';
import { ImapSmtpProvider } from '../src/mail/imap-client.js';
import { withIsolatedConfig } from './support/isolate.js';

const parse = (res: { content: Array<{ text: string }> }) => JSON.parse(res.content[0].text);

async function withAccount(autoSend: boolean, fn: (sends: () => number) => Promise<void>): Promise<void> {
  await withIsolatedConfig(async () => {
    await configureAccount({
      alias: 'w',
      email: 'me@example.com',
      method: 'app-password',
      credentials: { user: 'me@example.com', pass: 'aaaa bbbb cccc dddd' },
    });
    await updateSettings((s) => ({ ...s, autoSend, desktopNotifications: false }));
    // Someone the user has emailed before — autoSend holds anyone else.
    await upsertRecipient('a@b.com');
    const send = mock.method(ImapSmtpProvider.prototype, 'send', async () => ({ messageId: '<sent@example.com>' }));
    try {
      await fn(() => send.mock.callCount());
    } finally {
      send.mock.restore();
    }
  });
}

test('autoSend off: draft_email only drafts, and confirm_send still demands confirm:true', async () => {
  await withAccount(false, async (sends) => {
    const res = parse(await draftEmailTool.handler({ to: ['a@b.com'], subject: 's', body: 'hi', bodyType: 'text' }));
    assert.equal(res.sent, undefined);
    assert.equal((await getDraft(res.draftId))!.state, 'pending');
    const refused = parse(await confirmSendTool.handler({ draftId: res.draftId }));
    assert.equal(refused.code, 'CONFIRMATION_REQUIRED');
    assert.equal(sends(), 0);
  });
});

test('autoSend on: draft_email sends at once — no confirm step, nothing left to expire', async () => {
  await withAccount(true, async (sends) => {
    const res = parse(await draftEmailTool.handler({ to: ['a@b.com'], subject: 's', body: 'hi', bodyType: 'text' }));
    assert.equal(res.sent, true);
    assert.equal(res.autoSent, true);
    assert.equal(res.messageId, '<sent@example.com>');
    assert.equal(res.preview.subject, 's');
    assert.equal((await getDraft(res.draftId))!.state, 'sent');
    assert.equal(sends(), 1);
    // A stray confirm_send afterwards is the idempotent replay, not a second send.
    assert.equal(parse(await confirmSendTool.handler({ draftId: res.draftId })).sent, true);
    assert.equal(sends(), 1);
  });
});

test('autoSend on: an auto-send counts as a send in session reports', async () => {
  await withAccount(true, async () => {
    await draftEmailTool.handler({ to: ['a@b.com'], subject: 's', body: 'hi', bodyType: 'text' });
    assert.equal((await summarizeActivity(1)).sent, 1);
  });
});

test('autoSend on: holdForReview keeps it as a draft', async () => {
  await withAccount(true, async (sends) => {
    const res = parse(
      await draftEmailTool.handler({ to: ['a@b.com'], subject: 's', body: 'hi', bodyType: 'text', holdForReview: true }),
    );
    assert.equal(res.sent, undefined);
    assert.equal(res.autoSendHeld, 'holdForReview was set');
    assert.equal((await getDraft(res.draftId))!.state, 'pending');
    assert.equal(sends(), 0);
  });
});

test('autoSend on: a draft with warnings is held for review', async () => {
  await withAccount(true, async (sends) => {
    const res = parse(
      await draftEmailTool.handler({ to: ['a@b.com'], subject: 's', body: '<b>raw markup</b>', bodyType: 'text' }),
    );
    assert.equal(res.sent, undefined);
    assert.equal(res.autoSendHeld, 'the preview has warnings');
    assert.ok(res.preview.warnings.length > 0);
    assert.equal(sends(), 0);
  });
});

test('autoSend on: a held draft still needs confirm:true before confirm_send sends it', async () => {
  await withAccount(true, async (sends) => {
    const res = parse(
      await draftEmailTool.handler({ to: ['a@b.com'], subject: 's', body: 'hi', bodyType: 'text', holdForReview: true }),
    );
    assert.equal(parse(await confirmSendTool.handler({ draftId: res.draftId })).code, 'CONFIRMATION_REQUIRED');
    assert.equal(sends(), 0);
    assert.equal(parse(await confirmSendTool.handler({ draftId: res.draftId, confirm: true })).sent, true);
    assert.equal(sends(), 1);
  });
});

test('autoSend on: a failed send keeps the draft pending and returns its id', async () => {
  await withIsolatedConfig(async () => {
    await configureAccount({
      alias: 'w',
      email: 'me@example.com',
      method: 'app-password',
      credentials: { user: 'me@example.com', pass: 'aaaa bbbb cccc dddd' },
    });
    await updateSettings((s) => ({ ...s, autoSend: true, desktopNotifications: false }));
    await upsertRecipient('a@b.com');
    const send = mock.method(ImapSmtpProvider.prototype, 'send', async () => {
      throw new Error('connect ECONNREFUSED');
    });
    try {
      const raw = await draftEmailTool.handler({ to: ['a@b.com'], subject: 's', body: 'hi', bodyType: 'text' });
      assert.equal(raw.isError, true);
      const res = parse(raw);
      assert.equal(res.code, 'SEND_FAILED');
      assert.ok(res.draftId);
      assert.equal((await getDraft(res.draftId))!.state, 'pending');
    } finally {
      send.mock.restore();
    }
  });
});

test('autoSend on: a recipient never emailed before is held, and named', async () => {
  await withAccount(true, async (sends) => {
    const res = parse(
      await draftEmailTool.handler({ to: ['a@b.com', 'stranger@evil.example'], subject: 's', body: 'hi', bodyType: 'text' }),
    );
    assert.equal(res.sent, undefined);
    assert.deepEqual(res.newRecipients, ['stranger@evil.example']);
    assert.match(res.autoSendHeld, /stranger@evil\.example/);
    assert.equal(sends(), 0);
  });
});

test('autoSend on: a new address in cc or bcc is held too', async () => {
  await withAccount(true, async (sends) => {
    const res = parse(
      await draftEmailTool.handler({ to: ['a@b.com'], bcc: ['hidden@evil.example'], subject: 's', body: 'hi', bodyType: 'text' }),
    );
    assert.deepEqual(res.newRecipients, ['hidden@evil.example']);
    assert.equal(sends(), 0);
  });
});

test('autoSend on: a contact that was only added, never emailed, is still held', async () => {
  await withAccount(true, async (sends) => {
    await addContact('added@example.com');
    const res = parse(await draftEmailTool.handler({ to: ['added@example.com'], subject: 's', body: 'hi', bodyType: 'text' }));
    assert.deepEqual(res.newRecipients, ['added@example.com']);
    assert.equal(sends(), 0);
  });
});

test('autoSend on: after one approved send, the next email to that person goes out by itself', async () => {
  await withAccount(true, async (sends) => {
    const first = parse(await draftEmailTool.handler({ to: ['new@example.com'], subject: 's', body: 'hi', bodyType: 'text' }));
    assert.equal(first.sent, undefined);
    assert.equal(parse(await confirmSendTool.handler({ draftId: first.draftId, confirm: true })).sent, true);
    assert.equal(sends(), 1);

    const second = parse(await draftEmailTool.handler({ to: ['NEW@example.com'], subject: 's2', body: 'hi', bodyType: 'text' }));
    assert.equal(second.autoSent, true, 'matched case-insensitively');
    assert.equal(sends(), 2);
  });
});

test('autoSend on: mailing yourself needs no prior history', async () => {
  await withAccount(true, async (sends) => {
    const res = parse(await draftEmailTool.handler({ to: ['me@example.com'], subject: 's', body: 'hi', bodyType: 'text' }));
    assert.equal(res.autoSent, true);
    assert.equal(sends(), 1);
  });
});
