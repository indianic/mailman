import { z } from 'zod';
import { toolResponse, toolError, type ToolResponse } from '../response.js';
import { ErrorCodes } from '../errors.js';
import { resolveAccount, AccountResolutionError } from '../accounts.js';
import { NoMasterKeyError, KeyringUnavailableError } from '../config/keychain.js';
import { getDraft, claimForSend, releaseClaim, markSent, type Draft } from '../drafts.js';
import { getProvider } from '../mail/get-provider.js';
import { signatureInlineImages } from '../mail/compose.js';
import { OAuth2AuthError, OAuth2RateLimitError } from '../auth/oauth2.js';
import { upsertRecipient } from '../contacts.js';
import { notifyDesktop, summarizeRecipients } from '../notify.js';
import { getSettings } from '../settings.js';
import { debugLog } from '../logging.js';
import type { Tool } from './types.js';

const InputSchema = z.object({
  draftId: z.string(),
  // Explicit confirmation gate. When settings.alwaysConfirm is on (default),
  // confirm_send refuses to send unless this is true — so a draft is never
  // dispatched without a deliberate, separate confirmation step.
  confirm: z.boolean().optional(),
});

/** The send is blocked when confirmation is required by settings but not given. */
export function confirmationRequired(alwaysConfirm: boolean, confirm: boolean | undefined): boolean {
  return alwaysConfirm && confirm !== true;
}

/** Why a draft that exists cannot be sent, or undefined when it is pending. */
function unsendableReason(draft: Draft): ToolResponse | undefined {
  switch (draft.state) {
    case 'pending':
      return undefined;
    case 'expired':
      return toolError(ErrorCodes.DRAFT_EXPIRED, 'This draft has expired — call draft_email again.');
    case 'cancelled':
      return toolError(ErrorCodes.DRAFT_EXPIRED, 'This draft was cancelled — call draft_email again.');
    case 'scheduled':
      return toolError(ErrorCodes.DRAFT_EXPIRED, 'This draft is already scheduled — see list_scheduled.');
    case 'sending':
      // Another call is dispatching it right now, or one was cut off mid-send.
      // Either way, redrafting could deliver it twice.
      return toolError(
        ErrorCodes.SEND_IN_PROGRESS,
        'This draft is being sent by another call, or a send of it was interrupted. Check the Sent folder (list_recent_emails folder "sent") before drafting it again.',
      );
    default:
      return toolError(ErrorCodes.DRAFT_EXPIRED, `This draft is ${draft.state} — call draft_email again.`);
  }
}

export type SendOutcome =
  | { ok: true; messageId: string; sentAt: string }
  | { ok: false; response: ToolResponse };

/**
 * Send a pending draft and do the post-send bookkeeping. Callers own the
 * confirmation gate: confirm_send checks it, draft_email only gets here when
 * settings.autoSend is the user's standing permission.
 *
 * The draft is claimed (state `sending`) before it goes to the provider, so a
 * second call — from this process or another session's — cannot send it too.
 * A failed send hands it back as pending.
 */
/**
 * `confirmedByUser`: the user approved this send (confirm_send with
 * confirm:true). It decides whether the recipients' names recorded with the
 * send are trusted (see contacts.ts upsertRecipient); an autoSend is not.
 */
export async function dispatchDraft(draft: Draft, opts: { confirmedByUser?: boolean } = {}): Promise<SendOutcome> {
  let account;
  try {
    account = await resolveAccount(draft.account);
  } catch (err) {
    if (err instanceof AccountResolutionError) {
      return { ok: false, response: toolError(err.code, err.message) };
    }
    throw err;
  }

  // Claimed only now, after everything that can fail without sending. Losing
  // the claim means another call got there first.
  const claim = await claimForSend(draft.draftId);
  if (!claim.claimed) {
    if (claim.draft?.state === 'sent' && claim.draft.result) return { ok: true, ...claim.draft.result };
    const lost = claim.draft ? unsendableReason(claim.draft) : undefined;
    return { ok: false, response: lost ?? toolError(ErrorCodes.DRAFT_NOT_FOUND, `No such draft: ${draft.draftId}`) };
  }

  const outboundMessage = {
    to: draft.to,
    cc: draft.cc.length > 0 ? draft.cc : undefined,
    bcc: draft.bcc.length > 0 ? draft.bcc : undefined,
    subject: draft.subject,
    body: draft.body,
    bodyType: draft.bodyType,
    attachments: draft.attachments.map((a) => ({ path: a.path, name: a.name, mimeType: a.mimeType })),
    fromDisplayName: account.displayName,
    inReplyTo: draft.inReplyTo,
    references: draft.references,
    inlineImages: signatureInlineImages(account, draft.body, draft.bodyType),
  };

  let messageId: string;
  try {
    const provider = await getProvider(account);
    ({ messageId } = await provider.send(outboundMessage));
  } catch (err) {
    await releaseClaim(draft.draftId);
    if (err instanceof NoMasterKeyError || err instanceof KeyringUnavailableError) {
      return { ok: false, response: toolError(ErrorCodes.NO_MASTER_KEY, err.message) };
    }
    if (err instanceof OAuth2AuthError) {
      return { ok: false, response: toolError(ErrorCodes.AUTH_EXPIRED, err.message) };
    }
    if (err instanceof OAuth2RateLimitError) {
      return { ok: false, response: toolError(ErrorCodes.RATE_LIMITED, err.message, { retryAfterMs: err.retryAfterMs }) };
    }
    throw err;
  }

  const sentAt = new Date().toISOString();
  await markSent(draft.draftId, { messageId, sentAt });

  // Opt-in native desktop notification (off by default). Fire-and-forget:
  // the mail already went out, so a notification hiccup must never affect
  // the response.
  void notifyDesktop('mailman — email sent', `To ${summarizeRecipients(draft.to)} · ${draft.subject}`);

  // Best-effort: the mail already went out, so a contacts-bookkeeping
  // failure shouldn't turn a successful send into an error response.
  try {
    // Sequential, not Promise.all: the same file, and each update reads the last.
    const by = opts.confirmedByUser ? 'user' : 'model';
    for (const email of [...draft.to, ...draft.cc, ...draft.bcc]) {
      await upsertRecipient(email, draft.recipientNames?.[email.toLowerCase()], by);
    }
  } catch (err) {
    debugLog('recipient auto-upsert failed', { message: err instanceof Error ? err.message : String(err) });
  }

  return { ok: true, messageId, sentAt };
}

async function handler(rawArgs: Record<string, unknown>) {
  const parsed = InputSchema.safeParse(rawArgs);
  if (!parsed.success) {
    return toolError('INVALID_INPUT', parsed.error.message);
  }
  const { draftId } = parsed.data;

  const draft = await getDraft(draftId);
  if (!draft) {
    return toolError(
      ErrorCodes.DRAFT_NOT_FOUND,
      `No such draft: ${draftId} — it expired or never existed; call draft_email again to create a new one.`,
    );
  }

  // Idempotent replay: a retried confirm_send after an ambiguous prior
  // response (timeout, dropped connection) returns the original result
  // instead of attempting to resend.
  if (draft.state === 'sent' && draft.result) {
    return toolResponse({ sent: true, messageId: draft.result.messageId, sentAt: draft.result.sentAt });
  }
  const refusal = unsendableReason(draft);
  if (refusal) return refusal;

  // Confirmation gate — enforced here, not left to the caller's discretion.
  // With alwaysConfirm on (default), the draft is NOT sent unless confirm:true
  // is passed. This holds with autoSend on too: under autoSend the only drafts
  // that reach confirm_send are ones draft_email held back for the user to
  // review (warnings, holdForReview), and those need the user's "yes".
  const settings = await getSettings();
  if (confirmationRequired(settings.alwaysConfirm, parsed.data.confirm)) {
    return toolError(
      'CONFIRMATION_REQUIRED',
      'Not sent. alwaysConfirm is on: show the draft preview to the user, get their explicit approval, then call confirm_send again with confirm:true. (To stop being asked at all, the user can grant standing permission: mailman settings set autoSend true.)',
    );
  }

  const outcome = await dispatchDraft(draft, { confirmedByUser: parsed.data.confirm === true });
  if (!outcome.ok) return outcome.response;
  return toolResponse({ sent: true, messageId: outcome.messageId, sentAt: outcome.sentAt });
}

export const confirmSendTool: Tool = {
  definition: {
    name: 'confirm_send',
    description:
      'Dispatch the exact draft produced by draft_email — the only tool that causes mail to leave the machine. When alwaysConfirm is on (default), you MUST first show the user the draft_email preview, get their explicit approval, and only then call this with confirm:true; a call without confirm:true is refused and nothing is sent. Idempotent: re-calling with the same draftId after a successful send returns the original result.',
    inputSchema: {
      type: 'object',
      properties: {
        draftId: { type: 'string', description: 'The draftId returned by draft_email' },
        confirm: {
          type: 'boolean',
          description: 'Set true ONLY after the user has explicitly approved this exact draft. Required to send while alwaysConfirm is on.',
        },
      },
      required: ['draftId'],
      additionalProperties: false,
    },
  },
  handler,
};
