/**
 * Recipients given by name ("Ramesh", "Ramesh Shah", "Sandeep Sir") rather than
 * address, resolved against the machine-wide contacts. contacts.json is shared
 * by every Claude account and project on the machine, so someone emailed once
 * from one product is found by name from any other — without the AI having to
 * remember to call suggest_recipients first.
 *
 * Exactly one match or nothing: two plausible people is a question for the
 * user, never a guess, and an unknown name is never invented into an address.
 */
import type { Contact } from '../config/schema.js';
import { splitEntries } from './recipients.js';

export interface ResolvedName {
  name: string;
  email: string;
  contactName?: string;
}

export interface NameCandidate {
  email: string;
  name?: string;
  addressAs?: string;
  useCount: number;
}

export type NameResolution =
  | { ok: true; to: string[]; cc: string[]; bcc: string[]; resolved: ResolvedName[] }
  | { ok: false; code: 'RECIPIENT_NOT_FOUND' | 'AMBIGUOUS_RECIPIENT'; message: string; name: string; candidates: NameCandidate[] };

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
const tokens = (s: string) => norm(s).split(/[\s.,]+/).filter(Boolean);

/** An entry that is a name, not an address: no "@" anywhere and some letters. */
export function isNameEntry(entry: string): boolean {
  return !entry.includes('@') && /\p{L}/u.test(entry);
}

function candidate(c: Contact): NameCandidate {
  return { email: c.email, ...(c.name ? { name: c.name } : {}), ...(c.addressAs ? { addressAs: c.addressAs } : {}), useCount: c.useCount };
}

function labelMatches(label: string | undefined, q: string, qTokens: string[]): boolean {
  if (!label) return false;
  if (norm(label) === q) return true;
  const words = new Set(tokens(label));
  return qTokens.every((t) => words.has(t));
}

/**
 * Whether a contact's name is one the model could not have planted: set by the
 * user (CLI), recorded with a send, or older than the tools that edit it.
 */
function trustedName(c: Contact): boolean {
  return !c.nameFromModel;
}

/**
 * The words of an address's local part: "ramesh.shah@x" → "ramesh shah". A
 * contact with no name, or one never named the way the user says it, is still
 * found by the address the user actually wrote to.
 */
function localPartLabel(email: string): string {
  return email.split('@')[0].replace(/[._+-]+/g, ' ').replace(/\d+/g, ' ');
}

/**
 * Every contact a name could mean: an exact or every-word match ("Ramesh"
 * matches "Ramesh Shah") on its name, addressAs, or address ("ramesh.shah@").
 * One set, no precedence, so a planted label can only add a candidate, never
 * outrank the real person. Several contacts for one address count once.
 */
export function matchName(query: string, contacts: Contact[]): Contact[] {
  const q = norm(query);
  const qTokens = tokens(query);
  if (qTokens.length === 0) return [];
  return dedupe(
    contacts.filter(
      (c) =>
        labelMatches(c.name, q, qTokens) ||
        labelMatches(c.addressAs, q, qTokens) ||
        labelMatches(localPartLabel(c.email), q, qTokens),
    ),
  );
}

/**
 * True when this contact may be picked by this name without asking: the user
 * has emailed them, and the name matched on a trusted name or on the address
 * itself. An address match is kept as a pick on purpose: no tool can edit an
 * address, the person was emailed before (a send the user approved, or one to
 * someone already approved), and a second contact matching any way at all
 * still makes it a question. Without it, a contact saved with no name could
 * never be found by name. A match only through addressAs or a
 * model-set name (both writable by tools that text the model reads could
 * trigger) needs the user's confirmation.
 */
function safeToPick(c: Contact, query: string): boolean {
  const q = norm(query);
  const t = tokens(query);
  return (
    c.useCount > 0 &&
    ((trustedName(c) && labelMatches(c.name, q, t)) || labelMatches(localPartLabel(c.email), q, t))
  );
}

function dedupe(list: Contact[]): Contact[] {
  const seen = new Set<string>();
  return list
    .filter((c) => {
      const key = c.email.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => b.useCount - a.useCount);
}

/** Replace every name in to/cc/bcc with its contact, or say why one can't be. */
export function resolveRecipientNames(
  fields: { to: string | string[]; cc?: string | string[]; bcc?: string | string[] },
  contacts: Contact[],
): NameResolution {
  const resolved: ResolvedName[] = [];
  const out: Record<'to' | 'cc' | 'bcc', string[]> = { to: [], cc: [], bcc: [] };

  for (const field of ['to', 'cc', 'bcc'] as const) {
    const value = fields[field];
    if (value === undefined) continue;
    for (const item of Array.isArray(value) ? value : [value]) {
      for (const raw of splitEntries(item)) {
        const entry = raw.trim();
        if (!entry) continue;
        if (!isNameEntry(entry)) {
          out[field].push(entry);
          continue;
        }
        // Picked by name only when exactly one contact matches at all, the
        // user has emailed them, and the match is on a name the model could
        // not have planted. Anything less is a candidate for the user to confirm.
        const matches = matchName(entry, contacts);
        if (matches.length === 0) {
          return {
            ok: false,
            code: 'RECIPIENT_NOT_FOUND',
            name: entry,
            candidates: [],
            message: `No contact on this machine is called "${entry}". Ask the user for the email address; do not guess one.`,
          };
        }
        if (matches.length === 1 && !safeToPick(matches[0], entry)) {
          return {
            ok: false,
            code: 'AMBIGUOUS_RECIPIENT',
            name: entry,
            candidates: matches.map(candidate),
            message: `"${entry}" matches ${matches[0].email}, but only through a name or addressAs saved by a tool, or someone the user has never emailed. Ask the user to confirm the address before using it.`,
          };
        }
        if (matches.length > 1) {
          return {
            ok: false,
            code: 'AMBIGUOUS_RECIPIENT',
            name: entry,
            candidates: matches.slice(0, 8).map(candidate),
            message: `"${entry}" matches ${matches.length} contacts. Ask the user which one they mean, then pass that email address.`,
          };
        }
        const [c] = matches;
        const display = c.name ?? entry;
        resolved.push({ name: entry, email: c.email, ...(c.name ? { contactName: c.name } : {}) });
        out[field].push(`"${display.replace(/["\\]/g, '\\$&')}" <${c.email}>`);
      }
    }
  }
  return { ok: true, ...out, resolved };
}
