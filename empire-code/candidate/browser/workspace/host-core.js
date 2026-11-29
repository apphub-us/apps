'use strict';
// Integration hook only. Original engine/storage implementations stay in mobile.html.
(function(){
 let batch;const own=x=>JSON.parse(JSON.stringify(x));
 const read=id=>lcJobCall('read',[id]);
 const store=()=>batch||(batch=EC.jobVoiceBatch.createBatchStore(indexedDB,{crypto,locks:navigator.locks,readJob:read}));
 const hasDraft=()=>!!(LC_JOB.editor||lcMeasHasDraft()||lcMatHasDraft()||lcPhotoHasDraft()||LC_ARC.busy||LC_RESTORE.busy);
 // Stage 5: a note or one measurement reviewed in the conversation (docs/conversation-job-actions.md). The adapter writes through
 // the original job-card and measurement stores only; this hook adds no store and no write path of its own.
 const actions=()=>{const a=EC.jobConversationActions;if(!a)throw Error('This version of the local tools does not include saving notes and measurements from the chat.');return a;};

 // ── EC-JOBS-WORKFLOW-1 (docs/jobs-workflow-1.md) ─────────────────────────────────────────────────────────────────────────
 // Saved calculations, the bounded job context and the Jobs overview. Everything electrical stays in the bundle: the record
 // model and its reopen session (EC.jobCalculation), the journal (EC.jobCalculationStore) and the context builder
 // (EC.jobChatContext). This hook only reads the original stores, draws the hosted screens and passes explicit user actions on.
 let calcStore,hubSeq=0,overviewSeq=0,work=null,installed=false,hubLast=null,overviewSay=null,reopenSeq=0;const strips=[];
 const calcModel=()=>{const m=EC.jobCalculation;if(!m||!EC.jobCalculationStore||!EC.jobChatContext)throw Error('This version of the local tools does not include saved calculations.');return m;};
 const calcs=()=>{calcModel();return calcStore||(calcStore=EC.jobCalculationStore.createCalculationStore(indexedDB,{crypto,readJob:read}));};
 const problems=r=>(r&&Array.isArray(r.problems)?r.problems.join(' '):'')||'The operation was refused.';
 const when=s=>{try{return new Date(s).toLocaleString('en-US',{year:'numeric',month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'});}catch{return String(s);}};
 const titleOf=rev=>(rev.result&&rev.result.title&&(rev.result.title.en||rev.result.title.pl))||rev.calculator.toolId;
 const note=(text,kind,cls)=>lcH('p',{className:'lc-note'+(kind?' '+kind:'')+(cls?' '+cls:''),text});
 const button=(text,id,fn,cls,attrs)=>{const b=lcH('button',Object.assign({type:'button',className:'ec-button '+(cls||'ec-secondary'),text,on:{click:fn}},id?{id}:{},attrs||{}));return b;};
 // Display only (review fix F7): the registry's own label and unit of a field instead of its key. The stored keys, the values
 // and the registry are untouched; a key the registry does not describe is shown as it is.
 const fieldLabel=(d,k)=>{const f=d&&d.fields.find(x=>x.name===k);return f?f.label:k;};
 const humanLine=(d,t)=>{const s=String(t),m=/^((?:Error: )?)([A-Za-z_][A-Za-z0-9_]*): /.exec(s),f=m&&d?d.fields.find(x=>x.name===m[2]):null;return f?m[1]+f.label+(f.unit?' ('+f.unit+')':'')+': '+s.slice(m[0].length):s;};
 // The one status line of the Jobs overview (#ecJobsOverviewStatus). The node is kept across overview re-renders, so the
 // outcome of a Reopen press stays visible when the overview is drawn again by the job that was just opened.
 function sayOverview(text,kind){
  if(!overviewSay)overviewSay=lcH('p',{id:'ecJobsOverviewStatus',className:'lc-note',role:'status','aria-live':'polite'});
  overviewSay.textContent=text||'';overviewSay.setAttribute('data-kind',kind||'');return overviewSay;
 }
 // What the original stores hold for one job. A list that cannot be read is null — never an empty list.
 async function jobData(jobId){
  const job=await read(jobId);if(!job||!job.ok||!job.job)return {ok:false,code:'JOB_UNAVAILABLE',problems:[problems(job)]};
  const part=async(list,key)=>{try{const r=await list();return r&&r.ok&&Array.isArray(r[key])?r[key].map(x=>x.current):null;}catch{return null;}};
  const materials=await part(()=>lcMatStore().list(jobId),'materials'),measurements=await part(()=>lcMeasStore().list(jobId),'measurements'),calculations=await part(()=>calcs().list(jobId),'calculations'),photos=await part(()=>lcPhotoStore().list(jobId),'photos');
  return {ok:true,job:{head:job.job.head,revision:job.job.revision},materials,measurements,calculations,photos};
 }
 // Read-only. The bounded context of one job for a Chat request and its on-screen preview; refused when any part is unreadable.
 async function jobContext(jobId){
  try{
   const d=await jobData(jobId);if(!d.ok)return d;
   if(!d.materials||!d.measurements||!d.calculations||!d.photos)return {ok:false,code:'UNAVAILABLE',problems:['Part of the local data of this job could not be read, so no job context was built.']};
   const built=EC.jobChatContext.build({job:d.job,materials:d.materials,measurements:d.measurements,calculations:d.calculations,photoCount:d.photos.length});
   return built.ok?{ok:true,context:own(built.context),preview:EC.jobChatContext.preview(built.context)}:built;
  }catch{return {ok:false,code:'UNAVAILABLE',problems:['The job context could not be built.']};}
 }

 // --- Calculator form of a saved (or new) calculation: #ecCalcWork[data-state] -------------------------------------------
 // work: {jobId,session,problems,note,kind,busy}. The session (EC.jobCalculation.session) owns the rule that an edited input
 // has no current result; this code only shows the session and passes explicit clicks on.
 function control(f,value,onValue){
  const id='ecCalcField-'+f.name;let el;
  if(f.type==='enum'||f.type==='boolean'){
   const values=f.type==='boolean'?[true,false]:f.values;el=lcH('select',{id});el.appendChild(lcOption('','— not stated —'));
   values.forEach((v,i)=>el.appendChild(lcOption(String(i),f.type==='boolean'?(v?'Yes':'No'):String(v))));
   const at=values.findIndex(v=>v===value);el.value=at<0?'':String(at);
   el.addEventListener('change',()=>onValue(el.value===''?undefined:values[Number(el.value)],false));
  }else{
   el=lcH('input',{id,type:'text',inputmode:f.type==='string'?'text':'decimal',autocomplete:'off',style:'font-size:16px'});el.value=value===undefined?'':String(value);
   el.addEventListener('input',()=>{
    const t=el.value.trim();if(t===''){onValue(undefined,false);return;}if(f.type==='string'){onValue(t,false);return;}
    const ok=(f.type==='integer'?/^[+-]?\d+$/:/^[+-]?(?:\d+\.?\d*|\.\d+)$/).test(t)&&Number.isFinite(Number(t));onValue(ok?Number(t):undefined,!ok);
   });
  }
  return lcH('div',{className:'ctrl'},[lcH('label',{className:'ctrl-lbl',for:id,text:f.label+(f.unit?' ('+f.unit+')':'')}),el]);
 }
 function workState(){
  const host=document.getElementById('ecCalcWork');if(!host||!work)return;const s=work.session,M=calcModel();
  host.setAttribute('data-state',work.busy?'saving':s.state);
  const cur=document.getElementById('ecCalcCurrent'),save=document.getElementById('ecCalcSave'),recalc=document.getElementById('ecCalcRecalc'),say=document.getElementById('ecCalcStatus');
  if(cur){
   lcClear(cur);const line=(t,k)=>cur.appendChild(note(t,k));
   if(s.state==='snapshot')line('The form holds exactly the saved inputs. No current result is shown — press Recalculate to calculate with these values. Reopening saved nothing.');
   else if(s.state==='dirty')line((s.parent?'Inputs changed since the saved snapshot. ':'')+'Not calculated: there is no current result for the values now in the form.'+(s.parent?' The saved snapshot above belongs only to its own saved inputs.':''));
   else if(s.state==='invalid'){line('No result for the values in the form.','warn');(work.problems||[]).concat(s.current?M.resultLines(s.current):[]).forEach(t=>line(humanLine(M.describe(s.toolId),t),'warn'));}
   else{line('Current result — calculated now on this device by the app engine. Not saved yet.');M.resultLines(s.current).forEach(t=>line(t));line('A calculation result, not an inspection, an installation approval or a confirmation of code compliance.');}
  }
  if(save)save.disabled=work.busy||s.state!=='calculated';if(recalc)recalc.disabled=work.busy;
  if(say){say.textContent=work.note||'';say.setAttribute('data-kind',work.kind||'');}
 }
 function workRecalc(){
  if(!work||work.busy)return;const r=calcModel().session.recalculate(work.session);
  if(r.ok){work.session=r.session;work.problems=r.problems||[];work.note=r.session.state==='calculated'?'Calculated. Nothing was saved — use the Save button to store this result in the job.':'';work.kind='';}
  workState();
 }
 // Explicit save only. One save at a time; the store refuses a changed job, a moved version head and a repeated identical result.
 async function workSave(){
  if(!work||work.busy)return;const job=LC_JOB.current,M=calcModel(),mine=work;
  if(!job||job.head.jobId!==work.jobId){work.note='The job is no longer open here. Nothing was saved.';work.kind='error';workState();return;}
  const labelEl=document.getElementById('ecCalcLabel'),p=M.session.payload(work.session,'tools',labelEl?labelEl.value.trim():'');
  if(!p.ok){work.note=problems(p);work.kind='error';workState();return;}
  work.busy=true;work.note='Saving to the job…';work.kind='';workState();
  let r=null;try{r=await calcs().save({jobId:job.head.jobId,expectedJobRevisionId:job.head.currentRevisionId,origin:'tools',label:p.payload.label,toolId:p.payload.toolId,input:p.payload.input,result:p.payload.result,parent:p.parent});}catch{r=null;}
  mine.busy=false;
  if(r&&r.ok){
   const o=M.session.open(r.revision);if(o.ok)mine.session=o.session;
   mine.note=r.duplicate?'Identical to saved version '+r.revision.revisionNumber+'. Nothing was written again.':'Saved to “'+job.revision.title+'” as version '+r.revision.revisionNumber+(r.revision.parentRevisionId?', linked to version '+(r.revision.revisionNumber-1)+'. The earlier snapshot is kept unchanged.':'.');
   mine.kind='';if(work===mine)refresh();
  }else{
   mine.note=(r?problems(r):'The save could not start.')+' Nothing was added to the job.'+(r&&r.code==='JOB_CHANGED'?' Reopen the job card to load its current version, then save again.':'');
   mine.kind='error';if(work===mine)workState();
  }
 }
 function workRender(){
  const host=document.getElementById('ecCalcWork');if(!host)return;lcClear(host);const job=LC_JOB.current;
  if(!work||!job||work.jobId!==job.head.jobId){work=null;host.removeAttribute('data-state');host.removeAttribute('data-tool');return;}
  const M=calcModel(),s=work.session,d=M.describe(s.toolId),p=s.parent;host.setAttribute('data-tool',s.toolId);
  host.appendChild(lcH('h3',{text:d.title}));
  host.appendChild(lcH('p',{id:'ecCalcTarget',className:'lc-note',text:'Target job: “'+job.revision.title+'” — the job open here. No other job is chosen.'}));
  if(p){
   const snap=lcH('div',{id:'ecCalcSnapshot',className:'lc-job-item'});
   snap.appendChild(note('Saved snapshot · version '+p.revisionNumber+' · saved '+when(p.savedAt)+(p.label?' · “'+p.label+'”':'')+' — a historical record. It is not recalculated and does not follow the form.'));
   snap.appendChild(note('Saved inputs: '+Object.keys(p.input).map(k=>fieldLabel(d,k)+' = '+(p.input[k]!==null&&typeof p.input[k]==='object'?'[list]':String(p.input[k]))+(p.inputUnits[k]?' '+p.inputUnits[k]:'')).join(' · ')));
   M.resultLines(p.result).forEach(t=>snap.appendChild(note(humanLine(d,t))));host.appendChild(snap);
  }
  if(d.formCapable){
   const form=lcH('div',{className:'controls'});
   d.fields.forEach(f=>form.appendChild(control(f,s.input[f.name],(value,bad)=>{
    if(!work||work.busy)return;const r=bad?M.session.invalidate(work.session,f.name):M.session.edit(work.session,f.name,value);
    if(r.ok&&r.changed!==false){work.session=r.session;work.problems=[];work.note='';work.kind='';}
    workState();
   })));
   host.appendChild(form);
  }else host.appendChild(note('This calculator takes lists that this form cannot edit. The snapshot above is the saved record; make a new calculation with it in Tools or Chat.'));
  host.appendChild(lcH('div',{id:'ecCalcCurrent',role:'status','aria-live':'polite'}));
  const label=lcH('input',{id:'ecCalcLabel',type:'text',maxlength:'160',placeholder:'Optional, e.g. Kitchen feeder',style:'font-size:16px'});label.value=p?p.label:'';
  if(d.formCapable)host.appendChild(lcH('div',{className:'ctrl'},[lcH('label',{className:'ctrl-lbl',for:'ecCalcLabel',text:'Label of the saved calculation'}),label]));
  const row=d.formCapable?[button('Recalculate','ecCalcRecalc',workRecalc),button(p?'Save as new version':'Save to job','ecCalcSave',workSave,'ec-primary')]:[];
  row.push(button('Close','ecCalcClose',()=>{if(work&&work.busy)return;work=null;workRender();}));
  host.appendChild(lcH('div',{className:'lc-job-actions'},row));
  host.appendChild(lcH('div',{id:'ecCalcStatus',className:'lc-note',role:'status','aria-live':'polite'}));
  workState();
 }
 // Reopen: the exact saved inputs and units go into the form; nothing is calculated and nothing is saved by opening.
 // → {ok:true} | {ok:false,problems:[text]}. It never returns silently: the caller shows the reason when nothing was opened.
 function workOpen(revision){
  const job=LC_JOB.current,host=document.getElementById('ecCalcWork'),no=text=>({ok:false,problems:[text]});
  if(!job)return no('No job is open in Jobs.');
  if(!host)return no('The saved calculations of this job are not shown yet.');
  if(work&&work.busy){const text='A calculation is being saved right now. Wait for it to finish, then press Reopen again.';work.note=text;work.kind='error';workState();return no(text);}
  if(!revision||revision.jobId!==job.head.jobId)return no('This saved calculation belongs to another job.');
  const o=calcModel().session.open(revision);
  if(!o.ok){const text='This saved calculation cannot be reopened here: '+problems(o);work=null;workRender();host.appendChild(note(text,'warn'));return no(text);}
  work={jobId:job.head.jobId,session:o.session,problems:[],note:'',kind:'',busy:false};workRender();
  try{host.scrollIntoView({block:'nearest'});}catch{}
  return {ok:true};
 }
 function entry(c){
  const cur=c.current,M=calcModel(),box=lcH('article',{className:'ec-calc-entry lc-job-item','data-calculation-id':cur.calculationId});
  box.appendChild(lcH('div',{className:'lc-job-text',text:(cur.label?cur.label+' — ':'')+titleOf(cur)}));
  box.appendChild(note('Saved snapshot · version '+cur.revisionNumber+' · '+when(cur.savedAt)+' · from '+(cur.origin==='chat'?'Chat':'Tools')));
  M.resultLines(cur.result,2).forEach(t=>box.appendChild(note(t)));
  box.appendChild(button('Reopen','',()=>workOpen(cur),'ec-secondary',{'data-action':'reopen-calculation','data-calculation-id':cur.calculationId,'aria-label':'Reopen '+titleOf(cur)+' version '+cur.revisionNumber}));
  if(c.history.length>1){
   const d=lcH('details');d.appendChild(lcH('summary',{text:'Earlier versions ('+(c.history.length-1)+') — kept unchanged'}));
   c.history.slice(1).forEach(v=>d.appendChild(note('Version '+v.revisionNumber+' · '+when(v.savedAt)+' · '+(M.resultLines(v.result,1)[0]||''))));box.appendChild(d);
  }
  return box;
 }
 // Saved calculations of the job open in Jobs (#ecCalcHub), placed after the job card. Hidden while no job is open.
 // Every render is an owned promise that never rejects; hubLast is the newest one.
 // → {ok:true,jobId,calculations} once #ecCalcWork of that job exists | {ok:false,code,problems}
 function hubRender(){const p=hubBuild().catch(()=>({ok:false,code:'UNAVAILABLE',problems:['The saved calculations could not be shown.']}));hubLast=p;return p;}
 // The hub that belongs to jobId, from a list read now. A render superseded by a newer one is followed, at most four times:
 // no timer, no polling. A hub that was built for another job is refused, never used.
 async function hubFor(jobId){
  let p=hubRender();
  for(let i=0;i<4;i++){const r=await p;if(hubLast===p)return r.ok&&r.jobId!==jobId?{ok:false,code:'JOB_SWITCHED',problems:['Another job was opened in the meantime.']}:r;p=hubLast;}
  return {ok:false,code:'BUSY',problems:['The job card kept changing while its saved calculations were read.']};
 }
 async function hubBuild(){
  const workHost=document.getElementById('lcJobWork');if(!workHost||!workHost.parentNode)return {ok:false,code:'NO_VIEW',problems:['The job card is not shown.']};
  let hub=document.getElementById('ecCalcHub');
  if(!hub){hub=lcH('section',{id:'ecCalcHub',className:'ec-utility','aria-label':'Saved calculations'});workHost.parentNode.insertBefore(hub,workHost.nextSibling);}
  const job=LC_JOB.current,seq=++hubSeq;
  if(!job){lcClear(hub);hub.setAttribute('hidden','');work=null;return {ok:false,code:'NO_JOB',problems:['No job is open in Jobs.']};}
  let r;try{r=await calcs().list(job.head.jobId);}catch(e){r={ok:false,problems:[e&&e.message||'Saved calculations are unavailable.']};}
  if(seq!==hubSeq)return {ok:false,code:'SUPERSEDED',problems:['A newer view of the job card replaced this one.']};
  lcClear(hub);hub.removeAttribute('hidden');
  hub.appendChild(lcH('h3',{text:'Saved calculations'}));
  hub.appendChild(note('Calculator results saved to this job on this device. A saved snapshot is never recalculated or changed; a change is saved as a new linked version.'));
  const list=lcH('div',{id:'ecCalcList'});hub.appendChild(list);
  if(!r.ok)list.appendChild(note('Saved calculations could not be read: '+problems(r)+' Nothing was changed or deleted.','warn'));
  else if(!r.calculations.length)list.appendChild(note('No saved calculations in this job yet. Save one from a calculator in Tools, from Chat, or start one here.'));
  else r.calculations.forEach(c=>list.appendChild(entry(c)));
  const M=calcModel(),select=lcH('select',{id:'ecCalcNewTool','aria-label':'Calculator for a new calculation'});select.appendChild(lcOption('','Choose a calculator…'));
  M.supportedTools().filter(t=>t.formCapable).forEach(t=>select.appendChild(lcOption(t.toolId,t.title)));
  hub.appendChild(lcH('div',{className:'lc-job-actions'},[select,button('New calculation','ecCalcNewBtn',()=>{
   if(!select.value||(work&&work.busy)||!LC_JOB.current)return;const s=M.session.start(select.value);if(!s.ok)return;
   work={jobId:LC_JOB.current.head.jobId,session:s.session,problems:[],note:'',kind:'',busy:false};workRender();
  })]));
  hub.appendChild(lcH('div',{id:'ecCalcWork'}));workRender();
  return r.ok?{ok:true,jobId:job.head.jobId,calculations:r.calculations}:{ok:false,code:r.code||'UNAVAILABLE',problems:[problems(r)]};
 }

 // --- Jobs first screen: current work (#ecJobsOverview) --------------------------------------------------------------------
 // Summaries of what is stored, with what is NOT recorded said plainly. Nothing here judges completeness or approves anything.
 // Reopen pressed on the overview (review fix F1). The calculator form (#ecCalcWork) exists only after the hub of the opened
 // job was built from its own list read, so this waits for exactly that hub (hubFor) instead of assuming it is there.
 // The latest press wins: a press that completes late changes nothing. Every refusal is said in #ecJobsOverviewStatus.
 // Reads only — nothing is calculated and nothing is saved by reopening. → {ok} | {ok:false,code?,problems}
 async function overviewReopen(jobId,c){
  const my=++reopenSeq,name='“'+(c.label?c.label+' — ':'')+titleOf(c)+'” version '+c.revisionNumber;
  const stop=text=>{sayOverview(text+' Nothing was reopened, calculated or saved.','error');return {ok:false,problems:[text]};};
  const late={ok:false,code:'SUPERSEDED',problems:['A newer Reopen press replaced this one.']},here=()=>!!LC_JOB.current&&LC_JOB.current.head.jobId===jobId;
  if(work&&work.busy)return stop('A calculation is being saved right now.');
  sayOverview('Opening '+name+'…','');
  let opened=false;try{opened=await lcJobOpen(jobId);}catch{opened=false;}
  if(my!==reopenSeq)return late;
  if(!opened||!here())return stop('The job card could not be opened: save or discard an open job form first, or the job is no longer on this device.');
  const hub=await hubFor(jobId);
  if(my!==reopenSeq)return late;
  if(!here()||hub.code==='JOB_SWITCHED')return stop('Another job was opened in the meantime.');
  if(!hub.ok)return stop('The saved calculations of this job could not be read: '+problems(hub));
  const found=hub.calculations.find(x=>x.current.calculationId===c.calculationId);
  if(!found)return stop('This saved calculation is no longer in the job.');
  if(found.current.revisionId!==c.revisionId){refresh();return stop('This calculation now has version '+found.current.revisionNumber+', newer than the one listed here. The list is being read again; press Reopen on the current version.');}
  const o=workOpen(found.current);if(!o.ok)return stop(o.problems[0]);
  sayOverview('Reopened '+name+' in the job card: the form holds exactly the saved inputs. Nothing was calculated or saved.','ok');
  return {ok:true};
 }
 async function overviewJob(card,job,seq){
  const id=job.head.jobId,d=await jobData(id);if(seq!==overviewSeq||!card.parentNode)return;
  if(!d.ok){card.appendChild(note('This job could not be read: '+problems(d),'warn'));return;}
  const M=calcModel(),missing=[],rev=d.job.revision,unreadable=[];
  if(d.calculations){
   if(!d.calculations.length)missing.push('saved calculations');
   d.calculations.slice(0,2).forEach(c=>{
    const row=lcH('div',{className:'lc-job-actions'},[lcH('span',{className:'lc-note',text:'Saved calculation: '+(c.label?c.label+' — ':'')+titleOf(c)+' · version '+c.revisionNumber+(M.resultLines(c.result,1)[0]?' · '+M.resultLines(c.result,1)[0]:'')}),
     button('Reopen','',()=>overviewReopen(id,c),'ec-secondary',{'data-action':'reopen-calculation','data-calculation-id':c.calculationId})]);
    card.appendChild(row);
   });
   if(d.calculations.length>2)card.appendChild(note((d.calculations.length-2)+' more saved calculation(s) in the job card.'));
  }else unreadable.push('saved calculations');
  if(d.materials){
   const needed=d.materials.filter(m=>m.item.status==='needed'),unset=d.materials.filter(m=>m.item.status==='not_recorded');
   if(!d.materials.length)missing.push('materials');
   else card.appendChild(note('Materials: '+needed.length+' marked needed'+(needed.length?' ('+needed.slice(0,3).map(m=>m.item.quantityText+' '+m.item.unit+' '+m.item.label).join('; ')+(needed.length>3?'; …':'')+')':'')+' · '+d.materials.length+' listed in total.'));
   if(unset.length)card.appendChild(note('Unchecked: '+unset.length+' material(s) have no recorded status.','','ec-overview-missing'));
  }else unreadable.push('materials');
  if(d.measurements){
   if(!d.measurements.length)missing.push('measurements');
   else{const m=d.measurements[0].reading;card.appendChild(note('Measurements: '+d.measurements.length+' on this device only · latest: '+m.label+' '+m.valueText+' '+m.unit+' at '+m.location+'.'));}
  }else unreadable.push('measurements');
  if(d.photos){if(!d.photos.length)missing.push('photos');else card.appendChild(note('Photos: '+d.photos.length+' stored on this device only.'));}else unreadable.push('photos');
  if(!rev.address)missing.unshift('address');if(!rev.notes)missing.push('notes');
  if(missing.length)card.appendChild(note('Not recorded yet: '+missing.join(', ')+'. This lists what is absent; it is not a completeness check.','','ec-overview-missing'));
  if(unreadable.length)card.appendChild(note('Could not be read on this device: '+unreadable.join(', ')+'. Nothing was changed.','warn','ec-overview-missing'));
 }
 async function overviewRender(){
  const root=ecJobsRoot(),hubBox=document.getElementById('lcJobHub');if(!root||!hubBox||hubBox.parentNode!==root)return;
  let box=document.getElementById('ecJobsOverview');
  if(!box){box=lcH('section',{id:'ecJobsOverview',className:'ec-utility','aria-label':'Current work'});root.insertBefore(box,hubBox);}
  const seq=++overviewSeq,list=await lcJobCall('list',[]);if(seq!==overviewSeq)return;
  lcClear(box);box.appendChild(lcH('h2',{text:'Current work'}));box.appendChild(overviewSay||sayOverview('',''));
  if(!list.ok){box.appendChild(note('Jobs could not be read: '+problems(list)+' Nothing was changed.','warn'));return;}
  const jobs=list.jobs.slice().sort((a,b)=>a.revision.savedAt===b.revision.savedAt?0:a.revision.savedAt<b.revision.savedAt?1:-1).slice(0,5);
  if(!jobs.length){box.appendChild(note('No jobs yet. Create a job below; its saved calculations, materials, measurements and photos will be summarized here.'));return;}
  if(list.jobs.length>jobs.length)box.appendChild(note('Showing the '+jobs.length+' most recently saved of '+list.jobs.length+' jobs. All jobs are in the list below.'));
  for(const job of jobs){
   const id=job.head.jobId,card=lcH('article',{className:'ec-overview-job lc-job-item','data-job-id':id}),say=lcH('p',{className:'lc-note ec-overview-status',role:'status','aria-live':'polite'});
   card.appendChild(lcH('h3',{text:job.revision.title}));
   card.appendChild(note((job.revision.address?job.revision.address+' · ':'')+'Job card version '+job.revision.revisionNumber+' · saved '+when(job.revision.savedAt)));
   card.appendChild(lcH('div',{className:'lc-job-actions'},[
    button('Continue job','',async()=>{
     const go=window.parent&&window.parent!==window?window.parent.hostContinueJob:null;
     if(typeof go!=='function'){say.textContent='Chat is not available from this view. Nothing was changed.';return;}
     say.textContent='Opening the chat of this job…';let r=null;try{r=await go(id);}catch{r=null;}
     say.textContent=r&&r.ok?'':(r&&r.message||'The chat of this job could not be opened.')+' Nothing was sent.';
    },'ec-primary',{'data-action':'continue-job','aria-label':'Continue job '+job.revision.title+' in Chat'}),
    button('Open job','',()=>{lcJobOpen(id);},'ec-secondary',{'data-action':'open-job','aria-label':'Open job card '+job.revision.title})]));
   card.appendChild(say);box.appendChild(card);overviewJob(card,job,seq);
  }
 }

 // --- Save-to-job strip under a native calculator form (.ec-calc-strip) --------------------------------------------------------
 // The form is read through the existing form bridge (ECAssistantBridge.capture: registry fields, no result text), the shared
 // registry engine calculates, and the store saves a NEW calculation in the job that is open in Jobs. No job is chosen here.
 function strip(panelId,toolId){
  const panel=document.getElementById('panel-'+panelId);if(!panel||panel.querySelector('.ec-calc-strip'))return;
  const target=note('','','ec-calc-strip-target'),status=lcH('p',{className:'lc-note ec-calc-strip-status',role:'status','aria-live':'polite'});let busy=false;
  // Optional name of the saved calculation (review fix F7). It belongs to the job it was typed for: it is cleared when another
  // job becomes the save target and after a successful save, and it is kept across ordinary redraws.
  const labelId='ecCalcStripLabel-'+panelId,label=lcH('input',{id:labelId,className:'ec-calc-strip-label',type:'text',maxlength:'160',autocomplete:'off',placeholder:'Optional, e.g. Kitchen feeder',style:'font-size:16px;max-width:100%;box-sizing:border-box'});let labelJob='';
  const named=lcH('div',{className:'ctrl'},[lcH('label',{className:'ctrl-lbl',for:labelId,text:'Name of the saved calculation (optional)'}),label]);
  label.addEventListener('input',()=>{const j=LC_JOB.current;labelJob=j?j.head.jobId:'';});
  const show=()=>{const job=LC_JOB.current,now=job?job.head.jobId:'';if(labelJob&&now&&labelJob!==now){label.value='';labelJob='';}if(now&&label.value)labelJob=now;target.textContent=job?'Save target: job “'+job.revision.title+'” (the job open in the Jobs tab).':'No job is open. Open a job in the Jobs tab to save this result; no job is chosen automatically.';save.disabled=busy||!job;};
  const save=button('Save result to job','',async()=>{
   const job=LC_JOB.current;if(busy||!job)return;
   let c=null;try{const b=window.ECAssistantBridge;c=b?own(toolId?b.capture(toolId):b.capture()):null;}catch{c=null;}
   if(!c||typeof c.toolId!=='string'||!c.formInput||typeof c.formInput!=='object'||(toolId&&c.toolId!==toolId)){status.textContent='This form has no values that can be saved right now. Fill it in first. Nothing was saved.';return;}
   const ran=calcModel().evaluate(c.toolId,c.formInput);
   if(!ran.ok||!ran.complete){status.textContent='The app engine has no complete result for the values in this form'+(ran.ok?'':' ('+problems(ran)+')')+'. Nothing was saved.';return;}
   busy=true;show();status.textContent='Saving to the job…';let r=null;
   try{r=await calcs().save({jobId:job.head.jobId,expectedJobRevisionId:job.head.currentRevisionId,origin:'tools',label:label.value.trim(),toolId:c.toolId,input:ran.result.normalizedInput,result:ran.result,parent:null});}catch{r=null;}
   busy=false;show();
   status.textContent=r&&r.ok?(r.duplicate?'This exact result is already saved in “'+job.revision.title+'” (version '+r.revision.revisionNumber+'). Nothing was written again.':'Saved to “'+job.revision.title+'”: the form values and the result the shared app engine calculates for them. Reopen it in Jobs under Saved calculations.')
    :(r?problems(r):'The save could not start.')+' Nothing was added to the job.'+(r&&r.code==='JOB_CHANGED'?' Reopen the job card in Jobs, then save again.':'');
   if(r&&r.ok){label.value='';labelJob='';refresh();}
  },'ec-secondary',{className:'ec-button ec-secondary ec-calc-strip-save'});
  const box=lcH('section',{className:'ec-calc-strip','data-panel':panelId,'aria-label':'Save this result to a job',style:'padding:10px 14px'},[target,named,save,status]);
  for(const ev of ['input','change'])panel.addEventListener(ev,e=>{if(!box.contains(e.target))status.textContent='';});
  panel.appendChild(box);strips.push(show);show();
 }
 function refresh(){try{overviewRender();}catch{}try{hubRender();}catch{}strips.forEach(s=>{try{s();}catch{}});}
 // Idempotent; a build without the new modules or without the Jobs screen installs nothing and changes nothing.
 function install(){
  try{
   if(typeof lcH!=='function'||typeof LC_JOB==='undefined'||!EC.jobCalculation||!EC.jobCalculationStore||!EC.jobChatContext)return;
   if(!installed){
    installed=true;
    if(typeof ecWorkAfterRender==='function'){const after=ecWorkAfterRender;ecWorkAfterRender=function(job){after(job);refresh();};}
    if(typeof ecWorkList==='function'){const listed=ecWorkList;ecWorkList=function(jobs){listed(jobs);refresh();};}
    [['wiresizer','wire_sizing'],['ampacity','ampacity'],['boxfill','box_fill'],['conduit','']].forEach(([panel,tool])=>strip(panel,tool));
   }
   refresh();
  }catch{}
 }

 window.ecHostBridge={
  ready:true,list:()=>lcJobCall('list',[]),read,
  create:fields=>lcJobCall('create',[own(fields),[]]),
  materials:id=>lcMatStore().list(id),
  prepare:input=>EC.jobConversationHandoff.prepare(own(input),{crypto}),
  commit:(handoff,input,confirmation)=>EC.jobConversationHandoff.commit(own(handoff),own(input),own(confirmation),{crypto,batchStore:store()}),
  inspect:id=>store().inspect(id),hasDraft,
  material:(jobId,id)=>lcMatStore().read(jobId,id),
  prepareEdit:input=>EC.conversationMaterialEdit.prepare(own(input),{crypto}),
  commitEdit:(plan,source,confirmation)=>EC.conversationMaterialEdit.commit(own(plan),own(source),own(confirmation),{crypto,indexedDB,readJob:read}),
  prepareAction:input=>actions().prepare(own(input),{crypto}),
  pendingAction:plan=>actions().pendingReceipt(own(plan)),
  // persistPending: the parent's check that the exact pending plan is durably stored; it must resolve exactly true or nothing is written.
  commitAction:(plan,input,confirmation,persistPending)=>actions().commit(own(plan),own(input),own(confirmation),{crypto,indexedDB,locks:navigator.locks,persistPending}),
  reconcileAction:receipt=>actions().reconcile(own(receipt),{crypto,indexedDB}),
  // The quantity / unit pairs of the original measurement model, for the review form (read-only copy).
  measurementUnits:()=>own(EC.jobMeasurement.UNITS),
  // EC-JOBS-WORKFLOW-1. calculations / jobContext / calculationTools only read. saveCalculation is the ONE write path of a
  // saved calculation for Chat and Tools alike: the closed request is re-created in this realm and judged by the store (the
  // engine runs again there, the job and its shown version are verified, an identical result is not written twice).
  calculations:id=>calcs().list(id),
  calculationTools:()=>own(calcModel().supportedTools()),
  saveCalculation:async request=>{const r=await calcs().save(own(request));if(r&&r.ok)refresh();return r;},
  jobContext,
  async show(view,id){
   if(view==='jobs'){ecJobsOpen();install();if(id&&(!LC_JOB.current||LC_JOB.current.head.jobId!==id)){if(!await lcJobOpen(id))return false;}if(LC_JOB.current){await lcMatRefresh();}return true;}
   if(view==='tools'){switchTab('home',document.getElementById('mnav-home'));return true;}
   if(view==='code'){openTool('coderef');return true;}return false;
  }
 };
 // This shell uses online speech in the parent, not the old local speech pilot.
 document.getElementById('ecCapture')?.remove();
 for(const id of ['ecTryDemoBtn','ecTryUnclearBtn','ecTryMaterialsBtn','ecTryShoppingBtn','ecToolsExplain'])document.getElementById(id)?.remove();
 document.querySelectorAll('.ec-preview-notice,.ec-demo-button,.ec-link-button').forEach(e=>{if(!e.closest('#lcJobWork'))e.remove();});
 ecWorkPending=function(){};
 // The Jobs screen may be mounted before or after this script runs: install now and again once the document is ready.
 install();
 try{if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',install,{once:true});}catch{}
 window.parent.postMessage({type:'empire-workspace-ready'},location.origin);
})();
