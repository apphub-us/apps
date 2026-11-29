'use strict';
// EC-JOBS-WORKFLOW-1: saved calculations — record model, reopen session, journal and archive. Synthetic data only;
// the real registry engines, the real store on the simulated IndexedDB of the other journal tests, the real archive modules.
const { test } = require('node:test'); const assert = require('node:assert/strict');
const C = require('../src/jobs/jobCalculation'), { createCalculationStore } = require('../src/jobs/jobCalculationStore');
const Job = require('../src/jobs/jobCard'), Archive = require('../src/jobs/jobArchive'), Source = require('../src/jobs/jobArchiveSource'), ArchiveFile = require('../src/jobs/jobArchiveFile'), Restore = require('../src/jobs/jobRestore');
const { makeIndexedDb, deterministicCrypto } = require('./helpers/jobIndexedDb');
const AF = require('./helpers/archiveFixtures');
const id = (p, n) => p + n.toString(16).padStart(32, '0'), J = id('job1_', 1), JR = id('jrev1_', 1), NOW = '2026-11-27T12:00:00.000Z';
const copy = v => JSON.parse(JSON.stringify(v));
const WIRE = { noncontinuousLoadA: 40, continuousLoadA: 0, material: 'cu', insulation: 'thhn', ambientF: 86, adjustmentFactor: 1, terminalRatingC: 75, circuitType: 'BRANCH_CIRCUIT', jurisdiction: 'NEC', feet: 150, voltage: 240, phase: 1, maxVoltDropPercent: 3 };
const DROP = { amps: 40, feet: 150, voltage: 240, phase: 1, material: 'cu', size: '6' };
function jobOf(jobId, revisionId) {
  const r = Job.createInitialRevision({ title: 'TEST — Kuchnia / kitchen feeder', address: '12 Test St', notes: 'Panel A — sprawdzić L1; feeder run 150 ft' }, [], { jobId, revisionId, savedAt: NOW });
  assert.equal(r.ok, true, JSON.stringify(r));
  return { head: { kind: Job.HEAD_KIND, recordVersion: 1, jobId, currentRevisionId: revisionId, revisionNumber: 1 }, revision: r.revision };
}
function env(start) {
  const e = makeIndexedDb('empire_code_calculations'), state = { job: jobOf(J, JR) }; let tick = 0;
  const readJob = async jobId => state.job && jobId === state.job.head.jobId ? { ok: true, job: state.job } : { ok: false, code: 'NOT_FOUND', problems: ['missing'] };
  const options = { crypto: deterministicCrypto(start || 1), readJob, now: () => new Date(Date.parse(NOW) + (tick++) * 1000).toISOString() };
  return { ...e, state, options, store: createCalculationStore(e.indexedDB, options) };
}
function evaluated(toolId, input) { const ran = C.evaluate(toolId, input); assert.equal(ran.ok && ran.complete, true, 'fixture must give a complete engine result: ' + JSON.stringify(ran).slice(0, 600)); return ran; }
const request = (toolId, input, extra) => ({ jobId: J, expectedJobRevisionId: JR, origin: 'tools', label: '', toolId, input, result: evaluated(toolId, input).result, parent: null, ...extra });
const good = r => { assert.equal(r.ok, true, JSON.stringify(r).slice(0, 600)); return r.revision; };
const reject = (r, code) => { assert.equal(r.ok, false, JSON.stringify(r).slice(0, 300)); assert.equal(r.code, code, JSON.stringify(r).slice(0, 300)); };

test('supported calculators: Wire Sizer and Voltage Drop are covered by one mechanism; form-imported tools are not', () => {
  const ids = C.supportedTools().map(t => t.toolId);
  for (const tool of ['wire_sizing', 'voltage_drop', 'ampacity']) assert.ok(ids.includes(tool), tool);
  for (const tool of ['load_calc', 'load_calc_preliminary', 'service_sizing', 'service_sizing_preliminary', 'power', 'bender']) { assert.ok(!ids.includes(tool), tool); assert.equal(C.describe(tool), null); }
  assert.equal(C.describe('wire_sizing').formCapable, true); assert.equal(C.describe('voltage_drop').formCapable, true);
  assert.deepEqual(C.describe('voltage_drop').fields.map(f => f.name), ['amps', 'feet', 'voltage', 'phase', 'material', 'size']);
  assert.equal(C.describe('voltage_drop').fields.find(f => f.name === 'feet').unit, 'ft one-way');
});

for (const [toolId, input, engineFn] of [['wire_sizing', WIRE, 'selectConductor'], ['voltage_drop', DROP, 'calculateVoltageDrop']]) {
  test(toolId + ': save, list and reopen keep the exact inputs, units and the engine result; reopening calculates and saves nothing', async () => {
    const e = env(), ran = evaluated(toolId, input), saved = good(await e.store.save(request(toolId, input)));
    assert.deepEqual(Object.keys(saved), C.KEYS); assert.equal(saved.kind, 'empire-code.calculation-revision'); assert.equal(saved.recordVersion, 1);
    assert.deepEqual(saved.input, ran.result.normalizedInput); for (const k of Object.keys(input)) assert.strictEqual(saved.input[k], input[k], k);
    assert.equal(saved.inputUnits.feet, 'ft one-way'); assert.equal(saved.inputUnits.voltage, 'V');
    assert.deepEqual(saved.calculator, { toolId, registryRevision: 1, engineModule: ran.result.engine.module, engineFn, inputFingerprint: ran.fingerprint });
    assert.deepEqual(saved.result, ran.result, 'the stored snapshot is the whole engine result');
    assert.deepEqual([saved.revisionNumber, saved.parentRevisionId, saved.jobId, saved.jobRevisionId, saved.origin], [1, null, J, JR, 'tools']);
    const listed = await e.store.list(J); assert.equal(listed.ok, true); assert.deepEqual(listed.calculations.map(c => c.current), [saved]);
    assert.deepEqual(e.control.raw('revisions', saved.revisionId), saved);
    const before = e.control.snapshot(), opened = C.session.open(saved); assert.equal(opened.ok, true);
    assert.equal(opened.session.state, 'snapshot'); assert.equal(opened.session.current, null); assert.deepEqual(opened.session.input, saved.input);
    assert.deepEqual(e.control.snapshot(), before, 'opening wrote nothing'); e.store.close();
  });

  test(toolId + ': 150 ft → 175 ft clears the current result at once; recalculating does not save; an explicit save adds a linked version and keeps the snapshot', async () => {
    const e = env(), v1 = good(await e.store.save(request(toolId, input))), stored = copy(e.control.raw('revisions', v1.revisionId));
    let s = C.session.open(v1).session;
    const same = C.session.edit(s, 'feet', 150); assert.equal(same.changed, false); assert.equal(same.session.state, 'snapshot');
    const edited = C.session.edit(s, 'feet', 175); assert.equal(edited.ok && edited.changed, true); s = edited.session;
    assert.equal(s.state, 'dirty'); assert.equal(s.current, null, 'no result may stand for 175 ft before a calculation'); assert.equal(s.input.feet, 175);
    assert.equal(s.parent.input.feet, 150, 'the snapshot keeps its own input'); reject(C.session.payload(s, 'tools', ''), 'RESULT_NOT_COMPLETE');
    const ran = C.session.recalculate(s); s = ran.session; assert.equal(s.state, 'calculated'); assert.equal(s.current.normalizedInput.feet, 175);
    assert.notEqual(C.canonical(s.current.coreResult), C.canonical(v1.result.coreResult), 'the 175 ft result is not the 150 ft result');
    assert.deepEqual(s.current, evaluated(toolId, { ...input, feet: 175 }).result);
    assert.equal(e.control.count('revisions'), 1, 'recalculating saved nothing');
    const p = C.session.payload(s, 'tools', 'Feeder — dłuższa trasa'); assert.equal(p.ok, true); assert.deepEqual(p.parent, { calculationId: v1.calculationId, expectedRevisionId: v1.revisionId });
    const v2 = good(await e.store.save({ jobId: J, expectedJobRevisionId: JR, ...p.payload, parent: p.parent }));
    assert.deepEqual([v2.revisionNumber, v2.parentRevisionId, v2.calculationId, v2.createdAt, v2.label], [2, v1.revisionId, v1.calculationId, v1.createdAt, 'Feeder — dłuższa trasa']);
    assert.equal(v2.input.feet, 175); assert.deepEqual(e.control.raw('revisions', v1.revisionId), stored, 'version 1 is byte-for-byte what it was');
    const read = await e.store.read(J, v1.calculationId); assert.deepEqual(read.history, [v2, v1]);
    assert.equal(e.control.stats.events.some(x => ['put', 'delete', 'clear'].includes(x.operation)), false, 'rows are only added'); e.store.close();
  });
}

test('a control that holds no number invalidates the result; nothing can be saved from it', () => {
  let s = C.session.start('voltage_drop').session; assert.equal(s.state, 'dirty');
  for (const [k, v] of Object.entries(DROP)) s = C.session.edit(s, k, v).session;
  s = C.session.recalculate(s).session; assert.equal(s.state, 'calculated');
  s = C.session.invalidate(s, 'feet').session; assert.equal(s.state, 'dirty'); assert.equal(s.current, null);
  const ran = C.session.recalculate(s); assert.equal(ran.session.state, 'invalid'); assert.equal(ran.session.current, null); reject(C.session.payload(ran.session, 'tools', ''), 'RESULT_NOT_COMPLETE');
  const missing = C.session.recalculate(C.session.edit(C.session.start('voltage_drop').session, 'amps', 40).session); assert.equal(missing.session.state, 'invalid');
  reject(C.session.edit(s, 'notAField', 1), 'VALIDATION');
});

test('no duplicate commit: a repeated save, a double press and a save from Chat of the same result find the stored version', async () => {
  const e = env(), first = await e.store.save(request('wire_sizing', WIRE)); assert.equal(first.duplicate, false);
  const again = await e.store.save(request('wire_sizing', WIRE)); assert.equal(again.ok && again.duplicate, true); assert.deepEqual(again.revision, first.revision);
  const chat = await e.store.save(request('wire_sizing', WIRE, { origin: 'chat' })); assert.equal(chat.duplicate, true, 'Chat and Tools share one record contract and one journal');
  const other = createCalculationStore(e.indexedDB, { ...e.options, crypto: deterministicCrypto(500) });
  const pair = await Promise.all([e.store.save(request('voltage_drop', DROP)), other.save(request('voltage_drop', DROP))]);
  assert.deepEqual(pair.map(r => r.ok), [true, true]); assert.equal(pair.filter(r => r.duplicate).length, 1); assert.equal(e.control.count('revisions'), 2);
  const sameVersion = await e.store.save(request('wire_sizing', WIRE, { parent: { calculationId: first.revision.calculationId, expectedRevisionId: first.revision.revisionId } }));
  assert.equal(sameVersion.duplicate, true); assert.equal(e.control.count('revisions'), 2); other.close(); e.store.close();
});

test('a result the engine does not produce, an unsupported tool and malformed or oversized requests are refused before any write', async () => {
  // Every request below is refused by the request shape or by the model's own re-run of the engine, i.e. before the job is
  // read and before calculation storage is opened. So there is no database to count rows in: the proof is that the store
  // never asked for the job and never touched IndexedDB at all (no open, no transaction, no request, no database created).
  const base = request('voltage_drop', DROP), fresh = env(); fresh.store.close();
  let jobReads = 0;
  const e = { ...fresh, store: createCalculationStore(fresh.indexedDB, { ...fresh.options, readJob: async jobId => { jobReads++; return fresh.options.readJob(jobId); } }) };
  assert.equal(e.control.snapshot(), null, 'precondition: no calculation database exists'); assert.equal(e.control.stats.opens, 0);
  const forged = copy(base); forged.result.coreResult.voltageDrop = 0.01; reject(await e.store.save(forged), 'RESULT_NOT_CURRENT');
  const stale = copy(base); stale.input.feet = 175; reject(await e.store.save(stale), 'RESULT_NOT_CURRENT');
  reject(await e.store.save({ ...base, input: { amps: 40 }, result: C.evaluate('voltage_drop', { amps: 40 }).result }), 'RESULT_NOT_COMPLETE');
  reject(await e.store.save({ ...base, toolId: 'load_calc' }), 'UNSUPPORTED_TOOL'); reject(await e.store.save({ ...base, toolId: 'power' }), 'UNSUPPORTED_TOOL');
  reject(await e.store.save({ ...base, label: 'x'.repeat(161) }), 'VALIDATION'); reject(await e.store.save({ ...base, origin: 'model' }), 'VALIDATION');
  reject(await e.store.save({ ...base, extra: 1 }), 'VALIDATION'); reject(await e.store.save({ ...base, jobId: 'job1_first' }), 'VALIDATION');
  reject(await e.store.save({ ...base, input: { ...DROP, feet: '150' } }), 'VALIDATION');
  reject(await e.store.save({ ...base, result: { ...base.result, padding: 'x'.repeat(300000) } }), 'VALIDATION');
  await e.control.flush();
  assert.equal(jobReads, 0, 'no refused request reached the job read');
  const s = e.control.stats;
  assert.deepEqual([s.opens, s.transactions, s.requests, s.commits, s.aborts, s.cursorRows, s.getAllCalls, s.closes], [0, 0, 0, 0, 0, 0, 0, 0], 'no refused request opened, read or wrote calculation storage');
  assert.deepEqual(s.events, [], 'the storage double recorded no event of any kind');
  assert.equal(e.control.snapshot(), null, 'the calculation database was never created, so no row can exist');
  // Control: the same store and the same base request DO reach the job and storage once the request is valid — the zeros
  // above are therefore a property of the refusals, not of an instrument that cannot see a write.
  const saved = good(await e.store.save(base));
  assert.equal(jobReads, 1); assert.equal(s.opens, 1); assert.equal(e.control.count('revisions'), 1); assert.deepEqual(e.control.raw('revisions', saved.revisionId), saved);
  assert.equal(s.events.filter(x => ['put', 'delete', 'clear'].includes(x.operation)).length, 0, 'the one valid save only added a row');
  e.store.close();
});

test('a changed, missing or unreadable job and a moved version head fail visibly and write nothing; no job is chosen for the caller', async () => {
  const e = env(), v1 = good(await e.store.save(request('voltage_drop', DROP))), snap = e.control.snapshot(), next = request('voltage_drop', { ...DROP, feet: 175 });
  const changed = await e.store.save({ ...next, expectedJobRevisionId: id('jrev1_', 9) }); reject(changed, 'JOB_CHANGED'); assert.equal(changed.currentJobRevisionId, JR);
  reject(await e.store.save({ ...next, jobId: id('job1_', 2) }), 'JOB_UNAVAILABLE');
  e.state.job = null; reject(await e.store.save(next), 'JOB_UNAVAILABLE'); e.state.job = jobOf(J, JR);
  reject(await e.store.save({ ...next, parent: { calculationId: id('calc1_', 77), expectedRevisionId: v1.revisionId } }), 'NOT_FOUND');
  const v2 = good(await e.store.save({ ...next, parent: { calculationId: v1.calculationId, expectedRevisionId: v1.revisionId } }));
  const late = await e.store.save({ ...request('voltage_drop', { ...DROP, feet: 200 }), parent: { calculationId: v1.calculationId, expectedRevisionId: v1.revisionId } });
  reject(late, 'CONFLICT'); assert.equal(late.currentRevisionId, v2.revisionId); assert.equal(e.control.count('revisions'), 2);
  const noStorage = createCalculationStore(null, e.options); reject(await noStorage.save(next), 'UNAVAILABLE'); reject(await noStorage.list(J), 'UNAVAILABLE');
  assert.notDeepEqual(e.control.snapshot(), snap); e.store.close();
});

test('stored records are validated on read: an unknown version, an altered input and a broken chain are refused, never repaired', () => {
  const meta = n => ({ calculationId: id('calc1_', 1), revisionId: id('crev1_', n), jobId: J, jobRevisionId: JR, savedAt: NOW });
  const payload = (input, label) => ({ origin: 'chat', label: label || '', toolId: 'voltage_drop', input, result: evaluated('voltage_drop', input).result });
  const r1 = good(C.createInitial(payload(DROP), meta(1))), r2 = good(C.createVersion(r1, payload({ ...DROP, feet: 175 }), { revisionId: id('crev1_', 2), jobRevisionId: JR, savedAt: NOW }));
  assert.equal(C.createVersion(r1, payload(DROP), { revisionId: id('crev1_', 3), jobRevisionId: JR, savedAt: NOW }).unchanged, true);
  assert.equal(C.readRevision(r1).ok, true); reject(C.readRevision({ ...r1, recordVersion: 2 }), 'UNSUPPORTED'); reject(C.readRevision({ ...r1, kind: 'other' }), 'UNSUPPORTED');
  reject(C.readRevision({ ...r1, input: { ...r1.input, feet: 175 } }), 'CORRUPT'); reject(C.readRevision({ ...r1, extra: true }), 'CORRUPT');
  reject(C.readRevision({ ...r1, result: { ...r1.result, status: 'needs_input' } }), 'CORRUPT');
  assert.deepEqual(C.assemble([r2, r1], J).calculations[0].history, [r2, r1]); reject(C.assemble([r2], J), 'CORRUPT'); reject(C.assemble([r1], id('job1_', 2)), 'CORRUPT');
  reject(C.createVersion(r1, { origin: 'chat', label: '', toolId: 'wire_sizing', input: WIRE, result: evaluated('wire_sizing', WIRE).result }, { revisionId: id('crev1_', 4), jobRevisionId: JR, savedAt: NOW }), 'VALIDATION');
});

test('archive: an old version-1 archive is accepted unchanged; calculations travel in version 2 exactly; an older reader refuses version 2 as a whole', async () => {
  const data = AF.fixture(), v1 = Archive.validate(data.manifest); assert.equal(v1.ok, true); assert.equal(data.manifest.archiveVersion, 1);
  assert.equal(Object.hasOwn(v1, 'calculations'), false); assert.equal(Object.hasOwn(v1.summary, 'calculations'), false);
  assert.equal(Object.hasOwn(Restore.plan({ ok: true, manifest: data.manifest, assets: data.assets }).records, 'empire_code_calculations'), false);
  const captured1 = await Source.capture(AF.rig(data).options, AF.J); assert.equal(captured1.ok, true, JSON.stringify(captured1).slice(0, 300));
  assert.equal(captured1.manifest.archiveVersion, 1); assert.deepEqual(Object.keys(captured1.manifest).sort(), Archive.FIELDS.slice().sort(), 'a job without saved calculations is archived as before');

  const payload = input => ({ origin: 'tools', label: 'Żyła — feeder', toolId: 'wire_sizing', input, result: evaluated('wire_sizing', input).result });
  const c1 = good(C.createInitial(payload(WIRE), { calculationId: id('calc1_', 1), revisionId: id('crev1_', 1), jobId: AF.J, jobRevisionId: AF.JR, savedAt: AF.TIME }));
  const c2 = good(C.createVersion(c1, payload({ ...WIRE, feet: 175 }), { revisionId: id('crev1_', 2), jobRevisionId: AF.JR, savedAt: AF.TIME }));
  const manifest2 = { ...copy(data.manifest), archiveVersion: 2, calculations: [c1, c2] }, v2 = Archive.validate(manifest2);
  assert.equal(v2.ok, true, JSON.stringify(v2).slice(0, 300)); assert.deepEqual([v2.summary.calculations, v2.summary.calculationVersions], [1, 2]); assert.deepEqual(v2.calculations[0].history, [c2, c1]);
  // What a PRIVATE-PILOT-8 reader does with this manifest: its closed field list and its version check both refuse it.
  assert.notDeepEqual(Object.keys(manifest2).sort(), Archive.FIELDS.slice().sort()); assert.notEqual(manifest2.archiveVersion, Archive.VERSION); assert.equal(Archive.VERSION, 1);
  reject(Archive.validate({ ...manifest2, archiveVersion: 1 }), 'UNSUPPORTED'); reject(Archive.validate({ ...copy(data.manifest), archiveVersion: 2 }), 'UNSUPPORTED');
  reject(Archive.validate({ ...manifest2, calculations: [] }), 'CORRUPT'); reject(Archive.validate({ ...manifest2, calculations: [c2] }), 'CORRUPT');
  reject(Archive.validate({ ...manifest2, calculations: [{ ...c1, jobRevisionId: id('jrev1_', 99) }, c2] }), 'CORRUPT');

  const rig = AF.rig({ manifest: manifest2, assets: data.assets }), captured = await Source.capture(rig.options, AF.J);
  assert.equal(captured.ok, true, JSON.stringify(captured).slice(0, 300)); assert.equal(captured.manifest.archiveVersion, 2); assert.equal(captured.manifest.producer.applicationRevision, 'EC-JOBS-WORKFLOW-1');
  assert.deepEqual(captured.manifest.calculations, [c1, c2]);
  const encoded = await ArchiveFile.encode(captured.manifest, captured.assets, { crypto: rig.options.crypto }); assert.equal(encoded.ok, true, JSON.stringify(encoded).slice(0, 300));
  const decoded = await ArchiveFile.decode(encoded.blob, { crypto: rig.options.crypto }); assert.equal(decoded.ok, true, JSON.stringify(decoded).slice(0, 300));
  assert.deepEqual(decoded.manifest.calculations, [c1, c2], 'export → file → read keeps every calculation row exactly'); assert.deepEqual(decoded.manifest.job, captured.manifest.job);
  const plan = Restore.plan(decoded); assert.equal(plan.ok, true, JSON.stringify(plan).slice(0, 300));
  assert.deepEqual(plan.records.empire_code_calculations, { revisions: [c1, c2] }); assert.deepEqual(plan.records.empire_code_measurements.revisions, data.manifest.measurements);
});
