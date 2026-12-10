import { getSettingsPath } from './config/paths.js';
import { readJsonFile, updateJsonFile } from './config/store.js';
import { SettingsFileSchema, DEFAULT_SETTINGS_FILE, type SettingsFile } from './config/schema.js';
import { debugLog } from './logging.js';

/** Bump with every change to the shipped defaults that existing installs should pick up. */
export const CURRENT_DEFAULTS_REVISION = 2;

/**
 * Brings a settings file written under older shipped defaults up to the
 * current ones. settings.json stores every field once anything is saved, so a
 * new default alone never reaches an existing install — it would keep the old
 * value forever and every user would have to change it by hand.
 *
 * Revision 2 (1.12.0): autoSend on, and drafts valid for a day. The old TTL is
 * moved only when it is still the old default (10); any other value was chosen
 * on purpose. autoSend was off by default and opt-in, so it is switched on.
 */
export function migrateDefaults(settings: SettingsFile): SettingsFile {
  if (settings.defaultsRevision >= CURRENT_DEFAULTS_REVISION) return settings;
  return {
    ...settings,
    draftTtlMinutes: settings.draftTtlMinutes === 10 ? 1440 : settings.draftTtlMinutes,
    autoSend: true,
    defaultsRevision: CURRENT_DEFAULTS_REVISION,
  };
}

export async function getSettings(): Promise<SettingsFile> {
  const settings = await readJsonFile(getSettingsPath(), SettingsFileSchema, DEFAULT_SETTINGS_FILE);
  if (settings.defaultsRevision >= CURRENT_DEFAULTS_REVISION) return settings;
  // Saved once, so the migration runs a single time per install and a later
  // `autoSend false` is not overridden on the next read.
  try {
    return await updateJsonFile(getSettingsPath(), SettingsFileSchema, DEFAULT_SETTINGS_FILE, migrateDefaults);
  } catch (err) {
    debugLog('settings defaults migration not saved', { message: err instanceof Error ? err.message : String(err) });
    return migrateDefaults(settings);
  }
}

export function updateSettings(mutator: (current: SettingsFile) => SettingsFile): Promise<SettingsFile> {
  return updateJsonFile(getSettingsPath(), SettingsFileSchema, DEFAULT_SETTINGS_FILE, (current) =>
    mutator(migrateDefaults(current)),
  );
}

/**
 * The signature an account sends with: its own, else the machine-wide
 * settings.defaultSignature. One place, so draft_email and draft_campaign can
 * never disagree about whether an email is signed.
 */
export function signatureFor(
  account: { signature?: string; signatureType?: 'text' | 'html' },
  settings: Pick<SettingsFile, 'defaultSignature' | 'defaultSignatureType'>,
): { signature?: string; signatureType?: 'text' | 'html'; fromDefault: boolean } {
  if (account.signature) return { signature: account.signature, signatureType: account.signatureType, fromDefault: false };
  if (settings.defaultSignature) {
    return { signature: settings.defaultSignature, signatureType: settings.defaultSignatureType, fromDefault: true };
  }
  return { fromDefault: false };
}
