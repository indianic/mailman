import { intro, outro } from '@clack/prompts';
import { listContacts, addContact, removeContact, learnFromSent } from '../contacts.js';
import { resolveAccount, listAccounts, AccountResolutionError } from '../accounts.js';
import { getProvider } from '../mail/get-provider.js';
import { parseRecipientEntries } from '../mail/recipients.js';
import { section, detail, fail } from './tree.js';

/** `mailman contacts list` */
export async function runContactsList(_args: string[]): Promise<void> {
  intro('mailman — contacts');
  const contacts = await listContacts();
  if (contacts.length === 0) {
    outro('No contacts yet — they build up automatically as you send mail, or add one manually.');
    return;
  }

  section('contacts');
  for (const c of contacts) {
    const flags = [c.source, `used: ${c.useCount}`, c.lastUsedAt ? `last: ${c.lastUsedAt}` : null].filter(Boolean).join('   ');
    detail(`${c.email}${c.name ? `   ${c.name}` : ''}   ${flags}`);
  }
  outro(`${contacts.length} contact(s)`);
}

/** `mailman contacts add <email> [--name "..."]` */
export async function runContactsAdd(args: string[]): Promise<void> {
  const email = args.find((a) => !a.startsWith('--'));
  const nameIndex = args.indexOf('--name');
  const name = nameIndex >= 0 ? args[nameIndex + 1] : undefined;

  intro('mailman — add contact');

  if (!email) {
    fail('Usage: mailman contacts add <email> [--name "..."]');
    process.exit(1);
  }

  await addContact(email, name, 'user');
  outro(`Added ${email}${name ? ` (${name})` : ''}.`);
}

/**
 * Every recipient in the Sent folder, newest first, one entry per address
 * (its first non-empty display name). Pure, for testing.
 */
export function recipientsFromSent(
  messages: Array<{ to: string[] }>,
  ownAddresses: Set<string>,
): Array<{ address: string; name?: string }> {
  const seen = new Map<string, { address: string; name?: string }>();
  for (const m of messages) {
    // Rejoined first: a header split naively on commas breaks a quoted "Shah, Ramesh".
    for (const e of parseRecipientEntries(m.to.join(', ')).entries) {
      const key = e.address.toLowerCase();
      if (ownAddresses.has(key)) continue;
      const name = e.name?.replace(/\s+/g, ' ').trim() || undefined;
      const prior = seen.get(key);
      if (!prior) seen.set(key, { address: e.address, ...(name ? { name } : {}) });
      else if (!prior.name && name) prior.name = name;
    }
  }
  return [...seen.values()];
}

/**
 * `mailman contacts sync [--account <alias>] [--limit <n>]` — learn from the
 * Sent folder: fill in names missing from contacts, and add people emailed
 * outside mailman so every project can find them. See contacts.ts
 * learnFromSent for what it deliberately does not do.
 */
export async function runContactsSync(args: string[]): Promise<void> {
  const flag = (name: string) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const limit = Number(flag('--limit') ?? 500);
  intro('mailman — sync contacts from Sent');
  if (!Number.isInteger(limit) || limit <= 0) {
    fail('--limit must be a positive whole number of messages');
    process.exit(1);
  }

  let account;
  try {
    account = await resolveAccount(flag('--account'));
  } catch (err) {
    fail(err instanceof AccountResolutionError ? err.message : String(err));
    process.exit(1);
  }
  const provider = await getProvider(account);
  const messages: Array<{ to: string[] }> = [];
  let pageToken: string | undefined;
  do {
    const page = await provider.list({ folder: 'sent', limit: Math.min(50, limit - messages.length), pageToken });
    messages.push(...page.items);
    pageToken = page.nextPageToken;
  } while (pageToken && messages.length < limit);

  const own = new Set((await listAccounts()).map((a) => a.email.toLowerCase()));
  const people = recipientsFromSent(messages, own);
  const { named, added } = await learnFromSent(people);

  section(`sent folder (${account.alias})`);
  detail(`messages read     ${messages.length}`);
  detail(`people found      ${people.length}`);
  detail(`names filled in   ${named}`);
  detail(`contacts added    ${added}`);
  outro(
    added > 0
      ? 'Done. New contacts are findable by name from every project; the first email to each still waits for your approval.'
      : 'Done.',
  );
}

/** `mailman contacts remove <email>` */
export async function runContactsRemove(args: string[]): Promise<void> {
  const email = args[0];

  intro('mailman — remove contact');

  if (!email) {
    fail('Usage: mailman contacts remove <email>');
    process.exit(1);
  }
  await removeContact(email);
  outro(`Removed ${email}.`);
}
