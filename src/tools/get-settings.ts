import { toolResponse } from '../response.js';
import { getSettings } from '../settings.js';
import type { Tool } from './types.js';

async function handler() {
  const settings = await getSettings();
  return toolResponse({
    defaultAccount: settings.defaultAccount,
    draftTtlMinutes: settings.draftTtlMinutes,
    alwaysConfirm: settings.alwaysConfirm,
    autoSend: settings.autoSend,
    defaultBodyType: settings.defaultBodyType,
    desktopNotifications: settings.desktopNotifications,
    emailTheme: settings.emailTheme,
    autoBccSelf: settings.autoBccSelf,
  });
}

export const getSettingsTool: Tool = {
  definition: {
    name: 'get_settings',
    description:
      'Return current global settings — defaultAccount, draftTtlMinutes, alwaysConfirm, autoSend, defaultBodyType, emailTheme, desktopNotifications and autoBccSelf. Read this before assuming a default; change them with update_settings.',
    inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
  },
  handler,
};
