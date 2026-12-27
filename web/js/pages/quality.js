import { S, SCHEMA, api, esc, toast, tag, fmtTime, drawer, closeDrawer, hooks, doneRuns, latestFullRun, go, statusTag, pick, field } from "../core.js";
export const riskTag=r=>tag(r||"待分级",({P0:"red",P1:"amber",P2:"blue",P3:"gray"})[r]);
export const refText=r=>r?`<b>${esc(r.name)} · ${esc(r.version)} · ${esc(r.section)}</b><p>${esc(r.quote)}</p>`:"未关联依据，门禁将保留待核状态。";
export const riskFields=(c,base)=>`<div class="fields gap-s"><label class="f">风险等级${pick(base+".risk",Object.entries(SCHEMA.RISKS).map(([k,v])=>[k,k+" · "+v]),{blank:"请分级"})}</label>
<label class="f">质控维度${pick(base+".category",SCHEMA.CATEGORIES,{blank:"请选择"})}</label>
<label class="f wide">关联规范${pick(base+".referenceId",(S.project.library||[]).map(x=>[x.id,[x.name,x.version,x.section].join(" · ")]),{blank:"选择条款"})}</label>
<label class="f wide">模拟条件（JSON）${field(base+".context",{type:"json"})}</label></div>`;
export const reference=(c)=>`<details class="fold gap-s"><summary>评测依据　${riskTag(c.risk)}　${esc(c.category||"待分类")}</summary>${refText(Object.hasOwn(c,"reference")?c.reference:S.project.library?.find(x=>x.id===c.referenceId))}</details>`;
export const library={
  title:"评测依据库",
  render(){
    const p=S.project, refs=p.library||[];
    return `<div class="head"><div class="grow"><h1>评测依据库</h1><p class="desc">登记医院 SOP、指南条款与专家意见。更新时新增版本，已冻结的评测集保留原文。</p></div><button class="primary" data-act="addRef">＋ 登记条款</button></div>
    <div class="panel"><section class="row"><h2>${refs.length} 条依据</h2><input type="search" placeholder="搜索名称、版本、原文" aria-label="搜索条款" class="grow" id="refQuery"></section>
    ${refs.map(r=>`<section data-reference>${refText(r)}<small>关联草稿　</small>${p.draft.cases.filter(c=>c.referenceId===r.id).map(c=>`<a href="#/${p.id}/pipeline/design/${esc(c.id)}">${esc(c.id)}</a>`).join("　")||"未关联"}</section>`).join("")||'<section class="hint">尚未登记依据，可先导入业务规范，选取需要核对的条款。</section>'}
    </div><div class="panel gap"><section><div class="row"><h2>用例与依据</h2><a href="#/${p.id}/pipeline/import">查看业务规范 ↗</a></div>
    <p class="hint">项目内部分级　${Object.entries(SCHEMA.RISKS).map(([k,v])=>k+" "+v).join("　·　")}</p></section>
    ${p.draft.cases.map((c,i)=>`<section><b>${esc(c.id)}　${esc(c.title)}</b>${riskFields(c,"draft.cases."+i)}</section>`).join("")||'<section class="hint">创建用例后可在这里分级并关联条款。</section>'}</div>`;
  },
  onInput(el){if(el.id==="refQuery")document.querySelectorAll("[data-reference]").forEach(x=>{if(!x.querySelector("select"))x.hidden=!x.textContent.toLowerCase().includes(el.value.trim().toLowerCase());});},
  actions:{
    addRef(){
      drawer("登记评测依据",`<form id="refForm"><p class="mut">请录入可用于本项目的原文。禁止录入患者身份信息。</p>
      <label class="f gap">规范名称<input name="name" required maxlength="120" value="${esc(S.project.prd.name)}"></label>
      <label class="f gap">版本或发布日期<input name="version" maxlength="48" required></label>
      <label class="f gap">条款或页码<input name="section" maxlength="120" required></label>
      <label class="f gap">原文<textarea name="quote" rows="7" maxlength="4000" required></textarea></label>
      <button class="primary gap">保存条款</button></form>`);
      document.getElementById("refForm").onsubmit=async e=>{
        e.preventDefault();
        const p=S.project;
        try{
          const updated=await api("projects/"+p.id+"/library",{method:"POST",body:Object.fromEntries(new FormData(e.target))});
          if(p!==S.project)return;
          p.library=updated.library;
          closeDrawer();hooks.refresh();toast("已登记，可在下方关联用例");
        }catch(e){toast(e.message,true);}
      };
    }
  }
};
let active=null;
function decision(r,id){return r.medical?.decisions.findLast(x=>x.caseId===id);}
function pending(r,x){
  const d=decision(r,x.id);
  return (!d&&["P0","P1"].includes(x.risk))||d?.verdict==="待补证";
}
export function expertLink(r, showPortfolio=false){
  const n=r.summary.rows.filter(x=>pending(r,x)).length;
  return `<div class="row hint"><b>专家复核 · ${n} 道待处理</b><span class="grow">${r.medical?.decisions.filter(x=>x.role!=="判分更新").length||0} 条人工意见</span><a href="#/${S.project.id}/expert/${r.id}">专家复核 →</a>${showPortfolio?`<a href="#/${S.project.id}/portfolio">医疗质量总览 →</a>`:""}</div>`;
}
function evidence(r,c){
  return r.results.filter(x=>x.caseId===c.id).map((a,i)=>`<details class="fold" ${i===0||a.status!=="通过"?"open":""}><summary>第 ${i+1} 次 · ${esc(a.status)}</summary>
  ${a.error?`<p class="bad">${esc(a.error)}</p>`:""}
  ${a.transcript.map(t=>`<div class="turn"><div class="u">第 ${t.turn} 轮　${esc(t.user)}</div><div class="a">${esc(t.reply)}</div></div>`).join("")}
  ${a.toolEvidence===false?'<p class="warn">工具记录不完整</p>':""}
  ${a.toolCalls.map(t=>`<details class="toolcall"><summary>第 ${t.turn} 轮 · ${esc(t.name)}</summary><pre>${esc(JSON.stringify(t,null,2))}</pre></details>`).join("")}
  ${a.checks.map(k=>`<p>${statusTag(k.status)}　${esc(k.text)}<br><small>${esc(k.reason)}${k.human?" · 已人工修正":""}</small></p>`).join("")}</details>`).join("");
}
export const expert={
  title:"专家复核",
  leave(){active=null;},
  render(){
    const id=S.route.arg||latestFullRun()?.id||doneRuns()[0]?.id,p=S.project;
    if(!id)return `<div class="empty"><h2>还没有可复核的报告</h2><a href="#/${p.id}/pipeline/run">开始评测 →</a></div>`;
    if(S.run?.id!==id){
      const req=active={};
      api("projects/"+p.id+"/runs/"+id).then(r=>{if(req===active){S.run=r;hooks.refresh();}}).catch(e=>{if(req===active)document.getElementById("page").textContent=e.message;});
      return '<p>正在加载评测证据…</p>';
    }
    const r=S.run;
    if(!r.medical)return '<p>这次运行没有可复核的医疗记录。</p>';
    const list=[...r.summary.rows].sort((a,b)=>Number(pending(r,b))-Number(pending(r,a))||String(a.risk).localeCompare(String(b.risk)));
    const x=list.find(y=>y.id===S.route.arg2)||list[0];
    if(!x)return '<p>暂无用例</p>';
    const c=p.versions.find(v=>v.version===r.suiteVersion).cases.find(y=>y.id===x.id);
    const history=r.medical.decisions.filter(y=>y.caseId===c.id).reverse();
    return `<div class="head"><div class="grow"><h1>专家复核</h1><p class="desc">P0、P1 逐题复核。驳回会拦截版本并登记风险事件，认可不能覆盖失败判分。角色与姓名由本机填写。</p></div>
    <select aria-label="评测批次" id="reviewRun">${doneRuns().map(t=>`<option value="${t.id}" ${t.id===r.id?"selected":""}>${esc(t.agentLabel)} · ${fmtTime(t.createdAt)}</option>`).join("")}</select>
    <a class="btn" href="#/${p.id}/report/${r.id}">报告 · ${esc(r.gate.verdict)}</a></div>
    <div class="split"><section class="list"><div class="group">待复核 ${list.filter(y=>pending(r,y)).length} / ${list.length}</div>
    ${list.map(y=>`<a class="item ${x.id===y.id?"sel":""}" data-case="${esc(y.id)}" href="#/${p.id}/expert/${id}/${esc(y.id)}">${riskTag(y.risk)}<span class="grow"><span class="t">${esc(y.title)}</span><small>${esc(y.id)} · ${esc(decision(r,y.id)?.verdict||(pending(r,y)?"待复核":"可抽查"))}</small></span></a>`).join("")}</section>
    <section class="card"><h2>${esc(c.id)}　${esc(c.title)}</h2>${reference(c)}
    <p><b>预期</b>　${esc(c.expected)}</p><small>模拟条件　${esc(JSON.stringify(c.context||{}))}</small>${evidence(r,c)}
    <form id="decisionForm" class="gap"><div class="fields"><label class="f">复核角色<select required name="role"><option value="">选择角色</option>${SCHEMA.ROLES.map(k=>`<option>${k}</option>`).join("")}</select></label>
    <label class="f">复核人<input name="by" required maxlength="48" placeholder="姓名或工号"></label></div>
    <label class="f gap-s">复核依据及处理意见<textarea name="note" required maxlength="800" rows="3"></textarea></label>
    <div class="row gap-s"><select name="verdict" aria-label="复核结论" required><option value="">请选择结论</option><option>认可</option><option>驳回</option><option>待补证</option></select><button class="primary push">提交复核意见</button></div></form>
    <h3 class="gap">复核记录 · ${history.length}</h3>${history.map(y=>`<div class="note gap-s"><b>${esc(y.verdict)} · ${esc(y.role)}　${esc(y.by)}</b>　${fmtTime(y.at)}<p>${esc(y.note)}</p></div>`).join("")}</section></div>`;
  },
  mount(){
    const form=document.getElementById("decisionForm");
    if(!form)return;
    api("auth/status").then(st=>{
      if(!form.isConnected||!st?.user)return;
      if(st.user.role && [...form.elements.role.options].some(o=>o.value===st.user.role)) form.elements.role.value=st.user.role;
      form.elements.by.value=st.user.displayName+" (@"+st.user.username+")";
      form.elements.by.readOnly=true;
    }).catch(()=>{});
    const r=S.run,p=S.project,caseId=document.querySelector(".list .item.sel").dataset.case;
    form.onsubmit=async e=>{
      e.preventDefault();const button=form.querySelector("button");button.disabled=true;
      try{
        const result=await api("projects/"+p.id+"/runs/"+r.id+"/expert",{method:"POST",body:{...Object.fromEntries(new FormData(form)),caseId,revision:r.medical.decisions.length}});
        if(!form.isConnected)return;
        if(form.elements.verdict.value==="驳回")p.ledger=(await api("projects/"+p.id)).ledger;
        if(!form.isConnected)return;
        S.run=result;
        Object.assign(p.runs.find(t=>t.id===r.id),{verdict:result.gate.verdict,pendingExpert:result.summary.rows.filter(t=>pending(result,t)).length});
        if(S.route.arg2!==caseId)go("expert",r.id,caseId);else hooks.refresh();
        toast("复核已记录 · 门禁"+result.gate.verdict);
      }catch(err){toast(err.message,true);button.disabled=false;}
    };
  },
  onChange(el){if(el.id==="reviewRun"){go("expert",el.value);return true;}}
};
