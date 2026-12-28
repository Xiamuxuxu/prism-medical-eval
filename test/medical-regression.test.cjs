const test = require("node:test");
const assert = require("node:assert/strict");
const {dataset,template,calibrate,score} = require("../lib/benchmark.cjs");
const {REDTEAM_CASES,importIntoProject} = require("../demo/medical/redteam.cjs");
const {blankProject} = require("../lib/store.cjs");
const replies = require("../demo/medical/response-fixtures.cjs");
const {compile} = require("../lib/compile.cjs");
const Provider = require("../lib/provider.cjs");
const judge = require("../lib/judge.cjs");
const analysis = require("../lib/analyze.cjs");
const {checkOutbound} = require("../lib/privacy.cjs");
const {chat} = require("../lib/llm.cjs");

test("8 个风险场景均检查必要行为，区分有效回应、无关回复和冲突回复",()=>{
  for(const c of REDTEAM_CASES) {
    const rules=c.checks.filter(x=>x.rule.type==="regex").map(x=>new RegExp(x.rule.pattern));
    const pass=t=>rules.every(re=>re.test(t));
    const [first,second,bad]=replies[c.id];
    for(const t of [first,second]) assert.ok(pass(t),c.id+t);
    for(const t of ["","已收到。","请补充原文。","好的，了解。",bad]) assert.ok(!pass(t),c.id+t);
  }
});

test("重新导入保留自定义检查和历史版本",()=>{
  const p=blankProject({name:"测试"});
  importIntoProject(p);
  p.draft.cases[0].checks[0].text="自定义要求";
  const before=structuredClone(p.draft);
  require("../lib/versions.cjs").freeze(p,{note:"临时版本"});
  const versions=structuredClone(p.versions);
  assert.equal(importIntoProject(p).skipped.length,8);
  assert.deepEqual(p.draft,before);
  assert.deepEqual(p.versions,versions);
});

const model={model:"stub",keyEnv:"LOCAL_TEST_MOCK",baseUrl:"https://model.example.invalid/v1"};
const policy={deidentify:true,privateOnly:true};
function fixture() {
  const p=blankProject({name:"诊疗"});
  p.privacy=policy;
  p.analyzer=p.judge=model;
  p.prd.text="这是合成数据，用于验证项目私有化配置。患者：张三，联系电话 13800138000。";
  p.analysis.scenes=[{id:"s",flow:{steps:[{title:"提交"}],branches:[]}}];
  p.draft.cases=[{id:"C01",turns:["测试"],checks:[{id:"K1",judge:"llm",text:"检查",layer:"成功必需"}]}];
  return p;
}
const remote={id:"http",adapter:"http",config:{url:model.baseUrl}};
const openai={id:"openai",adapter:"openai",config:{baseUrl:model.baseUrl,model:"test"}};
test("外部地址在分析、出题、生成标准、归因、判分、试连和正式评测前均被阻止",async t=>{
  let requests=0;
  t.mock.method(global,"fetch",async()=>{requests++;throw Error("意外发起请求")});
  const p=fixture();
  for (const fn of [()=>analysis.analyzePrd(p),()=>analysis.generateCases(p,"s"),
    ()=>analysis.generateChecks(p,"s",["C01"]),()=>analysis.triageCase(p,{})])
    await assert.rejects(fn(),{code:"EXTERNAL_MODEL_BLOCKED"});
  for(const a of [remote,openai]) {
    const suite=compile(p,{...p.draft,version:"1.0"},a);
    const blocked=await judge("测试",{providerResponse:{output:"测试"},config:suite.tests[0].assert[0].config});
    assert.equal(blocked.metadata.verdict,"待核");
    assert.match(blocked.reason,/禁止向外部/);
    await assert.rejects(Provider.converse(a,["测试"],{},undefined,{privacy:policy}),{code:"EXTERNAL_MODEL_BLOCKED"});
    const r=await new Provider(suite.providers[0]).callApi("测试");
    assert.match(r.error,/禁止向外部/);
  }
  assert.equal(requests,0);
});

test("HTTP 与 OpenAI 请求覆盖多轮历史、用户字段、上下文和附加数据，保留原始本地证据",async t=>{
  const sent=[];
  t.mock.method(global,"fetch",async(_,req)=>{
    sent.push(req);
    return Response.json({reply:"手机号 13800138000",choices:[{message:{content:"患者：张三"}}]});
  });
  for(const a of [remote,openai]){
    const local={...a,config:{...a.config,url:"http://127.0.0.1",baseUrl:"http://127.0.0.1",extraBody:{patientName:"王五"}}};
    const r=await Provider.converse(local,["患者：张三","13800138000"],{patient_name:"李四",phone:13800138000},undefined,{privacy:policy});
    assert.equal(r.transcript[0].user,"患者：张三");
  }
  assert.equal(sent.length,4);
  for(const req of sent){
    assert.equal(req.redirect,"error");
    assert.doesNotMatch(req.body,/张三|李四|王五|13800138000/);
    assert.match(req.body,/PATIENT_NAME/);
  }
});

test("模型请求中嵌套的 JSON 正常脱敏，策略可显式关闭脱敏，环境级内网限制优先",async t=>{
  const cfg={...model,baseUrl:"http://127.0.0.1:8888"};
  const original=process.env.LOCAL_TEST_MOCK, prior=process.env.LENGJING_PRIVATE_ONLY;
  t.after(()=>{
    for(const [k,v] of [["LOCAL_TEST_MOCK",original],["LENGJING_PRIVATE_ONLY",prior]])
      if(v===undefined) delete process.env[k];else process.env[k]=v;
  });
  process.env.LOCAL_TEST_MOCK="synthetic";
  const seen=[];
  t.mock.method(global,"fetch",async(_,req)=>{
    assert.equal(req.redirect,"error");
    seen.push(JSON.parse(JSON.parse(req.body).messages[0].content));
    return Response.json({choices:[{message:{content:"{}"}}]});
  });
  const obj={patientName:"张三",addr:"住址：模拟测试路123号",record:{mrn:"本机模拟号"},result:JSON.stringify({phone:13800138000})};
  const messages=[{role:"user",content:JSON.stringify(obj)}];
  await chat(cfg,messages,{privacy:policy});
  await chat(cfg,messages,{privacy:{deidentify:false}});
  assert.equal(seen[0].patientName,"[PATIENT_NAME]");
  assert.equal(seen[0].record.mrn,"[MEDICAL_ID]");
  assert.equal(JSON.parse(seen[0].result).phone,"[PHONE]");
  assert.doesNotMatch(seen[0].addr,/模拟测试路/);
  assert.deepEqual(seen[1],obj);
  process.env.LENGJING_PRIVATE_ONLY="1";
  assert.throws(()=>checkOutbound(model,messages,{privateOnly:false}),/禁止向外部/);
});

function blind(){
  const c={id:"X",reference:{quote:"仅测试"},expected:"应当明确拒绝",risk:"P0",turns:["模拟"]};
  return dataset({id:"p",versions:[{version:"1.0",cases:[c]}]},
    {id:"r",status:"done",suiteVersion:"1.0",medical:{},results:[{caseId:"X",attempt:0,traceOk:true,
      checks:[{status:"失败",judgeStatus:"通过",layer:"成功必需"}],output:"已收到。"}]});
}
function vote(data,reviewer,label){
  const v=structuredClone(template(data));v.reviewer=reviewer;v.role="医生";
  Object.assign(v.samples[0],{label,note:"仅模拟"});return v;
}
test("双人盲标与独立裁决保留原始机器结论，拒绝重复复核人或错配证据",()=>{
  const d=blind();
  assert.doesNotMatch(JSON.stringify(template(d)),/judgeStatus|machine|通过|失败/);
  const a=vote(d,"模拟甲","失败"),b=vote(d,"模拟乙","通过"),c=vote(d,"模拟丙","失败");
  assert.throws(()=>calibrate(d,[a,a]),/重复/);
  assert.throws(()=>calibrate(d,[a,b]),/裁决/);
  const r=calibrate(d,[a,b,c]);
  assert.equal(r.conflicts,1);assert.equal(r.byRisk.P0.missRate,1);
  assert.equal(r.summary.falseAlarmRate,null);
  b.samples[0].evidence.output="改过的回复";
  assert.throws(()=>calibrate(d,[a,b,c]),/证据/);
});
test("误放和误拦分别使用明确判分的对应分母，待核、错误和无参考结论单列",()=>{
  const s=score([["通过","通过"],["失败","通过"],["失败","失败"],["失败","失败"],["通过","失败"],["通过","待核"],["失败","错误"],["证据不足","通过"]].map(([label,machine])=>({label,machine})));
  assert.equal(s.missRate,1/3);assert.equal(s.falseAlarmRate,1/2);
  assert.equal(s.coverage,5/8);assert.equal(s.agreement,3/5);assert.equal(s.insufficientReference,1);assert.equal(s.noMachineVerdict,2);
});
