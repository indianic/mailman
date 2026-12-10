import { z } from 'zod';
import { toolResponse, toolError } from '../response.js';
import { ErrorCodes } from '../errors.js';
import { listAccounts } from '../accounts.js';
import { updateSettings } from '../settings.js';
import { HouseStyleSchema } from '../config/schema.js';

const CLI_ONLY_HOUSE_STYLE = new Set(['structure', 'tone']);
import type { Tool } from './types.js';

const InputSchema = z.object({
  defaultAccount: z.string().nullable().optional(),
  draftTtlMinutes: z.number().int().positive().optional(),
  alwaysConfirm: z.boolean().optional(),
  defaultBodyType: z.enum(['text', 'html']).optional(),
  emailTheme: z.enum(['plain', 'polished']).optional(),
  desktopNotifications: z.boolean().optional(),
  autoBccSelf: z.boolean().optional(),
  autoSend: z.boolean().optional(),
  // Only the fields given change; the rest of the house style is kept.
  // structure and tone are left out on purpose: free text set here would reach
  // the instructions of every Claude session on the machine, so a prompt
  // injection could plant itself for good. They are CLI-only.
  houseStyle: z
    .object(
      Object.fromEntries(
        Object.entries(HouseStyleSchema.shape)
          .filter(([k]) => !CLI_ONLY_HOUSE_STYLE.has(k))
          .map(([k, v]) => [k, v.removeDefault().optional()]),
      ),
    )
    .strict()
    .optional(),
  defaultSignature: z.string().max(20000).nullable().optional(),
  defaultSignatureType: z.enum(['text', 'html']).optional(),
});

async function handler(rawArgs: Record<string, unknown>) {
  const parsed = InputSchema.safeParse(rawArgs);
  if (!parsed.success) {
    const hs = (rawArgs as { houseStyle?: Record<string, unknown> }).houseStyle;
    if (hs && Object.keys(hs).some((k) => CLI_ONLY_HOUSE_STYLE.has(k))) {
      return toolError(
        'INVALID_INPUT',
        'houseStyle.structure and houseStyle.tone can only be changed by the user from a terminal: mailman settings set houseStyle.tone "<text>". Tell the user the command.',
      );
    }
    return toolError('INVALID_INPUT', parsed.error.message);
  }
  const input = parsed.data;

  if (input.defaultAccount) {
    const accounts = await listAccounts();
    if (!accounts.some((a) => a.alias === input.defaultAccount)) {
      return toolError(ErrorCodes.ACCOUNT_NOT_FOUND, `No configured account with alias "${input.defaultAccount}"`);
    }
  }

  const settings = await updateSettings((current) => ({
    ...current,
    ...(input.defaultAccount !== undefined ? { defaultAccount: input.defaultAccount } : {}),
    ...(input.draftTtlMinutes !== undefined ? { draftTtlMinutes: input.draftTtlMinutes } : {}),
    ...(input.alwaysConfirm !== undefined ? { alwaysConfirm: input.alwaysConfirm } : {}),
    ...(input.defaultBodyType !== undefined ? { defaultBodyType: input.defaultBodyType } : {}),
    ...(input.emailTheme !== undefined ? { emailTheme: input.emailTheme } : {}),
    ...(input.desktopNotifications !== undefined ? { desktopNotifications: input.desktopNotifications } : {}),
    ...(input.autoBccSelf !== undefined ? { autoBccSelf: input.autoBccSelf } : {}),
    ...(input.autoSend !== undefined ? { autoSend: input.autoSend } : {}),
    ...(input.houseStyle !== undefined
      ? {
          houseStyle: {
            ...current.houseStyle,
            ...Object.fromEntries(Object.entries(input.houseStyle).filter(([, v]) => v !== undefined)),
          },
        }
      : {}),
    ...(typeof input.defaultSignature === 'string'
      ? {
          defaultSignature: input.defaultSignature,
          defaultSignatureType: input.defaultSignatureType ?? (/<[a-z]/i.test(input.defaultSignature) ? 'html' : 'text'),
        }
      : {}),
    ...(input.defaultSignature === null ? { defaultSignature: undefined, defaultSignatureType: undefined } : {}),
  }));

  return toolResponse({
    defaultAccount: settings.defaultAccount,
    draftTtlMinutes: settings.draftTtlMinutes,
    alwaysConfirm: settings.alwaysConfirm,
    defaultBodyType: settings.defaultBodyType,
    emailTheme: settings.emailTheme,
    desktopNotifications: settings.desktopNotifications,
    autoBccSelf: settings.autoBccSelf,
    autoSend: settings.autoSend,
    houseStyle: settings.houseStyle,
    defaultSignature: settings.defaultSignature ?? null,
  });
}

export const updateSettingsTool: Tool = {
  definition: {
    name: 'update_settings',
    description:
      'Update one or more machine-wide settings — default account, draft TTL, the confirm-before-send gate, default body type, HTML theme, desktop notifications, auto-send, the house style (greeting, sign-off, structure, tone, theme lock, header colour) and the default signature. They apply to every Claude account and project on this machine. Only the fields you pass change; returns the full updated settings.',
    inputSchema: {
      type: 'object',
      properties: {
        defaultAccount: { type: ['string', 'null'], description: 'Alias used when draft_email gets no explicit account. null clears it.' },
        draftTtlMinutes: { type: 'number', description: 'How long a draft stays confirmable before it expires (default 1440 = 1 day)' },
        alwaysConfirm: { type: 'boolean', description: "Require confirm_send's `confirm` flag on every send (default true)" },
        defaultBodyType: { type: 'string', enum: ['text', 'html'], description: "What draft_email falls back to when a call omits bodyType" },
        emailTheme: { type: 'string', enum: ['plain', 'polished'], description: 'polished = branded MailMan card: subject hero in the house colour, IndiaNIC footer' },
        desktopNotifications: { type: 'boolean', description: 'Fire a native OS notification after each successful send (default true)' },
        autoBccSelf: { type: 'boolean', description: 'Bcc the sending account on every draft_email send so the sender keeps a copy (default false; skipped when already a recipient; never applies to campaigns)' },
        autoSend: {
          type: 'boolean',
          description:
            'Standing permission to send: draft_email sends immediately, with no confirm_send step (default true). Drafts with preview warnings, drafted with holdForReview, or addressed to anyone the user has not emailed before still wait. Set false when the user wants to approve every email before it goes. Campaigns are never affected.',
        },
        houseStyle: {
          type: 'object',
          description:
            'The machine-wide house style; pass only the fields to change. structure and tone are not settable here: the user sets them from a terminal (mailman settings set houseStyle.tone "...").',
          properties: {
            enabled: { type: 'boolean', description: 'mailman adds the greeting and sign-off itself (default true)' },
            greeting: { type: 'string', description: 'Greeting word, e.g. "Hi"' },
            formalGreeting: { type: 'string', description: 'For contacts saved as formal, e.g. "Dear"' },
            groupName: { type: 'string', description: 'Several recipients: "Hi all,"' },
            noNameGreeting: { type: 'string', description: 'One recipient with no known name: "Hello,"' },
            signOff: { type: 'string', description: 'Line before the signature, e.g. "Regards,"' },
            lockTheme: { type: 'boolean', description: 'emailTheme always wins over a per-email theme' },
            headerPalette: { type: ['number', 'null'], description: 'Polished header colour 0-7; null = random each email' },
          },
          additionalProperties: false,
        },
        defaultSignature: {
          type: ['string', 'null'],
          description: 'Machine-wide signature used by any account that has none of its own. null removes it.',
        },
        defaultSignatureType: { type: 'string', enum: ['text', 'html'], description: 'How to read defaultSignature; detected when omitted' },
      },
      required: [],
      additionalProperties: false,
    },
  },
  handler,
};
