import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import {
  createDraft,
  getDraft,
  cancelDraft,
  markSent,
  claimForSend,
  releaseClaim,
} from '../src/drafts.js';
import { configureAccount } from '../src/accounts.js';
import { getDraftsPath } from '../src/config/paths.js';
import { updateJsonFile } from '../src/config/store.js';
import { DraftsFileSchema, DEFAULT_DRAFTS_FILE } from '../src/config/schema.js';
import { withIsolatedConfig } from './support/isolate.js';

function baseInput(overrides: Partial<Parameters<typeof createDraft>[0]> = {}) {
  return {
    account: 'personal-gmail',
    to: ['someone@example.com'],
    subject: 'Quarterly numbers',
    body: 'Hello',
    ttlMinutes: 10,
    ...overrides,
  };
}

/** Isolated config with an account, so a master key exists and drafts persist. */
async function withKey(fn: () => Promise<void>): Promise<void> {
  await withIsolatedConfig(async () => {
    await configureAccount({
      alias: 'personal-gmail',
      email: 'me@example.com',
      method: 'app-password',
      credentials: { user: 'me@example.com', pass: 'aaaa bbbb cccc dddd' },
    });
    await fn();
  });
}

test('createDraft starts in the pending state with a unique id', async () => {
  await withKey(async () => {
    const a = await createDraft(baseInput());
    const b = await createDraft(baseInput());
    assert.equal(a.state, 'pending');
    assert.notEqual(a.draftId, b.draftId);
  });
});

test('a draft is written to drafts.json with its content encrypted', async () => {
  await withKey(async () => {
    const draft = await createDraft(baseInput());
    const raw = await fs.readFile(getDraftsPath(), 'utf8');
    assert.ok(raw.includes(draft.draftId));
    assert.ok(raw.includes('"ciphertext"'));
    assert.ok(!raw.includes('Quarterly numbers'), 'subject must not be on disk in plaintext');
    assert.ok(!raw.includes('someone@example.com'), 'recipients must not be on disk in plaintext');

    const back = await getDraft(draft.draftId);
    assert.equal(back?.subject, 'Quarterly numbers');
    assert.deepEqual(back?.to, ['someone@example.com']);
  });
});

test('with no master key a draft still works, for this process only', async () => {
  await withIsolatedConfig(async () => {
    const draft = await createDraft(baseInput());
    await assert.rejects(fs.readFile(getDraftsPath(), 'utf8'));
    assert.equal((await getDraft(draft.draftId))?.state, 'pending');
    assert.equal((await cancelDraft(draft.draftId))?.state, 'cancelled');
  });
});

test('getDraft returns undefined for an unknown id', async () => {
  await withKey(async () => {
    assert.equal(await getDraft('00000000-0000-0000-0000-000000000000'), undefined);
  });
});

test('cancelDraft transitions pending -> cancelled', async () => {
  await withKey(async () => {
    const draft = await createDraft(baseInput());
    const cancelled = await cancelDraft(draft.draftId);
    assert.equal(cancelled?.state, 'cancelled');
    assert.equal((await getDraft(draft.draftId))?.state, 'cancelled');
  });
});

test('cancelDraft is a no-op once already sent', async () => {
  await withKey(async () => {
    const draft = await createDraft(baseInput());
    await markSent(draft.draftId, { messageId: 'abc', sentAt: new Date().toISOString() });
    assert.equal((await cancelDraft(draft.draftId))?.state, 'sent');
  });
});

test('markSent transitions pending -> sent and records the result', async () => {
  await withKey(async () => {
    const draft = await createDraft(baseInput());
    const sentAt = new Date().toISOString();
    const updated = await markSent(draft.draftId, { messageId: 'msg-1', sentAt });
    assert.equal(updated?.state, 'sent');
    assert.deepEqual(updated?.result, { messageId: 'msg-1', sentAt });
  });
});

test('markSent is a no-op if called again (idempotent at the store layer)', async () => {
  await withKey(async () => {
    const draft = await createDraft(baseInput());
    await markSent(draft.draftId, { messageId: 'first', sentAt: new Date().toISOString() });
    await markSent(draft.draftId, { messageId: 'second', sentAt: new Date().toISOString() });
    assert.equal((await getDraft(draft.draftId))?.result?.messageId, 'first');
  });
});

test('only one of two concurrent claims wins a draft', async () => {
  await withKey(async () => {
    const draft = await createDraft(baseInput());
    const [a, b] = await Promise.all([claimForSend(draft.draftId), claimForSend(draft.draftId)]);
    assert.equal([a.claimed, b.claimed].filter(Boolean).length, 1);
    assert.equal((await getDraft(draft.draftId))?.state, 'sending');
  });
});

test('releaseClaim hands a failed send back as pending', async () => {
  await withKey(async () => {
    const draft = await createDraft(baseInput());
    await claimForSend(draft.draftId);
    assert.equal((await releaseClaim(draft.draftId))?.state, 'pending');
    assert.equal((await claimForSend(draft.draftId)).claimed, true);
  });
});

test('a draft expires once its TTL elapses', async () => {
  await withKey(async () => {
    const draft = await createDraft(baseInput({ ttlMinutes: 1 / 60_000 })); // ~1ms
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal((await getDraft(draft.draftId))?.state, 'expired');
    assert.equal((await claimForSend(draft.draftId)).claimed, false);
  });
});

test('cancelDraft cannot revive an expired draft', async () => {
  await withKey(async () => {
    const draft = await createDraft(baseInput({ ttlMinutes: 1 / 60_000 }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal((await cancelDraft(draft.draftId))?.state, 'expired');
  });
});

test('records long past their expiry are pruned on the next write', async () => {
  await withKey(async () => {
    const old = await createDraft(baseInput());
    const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
    await updateJsonFile(getDraftsPath(), DraftsFileSchema, DEFAULT_DRAFTS_FILE, (f) => ({
      ...f,
      drafts: f.drafts.map((d) => (d.draftId === old.draftId ? { ...d, expiresAt: twoDaysAgo } : d)),
    }));
    await createDraft(baseInput());
    assert.equal(await getDraft(old.draftId), undefined);
  });
});
