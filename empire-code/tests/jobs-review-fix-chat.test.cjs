'use strict';
// jobs-workflow-review-fix-1 — the Chat page (ui.js + workspace-host.js) in the existing VM harness: review findings F2 (conflict
// recovery of a Chat save), F3 (the disclosed job context is the sent one), F5 (the #assist-save-job flow, Continue refusals)
// and F7 (the optional name). Real: the page scripts, the calculator registry, the job-card store, the calculation model and
// store on the simulated IndexedDB, the job-context builder. Fixture: the bridge object that host-core.js provides in the tools
// frame (backed by those real stores) and the scripted /api/assist answers. No browser, no network, no provider.
// Synthetic data only. Authored for coordinator execution; no run is claimed.
const test=require('node:test'),assert=require('node:assert/strict');
const {webcrypto}=require('node:crypto');
const H=require('./stage2-harness.cjs'),T=require('../core/src/calc/conversationTools.js');
const C=require('../core/src/jobs/jobCalculation.js'),CS=require('../core/src/jobs/jobCalculationStore.js'),JC=require('../core/src/jobs/jobChatContext.js');
const Material=require('../core/src/jobs/jobMaterial.js'),Measurement=require('../core/src/jobs/jobMeasurement.js');
const {createJobStore}=require('../core/src/jobs/jobCardStore.js');
const {makeIndexedDb,deterministicCrypto}=require('../core/test/helpers/jobIndexedDb.js');
const TOKEN='ef'.repeat(32),T0='2020-01-15T09:00:00.000Z',T1='2026-11-01T10:00:00.000Z',CALC='empire_code_calculations';
const WIRE={noncontinuousLoadA:40,continuousLoadA:0,material:'cu',insulation:'thhn',ambientF:86,adjustmentFactor:1,terminalRatingC:75,circuitType:'BRANCH_CIRCUIT',jurisdiction:'NEC',feet:150,voltage:240,phase:1,maxVoltDropPercent:3};
const id=(p,n)=>p+n.toString(16).padStart(32,'0'),own=x=>JSON.parse(JSON.stringify(x));
const json=(body,status=200)=>({ok:status>=200&&status<300,status,json:async()=>body});
const until=async(check,ms=4000)=>{const end=Date.now()+ms;for(;;){if(check())return;if(Date.now()>end)throw Error('condition not reached');await H.settle(2);}};
const idle=p=>until(()=>!p.run('busy')&&!p.run('audioBusy')&&!p.run('handoffBusy')&&!p.run('assistSave.busy'));
const send=async(p,text)=>{await p.type(text);await p.submit();await idle(p);};
const made=r=>{assert.equal(r.ok,true,JSON.stringify(r).slice(0,400));return r.revision;};
function env(){const dbs={};return {dbs,indexedDB:{open(name,version){if(!dbs[name])dbs[name]=makeIndexedDb(name);return dbs[name].indexedDB.open(name,version);}}};}
async function seedJob(e,title,start){const s=createJobStore(e.indexedDB,{crypto:deterministicCrypto(start),now:()=>T0}),r=await s.create({title,address:'',notes:'First visit — panel A.'},[]);s.close();assert.equal(r.ok,true,JSON.stringify(r));return r.job;}
async function editJob(e,jobId,notes){const s=createJobStore(e.indexedDB,{crypto:deterministicCrypto(500),now:()=>new Date().toISOString()}),now=await s.read(jobId),r=now.job.revision,saved=await s.save(jobId,r.revisionId,{title:r.title,address:r.address,notes},[]);s.close();assert.equal(saved.ok,true,JSON.stringify(saved));}
const material=(job,n,label)=>made(Material.createInitial({label,specification:'TEST',quantityText:String(10+n),unit:'ft',status:'needed',location:'',supplier:'',notes:''},{materialId:id('mat1_',n),revisionId:id('trev1_',n),jobId:job.head.jobId,jobRevisionId:job.head.currentRevisionId,savedAt:T1}));
const measurement=(job,n,label)=>made(Measurement.createInitial({label,quantity:'voltage',valueText:'121.4',unit:'V',location:'Panel A',measuredLocal:'2026-10-30T0'+n+':30',utcOffset:'-05:00',mode:'AC',instrument:'',notes:''},{measurementId:id('meas1_',n),revisionId:id('mrev1_',n),jobId:job.head.jobId,jobRevisionId:job.head.currentRevisionId,savedAt:T1}));
// What host-core.js builds for ecHostBridge.jobContext, from the real stores and the journals the test controls.
async function contextOf(e,ctl,jobId){
 const r=await e.read(jobId);if(!r.ok)return {ok:false,code:'JOB_UNAVAILABLE',problems:['fixture']};
 const listed=await e.calcs().list(jobId);if(!listed.ok)return {ok:false,code:'UNAVAILABLE',problems:['fixture']};
 const built=JC.build({job:{head:r.job.head,revision:r.job.revision},materials:ctl.materials[jobId]||[],measurements:ctl.measurements[jobId]||[],calculations:listed.calculations.map(c=>c.current),photoCount:0});
 return built.ok?{ok:true,context:own(built.context),preview:JC.preview(built.context)}:built;
}
function bridge(e,ctl){
 e.read=async jobId=>{const s=createJobStore(e.indexedDB,{}),r=await s.read(jobId);s.close();return r;};
 e.calcs=()=>e.calc||(e.calc=CS.createCalculationStore(e.indexedDB,{crypto:webcrypto,readJob:e.read}));
 return {
  // staleJob: the page still reads the job version it showed while the store already holds a newer one (edited elsewhere).
  read:async jobId=>ctl.staleJob&&ctl.staleJob.head.jobId===jobId?{ok:true,job:own(ctl.staleJob)}:e.read(jobId),
  calculations:async jobId=>{ctl.reads.push(jobId);if(ctl.gate)await ctl.gate;return ctl.failList?{ok:false,code:'UNAVAILABLE',problems:['fixture: unreadable']}:e.calcs().list(jobId);},
  // lose: the store really saves, but the page hears a failure (a lost acknowledgement).
  saveCalculation:async q=>{ctl.saves.push(own(q));const r=own(await e.calcs().save(own(q)));ctl.answers.push(r);if(ctl.lose){ctl.lose=false;return {ok:false,code:'UNAVAILABLE',problems:['fixture: the answer was lost.']};}return r;},
  jobContext:async jobId=>{ctl.contexts.push(jobId);return ctl.context?ctl.context(jobId):contextOf(e,ctl,jobId);}};
}
function server(script,seen){
 return (url,init)=>{
  if(url==='/api/session')return json({build:'PRIVATE-PILOT-5',model:'model-x',speechModel:'speech-x',online:true,prototype:true,remainingRequests:60,token:TOKEN,reason:null});
  if(url!=='/api/assist')throw Error('unexpected request '+url);
  const body=JSON.parse(init.body);seen.push(body);const next=script.shift();if(!next)throw Error('unexpected extra /api/assist request');return next(body);
 };
}
// What the real server does for one calculator call: the registry merges the typed change into the sent draft and runs the engine.
const four=d=>({tool:d.tool,input:own(d.input),origins:own(d.origins),fingerprint:d.fingerprint});
const calculator=set=>body=>{
 const d=body.assistant.toolDraft,draft=d&&d.tool==='wire_sizing'?{kind:T.DRAFT_KIND,revision:T.CONTRACT_REVISION,...d,result:null,resultFingerprint:null}:null;
 const out=T.handleToolCall({name:T.PROVIDER_TOOL_PREFIX+'wire_sizing',args:{set,clear:[]},draft});assert.equal(out.ok,true,JSON.stringify(out.errors));
 return json(H.assistAnswer(body,{domain:'calculator',reply:T.formatResult(out.result,'pl').slice(0,900),assistant:{toolDraft:four(out.draft),changedFields:out.changedFields.slice(),result:own(out.result)}}));
};
const clarify=body=>json(H.assistAnswer(body,{domain:'clarification',reply:'Zapis do roboty wymaga przeglądu i potwierdzenia przyciskiem.',assistant:{clarification:{reason:'approval_request',topic:null,modelQuestionUsed:false}}}));
async function open(e,jobs,script){
 const seen=[],ctl={reads:[],saves:[],answers:[],contexts:[],materials:{},measurements:{},gate:null,failList:false,lose:false,staleJob:null,context:null};
 const p=await H.load({jobs:jobs.map(j=>({head:j.head,revision:j.revision})),bridge:bridge(e,ctl),frame:{EC:{conversationTools:T}},api:server(script,seen)});
 return Object.assign(p,{seen,ctl});
}
const pick=async(p,job)=>{p.els['job-target'].value=job.head.jobId;await p.els['job-target'].onchange();await H.settle();};
const select=async(p,job)=>{await pick(p,job);await idle(p);assert.equal(p.run('workspaceMeta.targetJobId'),job.head.jobId);};
const rows=e=>e.dbs[CALC]&&e.dbs[CALC].control.snapshot()?e.dbs[CALC].control.count('revisions'):0;
const last=p=>p.ctl.answers.at(-1),draft=p=>p.run('JSON.stringify(assistantMeta.tool)'),result=p=>p.run('JSON.stringify(assistShown&&assistShown.result)');
const name=(p,text)=>{const el=p.find('assist-save-label');assert.ok(el,'the name field is shown');el.value=text;el.oninput();};
const box=p=>p.els['job-context-preview'],state=p=>box(p).dataset.contextState,shown=p=>box(p).dataset.contextJson,said=p=>p.els['job-context-status'].textContent;
const refresh=async p=>{await p.run('jobContextRefresh()');await H.settle();};
// jobs-workflow-context-refresh-fix-1 (code-closure finding N1): the preview is bound to one chat and one job.
// key: the chat, the job ('' = none) and the state the preview on screen was drawn for, read from the page itself.
const key=p=>p.run("jobContextShown?jobContextShown.context+'|'+(jobContextShown.jobId||'')+'|'+jobContextShown.state:''");
// Holds every job-context read of the page until the test lets exactly that one go: a slow local read under the test's control,
// so no assertion about who owns an answer depends on timing. waiting[i] = {jobId,go}; go() hands the real answer to the page,
// returns it once the page has dealt with it, and can be called in any order. free() ends the holding for later reads.
function hold(e,p){
 const waiting=[];
 p.ctl.context=jobId=>new Promise(done=>waiting.push({jobId,go:async()=>{const r=await contextOf(e,p.ctl,jobId);done(r);await H.settle(2);return r;}}));
 return {waiting,free(){p.ctl.context=null;}};
}
const openChat=async(p,contextId)=>{p.els['conversation-select'].value=contextId;await p.els['conversation-select'].onchange();await H.settle(2);};

test('F5/F7 Chat save: no job → disabled; a typed name is kept and stored; a lost answer ends as a duplicate; a changed input is a linked version; JOB_CHANGED keeps input, result and name',async()=>{
 const e=env(),job=await seedJob(e,'Panel upgrade',1),NAME='Żyła — kuchnia <i>A</i> & feeder';
 const p=await open(e,[job],[calculator(WIRE),calculator(WIRE),calculator({feet:175})]);
 await send(p,'wire for 40 A, 150 ft');                                  // an unassigned chat with a complete result
 assert.equal(JSON.parse(result(p)).status,'complete',p.text('assist-body'));
 assert.equal(p.find('assist-save-job').disabled,true);assert.match(p.find('assist-save-target').textContent,/^Save target: none\./);assert.equal(p.find('assist-save-label').disabled,true);
 assert.equal(p.seen[0].assistant.job,null);assert.equal(Object.hasOwn(p.seen[0].assistant,'jobContext'),false);assert.equal(p.ctl.saves.length,0);
 await select(p,job);await send(p,'wire for 40 A, 150 ft');                 // the chat of the job
 assert.match(p.find('assist-save-target').textContent,/^Save target: job “Panel upgrade” — the job of this chat\. A new calculation will be created\.$/);
 const field=p.find('assist-save-label'),label=p.find('assist-save').children.find(c=>c.tagName==='label');
 assert.equal(field.maxLength,160);assert.equal(label.htmlFor,'assist-save-label');assert.match(label.textContent,/Name of the saved calculation/);
 name(p,'  '+NAME+' ');p.run('assistRender()');assert.equal(p.find('assist-save-label').value,'  '+NAME+' ','an ordinary redraw keeps the typed name');
 const before=draft(p);p.ctl.lose=true;await p.click('assist-save-job');await idle(p);
 assert.equal(p.find('assist-save-job').textContent,'Save result to job');assert.equal(p.find('assist-save-job').disabled,false);assert.equal(draft(p),before);assert.equal(rows(e),1);
 await p.click('assist-save-job');await idle(p);
 const q=p.ctl.saves[1],v1=last(p).revision;
 assert.deepEqual({jobId:q.jobId,expected:q.expectedJobRevisionId,origin:q.origin,label:q.label,toolId:q.toolId,parent:q.parent},{jobId:job.head.jobId,expected:job.head.currentRevisionId,origin:'chat',label:NAME,toolId:'wire_sizing',parent:null});
 assert.deepEqual(q.input,JSON.parse(before).input);assert.equal(q.result.status,'complete');
 assert.equal(last(p).duplicate,true);assert.equal(rows(e),1,'the repeated press wrote nothing');assert.equal(v1.label,NAME);
 assert.match(p.find('assist-save-status').textContent,/^This exact result is already saved in the job \(version 1\); nothing was written again\./);
 assert.equal(p.find('assist-save-job').textContent,'Saved to job · version 1');assert.equal(p.find('assist-save-job').disabled,true);
 assert.ok(p.find('assist-save-target').textContent.includes('Parent: “'+NAME+'” · version 1'),'the name is shown as plain text: '+p.find('assist-save-target').textContent);
 await send(p,'make it 175 ft');
 assert.equal(p.find('assist-save-job').textContent,'Save as new version in job');assert.equal(p.find('assist-save-label').value,'  '+NAME+' ');
 await p.click('assist-save-job');await idle(p);
 const v2=last(p).revision;assert.deepEqual(p.ctl.saves[2].parent,{calculationId:v1.calculationId,expectedRevisionId:v1.revisionId});
 assert.deepEqual([v2.revisionNumber,v2.parentRevisionId,v2.label,v2.input.feet],[2,v1.revisionId,NAME,175]);assert.equal(rows(e),2);
 assert.match(p.find('assist-save-status').textContent,/^Saved to the job as calculation version 2\./);assert.equal(p.find('assist-save-job').disabled,true);
 name(p,NAME+' v3');assert.equal(p.find('assist-save-job').disabled,false,'a changed name can be saved as a new version');name(p,NAME);assert.equal(p.find('assist-save-job').disabled,true);
 // The job card was edited elsewhere after this page read it: the store refuses, nothing is lost here, the retry saves.
 name(p,NAME+' — po zmianie');p.ctl.staleJob=own(job);await editJob(e,job.head.jobId,'Edited elsewhere.');
 const kept=[draft(p),result(p)];await p.click('assist-save-job');await idle(p);
 assert.equal(last(p).code,'JOB_CHANGED');assert.match(p.find('assist-save-status').textContent,/The target job changed since it was shown\..*Nothing was added to the job\.$/);
 assert.deepEqual([draft(p),result(p)],kept);assert.equal(p.find('assist-save-label').value,NAME+' — po zmianie');assert.equal(p.find('assist-save-conflict'),null,'a changed job is not a chain conflict');assert.equal(rows(e),2);
 p.ctl.staleJob=null;await p.click('assist-save-job');await idle(p);
 assert.equal(last(p).ok,true,JSON.stringify(last(p)).slice(0,300));assert.deepEqual([last(p).revision.revisionNumber,last(p).revision.label],[3,NAME+' — po zmianie']);assert.equal(rows(e),3);
});

test('F2 a moved or missing chain: visible conflict, two choices that never save, a later separate Save against the chosen parent; a stale answer adopts nothing',async()=>{
 const e=env(),job=await seedJob(e,'Panel upgrade',1),job2=await seedJob(e,'Garage',40);
 const p=await open(e,[job,job2],[calculator(WIRE),calculator({feet:175}),calculator({feet:200}),calculator({feet:225})]);
 // A version saved elsewhere (Jobs form or another tab) on top of `parent`.
 const elsewhere=async(parent,feet)=>{const input={...WIRE,feet},ran=C.evaluate('wire_sizing',input),s=CS.createCalculationStore(e.indexedDB,{crypto:deterministicCrypto(900+feet),readJob:e.read});
  const r=await s.save({jobId:job.head.jobId,expectedJobRevisionId:job.head.currentRevisionId,origin:'tools',label:'Edited in Jobs',toolId:'wire_sizing',input,result:ran.result,parent:{calculationId:parent.calculationId,expectedRevisionId:parent.revisionId}});s.close();return made(r);};
 const kept=()=>JSON.stringify([draft(p),result(p),p.find('assist-save-label').value]);
 await select(p,job);await send(p,'wire 150 ft');name(p,'Feeder A');await p.click('assist-save-job');await idle(p);
 const v1=last(p).revision;assert.equal(v1.revisionNumber,1);
 await send(p,'175 ft');const v2=await elsewhere(v1,160),before=kept();
 await p.click('assist-save-job');await idle(p);
 assert.equal(last(p).code,'CONFLICT');assert.equal(rows(e),2,'nothing was written');assert.equal(kept(),before,'input, result and name are kept');
 assert.equal(p.find('assist-save-conflict').dataset.code,'CONFLICT');assert.equal(p.find('assist-save-job').disabled,true);
 assert.match(p.find('assist-save-status').textContent,/newer version elsewhere.*Nothing was added to the job\.$/);assert.match(p.text('assist-save-conflict'),/neither choice saves anything by itself/);
 assert.equal(p.run('assistSave.link.revisionId'),v1.revisionId,'the link was neither dropped nor moved by the refusal');
 // Choice 1: the latest saved version becomes the parent. One read, no write.
 let saves=p.ctl.saves.length;await p.click('assist-save-refresh');await idle(p);
 assert.deepEqual(p.ctl.reads,[job.head.jobId]);assert.equal(p.ctl.saves.length,saves,'the choice did not save');assert.equal(rows(e),2);assert.equal(kept(),before);
 assert.equal(p.find('assist-save-conflict'),null);assert.ok(p.find('assist-save-target').textContent.includes('Parent: “Edited in Jobs” · version 2'),p.find('assist-save-target').textContent);
 assert.match(p.find('assist-save-status').textContent,/^Selected as parent: “Edited in Jobs” · version 2.*Nothing was saved\..*version 3\.$/);
 assert.equal(p.find('assist-save-job').disabled,false);assert.equal(p.find('assist-save-job').textContent,'Save as new version in job');
 await p.click('assist-save-job');await idle(p);
 const v3=last(p).revision;assert.deepEqual(p.ctl.saves.at(-1).parent,{calculationId:v1.calculationId,expectedRevisionId:v2.revisionId});
 assert.deepEqual([v3.revisionNumber,v3.parentRevisionId,v3.label,v3.input.feet],[3,v2.revisionId,'Feeder A',175]);assert.equal(rows(e),3);
 // A second conflict offers the choices again. While its list is being read the user changes the job: the late answer adopts nothing.
 await send(p,'200 ft');await elsewhere(v3,210);await p.click('assist-save-job');await idle(p);
 assert.equal(last(p).code,'CONFLICT');assert.ok(p.find('assist-save-conflict'));assert.equal(rows(e),4);
 let release;p.ctl.gate=new Promise(r=>{release=r;});const reading=p.find('assist-save-refresh').onclick();await H.settle();
 await pick(p,job2);assert.equal(p.run('workspaceMeta.targetJobId'),job2.head.jobId);
 p.ctl.gate=null;release();await reading;await idle(p);
 assert.equal(p.run('assistSave.link.revisionId'),v3.revisionId,'a late answer of another chat selected no parent');assert.equal(p.run('assistSave.conflict.code'),'CONFLICT');assert.equal(p.find('assist-save-conflict'),null,'the conflict is not shown in the chat of another job');
 await select(p,job);saves=p.ctl.saves.length;
 assert.ok(p.find('assist-save-conflict'),'back in the chat: the choices are still offered');assert.equal(p.find('assist-save-refresh').disabled,false);assert.equal(p.find('assist-save-new').disabled,false);assert.equal(p.find('assist-save-label').value,'Feeder A');
 // Choice 2: a new calculation. No read, no write; the later Save creates version 1 of a new chain.
 await p.click('assist-save-new');
 assert.equal(p.ctl.saves.length,saves);assert.equal(p.ctl.reads.length,2,'choosing a new calculation reads nothing');assert.equal(p.find('assist-save-conflict'),null);assert.equal(rows(e),4);
 assert.match(p.find('assist-save-target').textContent,/A new calculation will be created\.$/);assert.equal(p.find('assist-save-job').textContent,'Save result to job');
 await p.click('assist-save-job');await idle(p);
 const w1=last(p).revision;assert.equal(p.ctl.saves.at(-1).parent,null);assert.deepEqual([w1.revisionNumber,w1.parentRevisionId,w1.label,w1.input.feet],[1,null,'Feeder A',200]);assert.notEqual(w1.calculationId,v1.calculationId);assert.equal(rows(e),5);
 // The chain this chat saved is gone from the job (lost or removed data): NOT_FOUND, refresh explains, a new calculation still works.
 await send(p,'225 ft');for(const [key,row] of e.dbs[CALC].control.snapshot().revisions)if(row.calculationId===w1.calculationId)e.dbs[CALC].control.delete('revisions',key);
 await p.click('assist-save-job');await idle(p);
 assert.equal(last(p).code,'NOT_FOUND');assert.equal(p.find('assist-save-conflict').dataset.code,'NOT_FOUND');assert.equal(rows(e),4);
 await p.click('assist-save-refresh');await idle(p);
 assert.ok(p.find('assist-save-conflict'),'a missing chain cannot be continued: the choice stays');assert.match(p.find('assist-save-status').textContent,/not in this job any more.*Nothing was saved\./);assert.equal(p.find('assist-save-job').disabled,true);assert.equal(rows(e),4);
 await p.click('assist-save-new');await p.click('assist-save-job');await idle(p);
 assert.equal(last(p).ok,true,JSON.stringify(last(p)).slice(0,300));assert.equal(last(p).revision.revisionNumber,1);assert.equal(p.ctl.saves.at(-1).parent,null);assert.equal(rows(e),5);
});

test('F3 disclosure: what is sent is what the preview showed; journal changes under an unchanged card version stop the Send once; the sent snapshot stays during the flight; no other-job data is ever sent',async()=>{
 const e=env(),job=await seedJob(e,'Panel upgrade',1),job2=await seedJob(e,'Garage',40),J=job.head.jobId,script=[];
 const p=await open(e,[job,job2],script);
 p.ctl.materials[J]=[material(job,1,'EMT 3/4 — kuchnia')];p.ctl.measurements[J]=[measurement(job,1,'L1–N panel A')];
 await refresh(p);assert.equal(state(p),'unassigned');assert.equal(shown(p),'null');
 script.push(clarify);await send(p,'hello');
 assert.equal(p.seen.length,1);assert.equal(p.seen[0].assistant.job,null);assert.equal(Object.hasOwn(p.seen[0].assistant,'jobContext'),false);assert.deepEqual(p.ctl.contexts,[],'an unassigned chat never reads a job context');
 await select(p,job);await until(()=>state(p)==='preview');
 const first=JSON.parse(shown(p));assert.deepEqual([first.jobId,first.materials.total,first.measurements.total],[J,1,1]);
 assert.ok(p.text('job-context-body').includes('EMT 3/4 — kuchnia')&&p.text('job-context-body').includes('L1–N panel A'),p.text('job-context-body'));
 await refresh(p);assert.equal(p.seen.length,1,'drawing the preview never sends');
 // Send 1: the request carries exactly the shown object. A material added while it is in flight does not replace the sent snapshot.
 let during=null;const sentJson=shown(p);
 script.push(async body=>{p.ctl.materials[J].push(material(job,2,'MC 12/2 — added in flight'));await p.run('jobContextRefresh()');await H.settle(3);during={state:state(p),json:shown(p),text:p.text('job-context-body')};return clarify(body);});
 await send(p,'what is on this job?');
 assert.equal(p.seen.length,2);assert.deepEqual(p.seen[1].assistant.jobContext,JSON.parse(sentJson),'sent = shown before Send');
 assert.deepEqual([during.state,during.json,during.text.includes('added in flight')],['sent',sentJson,false],'the snapshot of the request stays bound and visible during the flight');
 assert.equal(p.els.input.value,'','the reply was applied: a journal change in flight does not invalidate it');
 await until(()=>state(p)==='preview');assert.equal(JSON.parse(shown(p)).materials.total,2);assert.ok(p.text('job-context-body').includes('added in flight'),'afterwards the live preview shows the newer material');
 // A measurement saved elsewhere (same job-card version, no refresh here): the Send stops once and shows it; the next Send carries it.
 p.ctl.measurements[J].push(measurement(job,2,'L2–N panel A — other tab'));let n=p.seen.length;await send(p,'and the measurements?');
 assert.equal(p.seen.length,n,'nothing was sent');assert.equal(state(p),'changed');assert.equal(box(p).open,true);assert.equal(p.els.input.value,'and the measurements?','the text is kept');
 assert.match(said(p),/\(changed: [^)]*measurements[^)]*\)\. The preview now shows the current data\. Nothing was sent\. Check it and press Send again\.$/);assert.ok(p.text('job-context-body').includes('other tab'));
 let now=shown(p);script.push(clarify);await p.submit();await idle(p);
 assert.equal(p.seen.length,n+1);assert.deepEqual(p.seen[n].assistant.jobContext,JSON.parse(now));assert.equal(p.seen[n].assistant.jobContext.measurements.total,2);
 // The same for a material.
 await until(()=>state(p)==='preview');p.ctl.materials[J].push(material(job,3,'Ground rod — other tab'));n=p.seen.length;await send(p,'materials?');
 assert.equal(p.seen.length,n);assert.equal(state(p),'changed');assert.match(said(p),/\(changed: [^)]*materials[^)]*\)/);
 now=shown(p);script.push(clarify);await p.submit();await idle(p);assert.equal(p.seen.length,n+1);assert.deepEqual(p.seen[n].assistant.jobContext,JSON.parse(now));assert.equal(p.seen[n].assistant.jobContext.materials.total,3);
 // "unavailable" was shown, the data is readable at Send: shown first, not sent behind the old disclosure.
 await until(()=>state(p)==='preview');const off=async()=>({ok:false,code:'UNAVAILABLE',problems:['fixture']});
 p.ctl.context=off;await refresh(p);assert.equal(state(p),'unavailable');assert.equal(shown(p),'null');assert.match(said(p),/only the job identifier and version/);
 p.ctl.context=null;n=p.seen.length;await send(p,'now?');
 assert.equal(p.seen.length,n);assert.equal(state(p),'changed');assert.match(said(p),/no job data was shown before/);assert.equal(JSON.parse(shown(p)).jobId,J);
 // Shown data, unreadable at Send: stopped as well; the following Send goes with the job identifier and version only, as it says.
 p.ctl.context=off;await p.submit();await idle(p);
 assert.equal(p.seen.length,n);assert.equal(state(p),'changed');assert.equal(shown(p),'null');assert.match(said(p),/could not be read at Send\. Nothing was sent\..*job identifier and version only/);
 script.push(clarify);await p.submit();await idle(p);
 assert.equal(p.seen.length,n+1);assert.equal(Object.hasOwn(p.seen[n].assistant,'jobContext'),false);assert.equal(p.seen[n].assistant.job.jobId,J);
 // The frame answers with the context of ANOTHER job: never previewed, never sent.
 p.ctl.materials[job2.head.jobId]=[material(job2,9,'SECRET-OF-JOB-2')];const foreign=()=>contextOf(e,p.ctl,job2.head.jobId);
 p.ctl.context=foreign;await refresh(p);assert.equal(state(p),'unavailable');assert.equal(p.text('job-context-body').includes('SECRET-OF-JOB-2'),false);
 script.push(clarify);n=p.seen.length;await send(p,'again');
 assert.equal(p.seen.length,n+1);assert.equal(Object.hasOwn(p.seen[n].assistant,'jobContext'),false);
 p.ctl.context=null;await refresh(p);assert.equal(state(p),'preview');p.ctl.context=foreign;await send(p,'once more');
 assert.equal(p.seen.length,n+1,'job 1 data was shown, job 2 data was read at Send: nothing is sent');assert.equal(state(p),'changed');assert.equal(shown(p),'null');assert.match(said(p),/does not belong to the job version of this message/);
 assert.equal(JSON.stringify(p.seen).includes('SECRET-OF-JOB-2'),false,'no fact of the other job left the page');
});

test('F5 Continue job refused by the chat limit or by a failing browser store: said visibly; the open chat, its unsent text and the bank are kept; nothing is created or sent',async()=>{
 const J1=H.ids.job(1);
 // (1) the bank already holds the maximum number of chats, none of them for job 1
 const local=H.storage();local.setItem(H.KEY,H.bankV1(Array.from({length:64},(_,i)=>H.entry(i+1,{job:(i%5)+2}))));
 let p=await H.load({local,jobs:[1,2,3,4,5,6].map(n=>H.jobFixture(n,'Job '+n))});
 await p.type('unsent text stays');let active=p.active(),calls=p.calls.length;
 let r=await p.run('hostContinueJob')(J1);await H.settle();
 assert.equal(r.ok,false,JSON.stringify(r));assert.ok(typeof r.message==='string'&&r.message.length>10);assert.equal(p.els['job-status'].textContent,r.message,'the refusal is visible in Chat');
 assert.equal(p.active(),active);assert.equal(p.els.input.value,'unsent text stays');
 assert.equal(p.bank().contexts.length,64);assert.equal(p.bank().contexts.some(c=>c.jobId===J1),false,'no chat was created for the job');assert.equal(p.calls.length,calls,'nothing was requested or sent');
 r=await p.run('hostContinueJob')(J1);await H.settle();assert.equal(r.ok,false,'a repeated press is refused the same way');assert.equal(p.bank().contexts.length,64);
 // (2) the browser store refuses the write of the new chat
 const local2=H.storage();p=await H.load({local:local2,jobs:[H.jobFixture(1,'Panel upgrade')]});
 await p.type('draft kept');active=p.active();local2.refuse=()=>true;
 r=await p.run('hostContinueJob')(J1);await H.settle();local2.refuse=null;
 assert.equal(r.ok,false,JSON.stringify(r));assert.equal(p.els['job-status'].textContent,r.message);assert.equal(p.active(),active);assert.equal(p.els.input.value,'draft kept');
 const bank=p.bank();assert.equal(bank.contexts.some(c=>c.jobId===J1),false,'no orphan chat of the job was stored');assert.equal(bank.contexts.filter(c=>c.contextId===active).length,1,'the open chat is stored once');
 assert.equal(p.calls.filter(c=>c.url==='/api/assist').length,0);
});

// --- Code-closure finding N1: the preview follows the chat and its job through New chat, Assign and archive / delete ----------
test('N1 New chat inside a job: the preview is withdrawn and read again for the new chat; its first Send with unchanged job data is ONE request with the shown context; a real change still stops a Send; a late answer for a chat that was left is never drawn',async()=>{
 const e=env(),job=await seedJob(e,'Panel upgrade',1),J=job.head.jobId,script=[];
 const p=await open(e,[job],script);
 p.ctl.materials[J]=[material(job,1,'EMT 3/4 — kuchnia')];p.ctl.measurements[J]=[measurement(job,1,'L1–N panel A')];
 await select(p,job);await until(()=>state(p)==='preview');
 script.push(clarify);await send(p,'what is on this job?');assert.equal(p.seen.length,1);await until(()=>state(p)==='preview');
 const first=p.active(),firstJson=shown(p);assert.equal(key(p),first+'|'+J+'|preview');
 // New chat. Its read is held: until it answers, nothing of the chat before may stand as this chat's preview.
 let h=hold(e,p);await p.click('new');
 const fresh=p.active();assert.notEqual(fresh,first);assert.equal(p.run('workspaceMeta.targetJobId'),J);assert.match(p.els.status.textContent,/^New chat started\./);
 assert.equal(h.waiting.length,1,'the new chat asked for its own preview, once');assert.equal(h.waiting[0].jobId,J);
 assert.equal(key(p),fresh+'|'+J+'|loading','the preview of the chat before is withdrawn in the step that created the new chat');
 assert.equal(shown(p),'null');assert.equal(box(p).dataset.jobId,J);assert.equal(p.text('job-context-body').includes('EMT 3/4'),false);
 assert.match(said(p),/^Reading the job data of this chat on this device\. Job content is sent only after it has been shown here\.$/);assert.equal(p.seen.length,1,'creating the chat and asking for its preview sent nothing');
 await h.waiting[0].go();h.free();
 assert.equal(key(p),fresh+'|'+J+'|preview','the settled preview belongs to the new chat');
 const json=shown(p);assert.equal(json,firstJson,'unchanged job data: the same bounded context as before');assert.ok(p.text('job-context-body').includes('EMT 3/4 — kuchnia'));
 // The first explicit Send of the new chat: one request, exactly the rendered context, no stop.
 let during=null,n=p.seen.length;script.push(async body=>{during={key:key(p),json:shown(p)};return clarify(body);});
 await send(p,'first message of the new chat');
 assert.equal(p.seen.length,n+1,'one request — the first Send is not stopped');
 assert.equal(p.seen[n].text,'first message of the new chat');assert.deepEqual(p.seen[n].state.history,[],'it is the new chat that sent');assert.equal(p.seen[n].assistant.job.jobId,J);
 assert.deepEqual(p.seen[n].assistant.jobContext,JSON.parse(json),'sent = shown for this chat before Send');
 assert.deepEqual(during,{key:fresh+'|'+J+'|sent',json},'during the flight the sent snapshot is shown, bound to this chat');
 assert.equal(p.els.input.value,'','the reply was applied');assert.ok(!/no job data was shown before/.test(said(p)),said(p));assert.ok(!/Nothing was sent/.test(p.els.status.textContent),p.els.status.textContent);
 await until(()=>key(p)===fresh+'|'+J+'|preview');assert.equal(shown(p),json);
 // STOP_AND_RETRY is intact in the new chat: a measurement saved elsewhere stops the Send once; nothing goes by itself.
 p.ctl.measurements[J].push(measurement(job,2,'L2–N panel A — other tab'));n=p.seen.length;await send(p,'and the measurements?');
 assert.equal(p.seen.length,n,'a real change is not sent behind the old disclosure');assert.equal(key(p),fresh+'|'+J+'|changed');assert.equal(box(p).open,true);assert.equal(p.els.input.value,'and the measurements?','the text is kept');
 assert.match(said(p),/\(changed: [^)]*measurements[^)]*\)\. The preview now shows the current data\. Nothing was sent\. Check it and press Send again\.$/);
 await H.settle();assert.equal(p.seen.length,n,'and it is not sent again without a press');
 const now=shown(p);script.push(clarify);await p.submit();await idle(p);
 assert.equal(p.seen.length,n+1,'the separate explicit Send goes');assert.deepEqual(p.seen[n].assistant.jobContext,JSON.parse(now));assert.equal(p.seen[n].assistant.jobContext.measurements.total,2);
 await until(()=>key(p)===fresh+'|'+J+'|preview');const sentSoFar=p.seen.length;
 // Ownership. A third chat is created; before its read answers the person opens the second chat again. The answer that was
 // asked for the third chat arrives late: it is dropped, and the open chat shows only what was read for it.
 h=hold(e,p);await p.click('new');const third=p.active();
 assert.notEqual(third,fresh);assert.equal(h.waiting.length,1);assert.equal(key(p),third+'|'+J+'|loading');
 await openChat(p,fresh);
 assert.equal(p.active(),fresh);assert.equal(h.waiting.length,2);assert.equal(key(p),fresh+'|'+J+'|loading');
 const late=await h.waiting[0].go();assert.equal(late.ok,true,'the late answer was a real, readable context');assert.equal(late.context.jobId,J);
 assert.equal(key(p),fresh+'|'+J+'|loading','an answer asked for a chat that was left is not drawn in the chat that is open now');assert.equal(shown(p),'null');
 await h.waiting[1].go();h.free();
 assert.equal(key(p),fresh+'|'+J+'|preview');assert.equal(JSON.parse(shown(p)).measurements.total,2);
 assert.equal(p.seen.length,sentSoFar,'no New chat, switch, read or late answer sent anything');
});

test('N1 Assign this draft: the “no job” disclosure is replaced by the assigned job before any Send; text and history stay; the first Send is not stopped; a refused assignment changes nothing; an older answer never repaints a later selection',async()=>{
 const e=env(),job=await seedJob(e,'Panel upgrade',1),job2=await seedJob(e,'Garage',40),J=job.head.jobId,J2=job2.head.jobId;
 // A draft without a job that holds one exchange and an unsent text; its disclosed preview says so.
 const start=async script=>{
  const p=await open(e,[job,job2],script);
  p.ctl.materials[J]=[material(job,1,'EMT 3/4 — kuchnia')];p.ctl.materials[J2]=[material(job2,9,'GARAGE-ONLY')];
  script.push(clarify);await send(p,'hello');await p.type('draft kept');await refresh(p);
  assert.equal(p.seen.length,1);assert.equal(key(p),p.active()+'||unassigned');assert.match(said(p),/^This chat has no job\./);assert.deepEqual(p.ctl.contexts,[],'a chat without a job reads no job data');
  return p;
 };
 const target=async(p,jobId)=>{const el=p.find('assign-target');assert.ok(el,'the assignment panel of a draft without a job is shown');el.value=jobId;el.onchange();await H.settle(2);};
 // (1) Assign, then Send.
 let script=[],p=await start(script);
 const chat=p.active(),history=p.run('JSON.stringify(state.history)');
 await target(p,J);assert.match(p.text('handoff-panel'),/will be assigned to the job “Panel upgrade”/);
 let h=hold(e,p);await p.click('assign-draft');
 assert.equal(p.run('workspaceMeta.targetJobId'),J);assert.equal(p.active(),chat,'the same chat, now with a job');assert.match(p.els['job-status'].textContent,/^Assigned this draft to the job “Panel upgrade”\./);
 assert.equal(key(p),chat+'|'+J+'|loading','the “no job” disclosure is withdrawn in the step that assigned the job');
 assert.equal(box(p).dataset.jobId,J);assert.equal(shown(p),'null');assert.ok(!/has no job|No job data is sent/.test(said(p)),said(p));
 assert.equal(h.waiting.length,1,'the assigned job is read for the preview, once');assert.equal(h.waiting[0].jobId,J);assert.equal(p.seen.length,1,'assigning sent nothing');
 await h.waiting[0].go();h.free();
 assert.equal(key(p),chat+'|'+J+'|preview');
 const json=shown(p);assert.equal(JSON.parse(json).jobId,J);assert.equal(JSON.parse(json).title,'Panel upgrade');assert.match(said(p),/^Preview only — nothing was sent\./);
 assert.ok(p.text('job-context-body').includes('EMT 3/4 — kuchnia'),p.text('job-context-body'));assert.equal(p.text('job-context-body').includes('GARAGE-ONLY'),false);
 assert.equal(p.els.input.value,'draft kept','the unsent text stays in the field');assert.equal(p.run('JSON.stringify(state.history)'),history,'the history is unchanged');
 const stored=p.bank().contexts.find(c=>c.contextId===chat);assert.equal(stored.jobId,J);assert.equal(stored.input,'draft kept');assert.equal(stored.envelope.state.history.length,2);
 assert.equal(p.seen.length,1,'the preview of the assigned job was shown without a Send');
 script.push(clarify);await p.submit();await idle(p);
 assert.equal(p.seen.length,2,'the first Send after Assign is one request, not a stopped one');assert.equal(p.seen[1].text,'draft kept');assert.equal(p.seen[1].assistant.job.jobId,J);
 assert.deepEqual(p.seen[1].assistant.jobContext,JSON.parse(json),'sent = the context shown after Assign');
 // (2) A refused assignment (the browser store refuses the write): no job, the same disclosure, nothing read, nothing sent.
 script=[];p=await start(script);const draft2=p.active();
 await target(p,J);h=hold(e,p);p.local.refuse=()=>true;await p.click('assign-draft');p.local.refuse=null;
 assert.equal(p.run('workspaceMeta.targetJobId'),null,'nothing was assigned');assert.match(p.els['job-status'].textContent,/was not saved in the browser/);
 assert.equal(key(p),draft2+'||unassigned','a failed assignment does not switch the preview');assert.match(said(p),/^This chat has no job\./);assert.equal(h.waiting.length,0,'and reads nothing');
 assert.equal(p.els.input.value,'draft kept');assert.equal(p.bank().contexts.find(c=>c.contextId===draft2).jobId,null);assert.equal(p.seen.length,1);
 // (3) Assigned; before the read of the assigned job answers, the person selects another job. The older answer arrives first
 // and is dropped; the preview shows only the job that is selected now. The assigned chat keeps its job, text and history.
 await p.click('assign-draft');
 assert.equal(p.run('workspaceMeta.targetJobId'),J);assert.equal(h.waiting.length,1);assert.equal(key(p),draft2+'|'+J+'|loading');
 await pick(p,job2);const other=p.active();
 assert.notEqual(other,draft2);assert.equal(p.run('workspaceMeta.targetJobId'),J2);assert.equal(h.waiting.length,2);assert.equal(h.waiting[1].jobId,J2);assert.equal(key(p),other+'|'+J2+'|loading');
 const late=await h.waiting[0].go();assert.equal(late.ok,true,'the late answer was a real, readable context');assert.equal(late.context.jobId,J);
 assert.equal(key(p),other+'|'+J2+'|loading','the answer for the assigned chat is not drawn over the later selection');assert.equal(shown(p),'null');assert.equal(p.text('job-context-body').includes('EMT 3/4'),false);
 await h.waiting[1].go();h.free();
 assert.equal(key(p),other+'|'+J2+'|preview');assert.equal(JSON.parse(shown(p)).jobId,J2);assert.ok(p.text('job-context-body').includes('GARAGE-ONLY'));assert.equal(p.text('job-context-body').includes('EMT 3/4'),false);
 const kept=p.bank().contexts.find(c=>c.contextId===draft2);assert.equal(kept.jobId,J);assert.equal(kept.input,'draft kept');assert.equal(kept.envelope.state.history.length,2);
 await select(p,job);assert.equal(p.active(),draft2,'the job opens the chat that was assigned to it');assert.equal(p.els.input.value,'draft kept');
 await until(()=>key(p)===draft2+'|'+J+'|preview');assert.ok(p.text('job-context-body').includes('EMT 3/4 — kuchnia'));assert.equal(p.text('job-context-body').includes('GARAGE-ONLY'),false);
 assert.equal(p.seen.length,1,'no assignment, selection, read or late answer sent anything');
});

test('N1 archive or delete of the open chat: the chat opened in its place gets its own preview in the same step — of its job, or as a chat without a job; a refused operation changes nothing; a late answer for a chat that was left is never drawn',async()=>{
 const e=env(),job=await seedJob(e,'Panel upgrade',1),J=job.head.jobId,script=[];
 const p=await open(e,[job],script);
 p.ctl.materials[J]=[material(job,1,'EMT 3/4 — kuchnia')];
 const unassigned=p.active();
 await select(p,job);await until(()=>state(p)==='preview');
 script.push(clarify);await send(p,'first chat of the job');await until(()=>state(p)==='preview');
 const a=p.active();
 await p.click('new');const b=p.active();assert.notEqual(b,a);await until(()=>key(p)===b+'|'+J+'|preview');
 await p.type('unsent in the second chat');const json=shown(p);
 await p.click('manage-open');
 // (0) A refused archive (the browser store refuses the write): the same chat, the same preview, nothing read.
 const reads=p.ctl.contexts.length;p.local.refuse=()=>true;await p.click('manage-archive-'+b);p.local.refuse=null;
 assert.equal(p.active(),b);assert.equal(p.els['manage-status'].className,'error');assert.equal(p.bank().archived.length,0);
 assert.equal(key(p),b+'|'+J+'|preview','a failed archive does not switch the preview');assert.equal(shown(p),json);assert.equal(p.ctl.contexts.length,reads,'and reads nothing');assert.equal(p.els.input.value,'unsent in the second chat');
 // (1) Archive the open chat: the other chat of the job opens and its preview is asked for in the same step.
 let h=hold(e,p);await p.click('manage-archive-'+b);
 assert.equal(p.active(),a);assert.match(p.els['manage-status'].textContent,/moved to the archive.*Another chat of this job was opened\./);
 assert.equal(h.waiting.length,1,'the chat that opened asked for its own preview, once');assert.equal(h.waiting[0].jobId,J);
 assert.equal(key(p),a+'|'+J+'|loading','the preview of the archived chat is withdrawn in the step that left it');assert.equal(shown(p),'null');
 await h.waiting[0].go();h.free();
 assert.equal(key(p),a+'|'+J+'|preview');assert.equal(shown(p),json,'unchanged job data: the same bounded context');
 assert.equal(p.bank().archived[0].entry.input,'unsent in the second chat','the archived chat keeps its unsent text');assert.equal(p.els.input.value,'','the field shows the text of the chat that is open now');
 let n=p.seen.length;script.push(clarify);await send(p,'after the archive');
 assert.equal(p.seen.length,n+1,'the Send of the chat opened by the archive is one request, not a stopped one');assert.equal(p.seen[n].state.history.length,2,'it is the first chat that sent');
 assert.deepEqual(p.seen[n].assistant.jobContext,JSON.parse(json));
 await until(()=>key(p)===a+'|'+J+'|preview');const sentSoFar=p.seen.length;
 // (2) Delete the open chat, the last active one of its job: a new empty chat of the same job opens with its own preview pending.
 h=hold(e,p);await p.click('manage-delete-'+a);await p.check('manage-delete-ack');await p.click('manage-delete-confirm');
 const c=p.active();assert.notEqual(c,a);assert.notEqual(c,b);assert.equal(p.run('workspaceMeta.targetJobId'),J);
 assert.match(p.els['manage-status'].textContent,/The chat was deleted.*Another chat was opened\./);assert.equal(p.bank().retired.some(t=>t.contextId===a),true);
 assert.equal(h.waiting.length,1);assert.equal(key(p),c+'|'+J+'|loading','the preview of the deleted chat is withdrawn in the step that left it');assert.equal(shown(p),'null');
 // Before that read answers the person selects “No job”: the chat without a job is disclosed at once, and the late answer for
 // the chat that was left is not drawn into it.
 p.els['job-target'].value='';await p.els['job-target'].onchange();await H.settle(2);
 assert.equal(p.active(),unassigned);assert.equal(key(p),unassigned+'||unassigned');assert.equal(shown(p),'null');assert.match(said(p),/^This chat has no job\./);
 const late=await h.waiting[0].go();assert.equal(late.ok,true,'the late answer was a real, readable context');assert.equal(late.context.jobId,J);
 assert.equal(key(p),unassigned+'||unassigned','job data asked for another chat is not drawn into a chat without a job');assert.equal(shown(p),'null');assert.equal(box(p).dataset.jobId,'');
 assert.equal(p.text('job-context-body').includes('EMT 3/4'),false);assert.equal(h.waiting.length,1,'a chat without a job reads no job data');h.free();
 // (3) Delete the open chat without a job: the empty chat opened in its place is disclosed as its own chat without a job.
 await p.type('text of the chat without a job');
 await p.click('manage-delete-'+unassigned);await p.check('manage-delete-ack');await p.click('manage-delete-confirm');
 const d=p.active();assert.notEqual(d,unassigned);assert.equal(p.run('workspaceMeta&&workspaceMeta.targetJobId'),null);assert.equal(p.els.input.value,'');
 assert.equal(key(p),d+'||unassigned','re-keyed to the chat that is open now');assert.equal(shown(p),'null');assert.match(said(p),/^This chat has no job\./);
 assert.equal(p.ctl.contexts.every(x=>x===J),true,'only the one job of these chats was ever read');
 assert.equal(p.seen.length,sentSoFar,'no archive, deletion, selection, read or late answer sent anything');
});
