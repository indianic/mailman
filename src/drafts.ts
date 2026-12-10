import crypto from 'node:crypto';
import { getDraftsPath } from './config/paths.js';
import { readJsonFile, updateJsonFile } from './config/store.js';
import {
  DraftsFileSchema,
  DEFAULT_DRAFTS_FILE,
  type DraftContent,
  type DraftRecord,
  type DraftsFile,
} from './config/schema.js';
import { encrypt, decrypt } from './config/crypto.js';
import { getMasterKeyOrThrow } from './config/keychain.js';
import { debugLog } from './logging.js';

/**
 * `sending` is held for the length of one dispatch: confirm_send claims the
 * draft before handing it to the provider, so a second confirm_send — from
 * this process or another session's — cannot send the same draft again.
 */
export type DraftState = 'pending' | 'sending' | 'sent' | 'expired' | 'cancelled' | 'scheduled';

export interface DraftAttachment {
  path: string;
  name: string;
  sizeBytes: number;
  mimeType: string;
}

export interface Draft {
  draftId: string;
  account: string;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  body: string;
  bodyType: 'text' | 'html';
  // Resolved at draft time and keyed by real path. schedule_send stores these
  // paths, so a scheduled send attaches exactly what the preview listed.
  attachments: DraftAttachment[];
  /** RFC 5322 threading, carried from draft_email through to the send. */
  inReplyTo?: string;
  references?: string[];
  /** Lowercased address → display name, recorded on the contact when the draft is sent. */
  recipientNames?: Record<string, string>;
  state: DraftState;
  createdAt: string;
  expiresAt: string;
  result?: { messageId: string; sentAt: string };
}

export interface CreateDraftInput {
  account: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  body: string;
  bodyType?: 'text' | 'html';
  attachments?: DraftAttachment[];
  inReplyTo?: string;
  references?: string[];
  recipientNames?: Record<string, string>;
  ttlMinutes: number;
}

/**
 * Drafts live in drafts.json, content encrypted under the master key, so they
 * survive the MCP server process: every Claude session runs its own, and a
 * user who says "yes, send it" an hour later — or from another session — must
 * still find the draft. Disk is the source of truth for state, which is what
 * stops two processes from both sending one draft.
 *
 * `memoryOnly` is the fallback for a draft that could not be written (no
 * readable master key, unwritable config dir): it then behaves as drafts did
 * before 1.9 — valid for this process only — rather than failing draft_email.
 */
const memoryOnly = new Map<string, Draft>();

/**
 * Records are kept this long past their expiry, so a late confirm_send gets
 * "expired" rather than "no such draft", and a retried confirm_send after a
 * successful send still gets its original result. Then they are dropped.
 */
const RETAIN_AFTER_EXPIRY_MS = 24 * 60 * 60 * 1000;

function contentOf(draft: Draft): DraftContent {
  return {
    to: draft.to,
    cc: draft.cc,
    bcc: draft.bcc,
    subject: draft.subject,
    body: draft.body,
    bodyType: draft.bodyType,
    attachments: draft.attachments,
    inReplyTo: draft.inReplyTo,
    references: draft.references,
    ...(draft.recipientNames ? { recipientNames: draft.recipientNames } : {}),
  };
}

function withExpiry<T extends { state: DraftState; expiresAt: string }>(draft: T): T {
  return draft.state === 'pending' && Date.now() > Date.parse(draft.expiresAt) ? { ...draft, state: 'expired' } : draft;
}

function prune(file: DraftsFile): DraftsFile {
  const cutoff = Date.now() - RETAIN_AFTER_EXPIRY_MS;
  return { ...file, drafts: file.drafts.filter((d) => Date.parse(d.expiresAt) > cutoff) };
}

async function readRecord(draftId: string): Promise<DraftRecord | undefined> {
  const file = await readJsonFile(getDraftsPath(), DraftsFileSchema, DEFAULT_DRAFTS_FILE);
  return file.drafts.find((d) => d.draftId === draftId);
}

async function toDraft(record: DraftRecord): Promise<Draft | undefined> {
  let content: DraftContent;
  try {
    const key = await getMasterKeyOrThrow();
    content = JSON.parse(decrypt(key, record.content)) as DraftContent;
  } catch (err) {
    // A rotated master key, or a keystore that can't be read right now. The
    // draft is unusable either way; "not found → draft again" is the honest answer.
    debugLog('draft content did not decrypt', { message: err instanceof Error ? err.message : String(err) });
    return undefined;
  }
  return withExpiry({
    draftId: record.draftId,
    account: record.account,
    ...content,
    state: record.state,
    createdAt: record.createdAt,
    expiresAt: record.expiresAt,
    result: record.result,
  });
}

/**
 * Applies `mutate` to one draft's state, atomically with respect to other
 * writers in this process. Returns the draft as it stands afterwards.
 */
async function transition(
  draftId: string,
  mutate: (state: DraftState) => { state: DraftState; result?: Draft['result'] } | undefined,
): Promise<Draft | undefined> {
  const cached = memoryOnly.get(draftId);
  if (cached) {
    const current = withExpiry(cached);
    const next = mutate(current.state);
    const updated = next ? { ...current, ...next } : current;
    memoryOnly.set(draftId, updated);
    return updated;
  }

  let found: DraftRecord | undefined;
  await updateJsonFile(getDraftsPath(), DraftsFileSchema, DEFAULT_DRAFTS_FILE, (current) =>
    prune({
      ...current,
      drafts: current.drafts.map((record) => {
        if (record.draftId !== draftId) return record;
        const live = withExpiry(record);
        const next = mutate(live.state);
        found = next ? { ...live, ...next } : live;
        return found;
      }),
    }),
  );
  return found ? toDraft(found) : undefined;
}

export async function createDraft(input: CreateDraftInput): Promise<Draft> {
  const now = Date.now();
  const draft: Draft = {
    draftId: crypto.randomUUID(),
    account: input.account,
    to: input.to,
    cc: input.cc ?? [],
    bcc: input.bcc ?? [],
    subject: input.subject,
    body: input.body,
    bodyType: input.bodyType ?? 'text',
    attachments: input.attachments ?? [],
    inReplyTo: input.inReplyTo,
    references: input.references,
    ...(input.recipientNames && Object.keys(input.recipientNames).length > 0 ? { recipientNames: input.recipientNames } : {}),
    state: 'pending',
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + input.ttlMinutes * 60_000).toISOString(),
  };

  try {
    const key = await getMasterKeyOrThrow();
    const record: DraftRecord = {
      draftId: draft.draftId,
      account: draft.account,
      state: draft.state,
      createdAt: draft.createdAt,
      expiresAt: draft.expiresAt,
      content: encrypt(key, JSON.stringify(contentOf(draft))),
    };
    await updateJsonFile(getDraftsPath(), DraftsFileSchema, DEFAULT_DRAFTS_FILE, (current) =>
      prune({ ...current, drafts: [...current.drafts, record] }),
    );
  } catch (err) {
    debugLog('draft not persisted; keeping it for this process only', {
      message: err instanceof Error ? err.message : String(err),
    });
    memoryOnly.set(draft.draftId, draft);
  }
  return draft;
}

export async function getDraft(draftId: string): Promise<Draft | undefined> {
  const cached = memoryOnly.get(draftId);
  if (cached) return withExpiry(cached);
  const record = await readRecord(draftId);
  return record ? toDraft(record) : undefined;
}

/** pending -> cancelled. No-op (returns the draft as-is) from any other state. */
export function cancelDraft(draftId: string): Promise<Draft | undefined> {
  return transition(draftId, (state) => (state === 'pending' ? { state: 'cancelled' } : undefined));
}

/**
 * pending -> sending, before a dispatch. Resolves to `claimed: true` only for
 * the one caller that won the draft; everyone else gets the draft's current
 * state to report on (sent, expired, a send already in flight...).
 */
export async function claimForSend(draftId: string): Promise<{ claimed: boolean; draft: Draft | undefined }> {
  let claimed = false;
  const draft = await transition(draftId, (state) => {
    if (state !== 'pending') return undefined;
    claimed = true;
    return { state: 'sending' };
  });
  return { claimed, draft };
}

/** sending -> pending, when a claimed dispatch failed and nothing went out. */
export function releaseClaim(draftId: string): Promise<Draft | undefined> {
  return transition(draftId, (state) => (state === 'sending' ? { state: 'pending' } : undefined));
}

/**
 * sending -> sent (or pending -> sent). Callers must already have sent the
 * mail. No-op from any other state, since confirm_send's idempotent replay
 * handles a second call after the send itself.
 */
export function markSent(draftId: string, result: { messageId: string; sentAt: string }): Promise<Draft | undefined> {
  return transition(draftId, (state) => (state === 'pending' || state === 'sending' ? { state: 'sent', result } : undefined));
}

/** pending -> scheduled. The draft's job is done once schedule_send has persisted its own record in scheduled.json. */
export function markScheduled(draftId: string): Promise<Draft | undefined> {
  return transition(draftId, (state) => (state === 'pending' ? { state: 'scheduled' } : undefined));
}
