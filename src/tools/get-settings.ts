import { toolResponse } from '../response.js';
import { getSettings } from '../settings.js';
import type { Tool } from './types.js';

async function handler() {
  const settings = await getSettings();
  return toolResponse({
    defaultAccount: settings.defaultAccount,
    draftTtlMinutes: settings.draftTtlMinutes,
    alwaysConfirm: settings.alwaysConfirm,
    defaultBodyType: settings.defaultBodyType,
    desktopNotifications: settings.desktopNotifications,
    emailTheme: settings.emailTheme,
    autoBccSelf: settings.autoBccSelf,
    autoSend: settings.autoSend,
    houseStyle: settings.houseStyle,
    defaultSignature: settings.defaultSignature ?? null,
  });
}

export const getSettingsTool: Tool = {
  definition: {
    name: 'get_settings',
    description:
      'Return the machine-wide settings — defaultAccount, draftTtlMinutes, alwaysConfirm, defaultBodyType, emailTheme, desktopNotifications, autoBccSelf, autoSend, houseStyle and defaultSignature. Read this before assuming a default; change them with update_settings.',
    inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
  },
  handler,
};
