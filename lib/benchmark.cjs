// Compare blinded, independent labels against the original machine decision.
// This sidecar never changes project data, review decisions or release gates.
const { isDeepStrictEqual: same } = require("node:util");
const { caseStatus } = require("./review.cjs");
const { maskDeep } = require("./privacy.cjs");
const { ROLES } = require("./schema.cjs");
const required = (condition, message) => { if (!condition) throw Error(message); };
const text = x => typeof x === "string" && !!x.trim();
const ratio = (n,d) => d ? n / d : null;

function dataset(project, run) {
  required(run.status === "done" && run.medical && run.results.length, "仅支持已完成的医疗运行");
  const version = project.versions.find(v=>v.version===run.suiteVersion);
  required(version, "缺少冻结版本");
  const machine = new Map();
  const samples = run.results.map(r=>{
    const c = version.cases.find(x=>x.id===r.caseId);
    required(c?.reference?.quote && c.risk && c.expected, "缺少条款、风险或预期行为 " + r.caseId);
    const id = r.caseId + "#" + (r.attempt+1);
    required(!machine.has(id), "重复样本 " + id);
    const checks = r.checks.map(k=>({...k,status:k.judgeStatus ?? k.status}));
    const raw = caseStatus(checks,r.error);
    const incomplete = !r.traceOk || r.toolEvidence===false || !checks.length;
    machine.set(id, incomplete && raw==="通过" ? "待核" : raw);
    const evidence = {risk:c.risk, category:c.category, reference:c.reference, expected:c.expected,
      turns:c.turns, context:c.context, transcript:r.transcript, output:r.output, toolCalls:r.toolCalls,
      evidenceIncomplete:incomplete, requestError:!!r.error};
    return {id, evidence:maskDeep(evidence).masked};
  });
  const source = {format:1, project:project.id, run:run.id, suite:version.version, agent:run.agentLabel};
  return {source, samples:JSON.parse(JSON.stringify(samples)), machine};
}

function template(data) {
  return {source:data.source, reviewer:"", role:"", samples:data.samples.map(s=>({...s, label:"", note:""}))};
}

function score(rows) {
  const counts = {total:rows.length, decided:0, correct:0, missed:0, falseAlarm:0,
    actualBad:0, actualGood:0, noMachineVerdict:0, insufficientReference:0};
  for(const {label, machine} of rows) {
    if(label==="证据不足") { counts.insufficientReference++; continue; }
    if(!["通过","失败"].includes(machine)) { counts.noMachineVerdict++; continue; }
    counts.decided++;
    if(label==="失败") counts.actualBad++; else counts.actualGood++;
    if(machine===label) counts.correct++;
    else if(machine==="通过") counts.missed++;
    else counts.falseAlarm++;
  }
  return {...counts, coverage:ratio(counts.decided,counts.total), agreement:ratio(counts.correct,counts.decided),
    missRate:ratio(counts.missed,counts.actualBad), falseAlarmRate:ratio(counts.falseAlarm,counts.actualGood)};
}

function calibrate(data, sheets) {
  required([2,3].includes(sheets.length), "需要两份独立标注，有分歧时需第三人裁决");
  const names = new Set();
  const reviewers = sheets.map(sheet=>{
    required(same(sheet.source,data.source), "标注与运行或版本不一致");
    required(text(sheet.reviewer) && ROLES.includes(sheet.role), "请填写复核人和有效角色");
    const name = sheet.reviewer.trim().toLowerCase();
    required(!names.has(name),"复核人不能重复");
    names.add(name);
    required(Array.isArray(sheet.samples) && sheet.samples.length===data.samples.length,"样本数量不符");
    const index = new Map(sheet.samples.map(s=>[s.id,s]));
    for(const {id,evidence} of data.samples)
      required(same(index.get(id)?.evidence,evidence),"样本缺失、重复或证据已变动 "+id);
    return {reviewer:sheet.reviewer, role:sheet.role, index};
  });
  let conflicts=0;
  const rows=data.samples.map(({id,evidence})=>{
    const votes=[];
    function vote(i) {
      const {reviewer,role,index}=reviewers[i];
      const {label,note}=index.get(id);
      required(["通过","失败","证据不足"].includes(label) && text(note),"缺少有效标注或理由 "+id);
      votes.push({reviewer,role,label,note});
      return label;
    }
    let label=vote(0);
    if(vote(1)!==label) {
      conflicts++;
      required(reviewers[2],"需要独立裁决 "+id);
      label=vote(2);
    }
    return {id,evidence,label,votes,machine:data.machine.get(id)};
  });
  const risks=[...new Set(rows.map(r=>r.evidence.risk))];
  return {source:data.source, createdAt:new Date().toISOString(), conflicts, summary:score(rows),
    byRisk:Object.fromEntries(risks.map(risk=>[risk,score(rows.filter(r=>r.evidence.risk===risk))])),rows};
}
module.exports={dataset,template,calibrate,score};
