'use strict';
// jobs-workflow-review-fix-1 — the tools-frame hook (candidate/browser/workspace/host-core.js) in a VM, review findings F1 and F7.
// Real: host-core.js, the calculation model, the calculation store on the simulated IndexedDB, the registry engines.
// Fixture: a minimal DOM and the few mobile.html globals the hook calls (lcH, lcJobOpen, LC_JOB, the job stores). lcJobOpen
// follows the real one in what matters here: it resolves after the job card was rendered (ecWorkAfterRender), the latest
// call wins, and it answers false when the card cannot be replaced. mobile.html itself is not loaded, so this is not browser
// evidence. Synthetic data only. Authored for coordinator execution; no run is claimed.
// The vm context is a realm of its own, unlike the product's single frame realm: see "the realm boundary of this fixture" below.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {webcrypto}=require('node:crypto');
const C=require('../core/src/jobs/jobCalculation.js'),CS=require('../core/src/jobs/jobCalculationStore.js'),JC=require('../core/src/jobs/jobChatContext.js'),Job=require('../core/src/jobs/jobCard.js');
const {makeIndexedDb,deterministicCrypto}=require('../core/test/helpers/jobIndexedDb.js');
const ROOT=path.resolve(__dirname,'..'),NOW='2026-11-27T12:00:00.000Z',id=(p,n)=>p+n.toString(16).padStart(32,'0');
const WIRE={noncontinuousLoadA:40,continuousLoadA:0,material:'cu',insulation:'thhn',ambientF:86,adjustmentFactor:1,terminalRatingC:75,circuitType:'BRANCH_CIRCUIT',jurisdiction:'NEC',feet:150,voltage:240,phase:1,maxVoltDropPercent:3};
const settle=async(n=25)=>{for(let i=0;i<n;i++)await new Promise(r=>setTimeout(r,2));};
function jobOf(n,title){
 const jobId=id('job1_',n),revisionId=id('jrev1_',n),r=Job.createInitialRevision({title,address:'',notes:''},[],{jobId,revisionId,savedAt:NOW});assert.equal(r.ok,true,JSON.stringify(r));
 return {head:{kind:Job.HEAD_KIND,recordVersion:1,jobId,currentRevisionId:revisionId,revisionNumber:1},revision:r.revision};
}
// --- minimal DOM: text is only ever set as text; any use of innerHTML fails the test ---------------------------------------
class El{
 constructor(tag){this.tagName=tag;this.children=[];this.parentNode=null;this.attrs={};this.listeners={};this.textContent='';this.value='';this.disabled=false;this.className='';this.id='';}
 set innerHTML(v){throw Error('innerHTML must not be used');}
 appendChild(c){if(typeof c==='string'){const t=new El('#text');t.textContent=c;c=t;}if(c.parentNode)c.parentNode.removeChild(c);c.parentNode=this;this.children.push(c);return c;}
 removeChild(c){this.children=this.children.filter(x=>x!==c);c.parentNode=null;return c;}
 insertBefore(c,ref){if(c.parentNode)c.parentNode.removeChild(c);const at=ref?this.children.indexOf(ref):-1;c.parentNode=this;if(at<0)this.children.push(c);else this.children.splice(at,0,c);return c;}
 get firstChild(){return this.children[0]||null;}
 get nextSibling(){const s=this.parentNode?this.parentNode.children:[];return s[s.indexOf(this)+1]||null;}
 setAttribute(k,v){this.attrs[k]=String(v);}getAttribute(k){return Object.hasOwn(this.attrs,k)?this.attrs[k]:null;}removeAttribute(k){delete this.attrs[k];}
 addEventListener(t,f){(this.listeners[t]=this.listeners[t]||[]).push(f);}
 fire(t){return Promise.all((this.listeners[t]||[]).map(f=>f({target:this})));}
 click(){if(this.disabled)throw Error('control is disabled');return this.fire('click');}
 all(){return [this].concat(...this.children.map(c=>c.all()));}
 contains(x){return this.all().includes(x);}
 querySelector(sel){const cls=sel.replace(/^\./,'');return this.all().find(e=>e!==this&&e.className.split(' ').includes(cls))||null;}
 closest(){return null;}scrollIntoView(){}remove(){if(this.parentNode)this.parentNode.removeChild(this);}
 get text(){return [this.textContent].concat(this.children.map(c=>c.text)).join(' ');}
}
// --- the realm boundary of this fixture (jobs-workflow-host-regression-fix-1) -------------------------------------------------
// Product: ONE realm. window.EC (the generated bundle: the calculation model and its store) and the script tag of
// /workspace/host-core.js belong to the same tools-frame document, so an object literal written in host-core.js has the very
// Object.prototype that the model's plain-JSON guard compares with (jobCalculation.safeData — the first check of
// jobCalculationStore.save). The parent page never hands an object of its own to the store: ecHostBridge.saveCalculation
// re-creates the request inside the frame (own()).
// This fixture: TWO realms. The model and the store are require()d into Node's realm, host-core.js runs in a vm context. The
// sandbox passes Node's JSON, so whatever host-core.js copies with own() is already of the model's realm — but an object
// literal of host-core.js is of the vm realm: the save request of the strip and of the form, and every {ok:true} it returns.
// local() removes exactly that difference and nothing else. A plain object or array of the frame realm is rebuilt on this
// realm's Object.prototype / Array.prototype with the same own keys (strings and symbols) in the same order and the same
// property descriptors — a getter stays a getter and is never called — and shared references and cycles stay what they are.
// Everything else is passed on untouched: primitives, objects of this realm, null-prototype objects, class instances, Dates,
// Maps, functions. The model and the store are unchanged and judge every member themselves (see the boundary test below).
function local(realm,value){
 const seen=new Map();
 const go=v=>{
  if(v===null||typeof v!=='object')return v;
  if(seen.has(v))return seen.get(v);
  const array=Array.isArray(v);
  if(Object.getPrototypeOf(v)!==(array?realm.array:realm.object))return v;
  const out=array?[]:{};seen.set(v,out);
  for(const k of Reflect.ownKeys(v)){const d=Object.getOwnPropertyDescriptor(v,k);if(Object.hasOwn(d,'value'))d.value=go(d.value);Object.defineProperty(out,k,d);}
  return out;
 };
 return go(value);
}
// One tools frame with two jobs. o.panels: the calculator panels the save strips attach to.
async function frame(){
 const db=makeIndexedDb('empire_code_calculations'),jobs=[jobOf(1,'TEST — Kuchnia / kitchen'),jobOf(2,'TEST — Garage')];
 const rig={db,jobs,lists:[],saves:0,gate:null,failList:false,refuseOpen:false,openSeq:0,capture:{toolId:'wire_sizing',formInput:WIRE}};
 const readJob=async jobId=>{const j=jobs.find(x=>x.head.jobId===jobId);return j?{ok:true,job:j}:{ok:false,code:'NOT_FOUND',problems:['This job is not on this device.']};};
 // The store the application code gets: the real one, with a gate on list (a slow IndexedDB read) and a write counter.
 // save: the request literal of host-core.js reaches the REAL save on this realm's prototypes (local(), above) — in the product
 // the two are one realm. Nothing is added, removed, defaulted or answered here: the real store validates, refuses and writes.
 const calcStore={...CS,createCalculationStore:(idb,o)=>{const s=CS.createCalculationStore(idb,o);return {...s,
  list:async jobId=>{rig.lists.push(jobId);if(rig.gate)await rig.gate;return rig.failList?{ok:false,code:'UNAVAILABLE',problems:['fixture: the list could not be read.']}:s.list(jobId);},
  save:async q=>{rig.saves++;return s.save(local(rig.realm,q));}};}};
 const body=new El('body'),root=new El('main'),hubBox=new El('section'),work=new El('div');hubBox.id='lcJobHub';work.id='lcJobWork';body.appendChild(root);root.appendChild(hubBox);root.appendChild(work);
 for(const p of ['wiresizer','ampacity','boxfill','conduit']){const el=new El('section');el.id='panel-'+p;body.appendChild(el);}
 const document={readyState:'complete',body,getElementById:x=>body.all().find(e=>e.id===x)||null,createElement:t=>new El(t),querySelectorAll:()=>[],addEventListener(){}};
 const lcH=(tag,props,children)=>{const el=new El(tag);for(const [k,v] of Object.entries(props||{})){if(k==='text')el.textContent=String(v);else if(k==='className')el.className=v;else if(k==='id')el.id=v;else if(k==='on'){for(const [t,f] of Object.entries(v))el.addEventListener(t,f);}else el.setAttribute(k,v);}for(const c of children||[])el.appendChild(c);return el;};
 const none=key=>({list:async()=>({ok:true,[key]:[]})});
 const sandbox={document,console,JSON,indexedDB:db.indexedDB,crypto:webcrypto,navigator:{locks:{request:async(n,o,f)=>f({})}},location:{origin:'https://pilot.example'},
  EC:{jobCalculation:C,jobCalculationStore:calcStore,jobChatContext:JC},LC_JOB:{current:null,editor:null},LC_ARC:{busy:false},LC_RESTORE:{busy:false},
  lcH,lcClear:el=>{while(el&&el.firstChild)el.removeChild(el.firstChild);return el;},lcOption:(value,label)=>lcH('option',{value,text:label}),
  lcMeasHasDraft:()=>false,lcMatHasDraft:()=>false,lcPhotoHasDraft:()=>false,lcMatStore:()=>none('materials'),lcMeasStore:()=>none('measurements'),lcPhotoStore:()=>none('photos'),
  lcJobCall:async(name,args)=>name==='list'?{ok:true,jobs}:name==='read'?readJob(args[0]):{ok:false,problems:['unexpected call '+name]},
  ecJobsRoot:()=>root,ecJobsOpen(){},lcMatRefresh:async()=>{},switchTab(){},openTool(){},ecWorkAfterRender(){},ecWorkList(){},ecWorkPending(){},
  ECAssistantBridge:{capture:()=>JSON.parse(JSON.stringify(rig.capture))}};
 // The job card of mobile.html: one tick of reading, then the card is rendered and the render hook runs. Latest call wins.
 sandbox.lcJobOpen=async jobId=>{const my=++rig.openSeq;await settle(1);const j=jobs.find(x=>x.head.jobId===jobId);if(rig.refuseOpen||!j||my!==rig.openSeq)return false;sandbox.LC_JOB.current=j;sandbox.ecWorkAfterRender(j);return true;};
 sandbox.window=sandbox;sandbox.parent={postMessage(){}};
 // The two plain prototypes of the frame realm, read before the hook runs (the sandbox does not replace Object or Array).
 const context=vm.createContext(sandbox);rig.realm=vm.runInContext('({object:Object.prototype,array:Array.prototype})',context);
 assert.notEqual(rig.realm.object,Object.prototype,'fixture: the frame is a realm of its own');assert.notEqual(rig.realm.array,Array.prototype);
 vm.runInContext(fs.readFileSync(path.join(ROOT,'candidate/browser/workspace/host-core.js'),'utf8'),context,{filename:'host-core.js'});
 // local: a value made in the frame, on this realm's prototypes. inFrame / frameCopy: a value of the frame realm — the result of
 // code evaluated there, and an object literal written there with the members of o (what host-core.js hands to the store).
 // frameStore: one more store exactly as the application code gets it (the same wrapper as calcs() of host-core.js).
 rig.local=v=>local(rig.realm,v);rig.inFrame=code=>vm.runInContext(code,context);rig.frameCopy=o=>rig.inFrame('(o=>({...o}))')(o);
 rig.readJob=readJob;rig.frameStore=()=>calcStore.createCalculationStore(db.indexedDB,{crypto:webcrypto,readJob});
 const seed=CS.createCalculationStore(db.indexedDB,{crypto:deterministicCrypto(1),readJob,now:()=>NOW});
 rig.save=async(job,input,label,parent)=>{const ran=C.evaluate('wire_sizing',input);assert.equal(ran.ok&&ran.complete,true,JSON.stringify(ran).slice(0,300));const r=await seed.save({jobId:job.head.jobId,expectedJobRevisionId:job.head.currentRevisionId,origin:'tools',label,toolId:'wire_sizing',input,result:ran.result,parent:parent||null});assert.equal(r.ok,true,JSON.stringify(r).slice(0,300));return r.revision;};
 rig.rows=()=>db.control.snapshot()?db.control.count('revisions'):0;
 rig.redraw=async()=>{sandbox.ecWorkList(jobs);await settle();};
 rig.get=x=>document.getElementById(x);rig.say=()=>rig.get('ecJobsOverviewStatus');
 rig.reopen=calculationId=>{const b=rig.get('ecJobsOverview').all().find(e=>e.attrs['data-action']==='reopen-calculation'&&e.attrs['data-calculation-id']===calculationId);assert.ok(b,'the overview offers Reopen for '+calculationId);return b;};
 rig.switchTo=j=>{sandbox.LC_JOB.current=j;sandbox.ecWorkAfterRender(j);};
 return Object.assign(rig,{sandbox,body});
}

test('F1 fresh overview: Reopen waits for the hub of that job (delayed list), then shows the exact saved snapshot with field labels; repeating it writes nothing',async()=>{
 const f=await frame(),a=await f.save(f.jobs[0],WIRE,'Żyła — kitchen feeder');await f.redraw();
 assert.equal(f.get('ecCalcWork'),null,'fresh Jobs overview: no calculator form exists yet');assert.equal(f.get('ecCalcHub').getAttribute('hidden'),'','the hub is hidden and empty while no job is open');assert.equal(f.get('ecCalcHub').children.length,0);
 assert.equal(f.say().getAttribute('role'),'status');assert.equal(f.say().textContent,'');
 let release;f.gate=new Promise(r=>{release=r;});
 const pressed=f.reopen(a.calculationId).click();await settle();
 assert.equal(f.sandbox.LC_JOB.current.head.jobId,f.jobs[0].head.jobId);assert.equal(f.get('ecCalcWork'),null,'the list of the job is still being read: nothing is opened yet');
 assert.match(f.say().textContent,/^Opening /);assert.equal(f.say().getAttribute('data-kind'),'');
 f.gate=null;release();const [r]=await pressed;await settle();
 // The answer is an object literal of host-core.js, so its prototype is the frame realm's Object.prototype and deepStrictEqual
 // against a literal of this file can never hold, whatever it contains. Compared exactly on this realm's prototype instead
 // (f.local changes the realm only): a plain object with the one member ok === true and nothing else.
 assert.equal(Object.getPrototypeOf(r),f.realm.object,'the answer is a plain object of the frame realm');
 assert.deepEqual(f.local(r),{ok:true});
 const work=f.get('ecCalcWork');assert.ok(work,'the form exists after the hub was built');assert.equal(work.getAttribute('data-state'),'snapshot');assert.equal(work.getAttribute('data-tool'),'wire_sizing');
 const snap=f.get('ecCalcSnapshot').text,feet=C.describe('wire_sizing').fields.find(x=>x.name==='feet');
 assert.ok(snap.includes('version 1')&&snap.includes('Żyła — kitchen feeder'),snap);
 assert.ok(snap.includes(feet.label+' = 150'+(feet.unit?' '+feet.unit:'')),'the registry label and unit of the field are shown: '+snap);
 if(feet.label!=='feet')assert.ok(!/(^|[ ·:])feet = /.test(snap),'the raw field key is not shown');
 assert.equal(f.get('ecCalcField-feet').value,'150','the form holds exactly the saved input');assert.equal(f.get('ecCalcSave').disabled,true,'nothing is calculated by reopening');
 assert.equal(f.say().getAttribute('data-kind'),'ok');assert.match(f.say().textContent,/^Reopened .*version 1.*Nothing was calculated or saved\.$/);
 const rows=f.rows();await f.redraw();const [again]=await f.reopen(a.calculationId).click();await settle();
 assert.deepEqual(f.local(again),{ok:true});assert.equal(f.get('ecCalcWork').getAttribute('data-state'),'snapshot');
 assert.equal(f.saves,0,'no save was requested');assert.equal(f.rows(),rows,'no row was written');
});

test('F1 guards: a job switch during the wait, a rapid second press, a refused job card, an unreadable list and a newer version are all refused visibly',async()=>{
 const f=await frame(),a=await f.save(f.jobs[0],WIRE,'A feeder'),b=await f.save(f.jobs[1],{...WIRE,feet:60},'B garage');await f.redraw();
 // (1) another job is opened while the list of the requested job is being read
 let release;f.gate=new Promise(r=>{release=r;});
 let pressed=f.reopen(a.calculationId).click();await settle();f.switchTo(f.jobs[1]);await settle(2);f.gate=null;release();let [r]=await pressed;await settle();
 assert.equal(r.ok,false);assert.equal(f.say().getAttribute('data-kind'),'error');assert.match(f.say().textContent,/Another job was opened in the meantime\. Nothing was reopened/);
 assert.equal(f.get('ecCalcSnapshot'),null,'the calculation of job A was not opened into the hub of job B');assert.equal(f.sandbox.LC_JOB.current.head.jobId,f.jobs[1].head.jobId);
 // (2) two presses in a row: the later one wins, the earlier one completes late and changes nothing
 await f.redraw();const first=f.reopen(a.calculationId).click(),second=f.reopen(b.calculationId).click();
 const [[r1],[r2]]=await Promise.all([first,second]);await settle();
 assert.equal(r1.ok,false);assert.equal(r1.code,'SUPERSEDED');assert.deepEqual(f.local(r2),{ok:true});// exact, realm set aside: see the first F1 test
 assert.equal(f.sandbox.LC_JOB.current.head.jobId,f.jobs[1].head.jobId);assert.ok(f.get('ecCalcSnapshot').text.includes('B garage'));assert.match(f.say().textContent,/B garage/);
 assert.equal(f.get('ecCalcField-feet').value,'60');
 // (3) the job card cannot be replaced (an open job form) or the job is gone
 await f.redraw();f.get('ecCalcClose').click();f.refuseOpen=true;[r]=await f.reopen(a.calculationId).click();f.refuseOpen=false;
 assert.equal(r.ok,false);assert.match(f.say().textContent,/The job card could not be opened/);assert.equal(f.say().getAttribute('data-kind'),'error');assert.equal(f.get('ecCalcSnapshot'),null);
 // (4) the saved calculations cannot be listed
 f.failList=true;[r]=await f.reopen(a.calculationId).click();f.failList=false;await settle();
 assert.equal(r.ok,false);assert.match(f.say().textContent,/could not be read: fixture: the list could not be read\./);assert.equal(f.get('ecCalcSnapshot'),null);
 // (5) the calculation got a newer version after the overview was drawn: the old row is not opened as if it were current
 await f.redraw();const stale=f.reopen(a.calculationId);await f.save(f.jobs[0],{...WIRE,feet:175},'A feeder',{calculationId:a.calculationId,expectedRevisionId:a.revisionId});
 [r]=await stale.click();await settle();
 assert.equal(r.ok,false);assert.match(f.say().textContent,/now has version 2, newer than the one listed here/);assert.equal(f.get('ecCalcSnapshot'),null);
 const [ok]=await f.reopen(a.calculationId).click();await settle();
 assert.deepEqual(f.local(ok),{ok:true});assert.ok(f.get('ecCalcSnapshot').text.includes('version 2'));assert.equal(f.get('ecCalcField-feet').value,'175');
 assert.equal(f.saves,0,'none of these presses asked the store to save');assert.equal(f.rows(),3);
});

test('F7 Tools strip: the optional name is stored exactly, cleared after the save and never carried to another job; problem lines use the field label',async()=>{
 const f=await frame();f.switchTo(f.jobs[0]);await settle();
 const strip=f.get('panel-wiresizer').querySelector('ec-calc-strip'),input=strip.querySelector('ec-calc-strip-label'),save=strip.querySelector('ec-calc-strip-save');
 assert.ok(input&&save);assert.equal(input.getAttribute('maxlength'),'160');
 const label=strip.all().find(e=>e.tagName==='label');assert.equal(label.getAttribute('for'),input.id,'a real label names the field');assert.match(label.textContent,/Name of the saved calculation/);
 const NAME='Żyła <b>kuchnia</b> & feeder “A”';input.value='  '+NAME+'  ';await input.fire('input');
 f.sandbox.ecWorkAfterRender(f.jobs[0]);await settle();assert.equal(input.value,'  '+NAME+'  ','an ordinary redraw of the same job keeps the typed name');
 await save.click();await settle();
 assert.equal(f.saves,1);assert.match(strip.querySelector('ec-calc-strip-status').textContent,/^Saved to /);assert.equal(input.value,'','cleared after the save');
 const check=CS.createCalculationStore(f.db.indexedDB,{crypto:webcrypto,readJob:async()=>({ok:false})}),listed=await check.list(f.jobs[0].head.jobId);check.close();
 assert.equal(listed.calculations.length,1);assert.equal(listed.calculations[0].current.label,NAME,'the record holds the typed text, only without the surrounding spaces');
 // The save went through the real store (closed request shape, engine run again, job version checked, one transaction): the one
 // row holds the form values as the registry normalizes them and the result the registry engine calculates for them.
 const saved=listed.calculations[0].current,fresh=C.evaluate('wire_sizing',WIRE);assert.equal(fresh.ok&&fresh.complete,true,JSON.stringify(fresh).slice(0,300));
 assert.equal(saved.origin,'tools');assert.equal(saved.jobId,f.jobs[0].head.jobId);assert.equal(saved.jobRevisionId,f.jobs[0].head.currentRevisionId);assert.equal(saved.revisionNumber,1);assert.equal(saved.parentRevisionId,null);
 assert.equal(saved.calculator.toolId,'wire_sizing');assert.equal(saved.calculator.inputFingerprint,fresh.fingerprint);
 assert.deepEqual(saved.input,fresh.result.normalizedInput,'the saved input is the registry input of the form values');assert.deepEqual(saved.result,fresh.result,'the saved result is the one the registry engine calculates for that input');
 assert.equal(f.rows(),1,'exactly one row was written');
 // shown as inert text wherever it appears (the DOM fixture throws on innerHTML)
 await f.redraw();const [r]=await f.reopen(listed.calculations[0].current.calculationId).click();await settle();assert.deepEqual(f.local(r),{ok:true});
 assert.ok(f.get('ecCalcSnapshot').text.includes('“'+NAME+'”'));assert.ok(f.get('ecCalcList').text.includes(NAME+' — '));assert.equal(f.get('ecCalcLabel').value,NAME);
 // a name typed for job A is not offered for job B
 input.value='only for A';await input.fire('input');f.switchTo(f.jobs[1]);await settle();assert.equal(input.value,'');
 // a control that holds no number: the problem line names the field by its registry label, not by its key
 f.switchTo(f.jobs[0]);await settle();await f.redraw();await f.reopen(listed.calculations[0].current.calculationId).click();await settle();
 const feet=C.describe('wire_sizing').fields.find(x=>x.name==='feet'),ctl=f.get('ecCalcField-feet');ctl.value='abc';await ctl.fire('input');await f.get('ecCalcRecalc').click();await settle();
 const current=f.get('ecCalcCurrent').text;assert.equal(f.get('ecCalcWork').getAttribute('data-state'),'invalid');assert.equal(f.get('ecCalcSave').disabled,true);
 assert.ok(current.includes(feet.label+(feet.unit?' ('+feet.unit+')':'')+': '),'the problem line names the field by its registry label and unit: '+current);
 if(feet.label!=='feet')assert.ok(!/(^|\s)(Error: )?feet: /.test(current),'no raw field key in the problem lines: '+current);
});

test('F7 fixture boundary: the realm adapter of this frame changes the realm only — the real store still refuses a wrong shape, a getter, a custom object, a long name, an edited result and a changed job; a refused save keeps the typed name and writes nothing',async()=>{
 const f=await frame(),job=f.jobs[0],ran=C.evaluate('wire_sizing',WIRE);assert.equal(ran.ok&&ran.complete,true,JSON.stringify(ran).slice(0,300));
 const good={jobId:job.head.jobId,expectedJobRevisionId:job.head.currentRevisionId,origin:'tools',label:'control',toolId:'wire_sizing',input:ran.result.normalizedInput,result:ran.result,parent:null};
 // What host-core.js hands to the store: an object literal of the frame realm whose members are of the model's realm.
 const literal=f.frameCopy(good);assert.equal(Object.getPrototypeOf(literal),f.realm.object);assert.deepEqual(Object.keys(literal),CS.REQUEST_KEYS);
 // (a) the cause of the failed run, kept as a control: the REAL store without the adapter refuses that literal for its realm
 // alone, by the plain-JSON guard of the model. That guard is not loosened, here or anywhere.
 const strict=CS.createCalculationStore(f.db.indexedDB,{crypto:webcrypto,readJob:f.readJob});
 let r=await strict.save(literal);assert.equal(r.ok,false);assert.equal(r.code,'VALIDATION');assert.equal(r.problems[0],'A calculation save needs exactly: '+CS.REQUEST_KEYS.join(', ')+'.');
 assert.equal(C.safeData(literal).ok,false,'the guard of the model is strict about the realm');assert.equal(C.safeData(good).ok,true);assert.equal(f.rows(),0);
 // (b) the adapter is exact: the same members and the same member objects on this realm's prototype; an object of this realm
 // or of a custom kind is passed on as it is; a getter stays a getter.
 const moved=f.local(literal);assert.notEqual(moved,literal);assert.deepEqual(moved,good);assert.equal(moved.input,good.input);assert.equal(moved.result,good.result);
 const custom=f.inFrame('new (class Reading{constructor(){this.feet=150;}})()'),trap=f.inFrame('(o=>{let calls=0;return {request:{...o,get label(){calls++;return "sneaked";}},calls:()=>calls};})')(good);
 assert.equal(f.local(good),good);assert.equal(f.local(custom),custom);
 const kept=Object.getOwnPropertyDescriptor(f.local(trap.request),'label');assert.equal(typeof kept.get,'function');assert.equal(Object.hasOwn(kept,'value'),false);
 // (c) the store exactly as the application code gets it (the same wrapper, through the adapter): each refusal is the real store's.
 const store=f.frameStore(),refused=async(request,code,text)=>{const rows=f.rows(),x=await store.save(request);assert.equal(x.ok,false,JSON.stringify(x).slice(0,300));assert.equal(x.code,code);assert.match(x.problems.join(' '),text);assert.equal(f.rows(),rows,'nothing was written');};
 const {parent:omitted,...short}=good;assert.equal(omitted,null);
 await refused(f.frameCopy({...good,extra:1}),'VALIDATION',/needs exactly: jobId, /);// one member too many
 await refused(f.frameCopy(short),'VALIDATION',/needs exactly: jobId, /);// one member missing
 await refused(trap.request,'VALIDATION',/needs exactly: jobId, /);// a getter instead of a value
 await refused(f.frameCopy({...good,input:custom}),'VALIDATION',/needs exactly: jobId, /);// a custom object as a member
 await refused(f.frameCopy({...good,label:'x'.repeat(161)}),'VALIDATION',/at most 160 characters/);// the name limit of the model
 await refused(f.frameCopy({...good,result:{...ran.result,inputFingerprint:ran.fingerprint+'0'}}),'RESULT_NOT_CURRENT',/does not match what the calculator produces/);// an edited result
 await refused(f.frameCopy({...good,expectedJobRevisionId:id('jrev1_',99)}),'JOB_CHANGED',/changed since it was shown/);// another job version than the one shown
 assert.equal(trap.calls(),0,'the getter of a request is never called — not by the adapter, not by the store');
 // (d) the real strip while the job card shown is no longer the current one: the job guard of the store answers through the
 // adapter, the reason is shown, the typed name is kept and nothing is written.
 f.switchTo({head:{...job.head,currentRevisionId:id('jrev1_',99)},revision:job.revision});await settle();
 const strip=f.get('panel-wiresizer').querySelector('ec-calc-strip'),input=strip.querySelector('ec-calc-strip-label'),status=strip.querySelector('ec-calc-strip-status');
 input.value='kept name';await input.fire('input');const asked=f.saves;await strip.querySelector('ec-calc-strip-save').click();await settle();
 assert.equal(f.saves,asked+1,'the strip asked the store once');
 assert.match(status.textContent,/^The target job changed since it was shown\..* Nothing was added to the job\. Reopen the job card in Jobs, then save again\.$/);
 assert.equal(input.value,'kept name','a refused save keeps the typed name');assert.equal(f.rows(),0,'nothing was written');
 // (e) the valid request through the same wrapper: stored once by the real store, exactly as asked.
 r=await store.save(literal);assert.equal(r.ok,true,JSON.stringify(r).slice(0,300));assert.equal(r.duplicate,false);assert.equal(f.rows(),1);
 assert.equal(r.revision.label,'control');assert.equal(r.revision.jobId,job.head.jobId);assert.equal(r.revision.jobRevisionId,job.head.currentRevisionId);
 assert.deepEqual(r.revision.input,ran.result.normalizedInput);assert.deepEqual(r.revision.result,ran.result);
});

test('F7 archive summary (both frames, outside the generated block): version 2 shows calculation and version counts, version 1 says there are none',()=>{
 const base={jobVersions:1,readableResults:1,linkedResults:1,measurements:2,measurementVersions:3,materials:1,materialVersions:1,photos:1,photoVersions:1},texts=[];
 for(const file of ['core/mobile.html','candidate/browser/workspace/mobile.html']){
  const html=fs.readFileSync(path.join(ROOT,file),'utf8'),m=/\nfunction lcArcSummary\(host, summary, warnings\) \{\n[\s\S]*?\n\}\n/.exec(html);assert.ok(m,file+': lcArcSummary found');
  const end=html.indexOf('EC-CALC:END');assert.ok(end>0&&m.index>end,file+': the function is outside the generated block');texts.push(m[0]);
  const run=summary=>{const lines=[],ctx=vm.createContext({lines,lcNote:(t,k)=>({t:String(t),k:k||''})});vm.runInContext(m[0]+';lcArcSummary({appendChild(n){lines.push(n.t);}},'+JSON.stringify(summary)+',[]);',ctx);return lines;};
  const v2=run({...base,calculations:3,calculationVersions:7}),v1=run(base);
  assert.ok(v2.includes('Saved calculations: 3 (7 versions).'),v2.join(' | '));assert.ok(v1.includes('Saved calculations: none in this archive.'),v1.join(' | '));
  assert.ok(v1[0].startsWith('Job versions: 1 · Linked results: 1/1 readable · Measurements: 2 (3 versions)'),'the existing line is unchanged');assert.equal(v1.length,3);
 }
 assert.equal(texts[0],texts[1],'the same authored function in both frames');
});
