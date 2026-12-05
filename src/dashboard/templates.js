import { readSetting } from './platformConfig.js';
import { BUSINESS_TYPES, MODULES, recommendedFor } from './settings.js';
import { RULE_CATEGORIES, ruleCategory } from '../routes/dashboard/training.js';

// ST-05: starter templates per business type, edited in the admin console (Platform settings) and saved in
// platform_settings under `business_templates`: { [type]: { answers: [{ q, a }], modules: [...], rules: [text] } }.
// A shop gets its type's template once, the first time it picks a business type in onboarding: the answers go
// into its AI knowledge (FAQ), the rules into its AI rules, and the modules become its module choices.
// Changing a template never touches shops that already started.
export const TEMPLATES_KEY = 'business_templates';
export const SWITCHABLE = Object.keys(MODULES).filter((k) => !MODULES[k].always);
const OLD_TYPE = { fashion: 'clothing', beauty: 'cosmetics', home: 'other', kids: 'other' };

export async function templateFor(db, type) {
  const t = OLD_TYPE[type] ?? type;
  if (!BUSINESS_TYPES.includes(t)) return null;
  const all = (await readSetting(db, TEMPLATES_KEY)) ?? {};
  return all[t] ?? null;
}

// Applies the type's template to a shop that hasn't had one. Returns what it added, or null.
export async function applyTemplate(db, workspaceId, type, { author = 'Template' } = {}) {
  const tpl = await templateFor(db, type);
  // Claim first, so a double save can't add the answers twice.
  const claimed = await db.workspaces.updateOne({ _id: workspaceId, 'settings.template_applied': null },
    { $set: { 'settings.template_applied': { type: OLD_TYPE[type] ?? type, at: new Date(), had_template: Boolean(tpl) } } });
  if (!claimed.modifiedCount || !tpl) return null;
  const answers = (tpl.answers ?? []).filter((x) => x.q && x.a);
  for (const x of answers) await db.insert(db.knowledge, { workspace_id: workspaceId, kind: 'faq', title: x.q, text: x.a, source: 'template' });
  const rules = (tpl.rules ?? []).filter(Boolean);
  for (const text of rules) {
    const c = ruleCategory(text);
    await db.insert(db.aiRules, { workspace_id: workspaceId, text, category: RULE_CATEGORIES.includes(c) ? c : 'other', author });
  }
  if (Array.isArray(tpl.modules)) {
    const modules = Object.fromEntries(SWITCHABLE.map((k) => [k, tpl.modules.includes(k)]));
    await db.workspaces.updateOne({ _id: workspaceId }, { $set: { 'settings.modules': modules } });
  }
  return { answers: answers.length, rules: rules.length, modules: Array.isArray(tpl.modules) };
}

// What the settings page starts from for a type that has no saved template: the recommended modules.
export const blankTemplate = (type) => ({ answers: [], rules: [], modules: recommendedFor(type) });
