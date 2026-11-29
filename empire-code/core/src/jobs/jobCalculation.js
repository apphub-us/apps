'use strict';
/**
 * EC-JOBS-WORKFLOW-1: a deterministic calculation saved to a job, and the reopen session of its calculator.
 *
 * A record is the registry's own input and result (core/src/calc/conversationTools.js) for one calculator, kept as an
 * immutable versioned snapshot. This module holds no formula, table, unit conversion or default:
 *   - CREATE runs the registry again on the stored input and accepts the supplied result only when it equals that fresh
 *     result, so a number the local engine did not produce (a model's, an edited or an outdated one) cannot be stored;
 *   - READ is structural and bounded only. A historical snapshot is never recomputed, re-labelled or rewritten.
 * Pure: no DOM, storage, network, clock or randomness. Identity, time and the job come from the caller (the store).
 */
const Tools = require('../calc/conversationTools.js');

const KIND = 'empire-code.calculation-revision';
const VERSION = 1;
const PRODUCER = Object.freeze({ applicationRevision: 'EC-JOBS-WORKFLOW-1', recordContractRevision: 1 });
const ORIGINS = Object.freeze(['tools', 'chat']);
const ID = /^calc1_[0-9a-f]{32}$/;
const REV_ID = /^crev1_[0-9a-f]{32}$/;
const JOB_ID = /^job1_[0-9a-f]{32}$/;
const JOB_REV_ID = /^jrev1_[0-9a-f]{32}$/;
const TOOL_ID = /^[a-z][a-z0-9_]{1,47}$/;
const FIELD_ID = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const FINGERPRINT = /^ct1-[0-9a-f]{16}-[0-9a-f]{1,8}$/;
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/;
const MAX_REVISIONS = 50, MAX_CALCULATIONS = 200, MAX_JOB_ROWS = 1000, MAX_TOTAL_ROWS = 20000;
const LIMITS = Object.freeze({ label: 160, inputFields: 64, unit: 64, engineName: 64, recordChars: 262144, nodes: 40000, depth: 40 });
const KEYS = ['kind', 'recordVersion', 'calculationId', 'revisionId', 'parentRevisionId', 'revisionNumber', 'jobId', 'jobRevisionId', 'createdAt', 'savedAt', 'producer', 'origin', 'label', 'calculator', 'input', 'inputUnits', 'result'];
const CALCULATOR_KEYS = ['toolId', 'registryRevision', 'engineModule', 'engineFn', 'inputFingerprint'];
const PAYLOAD_KEYS = ['origin', 'label', 'toolId', 'input', 'result'];
const SCALAR_TYPES = ['number', 'integer', 'enum', 'boolean', 'string'];
const SESSION_STATES = Object.freeze(['snapshot', 'dirty', 'calculated', 'invalid']);

const own = (v, k) => Object.prototype.hasOwnProperty.call(v, k);
const fail = (code, problems, extra) => Object.assign({ ok: false, code, problems: Array.isArray(problems) ? problems : [problems] }, extra || {});
const copy = v => JSON.parse(JSON.stringify(v));
const plain = v => v !== null && typeof v === 'object' && !Array.isArray(v) && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);
function shape(v, keys) { return plain(v) && Object.keys(v).length === keys.length && keys.every(k => own(v, k)); }
function utc(v) { if (typeof v !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v)) return false; try { return new Date(v).toISOString() === v; } catch (_) { return false; } }
/** Stable text for equality: object keys sorted; values untouched. */
function canonical(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
}
/** Bounded plain JSON, inspected through descriptors before anything is read or copied. */
function safeData(value) {
  const seen = new Set(); let nodes = 0;
  function visit(v, depth) {
    if (++nodes > LIMITS.nodes || depth > LIMITS.depth) throw new Error('Data is too large or deeply nested.');
    if (v === null || typeof v === 'boolean' || typeof v === 'string') return;
    if (typeof v === 'number') { if (!Number.isFinite(v) || Object.is(v, -0)) throw new Error('Unsupported number.'); return; }
    if (typeof v !== 'object') throw new Error('Plain JSON data required.');
    const array = Array.isArray(v), proto = Object.getPrototypeOf(v);
    if (array ? proto !== Array.prototype : proto !== Object.prototype && proto !== null) throw new Error('Custom objects are unsupported.');
    if (seen.has(v)) throw new Error('Cyclic data is unsupported.'); seen.add(v);
    for (const k of Reflect.ownKeys(v)) {
      if (array && k === 'length') continue;
      const d = Object.getOwnPropertyDescriptor(v, k);
      if (typeof k !== 'string' || k === '__proto__' || !d || !own(d, 'value') || !d.enumerable) throw new Error('Accessors and hidden properties are unsupported.');
      if (array && (!/^(0|[1-9][0-9]*)$/.test(k) || Number(k) >= v.length)) throw new Error('Extra array properties are unsupported.');
      visit(d.value, depth + 1);
    }
    if (array) for (let i = 0; i < v.length; i++) if (!own(v, i)) throw new Error('Array holes are unsupported.');
    seen.delete(v);
  }
  try { visit(value, 0); if (JSON.stringify(value).length > LIMITS.recordChars) throw new Error('Serialized record is too large.'); return { ok: true }; }
  catch (_) { return fail('VALIDATION', 'Unsupported, non-JSON or oversized calculation data.'); }
}
/** Interface text of a registry pair {pl,en}: English first (the interface language), Polish only when no English exists. */
const pairText = x => typeof x === 'string' ? x : x && typeof x === 'object' ? (typeof x.en === 'string' && x.en ? x.en : typeof x.pl === 'string' ? x.pl : '') : '';

/* ---------------------------------------------------------------- calculators */

/** The registry entry of a calculator whose result can be saved: executable, with conversation-stated typed input. */
function toolEntry(toolId) {
  const t = typeof toolId === 'string' && TOOL_ID.test(toolId) ? Tools.getTool(toolId) : null;
  return t && t.kind === 'calculator' && t.executable === true && t.inputMode === 'typed_patch' ? t : null;
}
/** { toolId, title, fields:[{name,type,values,unit,label,requirement}], formCapable } or null. formCapable = every field is a scalar. */
function describe(toolId) {
  const t = toolEntry(toolId); if (!t) return null;
  const fields = Object.keys(t.fields).map(name => {
    const f = t.fields[name];
    return { name, type: f.type, values: f.type === 'enum' ? f.values.slice() : null, unit: typeof f.unit === 'string' ? f.unit : null, label: pairText(f.label) || name, requirement: f.requirement };
  });
  return { toolId: t.id, title: pairText(t.title) || t.id, fields, formCapable: fields.every(f => SCALAR_TYPES.includes(f.type)) };
}
/** The honest list of calculators this mechanism covers, in registry order. */
function supportedTools() { return Tools.TOOL_IDS.map(describe).filter(Boolean).map(d => ({ toolId: d.toolId, title: d.title, formCapable: d.formCapable })); }
/** Runs the ONE registry engine of the tool on a plain input. → { ok, result (persisted-JSON form), complete, fingerprint } */
function evaluate(toolId, input) {
  try {
    if (!toolEntry(toolId)) return fail('UNSUPPORTED_TOOL', 'This calculator cannot be saved to a job or run here.');
    if (!plain(input) || !safeData(input).ok) return fail('VALIDATION', 'Calculator input must be plain bounded data.');
    const ran = Tools.run(toolId, copy(input), { origin: 'current_form' });
    if (!ran.ok || !ran.result) {
      const problems = (ran.errors || []).slice(0, 12).map(e => (e && typeof e.field === 'string' && e.field ? e.field + ': ' : '') + (pairText(e && e.message) || String(e && e.code || 'invalid input')));
      return fail('VALIDATION', problems.length ? problems : ['The calculator rejected this input. Nothing was calculated.']);
    }
    const result = copy(ran.result);
    return { ok: true, result, complete: result.status === 'complete', fingerprint: result.inputFingerprint };
  } catch (_) { return fail('UNAVAILABLE', 'The calculator could not run. Nothing was calculated.'); }
}
/** English display lines of a registry result: summary, then assumptions and notes. Text only; no number is derived here. */
function resultLines(result, max) {
  const out = [];
  if (!plain(result)) return out;
  for (const s of Array.isArray(result.summary) ? result.summary : []) { const t = pairText(s); if (t) out.push(t); }
  for (const n of Array.isArray(result.needsInput) ? result.needsInput : []) { const t = pairText(n && n.question); if (t) out.push('Needed: ' + t); }
  for (const u of Array.isArray(result.unresolved) ? result.unresolved : []) { const t = pairText(u && u.message); if (t) out.push('Unresolved: ' + t); }
  for (const e of Array.isArray(result.errors) ? result.errors : []) { const t = pairText(e && e.message); if (t) out.push('Error: ' + (e.field ? e.field + ': ' : '') + t); }
  for (const a of Array.isArray(result.assumptions) ? result.assumptions : []) { const t = pairText(a && a.note); if (t) out.push('Assumption: ' + t); }
  for (const w of Array.isArray(result.warnings) ? result.warnings : []) if (w && typeof w.text === 'string' && w.text) out.push('Note: ' + w.text);
  return typeof max === 'number' ? out.slice(0, max) : out;
}

/* ---------------------------------------------------------------- record */

const PREPARED = new WeakSet();
/**
 * Validates a save request { origin, label, toolId, input, result } and re-runs the engine. → { ok, parts }.
 * `parts` is this module's own normalized copy; build() accepts nothing else.
 */
function prepare(payload) {
  try {
    const safe = safeData(payload); if (!safe.ok) return safe;
    if (!shape(payload, PAYLOAD_KEYS)) return fail('VALIDATION', 'A calculation save needs exactly: origin, label, toolId, input, result.');
    if (!ORIGINS.includes(payload.origin)) return fail('VALIDATION', 'Unknown origin of the calculation.');
    if (typeof payload.label !== 'string' || payload.label.length > LIMITS.label || CONTROL.test(payload.label)) return fail('VALIDATION', 'The label must be plain text of at most ' + LIMITS.label + ' characters.');
    const tool = toolEntry(payload.toolId);
    if (!tool) return fail('UNSUPPORTED_TOOL', 'This calculator cannot be saved to a job.');
    if (!plain(payload.input) || !plain(payload.result)) return fail('VALIDATION', 'Calculator input and result are required.');
    const fresh = evaluate(payload.toolId, payload.input); if (!fresh.ok) return fresh;
    if (!fresh.complete) return fail('RESULT_NOT_COMPLETE', 'Only a complete calculated result can be saved to a job. Nothing was saved.');
    if (canonical(fresh.result) !== canonical(copy(payload.result))) return fail('RESULT_NOT_CURRENT', 'The result does not match what the calculator produces for these inputs now. Recalculate, then save. Nothing was saved.');
    const input = copy(fresh.result.normalizedInput), inputUnits = {};
    if (Object.keys(input).length > LIMITS.inputFields) return fail('LIMIT', 'The calculator input has too many fields to save.');
    for (const k of Object.keys(input)) inputUnits[k] = tool.fields[k] && typeof tool.fields[k].unit === 'string' ? tool.fields[k].unit.slice(0, LIMITS.unit) : null;
    const parts = { origin: payload.origin, label: payload.label,
      calculator: { toolId: tool.id, registryRevision: Tools.CONTRACT_REVISION, engineModule: String(fresh.result.engine.module), engineFn: String(fresh.result.engine.fn), inputFingerprint: fresh.fingerprint },
      input, inputUnits, result: fresh.result };
    PREPARED.add(parts);
    return { ok: true, parts };
  } catch (_) { return fail('VALIDATION', 'The calculation could not be validated. Nothing was saved.'); }
}
/** Same calculator, same input fingerprint, same label and the same whole result. */
function sameContent(revision, parts) {
  return revision.calculator.toolId === parts.calculator.toolId && revision.calculator.inputFingerprint === parts.calculator.inputFingerprint
    && revision.label === parts.label && canonical(revision.result) === canonical(parts.result);
}
function readRevision(value) {
  try {
    const safe = safeData(value); if (!safe.ok) return fail('CORRUPT', safe.problems);
    if (plain(value) && (own(value, 'kind') && value.kind !== KIND || own(value, 'recordVersion') && value.recordVersion !== VERSION)) return fail('UNSUPPORTED', 'Unsupported calculation record version. It was left untouched.');
    if (!shape(value, KEYS)) return fail('CORRUPT', 'Calculation record shape is unsupported.');
    const r = value, initial = r.revisionNumber === 1;
    if (typeof r.calculationId !== 'string' || !ID.test(r.calculationId) || typeof r.revisionId !== 'string' || !REV_ID.test(r.revisionId) || typeof r.jobId !== 'string' || !JOB_ID.test(r.jobId) || typeof r.jobRevisionId !== 'string' || !JOB_REV_ID.test(r.jobRevisionId)) return fail('CORRUPT', 'Invalid calculation or job identity.');
    if (!Number.isSafeInteger(r.revisionNumber) || r.revisionNumber < 1 || r.revisionNumber > MAX_REVISIONS || !utc(r.createdAt) || !utc(r.savedAt)) return fail('CORRUPT', 'Invalid version number or save timestamps.');
    if (initial ? r.parentRevisionId !== null || r.createdAt !== r.savedAt : typeof r.parentRevisionId !== 'string' || !REV_ID.test(r.parentRevisionId) || r.parentRevisionId === r.revisionId) return fail('CORRUPT', 'Invalid version parent.');
    if (!shape(r.producer, ['applicationRevision', 'recordContractRevision']) || typeof r.producer.applicationRevision !== 'string' || !r.producer.applicationRevision.trim() || r.producer.applicationRevision.length > 160 || r.producer.recordContractRevision !== 1) return fail('CORRUPT', 'Invalid producer.');
    if (!ORIGINS.includes(r.origin) || typeof r.label !== 'string' || r.label.length > LIMITS.label || CONTROL.test(r.label)) return fail('CORRUPT', 'Invalid origin or label.');
    const c = r.calculator;
    if (!shape(c, CALCULATOR_KEYS) || typeof c.toolId !== 'string' || !TOOL_ID.test(c.toolId) || !Number.isSafeInteger(c.registryRevision) || c.registryRevision < 1
      || typeof c.engineModule !== 'string' || !c.engineModule || c.engineModule.length > LIMITS.engineName || typeof c.engineFn !== 'string' || !c.engineFn || c.engineFn.length > LIMITS.engineName
      || typeof c.inputFingerprint !== 'string' || !FINGERPRINT.test(c.inputFingerprint)) return fail('CORRUPT', 'Invalid calculator identity.');
    if (!plain(r.input) || !plain(r.inputUnits)) return fail('CORRUPT', 'Invalid calculator input.');
    const keys = Object.keys(r.input);
    if (keys.length > LIMITS.inputFields || Object.keys(r.inputUnits).length !== keys.length || !keys.every(k => FIELD_ID.test(k) && own(r.inputUnits, k) && (r.inputUnits[k] === null || typeof r.inputUnits[k] === 'string' && r.inputUnits[k].length <= LIMITS.unit))) return fail('CORRUPT', 'Calculator input and its units disagree.');
    const x = r.result;
    if (!plain(x) || x.kind !== Tools.RESULT_KIND || x.tool !== c.toolId || x.inputFingerprint !== c.inputFingerprint || x.status !== 'complete' || !Array.isArray(x.summary) || !plain(x.normalizedInput) || canonical(x.normalizedInput) !== canonical(r.input)) return fail('CORRUPT', 'The saved result does not belong to the saved input.');
    return { ok: true, revision: copy(r) };
  } catch (_) { return fail('CORRUPT', 'The calculation record could not be read.'); }
}
/** Builds a record from prepared parts. current = the chain head for a new version, or null for version 1. */
function build(parts, meta, current) {
  if (!PREPARED.has(parts)) return fail('VALIDATION', 'Calculation data must be prepared by the calculation model.');
  if (!safeData(meta).ok || !shape(meta, current ? ['revisionId', 'jobRevisionId', 'savedAt'] : ['calculationId', 'revisionId', 'jobId', 'jobRevisionId', 'savedAt'])) return fail('VALIDATION', 'Invalid calculation metadata.');
  let old = null;
  if (current) { const r = readRevision(current); if (!r.ok) return r; old = r.revision; }
  if (!utc(meta.savedAt) || typeof meta.revisionId !== 'string' || !REV_ID.test(meta.revisionId) || typeof meta.jobRevisionId !== 'string' || !JOB_REV_ID.test(meta.jobRevisionId)) return fail('VALIDATION', 'Invalid version metadata.');
  if (old) {
    if (old.calculator.toolId !== parts.calculator.toolId) return fail('VALIDATION', 'A saved calculation keeps its calculator. Save another calculator as a new calculation.');
    if (sameContent(old, parts)) return { ok: true, revision: old, unchanged: true };
    if (old.revisionNumber >= MAX_REVISIONS) return fail('LIMIT', 'Maximum number of versions of this calculation reached.');
    if (meta.revisionId === old.revisionId) return fail('COLLISION', 'Version ID already exists.');
  }
  const r = { kind: KIND, recordVersion: VERSION, calculationId: old ? old.calculationId : meta.calculationId, revisionId: meta.revisionId, parentRevisionId: old ? old.revisionId : null,
    revisionNumber: old ? old.revisionNumber + 1 : 1, jobId: old ? old.jobId : meta.jobId, jobRevisionId: meta.jobRevisionId, createdAt: old ? old.createdAt : meta.savedAt, savedAt: meta.savedAt,
    producer: copy(PRODUCER), origin: parts.origin, label: parts.label, calculator: copy(parts.calculator), input: copy(parts.input), inputUnits: copy(parts.inputUnits), result: copy(parts.result) };
  const read = readRevision(r);
  return read.ok ? read : fail('VALIDATION', read.problems);
}
function createInitial(payload, meta) { const p = prepare(payload); return p.ok ? build(p.parts, meta, null) : p; }
function createVersion(current, payload, meta) { const p = prepare(payload); return p.ok ? build(p.parts, meta, current) : p; }
/** Validated complete chains of one job: [{ current, history (newest first) }], newest saved first. */
function assemble(rows, jobId) {
  if (!Array.isArray(rows) || rows.length > MAX_JOB_ROWS) return fail('LIMIT', 'Calculation history exceeds the supported per-job limit.');
  const groups = new Map(), ids = new Set();
  for (const row of rows) {
    const parsed = readRevision(row); if (!parsed.ok) return parsed;
    const r = parsed.revision;
    if (r.jobId !== jobId || ids.has(r.revisionId)) return fail('CORRUPT', 'Calculation job identity or version uniqueness mismatch.');
    ids.add(r.revisionId); if (!groups.has(r.calculationId)) groups.set(r.calculationId, []); groups.get(r.calculationId).push(r);
  }
  if (groups.size > MAX_CALCULATIONS) return fail('LIMIT', 'Too many saved calculations for this job.');
  const calculations = [];
  for (const revisions of groups.values()) {
    revisions.sort((a, b) => a.revisionNumber - b.revisionNumber);
    for (let i = 0; i < revisions.length; i++) {
      const r = revisions[i], parent = revisions[i - 1];
      if (r.revisionNumber !== i + 1 || r.parentRevisionId !== (parent ? parent.revisionId : null) || r.createdAt !== revisions[0].createdAt || r.calculator.toolId !== revisions[0].calculator.toolId) return fail('CORRUPT', 'Calculation history has a missing parent, duplicate sequence, changed creation time or changed calculator.');
    }
    calculations.push({ current: revisions[revisions.length - 1], history: revisions.slice().reverse() });
  }
  calculations.sort((a, b) => a.current.savedAt === b.current.savedAt ? a.current.calculationId.localeCompare(b.current.calculationId) : a.current.savedAt > b.current.savedAt ? -1 : 1);
  return { ok: true, calculations };
}

/* ---------------------------------------------------------------- reopen session */

/**
 * The calculator form of one saved (or new) calculation. Immutable values; every transition returns a new session.
 *   snapshot    opened from a saved version: the form holds its exact inputs; there is NO current result
 *   dirty       an input differs from what was last calculated: there is NO current result
 *   calculated  `current` is the engine's result for exactly `input`
 *   invalid     the last calculation attempt produced no complete result (`current` may carry the engine's questions)
 * Nothing here stores anything: saving is the caller's explicit step with payload().
 */
function sessionOf(toolId, input, parent, state, current, invalid) {
  return Object.freeze({ kind: 'ec.calculation-session', toolId, input: Object.freeze(copy(input)), parent, state, current, invalid: Object.freeze(invalid.slice()) });
}
function start(toolId) {
  return describe(toolId) ? { ok: true, session: sessionOf(toolId, {}, null, 'dirty', null, []) } : fail('UNSUPPORTED_TOOL', 'This calculator is not available here.');
}
function open(revision) {
  const r = readRevision(revision); if (!r.ok) return r;
  if (!describe(r.revision.calculator.toolId)) return fail('UNSUPPORTED_TOOL', 'This saved calculation was made by a calculator this version cannot run. Its snapshot stays readable.');
  return { ok: true, session: sessionOf(r.revision.calculator.toolId, r.revision.input, Object.freeze(r.revision), 'snapshot', null, []) };
}
function fieldOf(session, field) { const d = session && describe(session.toolId); return d ? d.fields.find(f => f.name === field) || null : null; }
/** value: the typed value of the field, or undefined for "not stated". A real change clears the current result at once. */
function edit(session, field, value) {
  if (!fieldOf(session, field)) return fail('VALIDATION', 'Unknown calculator field.');
  const has = own(session.input, field), wasInvalid = session.invalid.includes(field);
  if (!wasInvalid && (value === undefined ? !has : has && canonical(session.input[field]) === canonical(value))) return { ok: true, session, changed: false };
  const input = copy(session.input);
  if (value === undefined) delete input[field]; else input[field] = value;
  return { ok: true, changed: true, session: sessionOf(session.toolId, input, session.parent, 'dirty', null, session.invalid.filter(f => f !== field)) };
}
/** The control of `field` holds text that is not a value (for example "17x"): no result may stand, and none can be calculated. */
function invalidate(session, field) {
  if (!fieldOf(session, field)) return fail('VALIDATION', 'Unknown calculator field.');
  const input = copy(session.input); delete input[field];
  return { ok: true, changed: true, session: sessionOf(session.toolId, input, session.parent, 'dirty', null, session.invalid.filter(f => f !== field).concat(field)) };
}
/** Runs the engine on the form values. Writes nothing. */
function recalculate(session) {
  if (!session || !describe(session.toolId)) return fail('VALIDATION', 'No calculator is open.');
  if (session.invalid.length) return { ok: true, session: sessionOf(session.toolId, session.input, session.parent, 'invalid', null, session.invalid), problems: session.invalid.map(f => f + ': enter a plain number.') };
  const ran = evaluate(session.toolId, session.input);
  if (!ran.ok) return { ok: true, session: sessionOf(session.toolId, session.input, session.parent, 'invalid', null, []), problems: ran.problems };
  return { ok: true, session: sessionOf(session.toolId, session.input, session.parent, ran.complete ? 'calculated' : 'invalid', ran.result, []), problems: [] };
}
/** The explicit save request of a calculated session. → { ok, payload, parent } */
function payload(session, origin, label) {
  if (!session || session.state !== 'calculated' || !session.current) return fail('RESULT_NOT_COMPLETE', 'Recalculate first: there is no current result for the values in the form. Nothing was saved.');
  return { ok: true, payload: { origin, label, toolId: session.toolId, input: copy(session.current.normalizedInput), result: copy(session.current) },
    parent: session.parent ? { calculationId: session.parent.calculationId, expectedRevisionId: session.parent.revisionId } : null };
}

module.exports = { KIND, VERSION, PRODUCER, ORIGINS, ID, REV_ID, JOB_ID, JOB_REV_ID, MAX_REVISIONS, MAX_CALCULATIONS, MAX_JOB_ROWS, MAX_TOTAL_ROWS, LIMITS, KEYS, SESSION_STATES,
  safeData, canonical, describe, supportedTools, evaluate, resultLines, prepare, sameContent, readRevision, build, createInitial, createVersion, assemble,
  session: { start, open, edit, invalidate, recalculate, payload } };
