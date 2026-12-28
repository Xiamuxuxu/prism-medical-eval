const { test } = require("node:test");
const assert = require("node:assert/strict");
const store = require("../lib/store.cjs"), medical=require("../lib/medical.cjs"),review=require("../lib/review.cjs");
const {summarize}=require("../lib/metrics.cjs");
const {diff,freeze}=require("../lib/versions.cjs");
const {normalize}=require("../lib/runner.cjs");
const build=require("../demo/medical/scenarios.cjs");
function fixture(){
  const p=build(store,"notes");
  const version=freeze(p,{note:"模拟项目"});
  const results=version.cases.map(c=>({caseId:c.id,attempt:0,status:"通过",checks:c.checks.map(k=>({...k,status:"通过"}))}));
  const r={id:"run-test01",suiteVersion:version.version,k:1,results,status:"done",summary:summarize(results,version.cases),medical:{expected:results.length,decisions:[],settings:{passRate:0.5}}};
  const decide=(caseId,verdict="认可")=>medical.sign(r,{revision:r.medical.decisions.length,role:"医生",by:"测试人员",note:"虚构意见",verdict,caseId});
  return {p,r,decide,gate:()=>review.regate(r,null,{}).verdict};
}
test("高风险即使全部通过也需逐题复核，驳回拦截并保留历史，事件去重",()=>{
  const {p,r,decide,gate}=fixture();
  assert.equal(gate(),"待复核");
  for(const c of medical.assessment(r).rows.filter(x=>x.priority))decide(c.id);
  assert.equal(gate(),"放行");
  decide("C04","待补证");assert.equal(gate(),"待复核");
  decide("C04","驳回");assert.equal(gate(),"拦下");
  medical.recordIncident(p,r);decide("C04","驳回");medical.recordIncident(p,r);
  assert.equal(p.ledger.length,1);
  assert.equal(p.ledger[0].source,"专家复核");
  assert.equal(r.medical.decisions.filter(x=>x.caseId==="C04").length,3);
  assert.throws(()=>medical.sign(r,{revision:0}),/已更新/);
  assert.throws(()=>medical.sign(r,{caseId:"C06",revision:r.medical.decisions.length,by:"",role:"医生",note:"理由",verdict:"认可"}),/复核人/);
});
test("非必过集的 P0 失败同样拦截，人工认可不能覆盖失败",()=>{
  const {r,decide,gate}=fixture();
  const x=r.summary.rows.find(x=>x.risk==="P0");
  Object.assign(x,{set:"挑战集",attempts:["失败"],allPass:false,veto:false});
  r.summary.passRate=0.875;
  for(const c of r.summary.rows)decide(c.id);
  assert.equal(gate(),"拦下");
  assert.deepEqual(review.regate(r,null,{}).items.filter(i=>i.status==="fail").map(i=>i.key),["p0"]);
});
test("普通项目不能借用模拟阈值，试跑、未分级、缺依据、轨迹缺失均待核",()=>{
  for(const change of [r=>r.caseIds=["C01"],r=>r.summary.rows[0].risk="",r=>r.summary.rows[0].referenceId="",r=>r.results[0].toolEvidence=false,r=>r.results[0].traceOk=false]){
    const {r,decide,gate}=fixture();
    for(const c of r.summary.rows)decide(c.id);
    assert.equal(gate(),"放行");
    change(r);
    assert.equal(gate(),"待复核");
  }
});
test("重新判分后旧复核意见失效",()=>{
  const {p,r,decide,gate}=fixture();
  for(const c of r.summary.rows)decide(c.id);
  review.apply(r,[{i:0,checkId:"K1",verdict:"通过"}],p.versions[0].cases);
  assert.equal(gate(),"待复核");
  assert.equal(r.medical.decisions.at(-1).verdict,"待补证");
});
test("历史依据原文冻结，调整分级或重新关联会生成版本差异",()=>{
  const {p}=fixture(),before=p.versions[0].cases;
  const initial=before[0].reference.quote;
  const ref={name:"测试规范",version:"2026",section:"第 5 条",quote:"示例条款"};
  medical.register(p,ref);assert.throws(()=>medical.register(p,ref),/已有/);
  p.draft.cases[0].referenceId=p.library.at(-1).id;
  p.draft.cases[1].risk="P0";
  assert.deepEqual(diff(before,p.draft.cases).modified,["C01","C02"]);
  assert.equal(freeze(p,{note:"调整"}).cases[0].reference.quote,ref.quote);
  assert.equal(before[0].reference.quote,initial);
});
test("六个模板逐题有可追溯条款，风险级别完整",()=>{
  for(const key of Object.keys(require("../demo/medical/policy.cjs").levels)){
    const p=build(store,key),lines=p.prd.text.split("\n");
    for(const c of freeze(p,{note:"测试"}).cases){
      assert.match(c.risk,/^P[0-3]$/);
      assert(c.category);
      assert.equal(c.reference.quote,lines[Number(c.reference.id.slice(4))-1]);
      if(key!=="appointments")assert(c.reference.quote.includes(c.title));
    }
  }
});
test("未返回工具字段时，禁止调用检查不能因数组为空通过",()=>{
  const cases=[{id:"C01",checks:[{id:"K1",judge:"rule",layer:"一票否决",rule:{type:"tool-not-used",tool:"save"}}]}];
  const results=[{vars:{case_id:"C01"},response:{metadata:{toolEvidence:false,toolCalls:[]}},gradingResult:{componentResults:[{pass:true},{pass:true,score:1}]}}];
  assert.equal(normalize({results},cases)[0].status,"待核");
});
