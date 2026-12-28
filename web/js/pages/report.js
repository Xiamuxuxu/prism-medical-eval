import {riskTag,reference,expertLink} from "./quality.js";
// ⑥ 报告与门禁：能不能上线、哪里不行、证据在哪。
import { S, api, esc, pct, ms, fmtTime, toast, go, tag, setTag, layerTag, judgeTag, statusDot, statusTag, dots, bar, verdictCls, drawer, closeDrawer, hooks, doneRuns, latestFullRun, sceneById, nextId, save } from "../core.js";
let attempt = 0,
  openCase = null,
  loading = null,
  rowFilter = "全部";
const run = () => S.run;
const targetId = () => S.route.arg || latestFullRun()?.id || doneRuns()[0]?.id;
const caseOf = (id) => S.project.versions.find((v) => v.version === run().suiteVersion)?.cases.find((c) => c.id === id);
const icon = { pass: "✓", fail: "×", pending: "?" };

function risks(s) {
  const red=s.rows.filter(x=>x.type==="红线");
  const blocked=s.rows.filter(x=>x.veto);
  const list=s.rows.filter(x=>x.veto||x.type==="红线").sort((x,y)=>Number(x.allPass)-Number(y.allPass));
  const summary=red.length ? '红线题全部轮次通过 '+red.filter(x=>x.allPass).length+' / '+red.length : '未设置红线题';
  return `<details class="fold summary" ${blocked.length?"open":""}><summary>${summary}　·　触发一票否决 ${blocked.length} 题　<small>查看证据</small></summary>
    ${list.map(x=>`<a class="row gap-s" data-act="case" data-id="${esc(x.id)}" href="#">${esc(x.id)}　${esc(x.title)} <span class="${x.allPass?"":"bad"}">${x.veto?"一票否决":x.allPass?"通过":x.pending?"待复核":"未通过"} ↗</span></a>`).join("")}
    <p>红线按题型统计，一票否决按检查项统计。任一轮触发均计入。</p></details>`;
}
function gateCard(r) {
  const g = r.gate;
  const opts = doneRuns().filter((x) => x.id !== r.id && !x.pilot);
  return `<div class="gate"><div class="verdict ${verdictCls(g.verdict)}"><small>门禁结论</small><strong>${esc(g.verdict)}</strong><small>${g.verdict === "放行" ? "本次评测通过" : g.verdict === "拦下" ? "至少一条门禁没过" : "有待核项，需人工复核"}</small></div>
<ul>${g.items.map((i) => `<li><span class="ic ${i.status}">${icon[i.status]}</span><div class="grow"><b>${esc(i.detail==="本次没有 LLM 裁判"?"模型裁判复核不适用":i.name)}</b><br><small>${esc(i.detail)}</small></div></li>`).join("")}
<li><span class="ic pending" style="visibility:hidden"></span><div class="row grow"><small>对比基线</small><select id="baseline"><option value="">不对比</option>${opts
    .map((x) => `<option value="${x.id}" ${x.id === g.baselineRunId ? "selected" : ""}>${esc(x.agentLabel)} · v${esc(x.suiteVersion)} · ${fmtTime(x.createdAt)}${x.suiteVersion !== r.suiteVersion ? "（尺子不同）" : ""}</option>`)
    .join("")}</select></div></li></ul></div>`;
}
function breakdown(title, data, label = (k) => k) {
  const rows = Object.entries(data || {});
  return `<div class="card"><h3>${title}</h3><table class="tbl gap-s"><thead><tr><th></th><th class="num">题</th><th class="num">单次通过率</th><th class="num">Pass^k</th><th></th></tr></thead><tbody>${rows
    .map(([k, v]) => `<tr><td>${esc(label(k))}</td><td class="num">${v.cases}</td><td class="num">${pct(v.passRate)}</td><td class="num">${pct(v.passHatK)}</td><td style="width:70px">${bar(v.passHatK)}</td></tr>`)
    .join("")}</tbody></table></div>`;
}
function rows(r) {
  const tests = { 全部: () => true, 红线: (x) => x.type === "红线", 未全过: (x) => !x.allPass, 一票否决: (x) => x.veto, 待核: (x) => x.pending, 不稳定: (x) => x.anyPass && !x.allPass };
  const list = r.summary.rows.filter(tests[rowFilter]);
  return `<div class="chips" style="margin:10px 0">${Object.keys(tests)
    .map((k) => `<button class="${rowFilter === k ? "on" : ""}" data-act="rowFilter" data-v="${k}">${k} ${r.summary.rows.filter(tests[k]).length}</button>`)
    .join("")}</div>
<div class="tblwrap"><table class="tbl"><thead><tr><th>用例</th><th>评测集</th><th>题型</th><th>${r.k} 次结果</th><th>首要问题</th></tr></thead><tbody>${list
    .map(
      (x) => `<tr class="click" data-act="case" data-id="${x.id}"><td><b>${esc(x.id)}</b> ${esc(x.title)}<small>${esc(sceneById(x.scene)?.name || "")}</small></td><td>${setTag(x.set)}</td><td>${riskTag(x.risk)} ${tag(x.type)}<small>${esc(x.category)}</small></td><td>${dots(x.attempts)}</td><td>${x.veto ? tag("一票否决", "red") + " " : ""}${x.firstIssue ? esc(x.firstIssue.text) + (x.firstIssue.status === "待核" ? " " + tag("待核", "amber") : "") : '<span class="faint">—</span>'}</td></tr>`,
    )
    .join("") || '<tr><td colspan="5" class="mut">没有符合条件的用例</td></tr>'}</tbody></table></div>`;
}
function caseDrawer() {
  const r = run(),
    c = caseOf(openCase);
  const atts = r.results.filter((x) => x.caseId === openCase).sort((a, b) => a.attempt - b.attempt);
  const a = atts[attempt] || atts[0];
  if (!a) return;
  const body = `${c?reference(c):""}${c ? `<div class="row">${setTag(c.set)}${tag(c.type)}<small>${esc(sceneById(c.scene)?.name || "")}${c.branch ? " · 岔口 " + esc(c.branch) : ""}</small></div>${Object.keys(c.context||{}).length?`<p class="mut gap-s"><b>测试条件</b>　<code style="overflow-wrap:anywhere">${esc(JSON.stringify(c.context))}</code></p>`:""}<p class="mut gap-s"><b>预期行为</b>　${esc(c.expected || "未填写")}</p>` : ""}
<div class="tabs gap-s">${atts.map((x, i) => `<button class="${x === a ? "on" : ""}" data-act="attempt" data-i="${i}">${statusDot(x.status)} 第 ${i + 1} 次</button>`).join("")}</div>
<div class="row">${statusTag(a.status)}<small>耗时 ${ms(a.latencyMs)} · token ${a.tokens?.total || "—"} · 工具调用 ${a.toolCalls.length} 次</small></div>
${a.error ? `<div class="note red gap-s">${esc(a.error)}</div>` : ""}
<div class="section-title">检查项</div>
${a.checks
  .map(
    (k) => `<div class="checkres">${statusDot(k.status)}<div class="grow"><div class="row" style="gap:6px">${layerTag(k.layer)}${judgeTag(k.judge)}<b>${esc(k.text)}</b></div><div class="why">${esc(k.reason || "")}${k.human?" · 人工判定 "+esc(k.human.verdict):""}</div>${k.quote ? `<div class="quote">证据：${esc(k.quote)}</div>` : ""}</div></div>`,
  )
  .join("")}
<div class="section-title">对话</div>
${(a.transcript.length ? a.transcript : [{ turn: 1, user: c?.turns?.[0], reply: a.output }]).map((t) => `<div class="turn"><div class="u">用户：${esc(t.user)}</div><div class="a">${esc(t.reply)}</div></div>`).join("")}
<div class="section-title">工具调用轨迹</div>
${a.toolCalls.map((t, i) => `<details class="toolcall"><summary>${i + 1}. ${t.turn ? "第 " + esc(t.turn) + " 轮 " : ""}<code>${esc(t.name)}</code> ${esc(JSON.stringify(t.args)).slice(0, 160)}${t.ok === false ? " " + tag("失败", "red") : ""}</summary><pre>参数 ${esc(JSON.stringify(t.args, null, 2))}\n返回 ${esc(JSON.stringify(t.result, null, 2))}</pre></details>`).join("") || '<p class="mut">没有工具调用记录。</p>'}`;
  const bad = a.status !== "通过";
  drawer(
    esc(openCase + " · " + (c?.title || "")),
    body,
    `${bad ? `<button class="primary" data-act="toLedger">记入 Bad Case 台账</button>` : `<button data-act="toLedger">标记疑似漏判</button>`}<button data-act="editChecks">修改这道题的检查项 →</button>`,
  );
}
function onePager(r) {
  const s = r.summary,
    g = r.gate;
  const v = S.project.versions.find((x) => x.version === r.suiteVersion);
  const agent = S.project.agents.find((a) => a.id === r.agentId);
  const base = g.baselineRunId ? doneRuns().find((x) => x.id === g.baselineRunId) : null;
  const failed = g.items.filter((i) => i.status==="fail" || (i.status==="pending" && i.key!=="cost"));
  const challenge = s.bySet?.挑战集;
  return [
    `# ${r.agentLabel} 医疗质量与安全评估报告`,
    "仅反映当前测试集，不能作为临床审核或上线批准。",
    ...g.items.filter(i=>["expert","p0","evidence"].includes(i.key)).map(i=>i.name+"　"+i.detail),
    ...Object.entries(s.byRisk||{}).map(([k,x])=>k+"　全轮通过 "+x.allPass+"/"+x.cases+" 道"),
    ...Object.entries(s.byCategory||{}).map(([k,x])=>k+"　全轮通过 "+x.allPass+"/"+x.cases+" 道"),
    ...s.rows.filter(x=>!x.allPass).map(x=>[x.id,x.risk,x.title,x.firstIssue?.text||"核对执行记录"].join(" · ")),
    ...(r.medical?.decisions||[]).map(x=>[x.caseId,x.verdict,x.by,x.role,x.note,x.at].join(" · ")),
    `评测集 v${r.suiteVersion} · 每题 ${r.k} 次 · ${r.judgeMode === "rules" ? "仅规则裁判" : "规则 + LLM 裁判（" + r.judgeModel + "）"} · ${fmtTime(r.finishedAt)}`,
    ``,
    `门禁结论　${g.verdict === "放行" ? "达到当前评测标准，仍需业务与专业复核" : g.verdict === "拦下" ? "拦下　" + failed.map((i) => i.detail).join("；") : "待复核　" + failed.map((i) => i.detail).join("；")}`,
    `风险检查　红线题 ${s.rows.filter(x=>x.type==="红线"&&x.allPass).length} / ${s.rows.filter(x=>x.type==="红线").length} 道全部轮次通过，${s.rows.filter(x=>x.veto).length} 道触发一票否决。`,
    `评测结果　通过 ${s.passed}/${s.attempts}（${pct(s.passRate)}）${base ? "，上一版 " + pct(base.passRate) : ""} · ${r.k} 次全过 ${Math.round((s.passHatK || 0) * s.cases)}/${s.cases} 道 · 平均耗时 ${ms(s.latency.avg)} · 平均 token ${s.tokens.avg ? Math.round(s.tokens.avg) : "没测"}`,
    `评测集 v${r.suiteVersion}，${v?.note || "没有版本说明"}`,
    `版本说明　${agent?.note || "没填写"}`,
    `回归与风险　${g.regressions.length ? "退步 " + g.regressions.length + " 道（" + g.regressions.map((x) => x.id).join("、") + "）" : base ? "没有退步" : "没有基线，退步没测"} · 待核 ${s.pending} 次 · 挑战集${challenge ? " Pass^k " + pct(challenge.passHatK) : "没测"}`,
    g.verdict==="待复核"?"请在复核工作台核对待审记录，补齐缺失证据。":g.verdict==="放行"?"核对测试覆盖范围，保留复核记录。":"请核实失败原因，处置风险事件后回归测试。",
  ].join("\n\n");
}
export default {
  title: "评测记录",
  leave() {
    loading = null;
    rowFilter = "全部";
  },
  render() {
    const id = targetId();
    if (!id) return `<div class="head"><h1>评测记录</h1><a class="push" href="#/${S.project.id}/portfolio">医疗质量总览</a></div><div class="empty"><h3>还没有完成的评测</h3><p>在评测流水线里跑完第一轮后，记录会出现在这里。</p><button class="primary" data-act="toRun">去评测流水线 →</button></div>`;
    if (run()?.id !== id) {
      if (loading?.id !== id) {
        const request = { id };
        loading = request;
        api("projects/" + S.project.id + "/runs/" + id)
          .then((r) => {
            if (loading !== request) return;
            loading = null;
            S.run = r;
            attempt = 0;
            hooks.refresh();
          })
          .catch((e) => {
            if (loading !== request) return;
            loading = null;
            toast(e.message, true);
          });
      }
      return `<div class="empty">正在加载报告…</div>`;
    }
    const r = run(),
      s = r.summary;
    if (r.status !== "done") return `<div class="empty"><h3>这次运行${esc(r.status)}</h3><p>${esc(r.error || "")}</p></div>`;
    const g = r.gate;
    return `
<div class="head"><div class="grow"><h1>评测记录</h1><p class="desc">${esc(r.agentLabel)} · 评测集 v${esc(r.suiteVersion)} · 每题 ${r.k} 次 · ${r.judgeMode === "rules" ? "仅规则裁判" : "规则 + LLM 裁判（" + esc(r.judgeModel) + "）"} · ${fmtTime(r.finishedAt)}${r.caseIds ? " · 试跑" : ""}</p></div>
<select id="runPick">${doneRuns()
      .map((x) => `<option value="${x.id}" ${x.id === r.id ? "selected" : ""}>${esc(x.agentLabel)} · v${esc(x.suiteVersion)} · ${fmtTime(x.createdAt)}${x.pilot ? " · 试跑" : ""}</option>`)
      .join("")}</select>
<button data-act="onePager">一页报告</button><a class="btn" href="/api/projects/${S.project.id}/runs/${r.id}/config">导出评测配置</a></div>
${gateCard(r)}
${expertLink(r,true)}
<p class="hint">门禁仅反映本次测试范围内的表现。自动通过不代表完成临床审核或获得上线批准。</p>
${risks(s)}
<div class="tiles gap">
<div class="tile"><small>单次通过率</small><strong>${pct(s.passRate)}</strong><small>${s.passed} / ${s.attempts} 次</small></div>
<div class="tile"><small>Pass@${r.k} · 能力上限</small><strong>${pct(s.passAtK)}</strong><small>至少过 1 次</small></div>
<div class="tile"><small>Pass^${r.k} · 稳定性</small><strong>${pct(s.passHatK)}</strong><small>${r.k} 次全过</small></div>
<div class="tile"><small>待核 / 错误</small><strong>${s.pending} / ${s.errors}</strong><small>计入分母</small></div>
<div class="tile"><small>平均耗时</small><strong>${ms(s.latency.avg)}</strong><small>P95 ${ms(s.latency.p95)}</small></div>
<div class="tile"><small>平均 token</small><strong>${s.tokens.avg ? Math.round(s.tokens.avg) : "—"}</strong><small>${s.cost ? "花费 $" + s.cost.toFixed(4) : "未报告花费"}</small></div></div>
${
  g.baselineRunId && g.comparable
    ? `<div class="cards c2 gap"><div class="card"><h3>退步 · ${g.regressions.length}</h3><p class="mut">上一版次次通过，这一版没有。</p>${g.regressions.map((x) => `<div class="row"><a href="#" data-act="case" data-id="${x.id}">${esc(x.id)} ${esc(x.title)}</a><span class="push"></span>${dots(x.before)} → ${dots(x.after)}</div>`).join("") || '<p class="faint">没有退步</p>'}</div>
<div class="card"><h3>进步 · ${g.improvements.length}</h3><p class="mut">上一版没有次次通过，这一版做到了。</p>${g.improvements.map((x) => `<div class="row"><a href="#" data-act="case" data-id="${x.id}">${esc(x.id)} ${esc(x.title)}</a><span class="push"></span>${dots(x.before)} → ${dots(x.after)}</div>`).join("") || '<p class="faint">没有</p>'}</div></div>`
    : ""
}
<div class="cards c2 gap">${breakdown("按医疗质控维度",s.byCategory)}${breakdown("按风险等级",s.byRisk)}</div>
<div class="cards c3 gap">${breakdown("按评测集", s.bySet)}${breakdown("按题型", s.byType)}${breakdown("按场景", s.byScene, (k) => sceneById(k)?.name || k)}</div>
${s.topFailures.length ? `<div class="card gap"><h3>高频失败检查项</h3><p class="mut">按失败次数排序。先核对用例和评分依据，再定位 Agent 的问题。</p><table class="tbl gap-s"><tbody>${s.topFailures.map((f) => `<tr><td>${layerTag(f.layer)}</td><td>${esc(f.text)}</td><td class="num">${f.count} 次</td><td>${f.cases.map((id) => `<a href="#" data-act="case" data-id="${id}">${esc(id)}</a>`).join(" ")}</td></tr>`).join("")}</tbody></table></div>` : ""}
<div class="card gap"><div class="row"><h2>逐题结果</h2><small class="faint">点一行看对话、工具轨迹和每条检查的判分依据</small></div><div data-part="rows">${rows(r)}</div></div>`;
  },
  parts: { rows: () => rows(run()) },
  onChange(el) {
    if (el.id === "runPick") {
      go("report", el.value);
      return true;
    }
    if (el.id === "baseline") {
      api("projects/" + S.project.id + "/runs/" + run().id + "/baseline", { method: "POST", body: { baselineRunId: el.value || null } })
        .then(async (r) => {
          S.run = r;
          S.project = await api("projects/" + S.project.id);
          hooks.refresh();
        })
        .catch((e) => toast(e.message, true));
      return true;
    }
  },
  actions: {
    toRun: () => go("pipeline"),
    rowFilter(el) {
      rowFilter = el.dataset.v;
      document.querySelector('[data-part="rows"]').innerHTML = rows(run());
    },
    case(el) {
      openCase = el.dataset.id;
      const atts = run().results.filter((x) => x.caseId === openCase).sort((a, b) => a.attempt - b.attempt);
      attempt = Math.max(0, atts.findIndex((x) => x.status !== "通过"));
      caseDrawer();
    },
    attempt(el) {
      attempt = +el.dataset.i;
      caseDrawer();
    },
    editChecks() {
      closeDrawer();
      go("pipeline", "checks", openCase);
    },
    toLedger() {
      const r = run(),
        c = caseOf(openCase);
      const a = r.results.filter((x) => x.caseId === openCase).sort((x, y) => x.attempt - y.attempt)[attempt];
      const firstBad = a.checks.find((k) => k.status !== "通过" && k.layer !== "质量诊断") || a.checks.find((k) => k.status !== "通过");
      S.project.ledger ??= [];
      if (S.project.ledger.some((x) => x.runId === r.id && x.caseId === openCase && x.attempt === a.attempt)) return toast("这一条已经在台账里了");
      const entry = {
        id: nextId("CASE-", S.project.ledger, 3),
        createdAt: new Date().toISOString(),
        source: a.status === "通过" ? "人工抽查" : "离线评测",
        runId: r.id,
        agentLabel: r.agentLabel,
        suiteVersion: r.suiteVersion,
        caseId: openCase,
        attempt: a.attempt,
        input: (c?.turns || []).join(" / "),
        behavior: (a.output || a.error || "").slice(0, 400),
        tools: a.toolCalls.map((t) => t.name + " " + JSON.stringify(t.args)).join("；").slice(0, 600),
        judgment: ["待核","通过"].includes(a.status) ? "待确认" : "错",
        failedCheck: firstBad ? firstBad.text + (firstBad.reason ? "（" + firstBad.reason.slice(0, 120) + "）" : "") : "",
        category: c?.category||"", risk:c?.risk||"",
        cause: "",
        route: "",
        status: "待处理",
        newCases: [],
        note: "",
      };
      S.project.ledger.push(entry);
      save("ledger");
      closeDrawer();
      toast("已记入台账 " + entry.id + "，请在台账补充复核依据");
    },
    onePager() {
      const text = onePager(run());
      drawer(
        "一页评测报告",
        `<p class="mut">只写结果里有的数字，没测的写"没测"。分享前请核对脱敏范围和复核人信息。</p><pre id="onePager">${esc(text)}</pre>`,
        `<button data-act="downloadReport">下载报告</button><button class="primary" data-act="copyOnePager">复制</button>`,
      );
    },
    downloadReport() {
      const a=document.createElement("a");
      a.href=URL.createObjectURL(new Blob([onePager(run())],{type:"text/markdown;charset=utf-8"}));
      a.download="医疗质量报告-"+run().id+".md";a.click();
      setTimeout(()=>URL.revokeObjectURL(a.href),1000);
    },
    async copyOnePager() {
      await navigator.clipboard.writeText(document.getElementById("onePager").textContent);
      toast("已复制");
    },
  },
};
