import { test } from 'node:test';
import assert from 'node:assert/strict';
import { draftEmailTool } from '../src/tools/draft-email.js';
import { confirmSendTool } from '../src/tools/confirm-send.js';
import { getDraft } from '../src/drafts.js';
import { configureAccount } from '../src/accounts.js';
import { updateSettings } from '../src/settings.js';
import { summarizeActivity } from '../src/audit.js';
import { ImapSmtpProvider } from '../src/mail/imap-client.js';
import type { OutboundMessage } from '../src/mail/provider.js';
import { withIsolatedConfig } from './support/isolate.js';

const parse = (res: { content: Array<{ text: string }> }) => JSON.parse(res.content[0].text);

/**
 * Isolated config with one app-password account, the transport stubbed so no
 * mail leaves the machine, and desktop notifications off so a test run never
 * pops one up.
 */
async function withStubbedSend(
  settings: { autoSend?: boolean; alwaysConfirm?: boolean },
  fn: (sends: OutboundMessage[]) => Promise<void>,
  send?: (message: OutboundMessage) => Promise<{ messageId: string }>,
): Promise<void> {
  const original = ImapSmtpProvider.prototype.send;
  const sends: OutboundMessage[] = [];
  ImapSmtpProvider.prototype.send = send ?? (async (message: OutboundMessage) => {
    sends.push(message);
    return { messageId: `<stub-${sends.length}@example.com>` };
  });
  try {
    await withIsolatedConfig(async () => {
      await configureAccount({
        alias: 'w',
        email: 'me@example.com',
        method: 'app-password',
        credentials: { user: 'me@example.com', pass: 'aaaa bbbb cccc dddd' },
      });
      await updateSettings((current) => ({ ...current, desktopNotifications: false, ...settings }));
      await fn(sends);
    });
  } finally {
    ImapSmtpProvider.prototype.send = original;
  }
}

test('autoSend off (default): draft_email only drafts', async () => {
  await withStubbedSend({}, async (sends) => {
    const res = parse(await draftEmailTool.handler({ to: 'a@example.com', subject: 's', body: 'hi', bodyType: 'text' }));
    assert.equal(res.sent, undefined);
    assert.ok(res.draftId);
    assert.equal(sends.length, 0);
    assert.equal((await getDraft(res.draftId))?.state, 'pending');
  });
});

test('autoSend on: draft_email sends at once, and a later confirm_send does not send again', async () => {
  await withStubbedSend({ autoSend: true }, async (sends) => {
    const res = parse(await draftEmailTool.handler({ to: 'a@example.com', subject: 'Report', body: 'hi', bodyType: 'text' }));
    assert.equal(res.sent, true);
    assert.equal(res.autoSent, true);
    assert.equal(res.messageId, '<stub-1@example.com>');
    assert.deepEqual(res.summary.to, ['a@example.com']);
    assert.equal(sends.length, 1);
    assert.equal(sends[0].subject, 'Report');
    assert.equal((await getDraft(res.draftId))?.state, 'sent');

    const replay = parse(await confirmSendTool.handler({ draftId: res.draftId, confirm: true }));
    assert.equal(replay.messageId, res.messageId);
    assert.equal(sends.length, 1, 'idempotent: no second send');

    assert.equal((await summarizeActivity(1)).sent, 1, 'counted as a send in session reports');
  });
});

test('autoSend on: holdForReview keeps it as a draft', async () => {
  await withStubbedSend({ autoSend: true }, async (sends) => {
    const res = parse(
      await draftEmailTool.handler({ to: 'a@example.com', subject: 's', body: 'hi', bodyType: 'text', holdForReview: true }),
    );
    assert.equal(res.sent, undefined);
    assert.equal(res.autoSendHeld, 'holdForReview was set');
    assert.equal(sends.length, 0);
  });
});

test('autoSend on: a draft with warnings is held for review', async () => {
  await withStubbedSend({ autoSend: true }, async (sends) => {
    const res = parse(
      await draftEmailTool.handler({ to: 'a@example.com', subject: 's', body: '<b>raw markup</b>', bodyType: 'text' }),
    );
    assert.equal(res.sent, undefined);
    assert.equal(res.autoSendHeld, 'the preview has warnings');
    assert.ok(res.preview.warnings.length > 0);
    assert.equal(sends.length, 0);
  });
});

test('autoSend on: a failed send keeps the draft pending and returns its id', async () => {
  await withStubbedSend(
    { autoSend: true },
    async () => {
      const raw = await draftEmailTool.handler({ to: 'a@example.com', subject: 's', body: 'hi', bodyType: 'text' });
      assert.equal(raw.isError, true);
      const res = parse(raw);
      assert.equal(res.code, 'SEND_FAILED');
      assert.ok(res.draftId);
      assert.equal((await getDraft(res.draftId))?.state, 'pending');
    },
    async () => {
      throw new Error('connect ECONNREFUSED');
    },
  );
});

test('confirm_send still honours alwaysConfirm for a draft that was held', async () => {
  await withStubbedSend({ autoSend: true, alwaysConfirm: true }, async (sends) => {
    const res = parse(
      await draftEmailTool.handler({ to: 'a@example.com', subject: 's', body: 'hi', bodyType: 'text', holdForReview: true }),
    );
    const refused = parse(await confirmSendTool.handler({ draftId: res.draftId }));
    assert.equal(refused.code, 'CONFIRMATION_REQUIRED');
    assert.equal(sends.length, 0);

    const sent = parse(await confirmSendTool.handler({ draftId: res.draftId, confirm: true }));
    assert.equal(sent.sent, true);
    assert.equal(sends.length, 1);
  });
});
