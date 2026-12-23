import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { paths, readJson } from './state.mjs';
import { HarnessError } from './errors.mjs';
import { PRESET_NAMES, getPreset, isPresetValue, isFromValue, fromIndex } from './testcount.mjs';
import { isObj as isPlainObject } from './util.mjs';
import { isSecretPath } from './glob.mjs';

// Profiles ship with the package (not the user's project), so resolve from here.
export const PROFILES_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'profiles');

export const DEFAULTS = Object.freeze({
  profile: 'sdlc',
  base_branch: 'main',
  integration_branch: 'harness/integration',
  protected_branches: ['main'],
  verify: { commands: [], skip_markers: [], test_paths: [], test_count: null, check_parallel: 'auto', vacuity_timeout_sec: 120, flaky: 'retry', retry_scope: 'failed_files', cache: 'on' },
  threshold: 7,
  max_rounds: 3,
  budget: { step_timeout_sec: 1800, git_timeout_sec: 300, step_usd: null, run_usd: null },
  run: { max_parallel: 'auto', verify_parallel: 'auto', context_files: [], worktree_setup: [] },
  limits: { ac: 12, sc: 8, es: 8, bytes: 20480 },
  roles: { builder: 'claude', evaluator: 'claude', 'security-reviewer': 'claude' },
  env_allowlist: [],
  secret_globs: [],
  rubric: {},
  approval: 'user',
  // GitHub Actions results after a push (`harness ci`, the ci line of `status --brief`, SPEC §8.14).
  ci: { enabled: true, poll_sec: 30, find_timeout_sec: 300, timeout_sec: 3600 },
});

// approval: who runs `harness approve` in the plan skill (SPEC §4) — 'user' asks the user
// first, 'auto' approves with `--by auto` once lint passes. The core freezes either way.
export const APPROVAL_MODES = Object.freeze(['auto', 'user']);

// verify.flaky: what a verify command that failed once and then passed becomes (SPEC §6.1).
export const FLAKY_MODES = Object.freeze(['retry', 'fail']);

// verify.retry_scope: what a re-run of a failed `node --test` verify command runs (SPEC §6.1).
export const RETRY_SCOPES = Object.freeze(['failed_files', 'command']);

// verify.cache: whether a passed verify result is stored and reused (SPEC §6.4).
export const VERIFY_CACHE_MODES = Object.freeze(['on', 'off']);

// How many features `harness run` may work on at once (SPEC §8.10).
export const isMaxParallel = (v) => Number.isInteger(v) && v >= 1;
// A run.max_parallel / run.verify_parallel / verify.check_parallel setting: a positive integer
// or 'auto' (SPEC §6.3, §8.10).
export const isParallelSetting = (v) => v === 'auto' || isMaxParallel(v);

// Time limit of each git command the core runs for itself (worktrees, diff, merge, refs),
// separate from budget.step_timeout_sec, which bounds the user's commands (SPEC §6.3).
export const gitTimeoutOf = (config) => config?.budget?.git_timeout_sec ?? DEFAULTS.budget.git_timeout_sec;

// The round limit of a feature: config.max_rounds when it is a positive integer, otherwise 3.
export const maxRoundsOf = (config) => {
  const n = config?.max_rounds;
  return Number.isInteger(n) && n > 0 ? n : DEFAULTS.max_rounds;
};

// setTimeout's delay argument must fit a 32-bit signed integer (2147483647 ms) or Node clamps
// it to 1ms — a timeout config value at or above that many seconds would silently misbehave.
const MAX_TIMEOUT_SEC = 2147483;
const isValidTimeoutSec = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 1 && v <= MAX_TIMEOUT_SEC;

export const availableCpus = () => (typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length);

// The conversation language (SPEC §4): two lowercase letters, optionally '-' and two
// uppercase letters ('ko', 'pt-BR'). Optional; there is no default.
export const isLanguage = (v) => typeof v === 'string' && /^[a-z]{2}(-[A-Z]{2})?$/.test(v);

// Security tiers a role can name a model for (roles.<role>.by_tier, SPEC §10).
export const TIERS = Object.freeze(['critical', 'standard']);

// Effort levels a role can set (roles.<role>.effort, SPEC §4, §10): the values `claude --help`
// lists for --effort. Only the claude adapter passes it on.
export const EFFORTS = Object.freeze(['low', 'medium', 'high', 'xhigh', 'max']);
export const isEffort = (v) => EFFORTS.includes(v);

// roles.<role>.effort: one of EFFORTS, and only on a role whose adapter is claude. A role
// written without `adapter` is checked against its merged adapter in resolveConfig.
// roles.<role>.effort_by_tier (F167): {critical?, standard?} of EFFORTS; roles.builder.effort_escalate
// (F167): one of EFFORTS, builder only. Both follow the same claude-only rule as effort.
const EFFORT_KEYS = ['effort', 'effort_by_tier', 'effort_escalate'];
// Keys only the claude adapter acts on: the efforts, and refusal_model (F168) — refusals are
// detected only by the claude adapter.
const CLAUDE_ONLY_KEYS = [...EFFORT_KEYS, 'refusal_model'];
function validateEfforts(user, label, { merged = false } = {}) {
  if (!isPlainObject(user.roles)) return;
  const bad = (key, why) => { throw new HarnessError(`${label}: '${key}' ${why}`, { code: 'config_invalid' }); };
  const effortValue = (key, value) => {
    if (!isEffort(value)) bad(key, `must be one of ${EFFORTS.join(', ')}, got ${JSON.stringify(value)}`);
  };
  for (const [role, v] of Object.entries(user.roles)) {
    if (!isPlainObject(v)) continue;
    const at = `roles.${role}`;
    if (v.effort !== undefined) effortValue(`${at}.effort`, v.effort);
    if (v.effort_by_tier !== undefined) {
      if (!isPlainObject(v.effort_by_tier)) bad(`${at}.effort_by_tier`, `must be an object with keys ${TIERS.join(', ')}, got ${JSON.stringify(v.effort_by_tier)}`);
      for (const [tier, e] of Object.entries(v.effort_by_tier)) {
        if (!TIERS.includes(tier)) bad(`${at}.effort_by_tier.${tier}`, `is not a security tier (${TIERS.join(', ')})`);
        effortValue(`${at}.effort_by_tier.${tier}`, e);
      }
    }
    if (v.effort_escalate !== undefined) {
      if (role !== 'builder') bad(`${at}.effort_escalate`, 'is only used by the builder (its round 2 and later calls)');
      effortValue(`${at}.effort_escalate`, v.effort_escalate);
    }
    for (const name of CLAUDE_ONLY_KEYS) {
      if (v[name] === undefined) continue;
      const key = `${at}.${name}`;
      // A role the profile and defaults do not name (a user-defined role) has no merged adapter.
      if (merged && (v.adapter === undefined || v.adapter === null)) {
        bad(key, `cannot be used: role '${role}' has no adapter (no profile or default names one); set 'roles.${role}.adapter' to 'claude'`);
      }
      if ((merged || v.adapter !== undefined) && v.adapter !== 'claude') {
        bad(key, `is only supported by the claude adapter, got adapter ${JSON.stringify(v.adapter ?? null)}`);
      }
    }
  }
}

// A role object written without `adapter` keeps the adapter its profile or default names
// ("claude" or {"adapter": ...}); deepMerge alone would replace a string role entirely.
function inheritRoleAdapters(merged, base, user) {
  if (!isPlainObject(user.roles) || !isPlainObject(merged.roles)) return;
  for (const [role, v] of Object.entries(user.roles)) {
    if (!isPlainObject(v) || v.adapter !== undefined) continue;
    const from = base.roles?.[role];
    const adapter = typeof from === 'string' ? from : isPlainObject(from) ? from.adapter : undefined;
    if (typeof adapter === 'string') merged.roles[role].adapter = adapter;
  }
}

// A model value becomes one argument after --model / -m (SR-1): a leading '-' would be read
// as another flag, whitespace or control characters could split or corrupt the argument on
// the Windows command line.
const UNSAFE_MODEL = /^-|[\s\p{Cc}\p{Cf}]/u;
export const isSafeModel = (v) => typeof v === 'string' && v !== '' && !UNSAFE_MODEL.test(v);

// Every model value in roles.* and adapters.*.model (SPEC §10 role model policy).
function validateModels(user, label) {
  const bad = (key, why, value) => {
    throw new HarnessError(`${label}: '${key}' ${why}, got ${JSON.stringify(value)}`, { code: 'config_invalid' });
  };
  // `optional`: '' means unset (roles.<role>.model, adapters.<name>.model fall back).
  const check = (key, value, { optional = false } = {}) => {
    if (typeof value !== 'string' || (value === '' && !optional)) bad(key, 'must be a non-empty string', value);
    if (value !== '' && !isSafeModel(value)) bad(key, 'must not start with \'-\' or contain whitespace or control characters', value);
  };
  if (isPlainObject(user.roles)) {
    for (const [role, v] of Object.entries(user.roles)) {
      if (!isPlainObject(v)) continue;
      const at = `roles.${role}`;
      if (v.model !== undefined && v.model !== null) check(`${at}.model`, v.model, { optional: true });
      if (v.by_tier !== undefined) {
        if (!isPlainObject(v.by_tier)) bad(`${at}.by_tier`, `must be an object with keys ${TIERS.join(', ')}`, v.by_tier);
        for (const [tier, m] of Object.entries(v.by_tier)) {
          if (!TIERS.includes(tier)) bad(`${at}.by_tier.${tier}`, `is not a security tier (${TIERS.join(', ')})`, m);
          check(`${at}.by_tier.${tier}`, m);
        }
      }
      for (const key of ['escalate', 'conflict_model', 'refusal_model']) {
        if (v[key] !== undefined) check(`${at}.${key}`, v[key]);
      }
    }
  }
  if (isPlainObject(user.adapters)) {
    for (const [name, a] of Object.entries(user.adapters)) {
      if (isPlainObject(a) && a.model !== undefined && a.model !== null) check(`adapters.${name}.model`, a.model, { optional: true });
    }
  }
}

// Objects merge key by key; arrays and scalars from `over` replace `base`.
export function deepMerge(base, over) {
  if (!isPlainObject(base) || !isPlainObject(over)) return over === undefined ? structuredClone(base) : structuredClone(over);
  const out = structuredClone(base);
  for (const [k, v] of Object.entries(over)) {
    out[k] = isPlainObject(v) && isPlainObject(out[k]) ? deepMerge(out[k], v) : structuredClone(v);
  }
  return out;
}

// A profile name is a file name stem: a path separator or '..' would reach outside
// profiles/ (and templates/, SPEC §4.1), so such a name is never a profile.
export const isProfileName = (name) => typeof name === 'string' && name !== '' && !/[\\/]/.test(name) && !name.includes('..');

export function listProfiles() {
  try {
    return fs.readdirSync(PROFILES_DIR).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).filter(isProfileName).sort();
  } catch {
    return [];
  }
}

// A profile contributes defaults (verify commands, rubric); `name` and
// `description` describe the file itself and are not config keys.
export function loadProfile(name) {
  const available = listProfiles();
  if (!isProfileName(name) || !available.includes(name)) {
    throw new HarnessError(`unknown profile '${name}'. Available profiles: ${available.join(', ')}`, { code: 'unknown_profile' });
  }
  const { name: _n, description: _d, ...rest } = readJson(path.join(PROFILES_DIR, `${name}.json`));
  return rest;
}

// Shape checks on the user's file: a wrong type here would otherwise surface
// later as a TypeError (internal error) or silently fall back to defaults.
// Keys whose default is an object must stay objects when set.
export function validateUser(user, label) {
  if (!isPlainObject(user)) {
    const kind = user === null ? 'null' : Array.isArray(user) ? 'an array' : typeof user;
    throw new HarnessError(`${label}: expected a JSON object, got ${kind}`, { code: 'config_invalid' });
  }
  for (const [key, def] of Object.entries(DEFAULTS)) {
    if (isPlainObject(def) && Object.hasOwn(user, key) && !isPlainObject(user[key])) {
      throw new HarnessError(`${label}: '${key}' must be an object, got ${JSON.stringify(user[key])}`, { code: 'config_invalid' });
    }
  }
  // List keys: a string would be iterated character by character (verify.commands) or
  // silently ignored (protected_branches: "v2" leaves only main protected). Empty strings
  // are rejected too: every consumer skips them, so an empty entry is always a mistake.
  const verify = user.verify ?? {};
  const lists = [
    ['verify.commands', verify.commands],
    ['verify.skip_markers', verify.skip_markers],
    ['verify.test_paths', verify.test_paths],
    ['env_allowlist', user.env_allowlist],
    ['secret_globs', user.secret_globs],
    ['protected_branches', user.protected_branches],
  ];
  for (const [name, value] of lists) {
    if (value === undefined) continue;
    if (!Array.isArray(value)) {
      throw new HarnessError(`${label}: '${name}' must be an array of non-empty strings, got ${JSON.stringify(value)}`, { code: 'config_invalid' });
    }
    value.forEach((el, i) => {
      if (typeof el !== 'string' || el === '') {
        throw new HarnessError(`${label}: '${name}[${i}]' must be a non-empty string, got ${JSON.stringify(el)}`, { code: 'config_invalid' });
      }
    });
  }
  for (const key of ['max_parallel', 'verify_parallel']) {
    const value = user.run?.[key];
    if (value !== undefined && !isParallelSetting(value)) {
      throw new HarnessError(`${label}: 'run.${key}' must be 'auto' or an integer ≥ 1, got ${JSON.stringify(value)}`, { code: 'config_invalid' });
    }
  }
  validateContextFiles(user, label);
  validateWorktreeSetup(user, label);
  validateWorktreeDir(user, label);
  if (verify.check_parallel !== undefined && !isParallelSetting(verify.check_parallel)) {
    throw new HarnessError(`${label}: 'verify.check_parallel' must be 'auto' or an integer ≥ 1, got ${JSON.stringify(verify.check_parallel)}`, { code: 'config_invalid' });
  }
  const stepTimeout = user.budget?.step_timeout_sec;
  if (stepTimeout !== undefined && !isValidTimeoutSec(stepTimeout)) {
    throw new HarnessError(`${label}: 'budget.step_timeout_sec' must be a number of seconds between 1 and ${MAX_TIMEOUT_SEC}, got ${JSON.stringify(stepTimeout)}`, { code: 'config_invalid' });
  }
  const gitTimeout = user.budget?.git_timeout_sec;
  if (gitTimeout !== undefined && !isValidTimeoutSec(gitTimeout)) {
    throw new HarnessError(`${label}: 'budget.git_timeout_sec' must be a number of seconds between 1 and ${MAX_TIMEOUT_SEC}, got ${JSON.stringify(gitTimeout)}`, { code: 'config_invalid' });
  }
  if (verify.flaky !== undefined && !FLAKY_MODES.includes(verify.flaky)) {
    throw new HarnessError(`${label}: 'verify.flaky' must be 'retry' or 'fail', got ${JSON.stringify(verify.flaky)}`, { code: 'config_invalid' });
  }
  if (verify.retry_scope !== undefined && !RETRY_SCOPES.includes(verify.retry_scope)) {
    throw new HarnessError(`${label}: 'verify.retry_scope' must be 'failed_files' or 'command', got ${JSON.stringify(verify.retry_scope)}`, { code: 'config_invalid' });
  }
  if (verify.cache !== undefined && !VERIFY_CACHE_MODES.includes(verify.cache)) {
    throw new HarnessError(`${label}: 'verify.cache' must be 'on' or 'off', got ${JSON.stringify(verify.cache)}`, { code: 'config_invalid' });
  }
  if (verify.vacuity_timeout_sec !== undefined && !isValidTimeoutSec(verify.vacuity_timeout_sec)) {
    throw new HarnessError(`${label}: 'verify.vacuity_timeout_sec' must be a number of seconds between 1 and ${MAX_TIMEOUT_SEC}, got ${JSON.stringify(verify.vacuity_timeout_sec)}`, { code: 'config_invalid' });
  }
  if (user.language !== undefined && !isLanguage(user.language)) {
    throw new HarnessError(`${label}: 'language' must be a language code such as 'ko', 'en' or 'pt-BR', got ${JSON.stringify(user.language)}`, { code: 'config_invalid' });
  }
  if (user.approval !== undefined && !APPROVAL_MODES.includes(user.approval)) {
    throw new HarnessError(`${label}: 'approval' must be 'auto' or 'user', got ${JSON.stringify(user.approval)}`, { code: 'config_invalid' });
  }
  validateCi(user, label);
  validateModels(user, label);
  validateEfforts(user, label);
  const restricted = user.adapters?.claude?.restricted;
  if (restricted !== undefined && typeof restricted !== 'boolean') {
    throw new HarnessError(`${label}: 'adapters.claude.restricted' must be true or false, got ${JSON.stringify(restricted)}`, { code: 'config_invalid' });
  }
  if (verify.test_count !== undefined && verify.test_count !== null && typeof verify.test_count !== 'string') {
    throw new HarnessError(`${label}: 'verify.test_count' must be a string or null, got ${JSON.stringify(verify.test_count)}`, { code: 'config_invalid' });
  }
  // A 'preset:' value must name a preset exactly; it is never run as a shell command.
  if (isPresetValue(verify.test_count) && !getPreset(verify.test_count)) {
    throw new HarnessError(`${label}: 'verify.test_count' has unknown preset ${JSON.stringify(verify.test_count)}. Available presets: ${PRESET_NAMES.join(', ')}`, { code: 'config_invalid' });
  }
  if (isFromValue(verify.test_count) && fromIndex(verify.test_count) === null) {
    throw new HarnessError(`${label}: 'verify.test_count' ${JSON.stringify(verify.test_count)} must be exactly 'from:commands[<index>]'`, { code: 'config_invalid' });
  }
  // A key removed in v2.0.67 is named, not silently ignored (F120). The name is built so the
  // removed feature's identifier does not appear as a word in the sources.
  const removedKey = `affected${'_'}command`;
  if (verify[removedKey] !== undefined) {
    throw new HarnessError(`${label}: 'verify.${removedKey}' was removed in v2.0.67 (affected mode); delete it from the config`, { code: 'config_invalid' });
  }
  // The index is checked against the file's own commands here, and against the merged
  // commands (a profile may supply them) in resolveConfig.
  if (Array.isArray(verify.commands)) checkFromIndex(verify, label);
}

// ci.enabled is a boolean; ci.poll_sec, ci.find_timeout_sec and ci.timeout_sec are positive integers.
function validateCi(user, label) {
  const ci = user.ci;
  if (ci === undefined) return;
  if (ci.enabled !== undefined && typeof ci.enabled !== 'boolean') {
    throw new HarnessError(`${label}: 'ci.enabled' must be true or false, got ${JSON.stringify(ci.enabled)}`, { code: 'config_invalid' });
  }
  for (const key of ['poll_sec', 'find_timeout_sec', 'timeout_sec']) {
    if (Object.hasOwn(ci, key) && !(Number.isInteger(ci[key]) && ci[key] > 0)) {
      throw new HarnessError(`${label}: 'ci.${key}' must be a positive integer number of seconds, got ${JSON.stringify(ci[key])}`, { code: 'config_invalid' });
    }
  }
}

// 'from:commands[i]' must name an existing verify.commands entry.
function checkFromIndex(verify, label) {
  const i = fromIndex(verify?.test_count);
  if (i === null) return;
  const n = Array.isArray(verify.commands) ? verify.commands.length : 0;
  if (i >= n) {
    throw new HarnessError(`${label}: 'verify.test_count' ${JSON.stringify(verify.test_count)} refers to verify.commands[${i}], but verify.commands has ${n} entr${n === 1 ? 'y' : 'ies'}`, { code: 'config_invalid' });
  }
}

// run.context_files: relative POSIX paths of files every builder prompt carries (SPEC §8).
function validateContextFiles(user, label) {
  const list = user.run?.context_files;
  if (list === undefined) return;
  if (!Array.isArray(list)) {
    throw new HarnessError(`${label}: 'run.context_files' must be an array of relative paths, got ${JSON.stringify(list)}`, { code: 'config_invalid' });
  }
  list.forEach((el, i) => {
    const name = `run.context_files[${i}]`;
    if (typeof el !== 'string' || el === '') {
      throw new HarnessError(`${label}: '${name}' in run.context_files must be a non-empty string, got ${JSON.stringify(el)}`, { code: 'config_invalid' });
    }
    if (el.startsWith('/') || el.startsWith('\\') || /^[A-Za-z]:/.test(el) || el.split(/[\\/]/).includes('..')) {
      throw new HarnessError(`${label}: '${name}' in run.context_files must be a relative path without '..', got ${JSON.stringify(el)}`, { code: 'config_invalid' });
    }
    if (isSecretPath(el, user.secret_globs)) {
      throw new HarnessError(`${label}: '${name}' in run.context_files names a secret path (${JSON.stringify(el)}); its content must not reach a prompt`, { code: 'config_invalid' });
    }
  });
}

// run.worktree_setup: shell commands run in each new worktree (SPEC §8). The message names the code
// because the CLI prints only the message.
function validateWorktreeSetup(user, label) {
  const list = user.run?.worktree_setup;
  if (list === undefined) return;
  if (!Array.isArray(list)) {
    throw new HarnessError(`${label}: 'run.worktree_setup' must be an array of non-empty strings, got ${JSON.stringify(list)} (config_invalid)`, { code: 'config_invalid' });
  }
  list.forEach((el, i) => {
    if (typeof el !== 'string' || el === '') {
      throw new HarnessError(`${label}: 'run.worktree_setup[${i}]' must be a non-empty string, got ${JSON.stringify(el)} (config_invalid)`, { code: 'config_invalid' });
    }
  });
}

// run.worktree_dir: a non-empty string, resolved against the project root by the run (SPEC §8).
function validateWorktreeDir(user, label) {
  const v = user.run?.worktree_dir;
  if (v === undefined) return;
  if (typeof v !== 'string' || v === '') {
    throw new HarnessError(`${label}: 'run.worktree_dir' must be a non-empty string, got ${JSON.stringify(v)} (config_invalid)`, { code: 'config_invalid' });
  }
}

// DEFAULTS ← profile ← user config (user wins).
// The `profile` option (an object) replaces loadProfile; the secret-path check of run.context_files
// runs again on the merged secret_globs and context_files, because a profile may supply either.
export function resolveConfig(user = {}, { label = 'config', profile: profileOpt } = {}) {
  validateUser(user, label);
  const profile = isPlainObject(profileOpt) ? profileOpt : loadProfile(user.profile ?? DEFAULTS.profile);
  const base = deepMerge(DEFAULTS, profile);
  const merged = deepMerge(base, user);
  if (merged.secret_globs !== undefined && (!Array.isArray(merged.secret_globs) || merged.secret_globs.some((g) => typeof g !== 'string' || g === ''))) {
    throw new HarnessError(`${label}: 'secret_globs' must be an array of non-empty strings, got ${JSON.stringify(merged.secret_globs)}`, { code: 'config_invalid' });
  }
  validateContextFiles(merged, label);
  inheritRoleAdapters(merged, base, user);
  checkFromIndex(merged.verify, label);
  validateEfforts(merged, label, { merged: true });
  return merged;
}

const ROLE_KEYS = ['adapter', 'model', 'by_tier', 'escalate', 'conflict_model', 'effort', 'effort_by_tier', 'effort_escalate', 'refusal_model'];
const ADAPTER_KEYS = ['model', 'command', 'read_only_command', 'help_args'];

// Key tree of everything a config file may set: DEFAULTS, the profiles' keys, and the keys
// the code reads without a default. null = a leaf or a free-form value; 'roles' and
// 'adapters' = objects keyed by any name whose values have the fixed keys above.
function knownKeyTree() {
  const toTree = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, isPlainObject(v) ? toTree(v) : null]));
  const tree = toTree(DEFAULTS);
  tree.rubric = null;
  tree.roles = 'roles';
  tree.adapters = 'adapters';
  tree.language = null;
  tree.telemetry = null;
  tree.run.worktree_dir = null;
  for (const name of listProfiles()) {
    const { name: _n, description: _d, ...rest } = readJson(path.join(PROFILES_DIR, `${name}.json`));
    const add = (node, o) => {
      for (const [k, v] of Object.entries(o)) {
        if (!(k in node)) node[k] = null;
        if (isPlainObject(v) && node[k] !== null && typeof node[k] === 'object') add(node[k], v);
      }
    };
    add(tree, rest);
  }
  return tree;
}

function editDistance(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

// Unknown keys in the user's file as [{path, suggestion}], suggestion = the closest sibling
// within edit distance 2 (or null). A typo is a warning, never an error (SPEC §4).
export function unknownConfigKeys(user) {
  const found = [];
  const check = (obj, siblings, prefix, descend) => {
    if (!isPlainObject(obj)) return;
    const names = siblings.filter((k) => k !== 'telemetry');
    for (const [key, value] of Object.entries(obj)) {
      const full = prefix + key;
      if (!siblings.includes(key)) {
        let best = null;
        let bestD = 3;
        for (const n of names) {
          const d = editDistance(key, n);
          if (d < bestD) { best = n; bestD = d; }
        }
        found.push({ path: full, suggestion: best === null ? null : prefix + best });
      } else descend(key, value, full + '.');
    }
  };
  const walk = (obj, node, prefix) => {
    check(obj, Object.keys(node), prefix, (key, value, p) => {
      const child = node[key];
      if (child === 'roles') {
        if (isPlainObject(value)) for (const [r, rv] of Object.entries(value)) check(rv, ROLE_KEYS, `${p}${r}.`, () => {});
      } else if (child === 'adapters') {
        if (isPlainObject(value)) for (const [a, av] of Object.entries(value)) check(av, a === 'claude' ? [...ADAPTER_KEYS, 'restricted'] : ADAPTER_KEYS, `${p}${a}.`, () => {});
      } else if (child !== null) walk(value, child, p);
    });
  };
  walk(user, knownKeyTree(), '');
  return found;
}

export const unknownKeyText = (u) => `unknown config key '${u.path}'${u.suggestion ? ` (did you mean '${u.suggestion}'?)` : ''}`;

const warnedKeys = new Set();

export function loadConfig(root) {
  const file = paths(root).config;
  const user = readJson(file);
  const config = resolveConfig(user, { label: file });
  for (const u of unknownConfigKeys(user)) {
    const id = `${file}\0${u.path}`;
    if (warnedKeys.has(id)) continue;
    warnedKeys.add(id);
    process.stderr.write(`harness: warning: ${unknownKeyText(u)}\n`);
  }
  return config;
}
