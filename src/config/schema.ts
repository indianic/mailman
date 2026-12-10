import { z } from 'zod';

// Plaintext shapes — only ever held in memory, right after decryption
// (see src/accounts.ts's getDecryptedCredentials). Never written to disk
// directly; on disk they're wrapped in EncryptedBlobSchema below.
export const AppPasswordCredentialsSchema = z.object({
  user: z.string().email(),
  pass: z.string().min(1),
});

export const OAuth2CredentialsSchema = z.object({
  clientId: z.string().min(1),
  clientSecret: z.string().min(1),
  refreshToken: z.string().min(1),
});

// What actually lives in accounts.json: AES-256-GCM ciphertext of the
// method-specific plaintext credentials above, keyed by the keytar-backed
// master key. See docs/PLAN.md's "Security model" section.
export const EncryptedBlobSchema = z.object({
  ciphertext: z.string(),
  iv: z.string(),
  authTag: z.string(),
});

// No isDefault field here — settings.json's defaultAccount is the single
// source of truth (see docs/PLAN.md's "Multi-account + settings" section).
// A redundant per-account flag would let the two disagree.
export const AccountSchema = z.object({
  alias: z.string().min(1),
  email: z.string().email(),
  method: z.enum(['app-password', 'oauth2']),
  credentials: EncryptedBlobSchema,
  // "From Name" shown to recipients (e.g., "Kalpesh Gamit" for
  // "Kalpesh Gamit <you@gmail.com>") and a per-account signature block
  // appended at draft time. Both plaintext — display name and a
  // signature aren't secrets, so they don't need the encrypted-blob
  // treatment credentials get.
  displayName: z.string().optional(),
  signature: z.string().optional(),
  /**
   * How `signature` is meant to be read: real markup ('html') or literal text
   * to escape ('text'). Recorded at save time — explicitly if the caller says,
   * auto-detected otherwise — because compose-time detection alone cannot tell
   * markup with no allowlisted tag from prose that mentions one. Optional so
   * profiles saved before the field existed still parse (compose falls back to
   * detection for those).
   */
  signatureType: z.enum(['text', 'html']).optional(),
  /**
   * Absolute path to a signature photo, attached inline (Content-ID) on every
   * HTML send whose signature references it. A path rather than the bytes: the
   * file lives in the config dir, is re-read at send time like every other
   * attachment, and keeping ~40KB of base64 out of accounts.json means the
   * credential file stays small and diffable.
   */
  signatureImage: z.string().optional(),
});

export const AccountsFileSchema = z.object({
  schemaVersion: z.literal(1),
  accounts: z.array(AccountSchema),
});

/**
 * The machine-wide house style (see mail/house-style.ts): one greeting,
 * sign-off, structure and look for every email, whichever Claude account or
 * project asked for it. Every field defaults, so a settings.json written before
 * this existed gets the house style on its next read.
 */
// Words only: these are printed into every email and into the instructions
// every Claude session gets, so they must not be able to carry a sentence.
const greetingWord = z
  .string()
  .trim()
  .min(1)
  .max(30)
  .regex(/^[\p{L}][\p{L}'-]*(?: [\p{L}][\p{L}'-]*){0,2}$/u, 'one to three words of letters');

export const HouseStyleSchema = z.object({
  /** Off: the AI writes greeting and sign-off itself, as before 1.13.0. */
  enabled: z.boolean().default(true),
  greeting: greetingWord.default('Hi'),
  /** For a contact saved as tone 'formal'. */
  formalGreeting: greetingWord.default('Dear'),
  /** Several recipients, or one without a usable name in a group: "Hi all,". */
  groupName: greetingWord.default('all'),
  /** One recipient with no name known: "Hello,". */
  noNameGreeting: greetingWord.default('Hello'),
  /** Added before the signature, unless the signature already opens with one. */
  signOff: z
    .string()
    .trim()
    .min(1)
    .max(40)
    .regex(/^[\p{L}][\p{L}'-]*(?: ?[&,]? [\p{L}][\p{L}'-]*){0,4}[,.!]?$/u, 'up to five words, e.g. "Thanks & Regards,"')
    .default('Regards,'),
  // structure and tone are free text that reaches every Claude session's
  // instructions, so they are set from the CLI only — update_settings, which
  // the model can call, does not accept them (see tools/update-settings.ts).
  /** How the middle of the email is laid out — guidance the AI follows. */
  structure: z
    .string()
    .trim()
    .min(1)
    .max(600)
    .default(
      'Open with the point in one or two sentences. Put details in short paragraphs or a bulleted list. End with one clear next step or ask. In HTML use <p>, <ul>/<li> and <strong>; never Markdown.',
    ),
  tone: z
    .string()
    .trim()
    .min(1)
    .max(300)
    .default('Professional and warm. Plain words, short sentences, no emojis, no filler such as "I hope this email finds you well".'),
  /** True: the HTML theme is always settings.emailTheme; a per-call theme is ignored. */
  lockTheme: z.boolean().default(true),
  /** Polished theme header colour: an index into compose.ts's HEADER_PALETTES, or null for a random one per email. */
  headerPalette: z.number().int().min(0).max(7).nullable().default(0),
});

export type HouseStyle = z.infer<typeof HouseStyleSchema>;

/** A template saved on this machine (templates.json): same shape as a built-in hint template. */
export const CustomTemplateSchema = z
  .object({
    key: z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9-]{0,39}$/, 'lowercase letters, digits and dashes'),
    category: z.string().trim().toLowerCase().min(1).max(40).default('custom'),
    subjectPrefix: z.string().trim().max(60).default(''),
    hint: z.string().trim().min(1).max(1000),
  })
  .passthrough();

export const TemplatesFileSchema = z
  .object({
    schemaVersion: z.literal(1),
    templates: z.array(CustomTemplateSchema),
    /** Built-in keys removed on this machine; list_templates and draft_email no longer offer them. */
    hidden: z.array(z.string()).default([]),
  })
  .passthrough();

export type CustomTemplate = z.infer<typeof CustomTemplateSchema>;
export type TemplatesFile = z.infer<typeof TemplatesFileSchema>;
export const DEFAULT_TEMPLATES_FILE: TemplatesFile = { schemaVersion: 1, templates: [], hidden: [] };

export const SettingsFileSchema = z.object({
  schemaVersion: z.literal(1),
  defaultAccount: z.string().nullable(),
  draftTtlMinutes: z.number().int().positive(),
  alwaysConfirm: z.boolean(),
  // Used by draft_email when a call doesn't pass bodyType explicitly.
  // Defaults to 'html' — modern mail is HTML, and it enables the polished
  // theme + rich signatures. .default() rather than a bare required field so
  // settings.json files written before this field existed still load.
  // (Existing configs that explicitly stored 'text' keep it; flip with
  //  `mailman settings set defaultBodyType html`.)
  defaultBodyType: z.enum(['text', 'html']).default('html'),
  // Native desktop notification (macOS Notification Center / Linux
  // notify-send / Windows toast) after a successful send. On by default;
  // disable with `mailman settings set desktopNotifications false`.
  // .default(true) so settings.json files written before this field
  // existed still load (and pick up the notification).
  desktopNotifications: z.boolean().default(true),
  // Default visual treatment for HTML bodies. 'plain' sends the composed HTML
  // as-is (current behaviour); 'polished' wraps it in a clean, minimal shell
  // (readable font stack, ~600px column, comfortable line-height, a subtle
  // divider before the signature). Opt-in so existing draft_email calls are
  // unchanged; override per call with draft_email's `theme` param.
  emailTheme: z.enum(['plain', 'polished']).default('polished'),
  // Quietly Bcc the sending account itself on every draft_email send, so the
  // sender keeps a copy in their own inbox (useful where Sent doesn't sync, or
  // for filing/audit). Off by default — a shipped default that adds a hidden
  // recipient to other people's installs would be a surprise; opt in with
  // `mailman settings set autoBccSelf true`. Never applies to campaigns, which
  // have bccFirstOnly for this. .default(false) so older settings.json files
  // still load.
  autoBccSelf: z.boolean().default(false),
  // Standing permission to send: draft_email dispatches immediately instead of
  // returning a draft that waits on confirm_send. ON by default since 1.12.0:
  // people ask for an email and move on, and a draft waiting for a "yes" that
  // never comes is the common failure. Drafts with preview warnings, or drafted
  // with holdForReview, still wait. Opt out with `mailman settings set
  // autoSend false`. Campaigns keep their own confirm_campaign gate
  // regardless; one setting must not unlock a bulk send.
  autoSend: z.boolean().default(true),
  // Which revision of the shipped defaults this file has been brought up to
  // (see settings.ts's migrateDefaults). Absent in files written before 1.12.0,
  // which read as revision 1. A file at the current revision is never migrated
  // again, so a value the user sets afterwards — autoSend false, a short TTL —
  // sticks.
  defaultsRevision: z.number().int().nonnegative().default(1),
  houseStyle: HouseStyleSchema.default({}),
  // The machine-wide signature, used by any account that has none of its own,
  // so no email from this machine goes out unsigned. An account's own
  // signature still wins. Same text/html rules as an account signature.
  defaultSignature: z.string().max(20000).optional(),
  defaultSignatureType: z.enum(['text', 'html']).optional(),
});

export type Account = z.infer<typeof AccountSchema>;
export type AccountsFile = z.infer<typeof AccountsFileSchema>;
export type SettingsFile = z.infer<typeof SettingsFileSchema>;

export const DEFAULT_ACCOUNTS_FILE: AccountsFile = { schemaVersion: 1, accounts: [] };

export const DEFAULT_SETTINGS_FILE: SettingsFile = {
  schemaVersion: 1,
  defaultAccount: null,
  // A day, not minutes: drafts are kept on disk (drafts.json), so a "yes" given
  // after lunch, or from a new session, still finds the draft. Installs saved
  // with the old default (10) are moved to this once by settings.ts.
  draftTtlMinutes: 1440,
  alwaysConfirm: true,
  defaultBodyType: 'html',
  desktopNotifications: true,
  emailTheme: 'polished',
  autoBccSelf: false,
  autoSend: true,
  defaultsRevision: 2,
  houseStyle: HouseStyleSchema.parse({}),
};

// "google-contacts" is never stored here — it's fetched live from the
// People API per suggest_recipients/list_contacts call, never cached to
// disk. Only what mailman itself learned locally lives in this file.
/**
 * How the user wants one person written to, saved once and applied by every
 * Claude account and project on the machine (contacts.json is machine-wide).
 * All optional: a contact nobody has said anything about keeps none.
 */
export const ContactPreferenceFields = {
  /** The words after the greeting: "Sir", "Ramesh Sir", "Mr. Shah". Replaces the first name. */
  addressAs: z.string().trim().min(1).max(60).optional(),
  /** The greeting word for this person: "Dear", "Respected". Replaces the house style's. */
  greeting: z.string().trim().min(1).max(30).optional(),
  /** 'formal' uses the house style's formal greeting ("Dear") when no greeting is saved. */
  tone: z.enum(['formal', 'friendly']).optional(),
  /** The language to write to them in, e.g. "English", "Hindi". */
  language: z.string().trim().min(1).max(40).optional(),
  /** Anything else to keep in mind when writing to them. */
  notes: z.string().trim().min(1).max(500).optional(),
};

export const CONTACT_PREFERENCE_KEYS = Object.keys(ContactPreferenceFields) as Array<keyof typeof ContactPreferenceFields>;

// passthrough: a field added by a later version survives a write by this one.
// Without it, an older mailman still running in another session strips every
// field it does not know the next time it records a send.
export const ContactSchema = z
  .object({
    email: z.string().email(),
    name: z.string().optional(),
    source: z.enum(['manual', 'recents']),
    useCount: z.number().int().nonnegative(),
    lastUsedAt: z.string().nullable(),
    ...ContactPreferenceFields,
    /**
     * True once the model set this contact's name through a tool (add_contact,
     * update_contact). Such a name, like any addressAs, never picks a
     * recipient by itself: text the model read could have planted it. Names
     * the user typed in the CLI, or recorded with a send, leave it unset.
     */
    nameFromModel: z.boolean().optional(),
  })
  .passthrough();

export const ContactsFileSchema = z.object({
  schemaVersion: z.literal(1),
  contacts: z.array(ContactSchema),
});

export type Contact = z.infer<typeof ContactSchema>;
export type ContactsFile = z.infer<typeof ContactsFileSchema>;

export const DEFAULT_CONTACTS_FILE: ContactsFile = { schemaVersion: 1, contacts: [] };

// A scheduled email's recipient/subject/body sitting in plaintext on disk
// until it fires is a real exposure — `content` gets the same encrypted-
// blob treatment as account credentials. `scheduledId`/`account`/`sendAt`/
// `status`/`attempts` stay plaintext so the ticker's due-scan doesn't need
// to decrypt every entry just to check what's due. See docs/PLAN.md's
// "Scheduled sends" section.
export const ScheduledMessageContentSchema = z.object({
  to: z.array(z.string().email()),
  cc: z.array(z.string().email()),
  bcc: z.array(z.string().email()),
  subject: z.string(),
  body: z.string(),
  bodyType: z.enum(['text', 'html']),
  // The real paths the preview showed, resolved again at fire time. Entries
  // from 1.8.0 and earlier hold raw paths/globs/dirs, hence `recursive`
  // (see docs/PLAN.md's "Scheduled sends" section).
  attachments: z.array(z.string()),
  recursive: z.boolean().optional(),
  // RFC 5322 threading, so a reply scheduled for 9am still lands in its thread.
  // Optional so entries written before 1.4.0 still parse.
  inReplyTo: z.string().optional(),
  references: z.array(z.string()).optional(),
});

export const ScheduledEntrySchema = z.object({
  scheduledId: z.string(),
  account: z.string(),
  sendAt: z.string(),
  status: z.enum(['pending', 'sent', 'failed']),
  attempts: z.number().int().nonnegative(),
  content: EncryptedBlobSchema,
  result: z.object({ messageId: z.string(), sentAt: z.string() }).optional(),
  lastError: z.string().optional(),
});

export const ScheduledFileSchema = z.object({
  schemaVersion: z.literal(1),
  entries: z.array(ScheduledEntrySchema),
});

export type ScheduledMessageContent = z.infer<typeof ScheduledMessageContentSchema>;
export type ScheduledEntry = z.infer<typeof ScheduledEntrySchema>;
export type ScheduledFile = z.infer<typeof ScheduledFileSchema>;

export const DEFAULT_SCHEDULED_FILE: ScheduledFile = { schemaVersion: 1, entries: [] };

// drafts.json — drafts awaiting confirm_send, kept on disk so they outlive the
// MCP server process (each Claude session runs its own) and a confirmation can
// arrive hours later. Same split as scheduled.json: what the message says and
// who it goes to is encrypted; the bookkeeping that is read and rewritten on
// every state change stays plaintext.
export const DraftContentSchema = z.object({
  to: z.array(z.string()),
  cc: z.array(z.string()),
  bcc: z.array(z.string()),
  subject: z.string(),
  body: z.string(),
  bodyType: z.enum(['text', 'html']),
  attachments: z.array(
    z.object({ path: z.string(), name: z.string(), sizeBytes: z.number(), mimeType: z.string() }),
  ),
  inReplyTo: z.string().optional(),
  references: z.array(z.string()).optional(),
  /** Lowercased address → the display name the caller wrote ("Priya Patel <priya@x>"), recorded on the contact at send. */
  recipientNames: z.record(z.string()).optional(),
});

export const DraftRecordSchema = z.object({
  draftId: z.string(),
  account: z.string(),
  state: z.enum(['pending', 'sending', 'sent', 'expired', 'cancelled', 'scheduled']),
  createdAt: z.string(),
  expiresAt: z.string(),
  content: EncryptedBlobSchema,
  result: z.object({ messageId: z.string(), sentAt: z.string() }).optional(),
});

export const DraftsFileSchema = z.object({
  schemaVersion: z.literal(1),
  drafts: z.array(DraftRecordSchema),
});

export type DraftContent = z.infer<typeof DraftContentSchema>;
export type DraftRecord = z.infer<typeof DraftRecordSchema>;
export type DraftsFile = z.infer<typeof DraftsFileSchema>;

export const DEFAULT_DRAFTS_FILE: DraftsFile = { schemaVersion: 1, drafts: [] };

// --- Campaigns (personalised merge) --------------------------------------
//
// A campaign is N messages, one per recipient, rendered from one template.
// See docs/CAMPAIGNS.md.
//
// The split between encrypted `content` and plaintext per-recipient rows is
// the same call scheduled.json makes, for the same reason: who a campaign is
// addressed to and what it says are exactly as sensitive as a scheduled
// message, while *whether recipient 17 has been sent yet* has to be written
// after every single send. Keeping the bookkeeping in the clear means the
// idempotency record survives a run without decrypting and re-encrypting the
// whole recipient list 39 times.
//
// Recipients are therefore keyed by `seq` — their index in the encrypted
// recipient list — not by address, so no address leaks into the plaintext half.
export const CampaignContentSchema = z.object({
  /** May contain {{placeholders}}; rendered per recipient at send time. */
  subjectTemplate: z.string(),
  /**
   * Fully composed: the caller's body with the account signature appended and
   * the polished shell applied, exactly as draft_email would have produced it.
   * Baking that in at draft time is what makes the approved preview and the
   * dispatched message the same object.
   */
  bodyTemplate: z.string(),
  bodyType: z.enum(['text', 'html']),
  /** The real paths the preview showed, resolved again at send time (raw paths/globs/dirs in 1.8.0 and earlier). */
  attachments: z.array(z.string()),
  recursive: z.boolean().optional(),
  /** Attached to the first message that actually sends, then dropped (§4.5). */
  ccFirstOnly: z.array(z.string().email()),
  /**
   * Same first-message-only rule, invisibly. Optional so campaigns written
   * before this field existed still read back — `decryptCampaignContent` casts
   * rather than parses, so a missing key arrives as undefined, and every reader
   * defaults it to [].
   */
  bccFirstOnly: z.array(z.string().email()).optional(),
  /**
   * Render inputs frozen at draft time. A contact renamed mid-campaign must not
   * produce two different greetings within one run (docs/CAMPAIGNS.md §4.1).
   */
  recipients: z.array(
    z.object({
      email: z.string().email(),
      vars: z.record(z.string()),
    }),
  ),
});

export const CampaignRecipientStateSchema = z.object({
  /** Index into CampaignContent.recipients — the join key between the two halves. */
  seq: z.number().int().nonnegative(),
  status: z.enum(['pending', 'sent', 'failed', 'skipped']),
  attempts: z.number().int().nonnegative(),
  messageId: z.string().optional(),
  sentAt: z.string().optional(),
  error: z.string().optional(),
});

export const CampaignEntrySchema = z.object({
  campaignId: z.string(),
  account: z.string(),
  status: z.enum(['draft', 'sending', 'sent', 'cancelled', 'failed']),
  createdAt: z.string(),
  throttlePerMinute: z.number().int().positive(),
  maxAttempts: z.number().int().positive(),
  content: EncryptedBlobSchema,
  recipients: z.array(CampaignRecipientStateSchema),
  /**
   * Which recipient the Cc list actually rode along with. Set only after that
   * message is confirmed sent, so a failed first message hands the Cc to
   * whoever genuinely goes out first — leadership gets exactly one copy.
   */
  ccAppliedToSeq: z.number().int().nonnegative().optional(),
  /** Set with status 'failed' when a run is aborted wholesale (§4.6). */
  abortReason: z.string().optional(),
});

export const CampaignsFileSchema = z.object({
  schemaVersion: z.literal(1),
  campaigns: z.array(CampaignEntrySchema),
});

export type CampaignContent = z.infer<typeof CampaignContentSchema>;
export type CampaignRecipientState = z.infer<typeof CampaignRecipientStateSchema>;
export type CampaignEntry = z.infer<typeof CampaignEntrySchema>;
export type CampaignsFile = z.infer<typeof CampaignsFileSchema>;
export type CampaignStatus = CampaignEntry['status'];
export type RecipientStatus = CampaignRecipientState['status'];

export const DEFAULT_CAMPAIGNS_FILE: CampaignsFile = { schemaVersion: 1, campaigns: [] };

// keystore.json — which backend holds the master key, and the non-secret inputs
// needed to use it. Deliberately holds NO key material: a scrypt salt is not a
// secret, and the file's whole job is to make backend resolution deterministic.
//
// Without it, a failed Secret Service probe is indistinguishable from "no key
// was ever stored here" — and guessing wrong means minting a fresh key on
// another backend while accounts.json stays encrypted under the old one. See
// docs/HEADLESS-KEYSTORE.md.
export const KeystoreKdfSchema = z.object({
  algorithm: z.literal('scrypt'),
  salt: z.string().min(1), // base64
  N: z.number().int().positive(),
  r: z.number().int().positive(),
  p: z.number().int().positive(),
  /**
   * HMAC of the derived key, so a wrong passphrase is rejected with a sentence
   * rather than a GCM auth-tag failure from inside a send. Not key material and
   * not a weakening: accounts.json is already an oracle for candidate
   * passphrases, and scrypt dominates the cost of a guess either way. Optional
   * so a record written before this existed still parses.
   */
  verifier: z.string().min(1).optional(),
});

export const KeystoreRecordSchema = z.object({
  backend: z.enum(['os-keychain', 'passphrase', 'env', 'file']),
  /** `passphrase` only — the scrypt inputs the key is derived from. */
  kdf: KeystoreKdfSchema.optional(),
  /** `file` only — where the key file was written, so reset/migrate can find it. */
  keyFile: z.string().min(1).optional(),
  createdAt: z.string(),
});

export const KeystoreFileSchema = z.object({
  schemaVersion: z.literal(1),
  /** null on a legacy install that predates this file — resolution falls back to os-keychain. */
  active: KeystoreRecordSchema.nullable(),
});

export type KeystoreKdf = z.infer<typeof KeystoreKdfSchema>;
export type KeystoreRecord = z.infer<typeof KeystoreRecordSchema>;
export type KeystoreFile = z.infer<typeof KeystoreFileSchema>;

export const DEFAULT_KEYSTORE_FILE: KeystoreFile = { schemaVersion: 1, active: null };
