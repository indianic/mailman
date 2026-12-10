import { getContactsPath } from './config/paths.js';
import { readJsonFile, updateJsonFile } from './config/store.js';
import {
  ContactsFileSchema,
  DEFAULT_CONTACTS_FILE,
  CONTACT_PREFERENCE_KEYS,
  type Contact,
} from './config/schema.js';

/** The saved "how to write to this person" fields of a contact. */
export type ContactPreferences = Partial<Pick<Contact, (typeof CONTACT_PREFERENCE_KEYS)[number]>>;

/** Only the preference fields that are set, so a response never carries a row of nulls. */
export function preferencesOf(contact: Partial<Contact>): ContactPreferences {
  const prefs: Record<string, unknown> = {};
  for (const key of CONTACT_PREFERENCE_KEYS) {
    if (contact[key] !== undefined) prefs[key] = contact[key];
  }
  return prefs as ContactPreferences;
}

/** One contact by address, case-insensitively; undefined when unknown or unreadable. */
export async function findContact(email: string): Promise<Contact | undefined> {
  return findByEmail(await listContacts(), email);
}

export function listContacts(): Promise<Contact[]> {
  return readJsonFile(getContactsPath(), ContactsFileSchema, DEFAULT_CONTACTS_FILE).then((f) => f.contacts);
}

function findByEmail(contacts: Contact[], email: string): Contact | undefined {
  const target = email.toLowerCase();
  return contacts.find((c) => c.email.toLowerCase() === target);
}

/**
 * The recipients autoSend must not send to without the user's approval: every
 * address the user has not actually emailed before through mailman. "Emailed
 * before" means a send went out to it (useCount > 0), which only a confirmed
 * or auto send records. A contact that was merely added (add_contact, useCount
 * 0) does not count: add_contact is a tool the model can call, so text the
 * model reads could otherwise add an address and then mail it in one breath.
 * The sending account's own address is always known.
 *
 * Fails closed: if contacts.json can't be read, every recipient is new.
 */
export async function recipientsNotEmailedBefore(recipients: string[], self: string): Promise<string[]> {
  let contacts: Contact[] = [];
  try {
    contacts = await listContacts();
  } catch {
    contacts = [];
  }
  const known = new Set(contacts.filter((c) => c.useCount > 0).map((c) => c.email.toLowerCase()));
  known.add(self.toLowerCase());
  const unknown = recipients.filter((r) => !known.has(r.toLowerCase()));
  return [...new Set(unknown.map((r) => r.toLowerCase()))];
}

/**
 * Called for every recipient of a successful confirm_send — auto-builds
 * the local address book from actual usage. `source` stays whatever it
 * was when the contact was first learned about (manual vs recents);
 * useCount/lastUsedAt update regardless of source.
 */
export async function upsertRecipient(email: string, name?: string): Promise<void> {
  await updateJsonFile(getContactsPath(), ContactsFileSchema, DEFAULT_CONTACTS_FILE, (current) => {
    const now = new Date().toISOString();
    const existing = findByEmail(current.contacts, email);
    if (existing) {
      return {
        ...current,
        contacts: current.contacts.map((c) =>
          c === existing ? { ...c, name: c.name ?? name, useCount: c.useCount + 1, lastUsedAt: now } : c,
        ),
      };
    }
    const newContact: Contact = { email, name, source: 'recents', useCount: 1, lastUsedAt: now };
    return { ...current, contacts: [...current.contacts, newContact] };
  });
}

/**
 * `by`: who supplied the name. 'model' (the add_contact tool) marks it
 * nameFromModel, so it can be offered but never picks a recipient by name;
 * 'user' (the CLI) is the user's own typing and clears that mark.
 */
export async function addContact(email: string, name?: string, by: 'model' | 'user' = 'model'): Promise<void> {
  const mark = (c: Contact): Contact => {
    if (name === undefined) return c;
    if (by === 'model') return { ...c, nameFromModel: true };
    const rest: Contact = { ...c };
    delete rest.nameFromModel;
    return rest;
  };
  await updateJsonFile(getContactsPath(), ContactsFileSchema, DEFAULT_CONTACTS_FILE, (current) => {
    const existing = findByEmail(current.contacts, email);
    if (existing) {
      return {
        ...current,
        contacts: current.contacts.map((c) => (c === existing ? mark({ ...c, name: name ?? c.name }) : c)),
      };
    }
    const newContact: Contact = mark({ email, name, source: 'manual', useCount: 0, lastUsedAt: null });
    return { ...current, contacts: [...current.contacts, newContact] };
  });
}

/**
 * Set or clear a contact's name and preferences, creating the contact when it
 * is new. `null` clears a field; a field left out is kept. A contact created
 * here is 'manual' with useCount 0, so it is not someone the user has emailed
 * before: saving a preference never lets autoSend skip its new-recipient hold.
 */
export async function saveContact(
  email: string,
  changes: { name?: string | null } & { [K in keyof ContactPreferences]?: ContactPreferences[K] | null },
): Promise<Contact> {
  let saved: Contact | undefined;
  await updateJsonFile(getContactsPath(), ContactsFileSchema, DEFAULT_CONTACTS_FILE, (current) => {
    const existing = findByEmail(current.contacts, email);
    const base: Contact = existing ?? { email, source: 'manual', useCount: 0, lastUsedAt: null };
    const next: Record<string, unknown> = { ...base };
    for (const [key, value] of Object.entries(changes)) {
      if (value === undefined) continue;
      if (value === null) delete next[key];
      else next[key] = value;
    }
    // Only ever called for the model (update_contact): a name it sets is unverified.
    if (changes.name !== undefined) next.nameFromModel = true;
    saved = next as Contact;
    return {
      ...current,
      contacts: existing
        ? current.contacts.map((c) => (c === existing ? saved! : c))
        : [...current.contacts, saved],
    };
  });
  return saved!;
}

/** Idempotent — removing an email that isn't there is a no-op, not an error. */
export async function removeContact(email: string): Promise<void> {
  await updateJsonFile(getContactsPath(), ContactsFileSchema, DEFAULT_CONTACTS_FILE, (current) => ({
    ...current,
    contacts: current.contacts.filter((c) => c.email.toLowerCase() !== email.toLowerCase()),
  }));
}

function matchScore(contact: { email: string; name?: string }, query: string): number {
  const email = contact.email.toLowerCase();
  const name = contact.name?.toLowerCase() ?? '';
  if (email.startsWith(query) || name.startsWith(query)) {
    return 2;
  }
  if (email.includes(query) || name.includes(query)) {
    return 1;
  }
  return 0;
}

function byRecencyAndUsage(a: Contact, b: Contact): number {
  if (b.useCount !== a.useCount) {
    return b.useCount - a.useCount;
  }
  return (b.lastUsedAt ?? '').localeCompare(a.lastUsedAt ?? '');
}

/** Fuzzy-ish substring/prefix match, ranked by relevance then usage/recency. */
export function rankContactsByQuery(contacts: Contact[], query: string): Contact[] {
  const q = query.trim().toLowerCase();
  if (!q) {
    return [...contacts].sort(byRecencyAndUsage);
  }
  return contacts
    .map((contact) => ({ contact, score: matchScore(contact, q) }))
    .filter((scored) => scored.score > 0)
    .sort((a, b) => b.score - a.score || byRecencyAndUsage(a.contact, b.contact))
    .map((scored) => scored.contact);
}

export interface SuggestionEntry {
  email: string;
  name?: string;
  source: 'recents' | 'manual' | 'google-contacts';
  useCount?: number;
  lastUsedAt?: string;
  /** How the user wants this person written to — present only when something is saved. */
  preferences?: ContactPreferences;
}

function toSuggestionEntry(c: Contact): SuggestionEntry {
  const preferences = preferencesOf(c);
  return {
    email: c.email,
    name: c.name,
    source: c.source,
    useCount: c.useCount,
    lastUsedAt: c.lastUsedAt ?? undefined,
    ...(Object.keys(preferences).length > 0 ? { preferences } : {}),
  };
}

/**
 * Local contacts always come first, unchanged; Google Contacts fills in
 * anything not already known locally, labeled "google-contacts" — a
 * contact known both ways keeps its local useCount/lastUsedAt rather than
 * being flattened to a bare Google result. Optionally ranks each side
 * against `query` first (used by suggest_recipients; list_contacts passes
 * no query and gets everything, local-usage-sorted then unordered Google
 * results).
 */
export function mergeWithGoogleContacts(
  local: Contact[],
  google: Array<{ email: string; name?: string }>,
  query?: string,
): SuggestionEntry[] {
  const localEmails = new Set(local.map((c) => c.email.toLowerCase()));
  const rankedLocal = query !== undefined ? rankContactsByQuery(local, query) : local;
  const localEntries = rankedLocal.map(toSuggestionEntry);

  const googleOnly = google.filter((g) => !localEmails.has(g.email.toLowerCase()));
  const rankedGoogle =
    query !== undefined
      ? googleOnly
          .map((g) => ({ contact: g, score: matchScore(g, query.trim().toLowerCase()) }))
          .filter((s) => s.score > 0)
          .sort((a, b) => b.score - a.score)
          .map((s) => s.contact)
      : googleOnly;

  const googleEntries: SuggestionEntry[] = rankedGoogle.map((g) => ({
    email: g.email,
    name: g.name,
    source: 'google-contacts',
  }));

  return [...localEntries, ...googleEntries];
}
