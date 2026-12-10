/**
 * Structured error codes every failable tool can return, per the table in
 * docs/PLAN.md's "Concurrency, resilience & idempotency" section. Defined
 * up front in Phase 1 even though most aren't thrown until their owning
 * phase lands, so `{ code, message }` stays consistent from day one.
 */
export const ErrorCodes = {
  ACCOUNT_NOT_FOUND: 'ACCOUNT_NOT_FOUND',
  AMBIGUOUS_ACCOUNT: 'AMBIGUOUS_ACCOUNT',
  DRAFT_EXPIRED: 'DRAFT_EXPIRED',
  DRAFT_ALREADY_SENT: 'DRAFT_ALREADY_SENT',
  DRAFT_NOT_FOUND: 'DRAFT_NOT_FOUND',
  /** The draft is claimed by a send in flight, or one that was cut off — don't redraft blindly. */
  SEND_IN_PROGRESS: 'SEND_IN_PROGRESS',
  /** The provider refused or the connection failed; nothing went out. */
  SEND_FAILED: 'SEND_FAILED',
  ATTACHMENT_TOO_LARGE: 'ATTACHMENT_TOO_LARGE',
  ATTACHMENT_NOT_FOUND: 'ATTACHMENT_NOT_FOUND',
  /** The path resolves into ~/.ssh, ~/.aws, ~/.gnupg, the config dir or the key file's dir. */
  ATTACHMENT_DENIED: 'ATTACHMENT_DENIED',
  AUTH_EXPIRED: 'AUTH_EXPIRED',
  RATE_LIMITED: 'RATE_LIMITED',
  NO_MASTER_KEY: 'NO_MASTER_KEY',
  SCHEDULE_NOT_FOUND: 'SCHEDULE_NOT_FOUND',
  CAMPAIGN_NOT_FOUND: 'CAMPAIGN_NOT_FOUND',
  CAMPAIGN_CANCELLED: 'CAMPAIGN_CANCELLED',
  /** A {{placeholder}} had no value for at least one recipient — nothing was drafted. */
  CAMPAIGN_UNRESOLVED: 'CAMPAIGN_UNRESOLVED',
  CONFIRMATION_REQUIRED: 'CONFIRMATION_REQUIRED',
  VERIFICATION_FAILED: 'VERIFICATION_FAILED',
  DUPLICATE_EMAIL: 'DUPLICATE_EMAIL',
  /** A recipient given by name matched nobody in the machine's contacts. */
  RECIPIENT_NOT_FOUND: 'RECIPIENT_NOT_FOUND',
  /** A recipient given by name matched several contacts — ask the user which. */
  AMBIGUOUS_RECIPIENT: 'AMBIGUOUS_RECIPIENT',
} as const;

export type ErrorCode = (typeof ErrorCodes)[keyof typeof ErrorCodes];
