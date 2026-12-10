import { z } from 'zod';
import { toolResponse, toolError } from '../response.js';
import { CORE_KEYS } from '../mail/templates.js';
import { loadCatalog } from '../mail/custom-templates.js';
import { getSettings } from '../settings.js';
import { houseStyleGuide } from '../mail/house-style.js';
import type { Tool } from './types.js';

const InputSchema = z.object({
  category: z.string().optional(),
  search: z.string().optional(),
  all: z.boolean().optional(),
});

async function handler(rawArgs: Record<string, unknown>) {
  const parsed = InputSchema.safeParse(rawArgs);
  if (!parsed.success) {
    return toolError('INVALID_INPUT', parsed.error.message);
  }
  const { all } = parsed.data;
  const category = parsed.data.category?.trim().toLowerCase();
  const search = parsed.data.search?.trim().toLowerCase();

  const catalog = await loadCatalog();
  let templates = catalog.filter((t) => {
    if (category && t.category !== category) return false;
    if (search && !`${t.key} ${t.category} ${t.subjectPrefix} ${t.hint}`.toLowerCase().includes(search)) return false;
    return true;
  });
  // With no filter and no explicit `all`, return the tight core set (and every
  // template saved on this machine) to keep the response high-signal; the full
  // catalog is one `all:true` away.
  const filtered = Boolean(category || search);
  if (!filtered && !all) {
    templates = templates.filter((t) => t.source === 'machine' || CORE_KEYS.has(t.key));
  }
  const settings = await getSettings();

  return toolResponse({
    total: catalog.length,
    returned: templates.length,
    ...(filtered ? {} : { view: all ? 'all' : 'core' }),
    categories: [...new Set(catalog.map((t) => t.category))],
    templates: templates.map((t) => ({
      key: t.key,
      category: t.category,
      subjectPrefix: t.subjectPrefix || null,
      hint: t.hint,
      kind: t.kind,
      ...(t.source === 'machine' ? { source: 'machine' } : {}),
    })),
    houseStyle: houseStyleGuide(settings.houseStyle),
    next_steps: [
      "Pick a template key and pass it as draft_email's `template` param; compose the body following its hint and the houseStyle rules.",
    ],
  });
}

export const listTemplatesTool: Tool = {
  definition: {
    name: 'list_templates',
    description:
      "List this machine's message templates (subject prefix + a structural hint you compose from): the built-in catalog plus templates saved with save_template, shared by every Claude account and project on the machine. Also returns the house style rules every email follows. No args returns the core set and the machine's own templates; pass category, search, or all:true for more. Use a key as draft_email's `template`.",
    inputSchema: {
      type: 'object',
      properties: {
        category: { type: 'string', description: 'Filter by category (see the categories field)' },
        search: { type: 'string', description: 'Free-text match on key/category/prefix/hint' },
        all: { type: 'boolean', description: 'Return the full catalog instead of just the core set' },
      },
      required: [],
      additionalProperties: false,
    },
  },
  handler,
};
