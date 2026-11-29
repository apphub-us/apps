'use strict';
// jobs-workflow-review-fix-1 (review finding F5): what the saved-calculation journal answers when the browser storage fails —
// a refused add (quota, abort, unknown), a commit aborted at the end, a blocked or failing open and a closed store. Each case
// checks the refusal code and text, that no partial version exists, and that the same save afterwards is stored exactly once.
// The real store on the simulated IndexedDB and its own fault controls. Authored for coordinator execution; no run is claimed.
const { test } = require('node:test'); const assert = require('node:assert/strict');
const C = require('../src/jobs/jobCalculation'), { createCalculationStore } = require('../src/jobs/jobCalculationStore'), Job = require('../src/jobs/jobCard');
const { makeIndexedDb, deterministicCrypto } = require('./helpers/jobIndexedDb');
const id = (p, n) => p + n.toString(16).padStart(32, '0'), J = id('job1_', 1), JR = id('jrev1_', 1), NOW = '2026-11-27T12:00:00.000Z';
const WIRE = { noncontinuousLoadA: 40, continuousLoadA: 0, material: 'cu', insulation: 'thhn', ambientF: 86, adjustmentFactor: 1, terminalRatingC: 75, circuitType: 'BRANCH_CIRCUIT', jurisdiction: 'NEC', feet: 150, voltage: 240, phase: 1, maxVoltDropPercent: 3 };
function env() {
  const made = Job.createInitialRevision({ title: 'TEST — storage faults', address: '', notes: '' }, [], { jobId: J, revisionId: JR, savedAt: NOW }); assert.equal(made.ok, true);
  const job = { head: { kind: Job.HEAD_KIND, recordVersion: 1, jobId: J, currentRevisionId: JR, revisionNumber: 1 }, revision: made.revision }, e = makeIndexedDb('empire_code_calculations');
  const options = { crypto: deterministicCrypto(1), readJob: async jobId => jobId === J ? { ok: true, job } : { ok: false, problems: ['missing'] }, now: () => NOW };
  return { ...e, store: createCalculationStore(e.indexedDB, options), rows: () => e.control.snapshot() ? e.control.count('revisions') : 0 };
}
function request(input, extra) { const ran = C.evaluate('wire_sizing', input); assert.equal(ran.ok && ran.complete, true, JSON.stringify(ran).slice(0, 400)); return { jobId: J, expectedJobRevisionId: JR, origin: 'chat', label: 'Żyła — feeder', toolId: 'wire_sizing', input, result: ran.result, parent: null, ...extra }; }
const good = r => { assert.equal(r.ok, true, JSON.stringify(r).slice(0, 400)); return r; };
const refused = (r, code) => { assert.equal(r.ok, false, JSON.stringify(r).slice(0, 300)); assert.equal(r.code, code, JSON.stringify(r).slice(0, 300)); assert.equal(Object.hasOwn(r, 'revision'), false, 'a refusal carries no saved version'); return r; };
async function chains(e) { const l = good(await e.store.list(J)); return l.calculations.map(c => c.history.length); }

test('a refused add (quota, abort, unknown error) is answered with its own code and text; nothing is stored; the same save then succeeds once and a repeat is a duplicate', async () => {
  for (const [name, code] of [['QuotaExceededError', 'QUOTA'], ['AbortError', 'ABORTED'], ['UnknownError', 'UNAVAILABLE']]) {
    const e = env(), q = request(WIRE); e.control.failRequest({ store: 'revisions', operation: 'add', name });
    const r = refused(await e.store.save(q), code);
    assert.equal(r.problems.length, 1); assert.match(r.problems[0], /^Calculation storage operation failed/); assert.ok(r.problems[0].includes(name), name + ' is named: ' + r.problems[0]);
    assert.equal(e.rows(), 0, name + ': no row'); assert.deepEqual(await chains(e), [], name + ': the job has no calculation');
    const saved = good(await e.store.save(q)); assert.equal(saved.duplicate, false); assert.equal(saved.revision.revisionNumber, 1); assert.equal(saved.revision.label, 'Żyła — feeder');
    const again = good(await e.store.save(q)); assert.equal(again.duplicate, true); assert.equal(again.revision.revisionId, saved.revision.revisionId);
    assert.equal(e.rows(), 1, name + ': exactly one row after the retry and the repeat');
  }
});

test('a commit aborted at the end (quota or abort) leaves no partial version: the chain keeps its head and the retry appends exactly one linked version', async () => {
  const e = env(), v1 = good(await e.store.save(request(WIRE))).revision;
  const next = request({ ...WIRE, feet: 175 }, { parent: { calculationId: v1.calculationId, expectedRevisionId: v1.revisionId } });
  e.control.abortNextCommit('QuotaExceededError'); refused(await e.store.save(next), 'QUOTA');
  e.control.abortNextCommit(); refused(await e.store.save(next), 'ABORTED');
  assert.equal(e.rows(), 1); assert.deepEqual(await chains(e), [1], 'still only version 1');
  const v2 = good(await e.store.save(next)).revision;
  assert.deepEqual([v2.revisionNumber, v2.parentRevisionId, v2.calculationId], [2, v1.revisionId, v1.calculationId]); assert.equal(e.rows(), 2); assert.deepEqual(await chains(e), [2]);
});

test('a blocked open, a failing open and a closed store refuse the save with a usable text and write nothing; a later save is stored once', async () => {
  const b = env(); b.control.blockNextOpen();
  const blocked = refused(await b.store.save(request(WIRE)), 'BLOCKED'); assert.match(blocked.problems[0], /Another tab is blocking calculation storage\. Close it and retry\. Nothing was saved\./);
  b.control.releaseBlockedOpen(); await new Promise(r => setTimeout(r, 10));
  assert.equal(b.rows(), 0, 'the abandoned open stored nothing'); good(await b.store.save(request(WIRE))); assert.equal(b.rows(), 1);

  const f = env(); f.control.failNextOpen('QuotaExceededError'); refused(await f.store.save(request(WIRE)), 'QUOTA'); assert.equal(f.rows(), 0);
  good(await f.store.save(request(WIRE))); assert.equal(f.rows(), 1);

  const c = env(); good(await c.store.save(request(WIRE))); c.store.close();
  const closed = refused(await c.store.save(request({ ...WIRE, feet: 175 })), 'UNAVAILABLE'); assert.match(closed.problems[0], /Calculation storage is unavailable\. Reopen the app to reconnect\. Nothing was saved\./);
  refused(await c.store.list(J), 'UNAVAILABLE'); assert.equal(c.rows(), 1, 'the stored version is untouched');
});
