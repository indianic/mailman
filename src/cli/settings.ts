import { intro, outro } from '@clack/prompts';
import { getSettings, updateSettings } from '../settings.js';
import { HouseStyleSchema, type HouseStyle } from '../config/schema.js';
import { listAccounts } from '../accounts.js';
import { section, detail, fail } from './tree.js';

// One source of truth for what each setting means and accepts — used by both
// `settings get` (to explain each row) and `settings set` (to show valid
// values on misuse). Users routinely don't know these exist or what they do,
// so every surface spells it out rather than assuming prior knowledge.
const SETTING_INFO = {
  defaultAccount: { values: '<alias> | null', desc: "account used when you don't name one" },
  draftTtlMinutes: { values: 'positive integer', desc: 'minutes an unsent draft stays valid (default 1440 = 1 day)' },
  alwaysConfirm: { values: 'true | false', desc: 'require confirmation before every send' },
  defaultBodyType: { values: 'text | html', desc: 'body format for new emails' },
  emailTheme: { values: 'plain | polished', desc: 'polished = branded card, subject hero in the house colour (HTML)' },
  desktopNotifications: { values: 'true | false', desc: 'desktop pop-up after each send' },
  autoBccSelf: { values: 'true | false', desc: 'Bcc yourself on every send, so you keep a copy (default false)' },
  autoSend: { values: 'true | false', desc: 'send as soon as you ask; new recipients and warnings still confirm (default true)' },
  defaultSignature: { values: '<text> | null', desc: 'machine-wide signature for any account without its own' },
} as const;

// The machine-wide house style, set as `houseStyle.<field>`: one greeting,
// sign-off and look for every email, from every Claude account on the machine.
const HOUSE_STYLE_INFO: Record<keyof HouseStyle, { values: string; desc: string }> = {
  enabled: { values: 'true | false', desc: 'mailman adds the greeting and sign-off itself (default true)' },
  greeting: { values: '<word>', desc: 'greeting word, e.g. Hi' },
  formalGreeting: { values: '<word>', desc: 'for contacts saved as formal, e.g. Dear' },
  groupName: { values: '<word>', desc: 'several recipients: "Hi all,"' },
  noNameGreeting: { values: '<word>', desc: 'one recipient, no name known: "Hello,"' },
  signOff: { values: '<text>', desc: 'line before the signature, e.g. Regards,' },
  structure: { values: '<text>', desc: 'how the body is laid out (guidance for the AI)' },
  tone: { values: '<text>', desc: 'how the body sounds (guidance for the AI)' },
  lockTheme: { values: 'true | false', desc: 'emailTheme always wins over a per-email theme' },
  headerPalette: { values: '0-7 | null', desc: 'polished header colour; null = random each email' },
};

/** `houseStyle.greeting Hello` → the parsed value, or an error message. */
function parseHouseStyleValue(field: keyof HouseStyle, value: string): { ok: true; value: unknown } | { ok: false; message: string } {
  let raw: unknown = value;
  if (field === 'enabled' || field === 'lockTheme') raw = value === 'true' ? true : value === 'false' ? false : value;
  if (field === 'headerPalette') raw = value === 'null' ? null : Number(value);
  const parsed = HouseStyleSchema.shape[field].safeParse(raw);
  return parsed.success
    ? { ok: true, value: parsed.data }
    : { ok: false, message: `houseStyle.${field} must be ${HOUSE_STYLE_INFO[field].values}` };
}

const SETTABLE_KEYS = Object.keys(SETTING_INFO) as (keyof typeof SETTING_INFO)[];

/** Indented "key   valid-values   — description" block for usage/error output. */
function keysHelp(): string {
  return [
    ...SETTABLE_KEYS.map((k) => `  ${k.padEnd(21)}${SETTING_INFO[k].values.padEnd(18)} — ${SETTING_INFO[k].desc}`),
    ...(Object.keys(HOUSE_STYLE_INFO) as Array<keyof HouseStyle>).map(
      (k) => `  ${`houseStyle.${k}`.padEnd(26)}${HOUSE_STYLE_INFO[k].values.padEnd(13)} — ${HOUSE_STYLE_INFO[k].desc}`,
    ),
  ].join('\n');
}

/** `mailman settings get` */
export async function runSettingsGet(_args: string[]): Promise<void> {
  intro('mailman — settings');
  const settings = await getSettings();

  section('settings   (change with: mailman settings set <key> <value>)');
  const row = (k: keyof typeof SETTING_INFO, v: unknown): void =>
    detail(`${k.padEnd(21)}${String(v).padEnd(10)} — ${SETTING_INFO[k].desc}`);
  row('defaultAccount', settings.defaultAccount ?? 'none');
  row('draftTtlMinutes', settings.draftTtlMinutes);
  row('alwaysConfirm', settings.alwaysConfirm);
  row('defaultBodyType', settings.defaultBodyType);
  row('emailTheme', settings.emailTheme);
  row('desktopNotifications', settings.desktopNotifications);
  row('autoBccSelf', settings.autoBccSelf);
  row('autoSend', settings.autoSend);
  row('defaultSignature', settings.defaultSignature ? 'set' : 'none');

  section('house style   (change with: mailman settings set houseStyle.<field> <value>)');
  for (const k of Object.keys(HOUSE_STYLE_INFO) as Array<keyof HouseStyle>) {
    const v = settings.houseStyle[k];
    detail(`${k.padEnd(21)}${String(v).length > 40 ? `${String(v).slice(0, 37)}…` : String(v)}`);
  }
  outro('settings');
}

/** `mailman settings set <key> <value>` */
export async function runSettingsSet(args: string[]): Promise<void> {
  const [key, value] = args;
  intro('mailman — settings set');
  if (!key || value === undefined) {
    fail(`Usage: mailman settings set <key> <value>\n\nKeys:\n${keysHelp()}`);
    process.exit(1);
  }
  const houseField = key.startsWith('houseStyle.') ? (key.slice('houseStyle.'.length) as keyof HouseStyle) : undefined;
  if (houseField !== undefined) {
    if (!(houseField in HOUSE_STYLE_INFO)) {
      fail(`Unknown setting "${key}".\n\nKeys:\n${keysHelp()}`);
      process.exit(1);
    }
    const parsed = parseHouseStyleValue(houseField, args.slice(1).join(' '));
    if (!parsed.ok) {
      fail(parsed.message);
      process.exit(1);
    }
    await updateSettings((current) => ({ ...current, houseStyle: { ...current.houseStyle, [houseField]: parsed.value } }));
    outro(`Set ${key} = ${args.slice(1).join(' ')}`);
    return;
  }
  if (!SETTABLE_KEYS.includes(key as keyof typeof SETTING_INFO)) {
    fail(`Unknown setting "${key}".\n\nKeys:\n${keysHelp()}`);
    process.exit(1);
  }

  if (key === 'defaultSignature') {
    const text = args.slice(1).join(' ');
    // `\n` typed on the command line becomes a real line break.
    await updateSettings((current) =>
      text === 'null'
        ? { ...current, defaultSignature: undefined, defaultSignatureType: undefined }
        : { ...current, defaultSignature: text.replace(/\\n/g, '\n'), defaultSignatureType: /<[a-z]/i.test(text) ? 'html' : 'text' },
    );
  } else if (key === 'defaultAccount') {
    if (value !== 'null') {
      const accounts = await listAccounts();
      if (!accounts.some((a) => a.alias === value)) {
        fail(`No configured account with alias "${value}"`);
        process.exit(1);
      }
    }
    await updateSettings((current) => ({ ...current, defaultAccount: value === 'null' ? null : value }));
  } else if (key === 'draftTtlMinutes') {
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed <= 0) {
      fail('draftTtlMinutes must be a positive integer');
      process.exit(1);
    }
    await updateSettings((current) => ({ ...current, draftTtlMinutes: parsed }));
  } else if (key === 'alwaysConfirm') {
    if (value !== 'true' && value !== 'false') {
      fail('alwaysConfirm must be "true" or "false"');
      process.exit(1);
    }
    await updateSettings((current) => ({ ...current, alwaysConfirm: value === 'true' }));
  } else if (key === 'desktopNotifications') {
    if (value !== 'true' && value !== 'false') {
      fail('desktopNotifications must be "true" or "false"');
      process.exit(1);
    }
    await updateSettings((current) => ({ ...current, desktopNotifications: value === 'true' }));
  } else if (key === 'autoBccSelf') {
    if (value !== 'true' && value !== 'false') {
      fail('autoBccSelf must be "true" or "false"');
      process.exit(1);
    }
    await updateSettings((current) => ({ ...current, autoBccSelf: value === 'true' }));
  } else if (key === 'autoSend') {
    if (value !== 'true' && value !== 'false') {
      fail('autoSend must be "true" or "false"');
      process.exit(1);
    }
    await updateSettings((current) => ({ ...current, autoSend: value === 'true' }));
  } else if (key === 'emailTheme') {
    if (value !== 'plain' && value !== 'polished') {
      fail('emailTheme must be "plain" or "polished"');
      process.exit(1);
    }
    await updateSettings((current) => ({ ...current, emailTheme: value }));
  } else {
    if (value !== 'text' && value !== 'html') {
      fail('defaultBodyType must be "text" or "html"');
      process.exit(1);
    }
    await updateSettings((current) => ({ ...current, defaultBodyType: value }));
  }

  outro(`Set ${key} = ${value}`);
}
