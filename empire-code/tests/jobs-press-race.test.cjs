'use strict';
// jobs-workflow-press-race-fix-1 — review finding P1: the disclosure a Send is judged by is the “Job context” preview as it stood
// at the PRESS. Before the fix a preview refresh could repaint that baseline while the Send waited for the conversation lock and
// read the job, and the Send then went with content that was first drawn after the press (ui.js jobContextRefresh /
// jobContextAtSend / sendMessage).
//
// Real here: the page scripts (ui.js, workspace-host.js, …) in the existing VM harness, the page's own handlers (the submit
// listener of #composer, the Ctrl+Enter listener of #input, #cancel, #job-refresh = hostRefresh, the window 'message' listener
// for the frame's ready message), the job-card store, the calculation store and the job-context builder on the simulated
// IndexedDB. Fixture: the bridge object host-core.js provides in the tools frame and the scripted /api/assist answers.
//
// FAULT INJECTION — test fixture only, nothing of it exists in the product. The orders that matter cannot be reached by an
// ordinary run (the window is a few milliseconds wide), so they are FORCED with three controllable deferred operations:
//   lockGate(p)  ONE grant of the page's conversation lock is held: the Send stays between its synchronous press and its
//                first continuation until the test grants (or refuses) the lock;
//   hold(e,p)    every ecHostBridge.jobContext answer is held until the test lets exactly that one go;
//   readGate(p)  ONE ecHostBridge.read answer (the job read of a Send) is held.
// No sleep decides an order: every step waits for a named condition or releases a named operation. This is not user execution,
// not a browser and not device evidence; it does not replace the native scenarios.
// Synthetic data only. Authored for coordinator execution; no run is claimed. Run: node --test tests/jobs-press-race.test.cjs
const test=require('node:test'),assert=require('node:assert/strict');
const {webcrypto}=require('node:crypto');
const H=require('./stage2-harness.cjs'),T=require('../core/src/calc/conversationTools.js');
const CS=require('../core/src/jobs/jobCalculationStore.js'),JC=require('../core/src/jobs/jobChatContext.js'),Material=require('../core/src/jobs/jobMaterial.js');
const {createJobStore}=require('../core/src/jobs/jobCardStore.js');
const {makeIndexedDb,deterministicCrypto}=require('../core/test/helpers/jobIndexedDb.js');
const TOKEN='ef'.repeat(32),T0='2020-01-15T09:00:00.000Z',T1='2026-11-01T10:00:00.000Z',ORIGIN='https://pilot.example',LOCK='empire-code-conversation-host-v1';
const id=(p,n)=>p+n.toString(16).padStart(32,'0'),own=x=>JSON.parse(JSON.stringify(x));
const json=(body,status=200)=>({ok:status>=200&&status<300,status,json:async()=>body});
// Waits for a named condition; the time limit only turns a condition that is never reached into a failure.
const until=async(check,ms=4000)=>{const end=Date.now()+ms;for(;;){if(check())return;if(Date.now()>end)throw Error('condition not reached');await H.settle(2);}};
const idle=p=>until(()=>!p.run('busy')&&!p.run('audioBusy')&&!p.run('handoffBusy'));
const made=r=>{assert.equal(r.ok,true,JSON.stringify(r).slice(0,400));return r.revision;};

// --- Fixtures (the same shapes as tests/jobs-review-fix-chat.test.cjs) ----------------------------------------------------------
function env(){const dbs={};return {dbs,indexedDB:{open(name,version){if(!dbs[name])dbs[name]=makeIndexedDb(name);return dbs[name].indexedDB.open(name,version);}}};}
async function seedJob(e,title,start){const s=createJobStore(e.indexedDB,{crypto:deterministicCrypto(start),now:()=>T0}),r=await s.create({title,address:'',notes:'First visit — panel A.'},[]);s.close();assert.equal(r.ok,true,JSON.stringify(r));return r.job;}
const material=(job,n,label)=>made(Material.createInitial({label,specification:'TEST',quantityText:String(10+n),unit:'ft',status:'needed',location:'',supplier:'',notes:''},{materialId:id('mat1_',n),revisionId:id('trev1_',n),jobId:job.head.jobId,jobRevisionId:job.head.currentRevisionId,savedAt:T1}));
// What host-core.js builds for ecHostBridge.jobContext, from the real stores and the material journal the test controls.
async function contextOf(e,ctl,jobId){
 const r=await e.read(jobId);if(!r.ok)return {ok:false,code:'JOB_UNAVAILABLE',problems:['fixture']};
 const listed=await e.calcs().list(jobId);if(!listed.ok)return {ok:false,code:'UNAVAILABLE',problems:['fixture']};
 const built=JC.build({job:{head:r.job.head,revision:r.job.revision},materials:ctl.materials[jobId]||[],measurements:[],calculations:listed.calculations.map(c=>c.current),photoCount:0});
 return built.ok?{ok:true,context:own(built.context),preview:JC.preview(built.context)}:built;
}
function bridge(e,ctl){
 e.read=async jobId=>{const s=createJobStore(e.indexedDB,{}),r=await s.read(jobId);s.close();return r;};
 e.calcs=()=>e.calc||(e.calc=CS.createCalculationStore(e.indexedDB,{crypto:webcrypto,readJob:e.read}));
 return {
  // readHold (readGate below): the next job read of the page waits for the test. One-shot.
  read:async jobId=>{ctl.jobReads.push(jobId);const g=ctl.readHold;if(g){ctl.readHold=null;g.reached();await g.wait;}return e.read(jobId);},
  calculations:async jobId=>e.calcs().list(jobId),
  jobContext:async jobId=>{ctl.contexts.push(jobId);return ctl.context?ctl.context(jobId):contextOf(e,ctl,jobId);}};
}
function server(script,seen){
 return (url,init)=>{
  if(url==='/api/session')return json({build:'PRIVATE-PILOT-5',model:'model-x',speechModel:'speech-x',online:true,prototype:true,remainingRequests:60,token:TOKEN,reason:null});
  if(url!=='/api/assist')throw Error('unexpected request '+url);
  const body=JSON.parse(init.body);seen.push(body);const next=script.shift();if(!next)throw Error('unexpected extra /api/assist request');return next(body);
 };
}
const clarify=body=>json(H.assistAnswer(body,{domain:'clarification',reply:'Zapis do roboty wymaga przeglądu i potwierdzenia przyciskiem.',assistant:{clarification:{reason:'approval_request',topic:null,modelQuestionUsed:false}}}));
async function open(e,jobs,script){
 const seen=[],ctl={contexts:[],jobReads:[],materials:{},context:null,readHold:null};
 const p=await H.load({jobs:jobs.map(j=>({head:j.head,revision:j.revision})),bridge:bridge(e,ctl),frame:{EC:{conversationTools:T}},api:server(script,seen)});
 return Object.assign(p,{seen,ctl});
}
const pick=async(p,job)=>{p.els['job-target'].value=job.head.jobId;await p.els['job-target'].onchange();await H.settle();};
const box=p=>p.els['job-context-preview'],state=p=>box(p).dataset.contextState,shown=p=>box(p).dataset.contextJson,said=p=>p.els['job-context-status'].textContent;
// The chat, the job and the state the preview on screen was drawn for, read from the page itself.
const key=p=>p.run("jobContextShown?jobContextShown.context+'|'+(jobContextShown.jobId||'')+'|'+jobContextShown.state:''");

// --- The page's own handlers ----------------------------------------------------------------------------------------------------
// The press: the submit listener of #composer, called and NOT awaited. When this returns, everything the product does in the task
// of the press has run and the Send stands at its first asynchronous step.
const press=p=>{p.els.composer.listeners.submit({preventDefault(){}});};
// The same press through the keyboard shortcut (the keydown listener of #input).
const pressKeys=p=>{p.els.input.listeners.keydown({key:'Enter',ctrlKey:true,metaKey:false,preventDefault(){}});};
// The Refresh button of the job panel (hostRefresh). Resolved = the job list answered and the preview refresh was asked for.
const refreshButton=p=>p.els['job-refresh'].onclick();
// The ready message of the tools frame, delivered to the page's window 'message' listener (it starts hostRefresh as well).
const frameReady=p=>p.fire('message',{origin:ORIGIN,source:p.els['core-frame'].contentWindow,data:{type:'empire-workspace-ready'}});

// --- Fault injection (see the head of this file) --------------------------------------------------------------------------------
// Holds the next grant of the conversation lock, once. Every other lock request, before and after, is answered as usual.
function lockGate(p){
 const locks=p.navigator.locks,real=locks.request,g={taken:false,grant:null,refuse:null};
 locks.request=(name,opts,fn)=>{
  if(name!==LOCK)return real(name,opts,fn);
  locks.request=real;g.taken=true;
  return new Promise((done,fail)=>{
   g.grant=async()=>{Promise.resolve().then(()=>fn()).then(done,fail);await H.settle(2);};
   g.refuse=async error=>{fail(error);await H.settle(2);};
  });
 };
 return g;
}
// Holds every job-context read of the page. waiting[i] = {jobId,released,go}; go() hands the answer built from the stores AS THEY
// ARE THEN to the page and returns it once the page has dealt with it. pending() = the reads not let go yet.
function hold(e,p){
 const waiting=[];
 p.ctl.context=jobId=>new Promise(done=>{const w={jobId,released:false,go:async()=>{w.released=true;const r=await contextOf(e,p.ctl,jobId);done(r);await H.settle(2);return r;}};waiting.push(w);});
 return {waiting,pending:()=>waiting.filter(w=>!w.released),free(){p.ctl.context=null;}};
}
// Lets every held job-context read go, also the ones asked for meanwhile. Returns how many there were.
const flush=async h=>{let n=0;for(;;){const w=h.pending()[0];if(!w)return n;await w.go();n++;}};
// Holds the next job read (ecHostBridge.read) of the page, once.
function readGate(p){
 const g={reached:false,release:null};let openIt;const wait=new Promise(r=>{openIt=r;});
 p.ctl.readHold={wait,reached(){g.reached=true;}};
 g.release=async()=>{openIt();await H.settle(2);};
 return g;
}

// --- Shared expectations --------------------------------------------------------------------------------------------------------
const CHANGED_MATERIALS=/^The job data read at Send is not what this preview showed \(changed: [^)]*materials[^)]*\)\. The preview now shows the current data\. Nothing was sent\. Check it and press Send again\.$/;
const NOT_SHOWN=/^The job data read at Send is not what this preview showed \(no job data was shown before\)\. The preview now shows the current data\. Nothing was sent\. Check it and press Send again\.$/;
const STOP_STATUS=/^Nothing was sent: the job data read at Send is not what “Job context” showed\. .*Your text is kept\.$/;
// What every Send that did not go must leave behind: no request at all, the text, a composer that can be used again, and no
// Send that still owns the preview.
function usable(p,text,requests){
 assert.equal(p.seen.length,requests,'no /api/assist request reached the server');assert.equal(p.count('/api/assist'),requests,'and none was attempted');
 assert.equal(p.els.input.value,text,'the text is kept');
 assert.equal(p.run('busy'),false,'not busy');assert.equal(p.run('controller===null'),true,'no request controller is left');
 assert.equal(p.run('jobContextFlight===null'),true,'no Send owns the preview any more');
 assert.equal(p.els.send.disabled,false,'Send can be pressed again');assert.equal(p.els.input.disabled,false);assert.equal(p.els.cancel.hidden,true);
}
// A page with the chat of one job open, its preview showing ONE material, and `text` typed. → {e,job,J,p,script,chat,shownA}
async function start(text){
 const e=env(),job=await seedJob(e,'Panel upgrade',1),J=job.head.jobId,script=[];
 const p=await open(e,[job],script);
 p.ctl.materials[J]=[material(job,1,'EMT 3/4 — kuchnia')];
 await pick(p,job);await idle(p);assert.equal(p.run('workspaceMeta.targetJobId'),J);
 await until(()=>state(p)==='preview');await H.settle();
 const chat=p.active(),shownA=shown(p);
 assert.equal(key(p),chat+'|'+J+'|preview');assert.equal(JSON.parse(shownA).materials.total,1);assert.ok(p.text('job-context-body').includes('EMT 3/4 — kuchnia'));
 await p.type(text);assert.equal(p.seen.length,0);
 return {e,job,J,p,script,chat,shownA};
}

test('P1 a refresh that is still reading at the press: its answer, arriving while the Send waits for the lock, is not drawn; the Send is judged by the preview of the press, sends nothing, shows the current data with the changed explanation and keeps the text; the next press sends exactly what is shown',async()=>{
 const TEXT='what is on this job?',{e,job,J,p,script,chat,shownA}=await start(TEXT);
 // The job changes elsewhere (another tab). The page's own Refresh starts the read R; R is held.
 p.ctl.materials[J].push(material(job,2,'MC 12/2 — other tab'));
 const h=hold(e,p);await refreshButton(p);
 assert.equal(h.pending().length,1,'R is reading');assert.equal(key(p),chat+'|'+J+'|preview');assert.equal(shown(p),shownA,'the same chat and job keep what they show while R reads');
 // The press, with the grant of the lock held: the Send stands between its press and its first continuation.
 const lock=lockGate(p);press(p);
 assert.equal(lock.taken,true,'the Send is waiting for the conversation lock');assert.equal(p.run('busy'),true);
 // R answers inside that window, with the newer data.
 const late=await h.pending()[0].go();
 assert.equal(late.ok,true);assert.equal(late.context.materials.total,2,'R really carried the newer data');
 assert.equal(key(p),chat+'|'+J+'|preview','the preview is still the one of the press');assert.equal(shown(p),shownA,'the answer of a refresh that was reading at the press is not drawn');
 assert.equal(p.text('job-context-body').includes('MC 12/2'),false);
 // The Send goes on: lock, job read, then its own one context read.
 await lock.grant();await until(()=>h.pending().length===1);
 assert.equal(shown(p),shownA,'still the press baseline while the Send reads');assert.equal(p.seen.length,0);
 await h.pending()[0].go();h.free();await idle(p);
 usable(p,TEXT,0);
 assert.equal(key(p),chat+'|'+J+'|changed');assert.equal(box(p).open,true);assert.match(said(p),CHANGED_MATERIALS);
 assert.equal(p.els.status.className,'error');assert.match(p.els.status.textContent,STOP_STATUS);
 const now=shown(p);assert.equal(JSON.parse(now).materials.total,2);assert.ok(p.text('job-context-body').includes('MC 12/2 — other tab'),'the current data is shown');
 await H.settle();assert.equal(p.seen.length,0,'and nothing goes without another press');
 // The separate, explicit second press: one request with exactly the object that is shown.
 script.push(clarify);await p.submit();await idle(p);
 assert.equal(p.seen.length,1);assert.equal(p.seen[0].text,TEXT);assert.equal(p.seen[0].assistant.job.jobId,J);
 assert.deepEqual(p.seen[0].assistant.jobContext,JSON.parse(now),'sent = shown at that press');assert.equal(p.els.input.value,'','the reply was applied');
 await until(()=>key(p)===chat+'|'+J+'|preview');assert.equal(shown(p),now);assert.equal(p.run('jobContextFlight===null'),true);
});

test('P1 refreshes that START after the press — while the Send waits for the lock, reads the job and reads the context — do not repaint the baseline; the stopped Send keeps its explanation against a late refresh until the data really differs again',async()=>{
 const TEXT='and the materials?',{e,job,J,p,script,chat,shownA}=await start(TEXT);
 p.ctl.materials[J].push(material(job,2,'MC 12/2 — other tab'));      // changed elsewhere; nothing refreshed the preview yet
 const same=when=>{assert.equal(key(p),chat+'|'+J+'|preview',when);assert.equal(shown(p),shownA,when);assert.equal(p.text('job-context-body').includes('MC 12/2'),false,when);assert.equal(p.seen.length,0,when);};
 const h=hold(e,p),lock=lockGate(p);press(p);
 assert.equal(lock.taken,true);assert.equal(p.run('busy'),true);
 // (1) While the Send waits for the lock the tools frame reports ready: hostRefresh, and with it the preview refresh. Whatever
 // read it started is answered at once.
 await frameReady(p);await flush(h);same('refresh started while the Send waited for the lock');
 // (2) While the Send reads the job: the Refresh button.
 const jobReads=p.ctl.jobReads.length,jr=readGate(p);await lock.grant();await until(()=>jr.reached);
 assert.deepEqual(p.ctl.jobReads.slice(jobReads),[J],'the held read is the job read of this Send');
 await refreshButton(p);await flush(h);same('refresh started while the Send read the job');
 // (3) While the Send reads the context: the Refresh button again. The Send's own read answers first, the rest afterwards.
 await jr.release();await until(()=>h.pending().length===1);const sendRead=h.pending()[0];
 await refreshButton(p);same('refresh started while the Send read the context');
 await sendRead.go();await idle(p);
 usable(p,TEXT,0);
 assert.equal(key(p),chat+'|'+J+'|changed');assert.equal(box(p).open,true);assert.equal(p.els.status.className,'error');assert.match(p.els.status.textContent,STOP_STATUS);
 const explained=said(p),now=shown(p);assert.match(explained,CHANGED_MATERIALS);assert.equal(JSON.parse(now).materials.total,2);
 const stays=why=>{assert.equal(key(p),chat+'|'+J+'|changed',why);assert.equal(said(p),explained,why);assert.equal(shown(p),now,why);assert.equal(box(p).open,true,why);};
 await flush(h);stays('a refresh asked for during the stopped Send does not replace its explanation');
 // (4) Refreshes after the stop. Nothing holds the preview any more — they do read — and the unchanged data leaves the explanation.
 await refreshButton(p);assert.equal(h.pending().length,1,'after the stop a refresh reads again: no Send owns the preview');
 await flush(h);stays('a late refresh with the same data keeps the explanation');
 await frameReady(p);await flush(h);stays('and so does the frame-ready refresh');
 usable(p,TEXT,0);
 // (5) The data really differs again: the newer data is drawn as an ordinary preview.
 p.ctl.materials[J].push(material(job,3,'Ground rod — later'));
 await refreshButton(p);await flush(h);h.free();
 assert.equal(key(p),chat+'|'+J+'|preview');assert.equal(JSON.parse(shown(p)).materials.total,3);assert.match(said(p),/^Preview only — nothing was sent\./);
 usable(p,TEXT,0);
 const next=shown(p);script.push(clarify);await p.submit();await idle(p);
 assert.equal(p.seen.length,1,'one request for the explicit next press');assert.equal(p.seen[0].text,TEXT);assert.deepEqual(p.seen[0].assistant.jobContext,JSON.parse(next),'sent = shown at that press');
});

test('P1 a press while the preview is still loading (Ctrl+Enter): the answer of that first read, arriving after the press, is not drawn and not sent behind it; the content is shown first as “no job data was shown before”, the text stays, and only the next press sends it',async()=>{
 const e=env(),job=await seedJob(e,'Panel upgrade',1),J=job.head.jobId,script=[],TEXT='first message of this job';
 const p=await open(e,[job],script);
 p.ctl.materials[J]=[material(job,1,'EMT 3/4 — kuchnia')];
 // The job is selected; the first read of its preview is held: state 'loading', nothing rendered.
 const h=hold(e,p);await pick(p,job);await idle(p);
 const chat=p.active();assert.equal(p.run('workspaceMeta.targetJobId'),J);
 assert.equal(h.pending().length,1,'the preview of the job is being read');assert.equal(key(p),chat+'|'+J+'|loading');assert.equal(shown(p),'null');
 assert.match(said(p),/^Reading the job data of this chat on this device\. Job content is sent only after it has been shown here\.$/);
 await p.type(TEXT);assert.equal(p.els.send.disabled,false,'Send is available while the preview loads');
 const lock=lockGate(p);pressKeys(p);
 assert.equal(lock.taken,true,'Ctrl+Enter started the same Send');assert.equal(p.run('busy'),true);
 const first=await h.pending()[0].go();
 assert.equal(first.ok,true);assert.equal(first.context.materials.total,1,'the first read really carried the job content');
 assert.equal(key(p),chat+'|'+J+'|loading','content that was not shown at the press is not drawn under the Send');assert.equal(shown(p),'null');assert.equal(p.text('job-context-body').includes('EMT 3/4'),false);
 await lock.grant();await until(()=>h.pending().length===1);await h.pending()[0].go();h.free();await idle(p);
 usable(p,TEXT,0);
 assert.equal(key(p),chat+'|'+J+'|changed');assert.equal(box(p).open,true);assert.match(said(p),NOT_SHOWN);
 assert.equal(p.els.status.className,'error');assert.match(p.els.status.textContent,STOP_STATUS);
 const now=shown(p);assert.equal(JSON.parse(now).jobId,J);assert.ok(p.text('job-context-body').includes('EMT 3/4 — kuchnia'),'the content is shown first');
 script.push(clarify);await p.submit();await idle(p);
 assert.equal(p.seen.length,1);assert.equal(p.seen[0].text,TEXT);assert.deepEqual(p.seen[0].assistant.jobContext,JSON.parse(now),'only the next press sends it, exactly as shown');
});

test('P1 recovery: a Send cancelled while it waits for the lock, one cancelled while it reads the context and one whose lock is refused send nothing, decide nothing, leave no busy state and no Send owning the preview, and end with a freshly read preview; the next Send works',async()=>{
 const TEXT='text kept through every refusal',{e,job,J,p,script,chat,shownA}=await start(TEXT);
 // (1) Cancel while the Send waits for the lock.
 p.ctl.materials[J].push(material(job,2,'MC 12/2 — other tab'));
 let h=hold(e,p),lock=lockGate(p);press(p);assert.equal(lock.taken,true);
 await refreshButton(p);await flush(h);assert.equal(shown(p),shownA,'held for the live Send');
 p.els.cancel.onclick();
 assert.equal(p.run('busy'),false);assert.match(p.els.status.textContent,/^Cancelled\./);assert.equal(p.els.input.value,TEXT);
 // A cancelled Send holds nothing, although it has not unwound yet: a refresh asked for now reads and draws.
 await refreshButton(p);assert.equal(h.pending().length,1,'the preview is read again as soon as the Send is cancelled');
 await flush(h);assert.equal(key(p),chat+'|'+J+'|preview');assert.equal(JSON.parse(shown(p)).materials.total,2);
 // The cancelled Send unwinds: it sends nothing and asks for the preview once more.
 await lock.grant();await until(()=>h.pending().length===1);await flush(h);h.free();
 usable(p,TEXT,0);assert.equal(key(p),chat+'|'+J+'|preview');assert.equal(JSON.parse(shown(p)).materials.total,2);
 // (2) Cancel while the Send reads the context. Its answer arrives for a Send that no longer exists: neither 'sent' nor 'changed'.
 p.ctl.materials[J].push(material(job,3,'Ground rod — later'));
 const before=shown(p);h=hold(e,p);press(p);await until(()=>h.pending().length===1);
 const sendRead=h.pending()[0];p.els.cancel.onclick();
 const answer=await sendRead.go();assert.equal(answer.context.materials.total,3);
 assert.equal(key(p),chat+'|'+J+'|preview','a cancelled Send decides and draws nothing');assert.equal(shown(p),before);assert.equal(p.seen.length,0);
 await until(()=>h.pending().length===1);await flush(h);h.free();await idle(p);
 usable(p,TEXT,0);assert.equal(key(p),chat+'|'+J+'|preview');assert.equal(JSON.parse(shown(p)).materials.total,3,'the preview was read again after the cancelled Send');
 // (3) The lock is refused (an error before the decision).
 p.ctl.materials[J].push(material(job,4,'Bushing — later'));
 const shown3=shown(p);h=hold(e,p);lock=lockGate(p);press(p);assert.equal(lock.taken,true);
 await lock.refuse(Error('The required save lock is unavailable.'));
 await until(()=>h.pending().length===1);assert.equal(shown(p),shown3,'until that read answers, the preview of the press stays');
 await flush(h);h.free();await idle(p);
 usable(p,TEXT,0);assert.equal(p.els.status.className,'error');assert.equal(p.els.status.textContent,'The required save lock is unavailable.');
 assert.equal(key(p),chat+'|'+J+'|preview');assert.equal(JSON.parse(shown(p)).materials.total,4,'a failed Send ends with a freshly read preview');
 // The composer works: the next Send is one request with what is shown.
 const now=shown(p);script.push(clarify);await p.submit();await idle(p);
 assert.equal(p.seen.length,1);assert.equal(p.seen[0].text,TEXT);assert.deepEqual(p.seen[0].assistant.jobContext,JSON.parse(now));assert.equal(p.els.input.value,'');
});

test('P1 no false stop and the sent snapshot is unchanged: unchanged job data with a refresh still reading at the press is ONE request with the shown object; during the flight a refresh does not replace the sent snapshot; afterwards the live preview returns',async()=>{
 const TEXT='what is on this job?',{e,job,J,p,script,chat,shownA}=await start(TEXT);
 const h=hold(e,p);await refreshButton(p);assert.equal(h.pending().length,1,'a refresh is reading at the press');
 const lock=lockGate(p);press(p);assert.equal(lock.taken,true);
 await h.pending()[0].go();assert.equal(shown(p),shownA);
 let during=null;
 script.push(async body=>{
  // In flight: a material is added and the tools frame reports ready.
  p.ctl.materials[J].push(material(job,2,'MC 12/2 — added in flight'));
  await frameReady(p);await flush(h);
  during={key:key(p),json:shown(p),added:p.text('job-context-body').includes('added in flight'),owned:p.run('!!jobContextFlight')};
  return clarify(body);
 });
 await lock.grant();await until(()=>h.pending().length===1);await h.pending()[0].go();
 await until(()=>during!==null);await idle(p);
 assert.equal(p.seen.length,1,'one request: unchanged data is not stopped');assert.equal(p.seen[0].text,TEXT);
 assert.deepEqual(p.seen[0].assistant.jobContext,JSON.parse(shownA),'sent = shown at the press');
 assert.deepEqual(during,{key:chat+'|'+J+'|sent',json:shownA,added:false,owned:true},'the snapshot of the request stays bound and visible during the flight');
 assert.equal(p.els.input.value,'','the reply was applied');assert.ok(!/Nothing was sent/.test(p.els.status.textContent),p.els.status.textContent);
 await until(()=>h.pending().length===1);await flush(h);h.free();
 assert.equal(key(p),chat+'|'+J+'|preview');assert.equal(JSON.parse(shown(p)).materials.total,2,'afterwards the live preview shows the newer material');
 assert.equal(p.run('jobContextFlight===null'),true);assert.equal(p.run('busy'),false);
});

test('P1 source: the press record is taken synchronously as the first statement of the try of sendMessage, before its first asynchronous step; the Send-time decision reads that record and never the screen object; every caller enters through sendMessage()',()=>{
 const ui=H.read('ui.js'),count=re=>(ui.match(re)||[]).length;
 assert.equal(count(/\nfunction jobContextPress\(owner\)\{\n/g),1,'one definition, not an async function');
 assert.equal(count(/\bjobContextPress\(/g),2,'the definition and ONE call');
 const pressFn=/\nfunction jobContextPress\(owner\)\{\n([\s\S]*?)\n\}\n/.exec(ui);assert.ok(pressFn);
 assert.ok(!/\bawait\b|\bthen\(|setTimeout|queueMicrotask/.test(pressFn[1]),'nothing in it is deferred');
 assert.ok(pressFn[1].includes('++jobContextSeq;jobContextFlight={context:activeContextId,owner,shown:jobContextShown};'),'it drops the answers still on their way and records the Send with what the preview shows now');
 const send=/\nasync function sendMessage\(\)\{\n([\s\S]*?)\n\}\n/.exec(ui);assert.ok(send,'sendMessage is a top-level function');
 const body=send[1],busyAt=body.indexOf('busy=true;'),at=body.indexOf('  jobContextPress(myseq);\n'),first=body.search(/\bawait\b/);
 assert.ok(busyAt>0&&at>busyAt,'after every refusing guard, with the Send marked busy');
 assert.ok(first>at,'before the first asynchronous step of the Send');assert.ok(body.slice(first).startsWith('await hostExclusive('),'which is the request for the conversation lock');
 assert.match(body,/\n try\{\n(?:  \/\/[^\n]*\n)*  jobContextPress\(myseq\);\n/,'the first statement of the try whose finally releases the preview');
 assert.equal((body.match(/\n finally\{if\(jobContextFlight&&jobContextFlight\.owner===myseq\)\{jobContextFlight=null;jobContextRefresh\(\);\}/g)||[]).length,1,'that finally: only the Send that owns the preview gives it back and asks for it again');
 const atSend=/\nasync function jobContextAtSend\(snapshot,owner\)\{\n([\s\S]*?)\n\}\n/.exec(ui);assert.ok(atSend);
 assert.ok(!/\bjobContextShown\b/.test(atSend[1]),'the decision never reads what is on screen at that later moment');
 assert.ok(!/jobContextSeq/.test(atSend[1]),'and the answers still on their way were already dropped at the press');
 assert.ok(atSend[1].includes("const base=flight.shown,was=base&&base.context===context&&base.jobId===jobId?base.text:'',now=c?JSON.stringify(c):'';"),'it compares the data read at Send with the copy held at the press, for exactly this chat and job');
 assert.ok(atSend[1].includes('if(!flight||flight.owner!==owner||owner!==seq)return {ok:false,gone:true};'),'a Send that no longer owns the preview decides nothing');
 assert.equal((atSend[1].match(/\bawait\b/g)||[]).length,1,'one read');
 assert.ok(ui.includes('flying=()=>!!jobContextFlight&&jobContextFlight.context===context&&jobContextFlight.owner===seq;'),'the refresh yields only to a live Send of this chat');
 for(const caller of ["$('composer').addEventListener('submit',e=>{e.preventDefault();sendMessage();});","if(e.key==='Enter'&&(e.metaKey||e.ctrlKey)){e.preventDefault();sendMessage();}",'const sent=seq,sending=sendMessage();'])assert.ok(ui.includes(caller),'caller: '+caller);
});
