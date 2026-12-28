// Secondary report, entered from 评测记录. Keep the project workbench as the landing page.
import { S, esc, pct, tag, SCHEMA, bar } from "../core.js";
import { domains } from "./medical.js";
import { riskTag } from "./quality.js";

const name = p => esc(p.id.startsWith("demo-med-") ? domains[p.domain] || p.name : p.name);
const tile = (label, value, caption) =>
  `<div class="tile"><small>${label}</small><strong>${value}</strong><small>${caption}</small></div>`;

function projectRow(p) {
  const r = p.latest, root = "#/" + p.id + "/";
  const tone = r?.verdict === "放行" ? "green" : r?.verdict === "拦下" ? "red" : "amber";
  return `<tr>
    <td><a href="${root}pipeline/design"><b>${name(p)}</b></a><small>${p.id.startsWith("demo-med-")?"模拟 · ":""}${p.cases} 道用例 · ${p.checks} 项检查</small></td>
    <td>${r ? esc(r.label) : "—"}</td>
    <td class="num">${r ? `${r.passed} / ${r.total}${bar(r.total?r.passed/r.total:0)}` : "—"}</td>
    <td>${r ? `<a href="${root}expert">${tag(r.verdict,tone)}</a>` : tag("未评测")}</td>
    <td><a href="${root}${r?"report":"pipeline/import"}">${r?"报告":"导入"}</a>　<a href="${root}pipeline/run">评测 →</a></td>
  </tr>`;
}
export default {
  title:"医疗质量总览",
  render(){
    const data=[...S.projects].sort((a,b)=>Number(a.id.startsWith("demo-med-"))-Number(b.id.startsWith("demo-med-")) || Object.keys(domains).indexOf(a.domain)-Object.keys(domains).indexOf(b.domain));
    const sum=key=>data.reduce((n,x)=>n+(x.latest?.[key]||0),0);
    const total=sum("total"),passed=sum("passed"),pending=sum("pending");
    const queue=data.flatMap(p=>(p.latest?.issues||[]).map(x=>({...x,p}))).sort((a,b)=>String(a.risk).localeCompare(String(b.risk)));
    const levels=Object.keys(SCHEMA.RISKS).map((risk,i)=>({risk,n:data.reduce((n,x)=>n+(x.latest?.levels[i]||0),0)}));
    const unassigned=total-levels.reduce((n,x)=>n+x.n,0);
    if(unassigned>0)levels.push({risk:"未分级",n:unassigned});
    return `<div class="head"><div class="grow"><h1>医疗质量总览</h1><p class="desc">各项目最近一次完成的全量评测 · 自动判分与专家意见分开记录</p></div>
    <a class="btn" href="#/${S.project.id}/report">返回评测记录</a><a class="btn primary" href="#/new">＋ 新建评测项目</a></div>
    <div class="tiles">
    ${tile("评测项目",data.length,"全量评测 "+data.filter(x=>x.latest).length+" 个")}
    ${tile("评测用例",total,"最近全量评测")}
    ${tile("用例通过率",total?pct(passed/total):"—","全轮通过 "+passed+" 道")}
    ${tile("P0 失败用例",sum("major"),"失败即拦截")}
    ${tile("高风险用例",sum("high"),"P0 与 P1")}
    ${tile("待专家复核",pending,"含待补证用例")}</div>
    <div class="card gap"><div class="row"><h2>评测项目</h2><input class="grow" id="projectQuery" type="search" placeholder="搜索项目" aria-label="搜索项目"></div>
    <div class="tblwrap gap-s"><table class="tbl"><thead><tr><th>项目</th><th>Agent 版本</th><th class="num">通过用例</th><th>门禁</th><th>操作</th></tr></thead>
    <tbody id="projectRows">${data.map(projectRow).join("")}</tbody></table></div><p id="noMatch" class="hint" hidden>没有匹配的项目</p></div>
    <div class="cards c2 gap"><div class="card"><h2>用例风险分布</h2>
      <table class="tbl gap-s"><tbody>${levels.map(({risk,n})=>`<tr><td>${riskTag(risk)}　${esc(SCHEMA.RISKS[risk]||"")}</td><td class="num">${n} 道</td><td>${bar(total?n/total:0)}</td></tr>`).join("")}</tbody></table>
    </div><div class="card"><h2>优先复核 · ${pending} 道</h2>
      ${queue.map(x=>`<a class="row gap-s" href="#/${x.p.id}/expert/${x.p.latest.id}/${esc(x.id)}">${riskTag(x.risk)}<span class="grow">${esc(x.title)}</span><small>${name(x.p)} · ${esc(x.id)}</small></a>`).join("")||'<p class="hint">暂无待复核用例</p>'}
    </div></div>
    <p class="hint">风险等级为项目内部分级。内置项目使用合成数据，评测结果仅供测试环境质量分析。</p>`;
  },
  onInput(el){
    if(el.id!=="projectQuery")return;
    const rows=[...document.querySelectorAll("#projectRows tr")];
    rows.forEach(x=>x.hidden=!x.querySelector("b").textContent.toLowerCase().includes(el.value.trim().toLowerCase()));
    document.getElementById("noMatch").hidden=rows.some(x=>!x.hidden);
  }
};
