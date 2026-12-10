/**
 * The machine's template catalog: the built-in TEMPLATES, plus templates saved
 * on this machine (templates.json in the config folder), minus built-ins it
 * has hidden. One file per machine, so a template saved from one Claude
 * account or project is the one every other uses.
 *
 * A saved template with a built-in's key replaces it. fwd/reply are not
 * replaceable or removable: they carry real behaviour (the quoted block), not
 * just a hint.
 */
import { getTemplatesPath } from '../config/paths.js';
import { readJsonFile, updateJsonFile } from '../config/store.js';
import { TemplatesFileSchema, DEFAULT_TEMPLATES_FILE, type CustomTemplate } from '../config/schema.js';
import { TEMPLATES, type EmailTemplate } from './templates.js';

export const PROTECTED_KEYS = new Set(TEMPLATES.filter((t) => t.kind === 'mechanical').map((t) => t.key));

export interface CatalogTemplate extends EmailTemplate {
  source: 'built-in' | 'machine';
}

function toTemplate(t: CustomTemplate): CatalogTemplate {
  return { key: t.key, category: t.category, subjectPrefix: t.subjectPrefix, hint: t.hint, kind: 'hint', source: 'machine' };
}

/** Every template this machine offers, machine ones first. */
export async function loadCatalog(): Promise<CatalogTemplate[]> {
  const file = await readJsonFile(getTemplatesPath(), TemplatesFileSchema, DEFAULT_TEMPLATES_FILE);
  const custom = file.templates.map(toTemplate);
  const overridden = new Set(custom.map((t) => t.key));
  const hidden = new Set(file.hidden);
  const builtIn = TEMPLATES.filter((t) => !overridden.has(t.key) && !hidden.has(t.key)).map(
    (t): CatalogTemplate => ({ ...t, source: 'built-in' }),
  );
  return [...custom, ...builtIn];
}

/** One template by key from the machine's catalog. */
export async function findTemplate(key: string): Promise<CatalogTemplate | undefined> {
  const k = key.trim().toLowerCase();
  return (await loadCatalog()).find((t) => t.key === k);
}

export class TemplateProtectedError extends Error {}

/** Add or replace a machine template. Un-hides a built-in of the same key. */
export async function saveTemplate(input: Omit<CustomTemplate, 'category' | 'subjectPrefix'> & Partial<CustomTemplate>): Promise<CatalogTemplate> {
  const template = TemplatesFileSchema.shape.templates.element.parse(input);
  if (PROTECTED_KEYS.has(template.key)) throw new TemplateProtectedError(`"${template.key}" is built into mailman's forwarding and cannot be replaced.`);
  await updateJsonFile(getTemplatesPath(), TemplatesFileSchema, DEFAULT_TEMPLATES_FILE, (current) => ({
    ...current,
    templates: [...current.templates.filter((t) => t.key !== template.key), template],
    hidden: current.hidden.filter((k) => k !== template.key),
  }));
  return toTemplate(template);
}

/**
 * Remove a template from this machine's catalog: a machine template is
 * deleted (a built-in it replaced comes back); a built-in is hidden.
 * Returns what happened, or undefined when the key is unknown.
 */
export async function removeTemplate(key: string): Promise<'deleted' | 'hidden' | undefined> {
  const k = key.trim().toLowerCase();
  if (PROTECTED_KEYS.has(k)) throw new TemplateProtectedError(`"${k}" is built into mailman's forwarding and cannot be removed.`);
  let outcome: 'deleted' | 'hidden' | undefined;
  await updateJsonFile(getTemplatesPath(), TemplatesFileSchema, DEFAULT_TEMPLATES_FILE, (current) => {
    if (current.templates.some((t) => t.key === k)) {
      outcome = 'deleted';
      return { ...current, templates: current.templates.filter((t) => t.key !== k) };
    }
    if (TEMPLATES.some((t) => t.key === k) && !current.hidden.includes(k)) {
      outcome = 'hidden';
      return { ...current, hidden: [...current.hidden, k] };
    }
    return current;
  });
  return outcome;
}
