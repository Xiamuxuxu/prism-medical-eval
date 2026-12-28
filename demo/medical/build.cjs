const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),{spawnSync}=require('node:child_process');
if(!process.env.LENGJING_DATA)throw Error('请指定空白演示数据目录 LENGJING_DATA');
const store=require('../../lib/store.cjs');
const templates={};
for(const [key,fails] of Object.entries({appointments:['C05','C06','C07'],followup:['C02','C05'],triage:['C03','C08'],notes:['C06','C07'],medication:['C03','C05'],diagnostic:['C03','C04']})){
 const p=require('./scenarios.cjs')(store,key);
 if(store.exists(p.id))throw Error('已存在 '+p.id);
 const {analysis,prd,draft,gate,tools,library}=p;
 templates[key]={library,analysis:{...analysis,confirmed:{}},prd:{name:prd.name,text:prd.text},draft,gate,tools};
 require('../../lib/versions.cjs').freeze(p,{version:'1.0',note:'模拟评测。合成输入与工具记录，人工编写规则，未作临床审核。'});
 store.save(p);
 let previous=null;
 for(const a of p.agents){
   const id=store.uid('run').toLowerCase();
   store.saveRun(p.id,{id,createdAt:new Date().toISOString(),status:'queued',suiteVersion:'1.0',agentId:a.id,agentLabel:a.name+' '+a.version,judgeMode:'rules',k:3,concurrency:2,caseIds:null,baselineRunId:previous});
   const child=spawnSync(process.execPath,[path.resolve(__dirname,'../../lib/runner.cjs'),p.id,id],{cwd:path.resolve(__dirname,'../..'),timeout:90000,encoding:'utf8',env:{...process.env,PROMPTFOO_CONFIG_DIR:path.join(store.ROOT,'promptfoo')}});
   if(child.status!==0)throw Error(child.error||child.stderr);
   const r=store.getRun(p.id,id);
   assert.equal(r.status,'done');
   assert.equal(r.gate.verdict, previous?'待复核':'拦下');
   assert.equal(r.results.length,draft.cases.length*r.k);
   assert(r.results.every(x=>x.traceOk&&!x.error));
   const bad=r.summary.rows.filter(x=>!x.allPass);
   console.log(key,a.version,r.summary.passed,r.gate.verdict,bad.map(x=>x.id));
   assert.deepEqual(bad.map(x=>x.id),previous?[]:fails);
   assert(bad.every(x=>x.veto && x.passed===0));
   previous=id;
   p.pipeline.run={state:'done',runId:id,at:r.finishedAt};
   p.pipeline.report={state:'review',runId:id,at:r.finishedAt};
   store.save(p);
 }
}
fs.writeFileSync(path.join(__dirname,'../../web/js/medical-templates.js'),'// Generated from demo/medical/build.cjs. No project identifiers or agents.\nexport const templates = '+JSON.stringify(templates,null,2)+';\n');
