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

/**
 * The contacts a name means. Exact full-name or addressAs matches win outright;
 * failing those, contacts whose name holds every word of the query ("Ramesh"
 * matches "Ramesh Shah"). Several contacts for one address count once.
 */
export function matchName(query: string, contacts: Contact[]): Contact[] {
  const q = norm(query);
  const qTokens = tokens(query);
  if (qTokens.length === 0) return [];
  const exact = contacts.filter((c) => (c.name && norm(c.name) === q) || (c.addressAs && norm(c.addressAs) === q));
  if (exact.length > 0) return dedupe(exact);
  const partial = contacts.filter((c) => {
    const words = new Set([...tokens(c.name ?? ''), ...tokens(c.addressAs ?? '')]);
    return qTokens.every((t) => words.has(t));
  });
  return dedupe(partial);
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
