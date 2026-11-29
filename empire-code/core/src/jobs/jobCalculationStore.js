'use strict';
/** EC-JOBS-WORKFLOW-1: append-only journal of saved calculations, in its own database beside the unchanged job stores
 * (the pattern of jobMeasurementStore). The current version is derived only from a validated complete chain. Reads and
 * writes resolve on transaction completion; request success is not commit. Rows are only ever added.
 *
 * save(request) — request is exactly { jobId, expectedJobRevisionId, origin, label, toolId, input, result, parent }:
 *   parent null                                   → a new calculation (version 1)
 *   parent { calculationId, expectedRevisionId }  → a new version linked to that chain head
 * Guards, in order: closed request shape; the model re-runs the engine (jobCalculation.prepare) BEFORE the first await;
 * the job is read through the injected original job store and its head must still be expectedJobRevisionId; inside ONE
 * readwrite transaction the job's ledger is read again, the chain head is compared, an identical current head answers
 * { ok:true, duplicate:true } without a write, and only then one row is added. */
const Model = require('./jobCalculation.js');
const Job = require('./jobCard.js');
const DB_NAME = 'empire_code_calculations', DB_VERSION = 1, STORE = 'revisions';
const REQUEST_KEYS = ['jobId', 'expectedJobRevisionId', 'origin', 'label', 'toolId', 'input', 'result', 'parent'];
const own = (v, k) => Object.prototype.hasOwnProperty.call(v, k);
const fail = (code, p, extra) => Object.assign({ ok: false, code, problems: Array.isArray(p) ? p : [p] }, extra || {});
function err(e) { let n; try { n = e && e.name; } catch (_) {} return fail(n === 'QuotaExceededError' ? 'QUOTA' : n === 'VersionError' ? 'UNSUPPORTED' : n === 'ConstraintError' ? 'COLLISION' : n === 'AbortError' ? 'ABORTED' : 'UNAVAILABLE', 'Calculation storage operation failed' + (n ? ' (' + n + ').' : '.')); }
const validJob = id => typeof id === 'string' && Model.JOB_ID.test(id);
function exactKeys(v, keys) { return v !== null && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === keys.length && keys.every(k => own(v, k)); }
function createCalculationStore(indexedDB, options) {
  const opts = options || {}; let db = null, pending = null, closed = false;
  const unavailable = () => fail('UNAVAILABLE', 'Calculation storage is unavailable. Reopen the app to reconnect. Nothing was saved.');
  function closeDb(value) { try { if (value) value.close(); } catch (_) {} }
  function close() { closed = true; if (pending && pending.cancel) pending.cancel(); closeDb(db); db = null; }
  function open() {
    if (closed) return Promise.resolve(unavailable());
    if (db) return Promise.resolve({ ok: true, db }); if (pending) return pending.promise;
    const holder = {}; pending = holder;
    holder.promise = new Promise(resolve => {
      let done = false, abandoned = false, req, upgradeFailure;
      const finish = result => { if (!done) { done = true; if (pending === holder) pending = null; resolve(result); } };
      holder.cancel = () => { abandoned = true; finish(unavailable()); };
      try {
        if (!indexedDB || typeof indexedDB.open !== 'function') { finish(unavailable()); return; }
        req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onblocked = () => { abandoned = true; finish(fail('BLOCKED', 'Another tab is blocking calculation storage. Close it and retry. Nothing was saved.')); };
        req.onupgradeneeded = e => {
          if (done || abandoned || closed) { try { req.transaction.abort(); } catch (_) {} return; }
          try {
            if (e.oldVersion !== 0 || req.result.objectStoreNames.length !== 0) { upgradeFailure = fail('UNSUPPORTED', 'Calculation database migration is not supported. Data was left intact.'); req.transaction.abort(); return; }
            const store = req.result.createObjectStore(STORE, { keyPath: 'revisionId' });
            store.createIndex('byJobId', 'jobId', { unique: false }); store.createIndex('byCalculationId', 'calculationId', { unique: false });
          } catch (error) { upgradeFailure = err(error); try { req.transaction.abort(); } catch (_) {} }
        };
        req.onerror = () => finish(upgradeFailure || err(req.error));
        req.onsuccess = () => {
          const value = req.result;
          if (done || abandoned || closed) { closeDb(value); finish(unavailable()); return; }
          if (value.version !== DB_VERSION || value.objectStoreNames.length !== 1 || !value.objectStoreNames.contains(STORE)) { closeDb(value); finish(fail('CORRUPT', 'Unsupported calculation database structure. No repair was attempted.')); return; }
          db = value; db.onversionchange = close; db.onclose = () => { if (db === value) { db = null; closed = true; } }; finish({ ok: true, db });
        };
      } catch (error) { finish(err(error)); }
    }); return holder.promise;
  }
  function transaction(connection, mode, action) {
    if (closed || connection !== db) return Promise.resolve(unavailable());
    return new Promise(resolve => {
      let tx, outcome, failure, settled = false;
      const ctx = {
        failed: false,
        finish(value) { if (!ctx.failed) outcome = value; },
        abort(value) { if (settled || ctx.failed) return; failure = value; ctx.failed = true; try { tx.abort(); } catch (_) { settled = true; resolve(failure); } },
        request(request, callback) {
          request.onsuccess = () => { if (!settled && !ctx.failed) { try { callback(request.result); } catch (e) { ctx.abort(err(e)); } } };
          request.onerror = () => { failure = err(request.error); ctx.failed = true; };
        }
      };
      try {
        tx = connection.transaction([STORE], mode);
        tx.oncomplete = () => { if (!settled) { settled = true; resolve(failure || outcome || fail('CORRUPT', 'Transaction completed without a valid calculation result.')); } };
        tx.onabort = () => { if (!settled) { settled = true; resolve(failure || err(tx.error || { name: 'AbortError' })); } };
        tx.onerror = e => { if (!failure) failure = err(tx.error || e && e.target && e.target.error); };
        const store = tx.objectStore(STORE);
        if (store.keyPath !== 'revisionId' || store.autoIncrement || store.indexNames.length !== 2 || !['byJobId', 'byCalculationId'].every(n => store.indexNames.contains(n))) { ctx.abort(fail('CORRUPT', 'Unsupported calculation store schema.')); return; }
        for (const [name, key] of [['byJobId', 'jobId'], ['byCalculationId', 'calculationId']]) { const index = store.index(name); if (index.keyPath !== key || index.unique || index.multiEntry) { ctx.abort(fail('CORRUPT', 'Unsupported calculation index schema.')); return; } }
        action(store, ctx);
      } catch (e) { if (tx) ctx.abort(err(e)); else { settled = true; resolve(err(e)); } }
    });
  }
  function load(store, ctx, jobId, done) {
    let total, indexedJobs, indexedCalculations, ready = 0; const rows = [];
    function check() {
      if (++ready !== 4 || ctx.failed) return;
      if (![total, indexedJobs, indexedCalculations].every(n => Number.isSafeInteger(n) && n >= 0) || indexedJobs !== total || indexedCalculations !== total) { ctx.abort(fail('CORRUPT', 'Some saved calculations have invalid or missing links. Nothing was repaired or deleted.')); return; }
      if (total > Model.MAX_TOTAL_ROWS) { ctx.abort(fail('LIMIT', 'The calculation database exceeds its supported history limit.')); return; }
      const result = Model.assemble(rows, jobId); if (!result.ok) { ctx.abort(result); return; }
      done({ ok: true, calculations: result.calculations, rows, total });
    }
    ctx.request(store.count(), value => { total = value; check(); });
    ctx.request(store.index('byJobId').count(), value => { indexedJobs = value; check(); });
    ctx.request(store.index('byCalculationId').count(), value => { indexedCalculations = value; check(); });
    ctx.request(store.index('byJobId').openCursor(jobId), cursor => {
      if (!cursor) { check(); return; }
      if (rows.length >= Model.MAX_JOB_ROWS) { ctx.abort(fail('LIMIT', 'This job exceeds the calculation history limit; no partial list was returned.')); return; }
      const value = cursor.value;
      if (!value || value.revisionId !== cursor.primaryKey || value.jobId !== cursor.key) { ctx.abort(fail('CORRUPT', 'Calculation storage key does not match the record.')); return; }
      rows.push(value); cursor.continue();
    });
  }
  /** The job must exist in its original store and its head must be the revision the user was shown. */
  async function verifyJob(jobId, expectedJobRevisionId) {
    try {
      if (typeof opts.readJob !== 'function') return fail('UNAVAILABLE', 'The target job cannot be verified. Nothing was saved.');
      const result = await opts.readJob(jobId);
      if (!result || !result.ok || !result.job) return fail('JOB_UNAVAILABLE', 'The target job is missing, unreadable or unavailable. The calculation was not saved.');
      const head = Job.readHead(result.job.head), revision = Job.readRevision(result.job.revision);
      if (!head.ok || !revision.ok || head.head.jobId !== jobId || revision.revision.jobId !== jobId || head.head.currentRevisionId !== revision.revision.revisionId || head.head.revisionNumber !== revision.revision.revisionNumber) return fail('JOB_UNAVAILABLE', 'The target job has inconsistent metadata. The calculation was not saved.');
      if (revision.revision.revisionId !== expectedJobRevisionId) return fail('JOB_CHANGED', 'The target job changed since it was shown. Check the job and save again. Nothing was saved.', { currentJobRevisionId: revision.revision.revisionId });
      return { ok: true, revisionId: revision.revision.revisionId };
    } catch (_) { return fail('JOB_UNAVAILABLE', 'The target job could not be read. The calculation was not saved.'); }
  }
  function randomId(prefix) {
    if (!opts.crypto || typeof opts.crypto.getRandomValues !== 'function') throw new Error('No secure randomness');
    const bytes = new Uint8Array(16); opts.crypto.getRandomValues(bytes); return prefix + Array.from(bytes, x => x.toString(16).padStart(2, '0')).join('');
  }
  async function save(request) {
    try {
      if (!Model.safeData(request).ok || !exactKeys(request, REQUEST_KEYS)) return fail('VALIDATION', 'A calculation save needs exactly: ' + REQUEST_KEYS.join(', ') + '.');
      const jobId = request.jobId, expected = request.expectedJobRevisionId;
      if (!validJob(jobId) || typeof expected !== 'string' || !Model.JOB_REV_ID.test(expected)) return fail('VALIDATION', 'A saved job and the job version that was shown are required. No job is chosen automatically.');
      let parent = null;
      if (request.parent !== null) {
        if (!exactKeys(request.parent, ['calculationId', 'expectedRevisionId']) || typeof request.parent.calculationId !== 'string' || !Model.ID.test(request.parent.calculationId) || typeof request.parent.expectedRevisionId !== 'string' || !Model.REV_ID.test(request.parent.expectedRevisionId)) return fail('VALIDATION', 'Invalid link to the saved calculation being continued.');
        parent = { calculationId: request.parent.calculationId, expectedRevisionId: request.parent.expectedRevisionId };
      }
      // The engine runs again here, and an independent normalized copy is captured before the first await.
      const prepared = Model.prepare({ origin: request.origin, label: request.label, toolId: request.toolId, input: request.input, result: request.result });
      if (!prepared.ok) return prepared;
      const parts = prepared.parts;
      let calculationId = parent ? parent.calculationId : randomId('calc1_'), revisionId = randomId('crev1_');
      const job = await verifyJob(jobId, expected); if (!job.ok) return job;
      const opened = await open(); if (!opened.ok) return opened;
      for (let attempt = 0; attempt < 5; attempt++) {
        if (attempt) { calculationId = parent ? parent.calculationId : randomId('calc1_'); revisionId = randomId('crev1_'); }
        const savedAt = typeof opts.now === 'function' ? opts.now() : new Date().toISOString();
        const result = await transaction(opened.db, 'readwrite', (store, ctx) => {
          load(store, ctx, jobId, ledger => {
            let made;
            if (parent) {
              const entry = ledger.calculations.find(c => c.current.calculationId === calculationId);
              if (!entry) { ctx.abort(fail('NOT_FOUND', 'The saved calculation being continued is not part of this job. Nothing was saved.')); return; }
              if (entry.current.revisionId !== parent.expectedRevisionId) { ctx.abort(fail('CONFLICT', 'This calculation got a newer version in another window. Reopen it and save again. Nothing was saved.', { currentRevisionId: entry.current.revisionId })); return; }
              made = Model.build(parts, { revisionId, jobRevisionId: job.revisionId, savedAt }, entry.current);
              if (made.ok && made.unchanged) { ctx.finish({ ok: true, revision: made.revision, duplicate: true }); return; }
            } else {
              // The same result saved twice (double press, retry after a lost answer, reload) finds the stored one.
              const twin = ledger.calculations.find(c => Model.sameContent(c.current, parts));
              if (twin) { ctx.finish({ ok: true, revision: twin.current, duplicate: true }); return; }
              if (ledger.calculations.length >= Model.MAX_CALCULATIONS) { ctx.abort(fail('LIMIT', 'This job has reached the saved-calculation limit. Nothing was saved.')); return; }
              made = Model.build(parts, { calculationId, revisionId, jobId, jobRevisionId: job.revisionId, savedAt }, null);
            }
            if (!made.ok) { ctx.abort(made); return; }
            if (ledger.total >= Model.MAX_TOTAL_ROWS || ledger.rows.length >= Model.MAX_JOB_ROWS) { ctx.abort(fail('LIMIT', 'Calculation history limit reached. No new version was saved.')); return; }
            function commit() { ctx.request(store.add(made.revision), () => {}); ctx.finish({ ok: true, revision: made.revision, duplicate: false }); }
            // The chain identity is checked across ALL jobs: a row of another job can never be adopted or extended.
            let count = 0;
            ctx.request(store.index('byCalculationId').openCursor(calculationId), cursor => {
              if (!cursor) { if (count !== made.revision.revisionNumber - 1) ctx.abort(fail(parent ? 'CORRUPT' : 'COLLISION', parent ? 'Calculation history identity is inconsistent.' : 'Calculation ID already exists.')); else commit(); return; }
              if (++count > Model.MAX_REVISIONS || cursor.value.jobId !== jobId) { ctx.abort(fail(parent ? 'CORRUPT' : 'COLLISION', 'A calculation ID is shared across incompatible job histories.')); return; }
              cursor.continue();
            });
          });
        });
        if (result.code !== 'COLLISION') return result;
      }
      return fail('COLLISION', 'Could not obtain a unique calculation ID after five attempts. No existing data was overwritten.');
    } catch (_) { return fail('UNAVAILABLE', 'The calculation save could not start. Verify secure randomness and storage availability. Nothing was saved.'); }
  }
  async function list(jobId) {
    if (!validJob(jobId)) return fail('VALIDATION', 'Valid job ID required.');
    const opened = await open(); if (!opened.ok) return opened;
    return transaction(opened.db, 'readonly', (store, ctx) => load(store, ctx, jobId, ledger => ctx.finish({ ok: true, calculations: ledger.calculations })));
  }
  async function read(jobId, calculationId) {
    if (typeof calculationId !== 'string' || !Model.ID.test(calculationId)) return fail('VALIDATION', 'Valid calculation ID required.');
    const result = await list(jobId); if (!result.ok) return result;
    const entry = result.calculations.find(c => c.current.calculationId === calculationId);
    return entry ? { ok: true, ...entry } : fail('NOT_FOUND', 'This saved calculation is not available for the selected job.');
  }
  return { save, list, read, close };
}
module.exports = { DB_NAME, DB_VERSION, STORE, REQUEST_KEYS, createCalculationStore };
