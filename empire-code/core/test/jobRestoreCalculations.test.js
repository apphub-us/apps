'use strict';
// jobs-workflow-review-fix-1 (review finding F4): restore, rollback and recovery of a version-2 archive, i.e. one that carries
// the saved-calculation journal. The real restore store, plan, archive validation and calculation store on the simulated
// IndexedDB of the other journal tests; the calculation records are built by the real model from real engine results.
// What already existed (jobRestoreStore.test.js, jobRestoreCapacity.test.js) is version 1 only: commit, EXISTS, rollback after
// the material step, recovery of a pending record without calculation rows and the photo capacity ledger. Its rig throws for
// any database outside Source.SCHEMAS, so it already implies that a version-1 restore does not open the calculation database;
// the last test here states that directly. Synthetic data only. Authored for coordinator execution; no run is claimed.
const { test } = require('node:test'); const assert = require('node:assert/strict'); const crypto = require('node:crypto');
const F = require('./helpers/archiveFixtures'), { makeIndexedDb } = require('./helpers/jobIndexedDb');
const Source = require('../src/jobs/jobArchiveSource'), Archive = require('../src/jobs/jobArchive'), Restore = require('../src/jobs/jobRestore');
const C = require('../src/jobs/jobCalculation'), { createCalculationStore } = require('../src/jobs/jobCalculationStore');
const { createRestoreStore } = require('../src/jobs/jobRestoreStore');
const CALC = 'empire_code_calculations', OPS = 'empire_code_restore_operations', id = F.id;
const CALC_SCHEMA = { revisions: { keyPath: 'revisionId', indexes: { byJobId: { keyPath: 'jobId' }, byCalculationId: { keyPath: 'calculationId' } } } };
const MEAS_SCHEMA = { revisions: { keyPath: 'revisionId', indexes: { byJobId: { keyPath: 'jobId' }, byMeasurementId: { keyPath: 'measurementId' } } } };
const WIRE = { noncontinuousLoadA: 40, continuousLoadA: 0, material: 'cu', insulation: 'thhn', ambientF: 86, adjustmentFactor: 1, terminalRatingC: 75, circuitType: 'BRANCH_CIRCUIT', jurisdiction: 'NEC', feet: 150, voltage: 240, phase: 1, maxVoltDropPercent: 3 };
const sorted = rows => rows.slice().sort((a, b) => a.revisionId.localeCompare(b.revisionId));
const made = r => { assert.equal(r.ok, true, JSON.stringify(r).slice(0, 400)); return r.revision; };
function payload(input, label) {
  const ran = C.evaluate('wire_sizing', input); assert.equal(ran.ok && ran.complete, true, 'fixture needs a complete engine result: ' + JSON.stringify(ran).slice(0, 400));
  return { origin: 'tools', label, toolId: 'wire_sizing', input, result: ran.result };
}
// One validated chain of two versions (150 ft, then 175 ft) with a Polish/English label.
function chain(jobId, jobRevisionId, n) {
  const c1 = made(C.createInitial(payload(WIRE, 'Żyła — kitchen feeder'), { calculationId: id('calc1_', n), revisionId: id('crev1_', n), jobId, jobRevisionId, savedAt: F.TIME }));
  const c2 = made(C.createVersion(c1, payload({ ...WIRE, feet: 175 }, 'Żyła — kitchen feeder, 175 ft'), { revisionId: id('crev1_', n + 1), jobRevisionId, savedAt: F.TIME }));
  return [c1, c2];
}
const otherJob = () => chain(id('job1_', 77), id('jrev1_', 77), 50);
function archive2() {
  const data = F.fixture(), calculations = chain(F.J, F.JR, 1), manifest = { ...F.copy(data.manifest), archiveVersion: 2, calculations };
  const v = Archive.validate(manifest); assert.equal(v.ok, true, JSON.stringify(v).slice(0, 400)); assert.deepEqual([v.summary.calculations, v.summary.calculationVersions], [1, 2]);
  return { decoded: { ok: true, manifest, assets: data.assets }, calculations };
}
// o.calc:false — the calculation database does not exist and must never be asked for; o.seed — rows already in it.
function env(o = {}) {
  const dbs = {}, objects = {}, opened = [];
  for (const n of [...Object.keys(Source.SCHEMAS), OPS]) dbs[n] = makeIndexedDb(n);
  if (o.calc !== false) { dbs[CALC] = makeIndexedDb(CALC); if (o.seed) dbs[CALC].control.seed({ schema: CALC_SCHEMA, revisions: o.seed }); }
  const indexedDB = { open(name, version) { opened.push(name); if (!dbs[name]) throw Error('unexpected database ' + name); return dbs[name].indexedDB.open(name, version); } };
  const localStorage = { getItem(k) { return Object.hasOwn(objects, k) ? objects[k] : null; }, setItem(k, v) { objects[k] = v; }, removeItem(k) { delete objects[k]; } };
  const locks = { request: async (_name, _opts, fn) => fn({ name: 'test' }) };
  const store = createRestoreStore(indexedDB, localStorage, { crypto: crypto.webcrypto, locks, ...(o.step ? { step: o.step } : {}) });
  const calcRows = () => { const s = dbs[CALC] ? dbs[CALC].control.snapshot() : null; return s ? s.revisions.map(x => x[1]) : null; };
  return { dbs, objects, opened, indexedDB, store, calcRows, snapshot: () => Object.fromEntries(Object.entries(dbs).map(([n, d]) => [n, d.control.snapshot()])) };
}
const STORES = n => n === 'empire_code_jobs' ? ['jobs', 'jobRevisions'] : n === 'empire_code_photos' ? ['assets', 'revisions'] : n === OPS ? ['operations'] : ['revisions'];
// Nothing of the archive is in any store except what the test put into the calculation database itself.
async function nothingRestored(e) {
  for (const [n, d] of Object.entries(e.dbs)) if (n !== CALC && d.control.snapshot() !== null) for (const s of STORES(n)) assert.equal(d.control.count(s), 0, n + '/' + s);
  assert.deepEqual(e.objects, {}, 'no saved result was left behind'); assert.deepEqual((await e.store.inspect()).pending, []);
}

test('version 2 restore commits the exact calculation chain; the real journal reads it back; a second restore is refused without a change', async () => {
  const e = env(), a = archive2(), [c1, c2] = a.calculations, r = await e.store.restore(a.decoded, true);
  assert.equal(r.ok, true, JSON.stringify(r)); assert.deepEqual([r.summary.calculations, r.summary.calculationVersions], [1, 2]);
  assert.deepEqual(e.calcRows(), sorted([c1, c2]), 'both rows are stored exactly as archived');
  assert.equal(e.dbs.empire_code_jobs.control.count('jobs'), 1); assert.deepEqual((await e.store.inspect()).pending, []);
  // The journal the application uses reads the restored database: same schema, same chain, nothing re-labelled or recalculated.
  const journal = createCalculationStore(e.indexedDB, { crypto: crypto.webcrypto, readJob: async () => ({ ok: false }) }), listed = await journal.list(F.J); journal.close();
  assert.equal(listed.ok, true, JSON.stringify(listed).slice(0, 400)); assert.equal(listed.calculations.length, 1);
  const got = listed.calculations[0];
  assert.deepEqual(got.current, c2); assert.deepEqual(got.history, [c2, c1]);
  assert.deepEqual(got.history.map(v => [v.calculationId, v.revisionId, v.parentRevisionId, v.revisionNumber]), [[c1.calculationId, id('crev1_', 2), id('crev1_', 1), 2], [c1.calculationId, id('crev1_', 1), null, 1]]);
  assert.deepEqual(got.history.map(v => v.label), ['Żyła — kitchen feeder, 175 ft', 'Żyła — kitchen feeder']);
  assert.deepEqual([got.history[1].input.feet, got.current.input.feet], [150, 175]); assert.deepEqual(got.current.inputUnits, c2.inputUnits); assert.deepEqual(got.current.result, c2.result);
  const snap = e.snapshot(), objects = { ...e.objects }, again = await e.store.restore(a.decoded, true);
  assert.equal(again.ok, false); assert.equal(again.code, 'EXISTS'); assert.deepEqual(e.snapshot(), snap); assert.deepEqual(e.objects, objects);
});

test('a failure after the calculation rows were written rolls back: no job head, no partial archive, unrelated calculations intact; the retry then commits once', async () => {
  const other = otherJob(), steps = []; let fault = true, staged = -1;
  const e = env({ seed: other, step: async name => { steps.push(name); if (fault && name === CALC) { staged = e.dbs[CALC].control.count('revisions'); throw Error('fault'); } } });
  const a = archive2(), r = await e.store.restore(a.decoded, true);
  assert.equal(r.ok, false, JSON.stringify(r)); assert.equal(r.code, 'UNAVAILABLE', JSON.stringify(r)); assert.match(r.problems[0], /rolled back/);
  assert.deepEqual(steps, ['empire_code_measurements', 'empire_code_materials', 'empire_code_photos', CALC], 'the fault hit after the calculation step and before the job head');
  assert.equal(staged, 4, 'the two archived rows were really in the store, next to the two unrelated ones, when the fault hit');
  assert.deepEqual(e.calcRows(), sorted(other), 'only the staged rows were removed'); await nothingRestored(e);
  fault = false; const ok = await e.store.restore(a.decoded, true);
  assert.equal(ok.ok, true, JSON.stringify(ok)); assert.deepEqual(e.calcRows(), sorted([...other, ...a.calculations])); assert.equal(e.dbs.empire_code_jobs.control.count('jobs'), 1);
});

test('an interrupted restore with staged calculation rows: recover() removes exactly them, a repeat does nothing, and the archive then restores without duplicates', async () => {
  const a = archive2(), p = Restore.plan(a.decoded), other = otherJob(); assert.equal(p.ok, true, JSON.stringify(p).slice(0, 300));
  assert.deepEqual(p.records[CALC], { revisions: a.calculations });
  // The journal record the restore store writes before its first row (assets without their blobs), as an interruption leaves it.
  const rows = Object.fromEntries(Object.entries(p.records).map(([n, stores]) => [n, Object.fromEntries(Object.entries(stores).map(([s, vs]) => [s, vs.map(v => s === 'assets' ? { kind: v.kind, recordVersion: v.recordVersion, photoId: v.photoId, jobId: v.jobId, file: v.file } : v)]))]));
  const e = env({ seed: [...other, ...a.calculations] });
  e.dbs[OPS].control.seed({ schema: { operations: { keyPath: 'jobId', indexes: {} } }, operations: [{ jobId: p.jobId, archiveId: p.archiveId, state: 'pending', rows, results: p.results }] });
  e.dbs.empire_code_measurements.control.seed({ schema: MEAS_SCHEMA, revisions: p.records.empire_code_measurements.revisions });
  const blocked = await e.store.restore(a.decoded, true); assert.equal(blocked.code, 'RECOVERY_REQUIRED'); assert.deepEqual(e.calcRows(), sorted([...other, ...a.calculations]));
  assert.deepEqual(await e.store.recover(), { ok: true, recovered: 1 });
  assert.deepEqual(e.calcRows(), sorted(other), 'the staged calculation rows are gone, the other job is untouched');
  assert.equal(e.dbs.empire_code_measurements.control.count('revisions'), 0); assert.deepEqual((await e.store.inspect()).pending, []);
  assert.deepEqual(await e.store.recover(), { ok: true, recovered: 0 }, 'a repeated recovery finds nothing and changes nothing'); assert.deepEqual(e.calcRows(), sorted(other));
  const r = await e.store.restore(a.decoded, true); assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(e.calcRows(), sorted([...other, ...a.calculations]), 'each archived row exists exactly once');
});

test('recovery does not delete a staged calculation row that differs from the journal record', async () => {
  const a = archive2(), p = Restore.plan(a.decoded), changed = { ...a.calculations[0], label: 'CHANGED' };
  const rows = Object.fromEntries(Object.entries(p.records).map(([n, stores]) => [n, Object.fromEntries(Object.entries(stores).map(([s, vs]) => [s, s === 'assets' ? [] : vs]))]));
  const e = env({ seed: [changed] });
  e.dbs[OPS].control.seed({ schema: { operations: { keyPath: 'jobId', indexes: {} } }, operations: [{ jobId: p.jobId, archiveId: p.archiveId, state: 'pending', rows, results: [] }] });
  const r = await e.store.recover(); assert.equal(r.ok, false); assert.equal(r.code, 'CLEANUP_BLOCKED', JSON.stringify(r));
  assert.deepEqual(e.calcRows(), [changed]); assert.equal((await e.store.inspect()).pending.length, 1);
});

test('an archived calculation ID that already exists (EXISTS) and the row capacity of the calculation database (LIMIT) refuse before any write', async () => {
  const a = archive2();
  let e = env({ seed: [a.calculations[0]] }), r = await e.store.restore(a.decoded, true);
  assert.equal(r.ok, false); assert.equal(r.code, 'EXISTS', JSON.stringify(r)); assert.deepEqual(e.calcRows(), [a.calculations[0]], 'the stored row was not replaced'); await nothingRestored(e);
  // Rows of another job fill the journal; the restore store only counts them (20000 is its limit for this database).
  const filler = n => Array.from({ length: n }, (_, i) => ({ revisionId: 'crev1_' + (i + 4096).toString(16).padStart(32, '0'), jobId: id('job1_', 88), calculationId: id('calc1_', 88) }));
  e = env({ seed: filler(19999) }); r = await e.store.restore(a.decoded, true);
  assert.equal(r.ok, false); assert.equal(r.code, 'LIMIT', JSON.stringify(r)); assert.match(r.problems[0], /empire_code_calculations\/revisions/);
  assert.equal(e.dbs[CALC].control.count('revisions'), 19999); await nothingRestored(e);
  e = env({ seed: filler(19998) }); r = await e.store.restore(a.decoded, true);
  assert.equal(r.ok, true, JSON.stringify(r)); assert.equal(e.dbs[CALC].control.count('revisions'), 20000, 'exactly at the limit the archive fits');
});

test('a version-1 restore and an idle recovery never open or create the calculation database', async () => {
  const e = env({ calc: false }), f = { ok: true, ...F.fixture() };
  assert.equal(f.manifest.archiveVersion, 1); assert.equal(Object.hasOwn(Restore.plan(f).records, CALC), false);
  const r = await e.store.restore(f, true); assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(Object.hasOwn(r.summary, 'calculations'), false, 'a version-1 summary carries no calculation counts');
  assert.deepEqual(await e.store.recover(), { ok: true, recovered: 0 });
  assert.ok(e.opened.includes('empire_code_jobs') && e.opened.includes(OPS)); assert.equal(e.opened.includes(CALC), false, 'never asked for');
  assert.equal(e.dbs[CALC], undefined); assert.equal(e.dbs.empire_code_jobs.control.count('jobs'), 1);
});
