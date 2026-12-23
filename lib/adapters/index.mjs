// Adapter registry, role resolution and independence classification (SPEC §7.5, §10).
import { claudeFor } from './claude.mjs';
import gemini from './gemini.mjs';
import codex from './codex.mjs';
import cursor from './cursor.mjs';
import { createGenericAdapter } from './generic.mjs';
import { isSafeModel, isEffort, EFFORTS } from '../config.mjs';
import { HarnessError } from '../errors.mjs';
import { aliasFamily, versionedFamily } from '../usage.mjs';
import { isObj } from '../util.mjs';

export { resolveInvocation, missingFlags } from './common.mjs';

export const ADAPTER_NAMES = Object.freeze(['claude', 'gemini', 'codex', 'cursor', 'generic']);

// Roles that must run read-only (SR-6). Everything else (builder) may write.
export const READ_ONLY_ROLES = Object.freeze(['evaluator', 'security-reviewer']);
export const isReadOnlyRole = (role) => READ_ONLY_ROLES.includes(role);

export function getAdapter(name, config = {}) {
  switch (name) {
    case 'claude': return claudeFor(config);
    case 'gemini': return gemini;
    case 'codex': return codex;
    case 'cursor': return cursor;
    case 'generic': return createGenericAdapter(config);
    default: return null;
  }
}

/**
 * A role assignment in config.roles is either an adapter name ("claude") or
 * {"adapter": "claude", "model": "opus"}. A missing model falls back to
 * config.adapters.<name>.model, then null (the CLI's own default).
 * @returns {{adapter: string|null, model: string|null}}
 */
export function resolveRole(value, config = {}) {
  let adapter = null;
  let model = null;
  if (typeof value === 'string') adapter = value;
  else if (value && typeof value === 'object') {
    adapter = typeof value.adapter === 'string' ? value.adapter : null;
    model = typeof value.model === 'string' && value.model ? value.model : null;
  }
  if (!model && adapter) {
    const m = config?.adapters?.[adapter]?.model;
    if (typeof m === 'string' && m) model = m;
  }
  return { adapter, model };
}

const setModel = (v) => (typeof v === 'string' && v ? v : null);

/**
 * The adapter and model a role is called with (SPEC §10 role model policy). In order:
 * builder merge-conflict resolution → roles.builder.conflict_model; builder round ≥ 2 of a
 * contract → roles.builder.escalate; then roles.<role>.by_tier.<tier>, roles.<role>.model,
 * adapters.<adapter>.model, null (the CLI's default). A conflict resolution without
 * conflict_model uses the model of its round. An unsafe model value is refused, never passed on.
 * @param {{tier?:string, round?:number, conflict?:boolean}} at
 * @returns {{adapter: string|null, model: string|null}}
 */
export function roleModel(config, role, { tier, round = 1, conflict = false } = {}) {
  const value = config?.roles?.[role];
  const base = resolveRole(value, config);
  const spec = isObj(value) ? value : {};
  let model = setModel(isObj(spec.by_tier) ? spec.by_tier[tier === 'critical' ? 'critical' : 'standard'] : null) ?? base.model;
  if (role === 'builder') {
    if (round >= 2 && setModel(spec.escalate)) model = spec.escalate;
    if (conflict && setModel(spec.conflict_model)) model = spec.conflict_model;
  }
  if (model !== null && !isSafeModel(model)) {
    throw new HarnessError(`roles.${role}: model ${JSON.stringify(model)} must not start with '-' or contain whitespace or control characters`, { code: 'config_invalid' });
  }
  return { adapter: base.adapter, model };
}

// The efforts a claude role is called with when its config sets none (F203, SPEC §10). Without
// one the CLI starts from its own default, which the user's settings can change.
const REVIEW_EFFORT = 'high';

/**
 * The default effort of a core role on the claude adapter, or null for any other role or
 * adapter: reviewers 'high'; the builder 'medium' on the standard tier in round 1, else 'high'.
 * @param {{tier?:string, round?:number}} at
 * @returns {string|null}
 */
export function defaultEffort(config, role, { tier, round = 1 } = {}) {
  if (resolveRole(config?.roles?.[role], config).adapter !== 'claude') return null;
  if (isReadOnlyRole(role)) return REVIEW_EFFORT;
  if (role !== 'builder') return null;
  return round >= 2 || tier === 'critical' ? 'high' : 'medium';
}

/**
 * The effort the config sets for a call (SPEC §10 role effort), or null when it sets none. In order:
 * builder round ≥ 2 (merge-conflict calls of that round included) → roles.builder.effort_escalate;
 * then roles.<role>.effort_by_tier.<tier> (F167), roles.<role>.effort.
 * Without a tier (`at.tier` unset) the tier step is skipped. A value outside EFFORTS is refused,
 * never passed on.
 * @param {{tier?:string, round?:number}} at
 * @returns {string|null}
 */
export function configuredEffort(config, role, { tier, round = 1 } = {}) {
  const value = config?.roles?.[role];
  const spec = isObj(value) ? value : {};
  const pick = (key, v) => {
    if (v === undefined || v === null) return null;
    if (!isEffort(v)) {
      throw new HarnessError(`roles.${role}.${key}: ${JSON.stringify(v)} must be one of ${EFFORTS.join(', ')}`, { code: 'config_invalid' });
    }
    return v;
  };
  if (role === 'builder' && round >= 2) {
    const e = pick('effort_escalate', spec.effort_escalate);
    if (e) return e;
  }
  if (tier !== undefined && isObj(spec.effort_by_tier)) {
    const t = tier === 'critical' ? 'critical' : 'standard';
    const e = pick(`effort_by_tier.${t}`, spec.effort_by_tier[t]);
    if (e) return e;
  }
  return pick('effort', spec.effort);
}

/** The effort a role is called with: the configured one, else the role's default. */
export function roleEffort(config, role, at = {}) {
  return configuredEffort(config, role, at) ?? defaultEffort(config, role, at);
}

/** roleModel plus the role's effort: everything a role's adapter call is made with. */
export function roleCall(config, role, at = {}) {
  return { ...roleModel(config, role, at), effort: roleEffort(config, role, at) };
}

/**
 * The call a refused call is asked once more with (F168, SPEC §8): `who` (the refused call's
 * {adapter, model, effort}) with roles.<role>.refusal_model as the model. Null when the role
 * sets no refusal_model or it is the model that was refused (the same prompt to the same model
 * would be refused again). An unsafe model value is refused, never passed on.
 * @returns {{adapter: string|null, model: string, effort: string|null}|null}
 */
export function refusalFallback(config, role, who) {
  const value = config?.roles?.[role];
  const model = isObj(value) ? setModel(value.refusal_model) : null;
  if (!model || model === who?.model) return null;
  if (!isSafeModel(model)) {
    throw new HarnessError(`roles.${role}.refusal_model: ${JSON.stringify(model)} must not start with '-' or contain whitespace or control characters`, { code: 'config_invalid' });
  }
  return { ...who, model };
}

/**
 * Every builder model a feature of `tier` used up to contract round `round`: the round-1
 * model, the escalation model from round 2 on, and the conflict model after a resolution.
 */
export function builderModels(config, { tier, round = 1, conflict = false } = {}) {
  const out = [roleModel(config, 'builder', { tier, round: 1 })];
  if (round >= 2) out.push(roleModel(config, 'builder', { tier, round }));
  if (conflict) out.push(roleModel(config, 'builder', { tier, round, conflict: true }));
  return out;
}

// An alias names the same model as the same alias (with or without [1m]) or a full name of its family.
const aliasNames = (alias, other) => {
  const family = aliasFamily(alias);
  return family !== null && (aliasFamily(other) === family || versionedFamily(other) === family);
};

/** Whether two {adapter, model} are the same model; aliases are claude's only (SPEC §10). */
export function sameModel(a, b) {
  if (a.adapter !== b.adapter) return false;
  if ((a.model || null) === (b.model || null)) return true;
  return a.adapter === 'claude' && (aliasNames(a.model, b.model) || aliasNames(b.model, a.model));
}

/**
 * 'fresh-context' when any builder model the feature used is the evaluator's model (same
 * adapter, same model — two unset models count as the same), otherwise 'cross-model'.
 */
export function independenceOf(builders, evaluator) {
  return builders.some((b) => sameModel(b, evaluator)) ? 'fresh-context' : 'cross-model';
}

// The context-window suffix (`[1m]`) does not make another model.
const bare = (model) => (typeof model === 'string' ? model.replace(/\[1m\]$/, '') : model);

/**
 * independenceOf for builder model names a caller reported (`harness eval --builder-model`):
 * a name carries no adapter, so it is compared as a model of the evaluator's adapter.
 */
export function reportedIndependence(models, evaluator) {
  const { adapter } = evaluator;
  return independenceOf(models.map((m) => ({ adapter, model: bare(m) })), { adapter, model: bare(evaluator.model) });
}

/**
 * 'cross-model' when builder and evaluator differ in adapter or model, otherwise
 * 'fresh-context' (same model, separate session). Two unset models on the same adapter
 * count as the same model.
 */
export function independence(roles = {}, config = {}) {
  const b = resolveRole(roles.builder, config);
  const e = resolveRole(roles.evaluator, config);
  return sameModel(b, e) ? 'fresh-context' : 'cross-model';
}
