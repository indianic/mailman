import { z } from 'zod';
import { toolResponse, toolError } from '../response.js';
import { saveTemplate, removeTemplate, TemplateProtectedError } from '../mail/custom-templates.js';
import type { Tool } from './types.js';

const SaveInput = z.object({
  key: z.string(),
  hint: z.string(),
  subjectPrefix: z.string().optional(),
  category: z.string().optional(),
});

async function saveHandler(rawArgs: Record<string, unknown>) {
  const parsed = SaveInput.safeParse(rawArgs);
  if (!parsed.success) return toolError('INVALID_INPUT', parsed.error.message);
  try {
    const template = await saveTemplate(parsed.data);
    return toolResponse({
      saved: template,
      next_steps: ['Saved for this whole machine: every Claude account and project now offers this template in list_templates and draft_email.'],
    });
  } catch (err) {
    if (err instanceof TemplateProtectedError) return toolError('INVALID_INPUT', err.message);
    if (err instanceof z.ZodError) return toolError('INVALID_INPUT', err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    throw err;
  }
}

export const saveTemplateTool: Tool = {
  definition: {
    name: 'save_template',
    description:
      "Add or change a message template for this whole machine (saved in mailman's config folder, used by every Claude account and project). A template is a subject prefix plus a hint describing how the email is laid out; the house greeting and sign-off are added by mailman, so leave them out of the hint. Saving with a built-in's key replaces that built-in on this machine. Only when the user asked for it.",
    inputSchema: {
      type: 'object',
      properties: {
        key: { type: 'string', description: 'Short id: lowercase letters, digits and dashes, e.g. "client-weekly-update"' },
        hint: { type: 'string', description: 'How to write this kind of email: sections, order, what to include' },
        subjectPrefix: { type: 'string', description: 'Put before the subject, e.g. "Weekly update:" (empty for none)' },
        category: { type: 'string', description: 'Group shown in list_templates (default "custom")' },
      },
      required: ['key', 'hint'],
      additionalProperties: false,
    },
  },
  handler: saveHandler,
};

const RemoveInput = z.object({ key: z.string().min(1) });

async function removeHandler(rawArgs: Record<string, unknown>) {
  const parsed = RemoveInput.safeParse(rawArgs);
  if (!parsed.success) return toolError('INVALID_INPUT', parsed.error.message);
  try {
    const outcome = await removeTemplate(parsed.data.key);
    if (!outcome) return toolError('INVALID_INPUT', `No template "${parsed.data.key}" on this machine. Call list_templates with all:true to see the keys.`);
    return toolResponse({
      key: parsed.data.key.trim().toLowerCase(),
      outcome,
      ...(outcome === 'hidden' ? { note: 'A built-in template: hidden on this machine. save_template with the same key brings back a version of it.' } : {}),
    });
  } catch (err) {
    if (err instanceof TemplateProtectedError) return toolError('INVALID_INPUT', err.message);
    throw err;
  }
}

export const removeTemplateTool: Tool = {
  definition: {
    name: 'remove_template',
    description:
      "Remove a template from this machine's catalog, for every Claude account and project: a saved template is deleted (restoring any built-in it replaced), a built-in is hidden. Only when the user asked for it.",
    inputSchema: {
      type: 'object',
      properties: { key: { type: 'string', description: 'The template key' } },
      required: ['key'],
      additionalProperties: false,
    },
  },
  handler: removeHandler,
};
