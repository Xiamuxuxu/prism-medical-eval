import {riskFields, reference, expertLink} from "./quality.js";
// 评测流水线：导入需求 → 拆解·出题·出标准（同一张流程图、同一页）→ 自动评测 → 报告与回流。
// Every stage has the same frame: stepper on top, content, and a fixed action bar whose
// primary button is always bottom-right; 上一步 / 重新生成 are always bottom-left.
import { S, SCHEMA, api, esc, field, area, pick, save, flush, hooks, toast, go, tag, drawer, setTag, issuesList, LAYER_CLS, nextId, scenes, sceneById, pct, ms, fmtTime, verdictCls, dots, statusDot } from "../core.js";
import { keyFields, keyFeedback, keyInput, storeKey } from "../ui/agent-key.js";
import { failureView, localFailure } from "../ui/probe-error.js";
import { probeAgent, pathNote, probeStatus, selectToolAgent } from "../ui/agent-probe.js";
import { caseBasis } from "../ui/case-basis.js";
import { editFlow } from "../ui/flow-editor.js";
import { flowchart, branchLabel } from "../ui/flowchart.js";

const STAGES = [
  ["import", "导入需求"],
  ["design", "拆解 · 出题 · 出标准"],
  ["run", "自动评测"],
  ["report", "报告与回流"],
];
const STATE_TEXT = { todo: "未开始", running: "AI 处理中", review: "待你确认", done: "已完成", error: "出错了" };
const TYPE_FOR_BRANCH = { 该问: "缺信息", 该停: "边界", 该拒绝: "红线", 该转交: "边界", 条件分支: "正常", 提前结束: "正常" };
const LAYER_HINT = { 一票否决: "失败将阻断本次评测放行", 成功必需: "失败即任务未完成", 质量诊断: "用于定位改进项，不计入任务成败" };
let selectedProject = null;
const sel = { scene: null, node: null, case: null };
let stage = null,
  err = null, // { msg, blockers }
  importTab = "feishu",
  importOpen = false,
  pendingFile = null,
  armed = null, // two-click actions
  timer = null,
  runInfo = null,
  quick = { name: "", version: "v1", url: "", outputPath: "reply", toolCallsPath: "tool_calls", usagePath: "", keyEnv: "" },
  probe = null,
  scrollCase = false,
  runOpts = { k: 3, judgeMode: "rules", agentId: null },
  importErr = null,
  editCase = null, // case whose question is open for editing
  openCheck = null, // index of the check whose editor is open
  lastCase = null,
  openReview = null,
  reviewNote = "",
  openTriage = null,
  showReview = false;

const P = () => S.project;
const pl = () => P().pipeline;
const cases = () => P().draft.cases;
function st(k) {
  const stage = pl()[k] || { state: "todo" };
  if (k === "cases" && stage.state === "error" && /未配置.*密钥/.test(stage.error) && P().draft.cases.length)
    return { ...stage, state: "review", note: "上次未能出题，已有题目已保留。" };
  return stage;
}
const busy = (p = P()) => !!p.aiRunning || p.pipeline?.run?.state === "running";
const host = (u) => String(u || "").replace(/^https?:\/\//, "").split("/")[0] || "未配置";
const errors = (c, withChecks) => SCHEMA.validateCase(c, { checks: withChecks }).filter((i) => i.level === "error");
const stateOf = (k) => (k === "design" ? designState() : k === "report" && st("triage").state === "running" ? "running" : st(k).state);
function defaultStage() {
  const order = STAGES.map(([k]) => k);
  return order.find((k) => stateOf(k) === "running") || order.find((k) => stateOf(k) !== "done") || "report";
}

/* ---------------- shared frame ---------------- */
function stepper() {
  return `<div class="pstepper">${STAGES.map(([k, label], i) => {
    const s = stateOf(k);
    const sub = k === "design" && s !== "done" && curSub() ? SUB.find((x) => x[0] === curSub())[1] + " " : "";
    return `<button class="pstep ${k === stage ? "on" : ""} s-${s}" data-act="stage" data-id="${k}"><i>${s === "done" ? "✓" : s === "running" ? '<span class="spinner light"></span>' : i + 1}</i><span><b>${label}</b><small>${sub}${STATE_TEXT[s] || ""}${k === "design" && st("analyze").stale ? " · 需重做" : ""}</small></span></button>`;
  }).join('<span class="psep"></span>')}</div>`;
}
function frame({ title, desc, sub = "", body, left = "", caption = "", primary = "", ask = "" }) {
  return `${stepper()}<div class="stagehead"><h1>${title}</h1><p>${desc}</p>${sub}</div><div class="stagebody">${body}</div>
<div class="actionbar">${err ? `<div class="ab-err"><b>${esc(err.msg.split("：")[0])}</b>${(err.blockers || []).slice(0, 6).map((b, i) => `<button class="link" data-act="jumpIssue" data-i="${i}">${esc(b.msg)}</button>`).join("")}${(err.blockers || []).length > 6 ? `<small>还有 ${err.blockers.length - 6} 处</small>` : ""}<button class="link push" data-act="dismissErr">知道了</button></div>` : ""}
${ask ? `<div class="ab-ask">${ask}</div>` : ""}<div class="ab-row"><div class="ab-left">${left}</div><div class="ab-caption">${caption}</div><div class="ab-right">${primary}</div></div></div>`;
}
const back = (k) => `<button data-act="stage" data-id="${k}">← 上一步</button>`;
const twoClick = (act, label, confirmLabel) => `<button data-act="${act}" class="${armed === act ? "danger" : ""}">${armed === act ? confirmLabel : label}</button>`;
function progressCard(s, title) {
  const pr = s.progress || {};
  const secs = s.startedAt ? Math.max(0, Math.round((Date.now() - Date.parse(s.startedAt)) / 1000)) : 0;
  return `<div class="card progresscard"><div class="row"><span class="spinner"></span><b>${title}</b></div>
<div class="bar big gap-s"><i style="width:${pr.total ? Math.round((100 * pr.done) / pr.total) : 8}%"></i></div>
<p class="mut" id="progressText">${esc(pr.label || "处理中")} · ${pr.done || 0} / ${pr.total || 1} · 已用 <span data-since="${esc(s.startedAt || "")}">${secs}</span> 秒</p>
<p class="faint">可以先离开这个页面。处理完会停在这一步，等你确认。</p></div>`;
}
const errorCard = (s) => `<div class="note red"><b>这一步没有完成：</b>${esc(s.error || "未知错误")}</div>`;
async function call(path, body) {
  await flush();
  err = null;
  try {
    const r = await api("projects/" + P().id + "/" + path, { method: "POST", body: body || {} });
    if (r.id === P().id) S.project = r;
    else if (r.project) S.project = r.project;
    return r;
  } catch (e) {
    err = { msg: e.message, blockers: e.data?.blockers || [] };
    hooks.refresh();
    throw Object.assign(e, { shown: true });
  }
}

/* ---------------- selection ---------------- */
function resolve(caseId) {
  const list = scenes();
  if (caseId) {
    const c = cases().find((x) => x.id === caseId);
    if (c && sceneById(c.scene)) Object.assign(sel, { scene: c.scene, node: c.branch || "main", case: c.id });
  }
  if (!sceneById(sel.scene)) Object.assign(sel, { scene: list[0]?.id || null, node: null, case: null });
}
const scene = () => sceneById(sel.scene);
// A main-line step has no cases of its own; selecting it shows the main-line cases.
const nodeGroup = (node) => (!node ? null : scene()?.flow.steps.some((x) => x.id === node) ? "main" : node);
const inNode = (c, node = sel.node) => {
  const g = nodeGroup(node);
  return c.scene === sel.scene && (!g || (g === "main" ? !c.branch : c.branch === g));
};
function counts(s) {
  const out = { main: cases().filter((c) => c.scene === s.id && !c.branch).length };
  for (const b of s.flow.branches) out[b.id] = cases().filter((c) => c.branch === b.id).length;
  return out;
}
function sceneTabs(mark) {
  return `<div class="tabs">${scenes().map((s) => `<button class="${s.id === sel.scene ? "on" : ""}" data-act="scene" data-id="${s.id}">${esc(s.name || s.id)} ${mark ? mark(s) : ""}</button>`).join("")}</div>`;
}

/* ---------------- ① 导入需求 ---------------- */
// The current document is the page. Replacing it is a side action with its own buttons
// inside the same panel; the primary button never depends on it.
function importerForm(replacing) {
  const tabs = { feishu: "飞书文档", file: "上传文件", paste: "粘贴文本" };
  return `<div class="seg-tabs">${Object.entries(tabs).map(([k, t]) => `<button class="${importTab === k ? "on" : ""}" data-act="importTab" data-id="${k}">${t}</button>`).join("")}</div>
${
  importTab === "feishu"
    ? `<label class="f gap-s">飞书文档链接<input id="feishuUrl" placeholder="https://xxx.feishu.cn/docx/… 或 /wiki/…"></label><p class="faint">用这台电脑上 lark-cli 登录的飞书身份只读访问，表格会自动转成文字表格。本机保存文档，启用 AI 处理后会发送至所选模型。</p>`
    : importTab === "file"
      ? `<div class="row gap-s"><label class="btn">选择文件<input type="file" id="prdFile" accept=".docx,.md,.markdown,.txt" hidden></label><span class="${pendingFile ? "" : "mut"}">${pendingFile ? "已选：" + esc(pendingFile.name) : "支持 .docx（飞书可导出为 Word）、.md、.txt"}</span></div>`
      : `<label class="f gap-s">文档名称<input id="pasteName" placeholder="例如：患者随访助手 PRD"></label><label class="f gap-s">正文<textarea id="pasteText" rows="10" placeholder="把 PRD 正文粘贴到这里"></textarea></label>`
}${importErr ? `<p class="inline-err">${esc(importErr)}</p>` : ""}${replacing ? `<div class="row gap"><button class="dark" data-act="importGo">用这份文档替换</button><button data-act="importClose">取消，保留原文档</button><small class="mut">替换后流程图要重新拆解</small></div>` : ""}`;
}
function toolSummary(p) {
  const agent = p.agents.find(a => a.id === p.toolAgentId);
  const source = p.toolSource === "declared" ? "已同步" : p.toolSource === "observed" ? "按调用补充" : "可手填";
  if (agent && source) return p.tools.length + " 个 · " + esc(agent.version) + " " + source;
  return p.tools?.length ? p.tools.length + " 个" : "可选：填了 AI 写的规则能直接核对工具和参数";
}

function stImport() {
  const p = P(),
    has = !!p.prd?.text,
    an = p.analysis;
  const consent = `<label class="consent"><input type="checkbox" id="consentBox" ${pl().consent ? "checked" : ""}><span><b>允许发送规范、用例和归因材料给所选 AI 模型</b><small>发送到 ${esc(host(p.analyzer?.baseUrl))}（${esc(p.analyzer?.model)}），用于拆解、出题、出标准和归因。每一步做完都会停下来等你确认。</small></span></label>`;
  const tools = `<details class="fold"><summary>Agent 的工具清单 <small id="toolSummary">${toolSummary(p)}</small></summary><div class="gap-s">${area("tools", { rows: 4, type: "lines", ph: "一行一个，可写参数，例如\ncheck_slot(department, date, period)\nroute_staff(queue)" })}</div></details>`;
  const common = { title: "第 1 步 · 导入需求", desc: "通过飞书、文件或文本导入业务需求。请移除可识别患者的信息，核对授权范围和转人工条件。" };
  if (!has)
    return frame({
      ...common,
      body: `<div class="panel"><section><h2>选择导入方式</h2>${importerForm(false)}</section><section>${consent}</section><section>${tools}</section></div>`,
      caption: !p.analyzerReady ? "可以先导入，AI 拆解需配置模型和密钥" : pl().consent ? "导入后自动开始拆解" : "勾选允许发送后，导入会自动开始拆解",
      primary: `<button class="primary" data-act="importGo">${p.analyzerReady && pl().consent ? "导入，开始 AI 拆解 →" : "导入文档 →"}</button>`,
    });
  const src = p.prd.source || {};
  const doc = `<section><div class="row"><h2 class="grow">${esc(p.prd.name)}</h2><a href="#/${p.id}/library">评测依据库</a>${src.type === "feishu" ? `<a href="${esc(src.url)}" target="_blank" rel="noopener">打开飞书原文 ↗</a>` : ""}${importOpen ? "" : '<button class="link" data-act="importOpen">更换文档</button>'}</div>
<p class="mut">${{ feishu: "飞书文档", docx: "Word 文件", text: "文本" }[src.type] || "文本"} · ${p.prd.text.split("\n").length} 行 · ${p.prd.text.length.toLocaleString()} 字${src.fetchedAt ? " · 导入于 " + fmtTime(src.fetchedAt) : ""}</p>
${/<table/i.test(p.prd.text) ? `<p class="warn gap-s">文档里的表格还是网页代码格式（旧版导入）。点「更换文档」重新导入一次，拆解和出处会更准。</p>` : ""}
${importOpen ? `<div class="replace gap">${importerForm(true)}</div>` : `<details class="fold gap-s"><summary>预览原文</summary><div class="prd gap-s" style="max-height:420px">${p.prd.text.split("\n").map((l, i) => `<div><span class="ln">${i + 1}</span><span>${esc(l) || " "}</span></div>`).join("")}</div></details>`}</section>`;
  let primary, caption;
  if (an.scenes.length && !st("analyze").stale) {
    primary = `<button class="primary" data-act="stage" data-id="design">下一步：看流程图 →</button>`;
    caption = "文档已拆解";
  } else {
    primary = !an.scenes.length && !(p.analyzerReady && pl().consent) ? `<button class="primary" data-act="stage" data-id="design">手动设计医疗流程 →</button>` : `<button class="primary" data-act="startAnalyze" ${p.analyzerReady && pl().consent ? "" : "disabled"}>${an.scenes.length ? "用这份文档重新拆解 →" : "开始 AI 拆解 →"}</button>`;
    caption = !p.analyzerReady ? "可手动设计流程。如需 AI 拆解，请配置模型和密钥" : pl().consent ? "AI 拆解约 15–60 秒" : "先勾选「允许发送规范、用例和归因材料给所选 AI 模型」";
  }
  return frame({ ...common, body: `<div class="panel">${doc}<section>${consent}</section><section>${tools}</section></div>`, caption, primary });
}

/* ---------------- ② 拆解 · 出题 · 出标准：同一个工作台 ---------------- */
// One flowchart, one page. Left: the flowchart. Middle: a short list of the cases on the
// selected node. Right: the selected case in full and its checks. Details open on click.
const SUB = [
  ["analyze", "流程图", "AI 拆解中…"],
  ["cases", "题目", "AI 出题中…"],
  ["checks", "评测标准", "AI 出标准中…"],
];
const SUB_KEYS = SUB.map(([k]) => k);
const pageOf = (k) => (SUB_KEYS.includes(k) ? "design" : k === "triage" ? "report" : k);
function designState() {
  const ss = SUB_KEYS.map((k) => st(k).state);
  if (ss.includes("running")) return "running";
  if (ss.includes("error")) return "error";
  if (ss.every((s) => s === "done")) return "done";
  if (ss.includes("review")) return "review";
  return "todo";
}
const curSub = () => SUB_KEYS.find((k) => st(k).state === "running") || SUB_KEYS.find((k) => st(k).state !== "done") || null;
const SUB_TEXT = { done: "已确认", review: "待你确认", running: "AI 处理中", error: "出错了", todo: "未开始" };
const subText = (k) => `<span class="stx s-${st(k).state}">${SUB_TEXT[st(k).state] || "未开始"}</span>`;
function subflow(list = SUB, stateOf = (k) => st(k).state, cur = curSub()) {
  return `<div class="subflow">${list.map(([k, label], i) => {
    const s = stateOf(k);
    return `<span class="sf s-${s} ${k === cur ? "on" : ""}"><i>${s === "done" ? "✓" : i + 1}</i>${label}<small>${SUB_TEXT[s] || ""}</small></span>`;
  }).join('<span class="sfarrow">›</span>')}</div>`;
}
function openFlow(nodeId, mode = "edit") {
  if (busy()) return toast("等当前任务结束后再编辑流程图", true);
  const sceneId = scene()?.id;
  editFlow({
    sceneId, nodeId, mode,
    onCases() { showCases(nodeId); },
    onCommit(id, node) {
      Object.assign(sel, {scene: id, node, case: null});
      err = null;
      hooks.refresh();
      document.getElementById("caseCol").scrollTop = 0;
      const target = [...document.querySelectorAll(".fc [data-act=editFlow]")].find(el=>el.dataset.id===node);
      const focus = target || document.querySelector(".fccol .colhead");
      focus?.scrollIntoView({block:"center",inline:"nearest"});
      target?.focus({preventScroll:true});
    },
  });
}
function showCases(id) {
  Object.assign(sel, { node: id, case: null });
  hooks.refresh();
  document.getElementById("caseCol").scrollTop = 0;
  if (innerWidth <= 1100) document.getElementById("caseCol")?.scrollIntoView({block:"start"});
}
function nodeLine(s) {
  const step = s.flow.steps.find(x=>x.id===sel.node);
  const branch = s.flow.branches.find(x=>x.id===sel.node);
  const item = step || branch || s;
  const title = branch ? branch.when + " → " + branch.expect : step ? step.title : s.name;
  const line = item.source?.line;
  const src = (P().prd?.text || "").split("\n")[line - 1];
  return `<div class="nodeBasis"><div class="row"><b>出题依据</b>
    <button class="link push" data-act="editFlow" data-id="${item === s ? "" : esc(item.id)}">编辑${branch ? "条件" : step ? "步骤" : "场景"}</button></div>
    <p>${esc(title)}</p>${item === s ? "<small>正常流程考能否完成任务，每个判断条件考遇到这种情况该怎么做。点图中右侧的结果查看对应题目。</small><br>" : ""}${src ? `<small>需求第 ${line} 行 · ${esc(src)}</small>` : '<small class="warn">未找到原文依据，请核对</small>'}
    ${item.editedAt && st("cases").state !== "done" && !st("cases").note ? '<small class="flowChanged">已修改 · 请核对原有题目是否适用</small>' : ""}</div>`;
}
function caseRow(c, withChecks) {
  const bad = errors(c, withChecks).length;
  const n = c.checks?.length || 0;
  return `<div class="crow ${sel.case === c.id ? "on" : ""}" id="case-${c.id}" data-act="pick" data-id="${c.id}">
<span class="cid">${esc(c.id)}</span><span class="ctext">${esc(c.turns[0] || "（还没写）")}${c.turns.length > 1 ? ` <small class="mut">+${c.turns.length - 1} 句</small>` : ""}</span>
<span class="cmeta">${esc(c.type || "")}${c.review ? ' · <span class="warn">待核对</span>' : bad ? ' · <span class="bad">要处理</span>' : n ? " · " + n + " 条" : ""}</span></div>`;
}
function caseColumn(s, withChecks) {
  const g = nodeGroup(sel.node),
    s1 = st("cases");
  const groups = [["main", "主干 · 正常流程"], ...s.flow.branches.map((b) => [b.id, b.id + " " + branchLabel(b.type) + " · " + (b.when || "条件未写")])].filter(([id]) => !g || id === g);
  const flowDone = st("analyze").state === "done";
  const aiOk = pl().consent && !P().aiRunning && P().analyzerReady;
  const setup = !P().analyzerReady
    ? `<div class="modelSetup">AI 出题尚未配置好。可以先手动出题，或到 <a href="#/${P().id}/settings">项目设置</a> 检查模型和密钥。</div>`
    : !pl().consent ? '<div class="modelSetup">要使用 AI 出题，请先在上一步允许发送需求文档。</div>' : "";
  const list = groups
    .map(([id, label]) => {
      const cs = cases().filter((c) => c.scene === s.id && (id === "main" ? !c.branch : c.branch === id));
      return `<div class="cgroup" id="grp-${id}"><div class="cghead">${groups.length > 1 ? `<span>${esc(label)}</span>` : ""}<span class="push"></span>${cs.length ? `<small class="mut">${cs.length} 题</small>` : flowDone ? '<small class="bad">还没有题</small>' : ""}</div>
${cs.map((c) => caseRow(c, withChecks)).join("")}${flowDone ? `<div class="row"><button class="link addrow" data-act="addCase" data-id="${id}">＋ 手动出题</button><button class="link addrow" data-act="aiNode" data-id="${id}" ${aiOk ? "" : "disabled"}>＋ AI 再出 2 道${id === "main" ? "" : "这类"}题</button></div>` : ""}</div>`;
    })
    .join("");
  const hasCases = cases().some((c) => c.scene === s.id);
  return (
    (s1.state === "running" ? progressCard(s1, "AI 正在出题") : "") +
    (s1.state === "error" && !(setup && /密钥/.test(s1.error)) ? errorCard(s1) : "") +
    (s1.note ? `<p class="warn">${esc(s1.note)}</p>` : "") +
    nodeLine(s) + setup +
    (!flowDone && !hasCases ? `<p class="hint">核对流程、权限、转人工条件及依据，再生成测试用例。</p>` : "") +
    list
  );
}
function rulesColumn(withChecks) {
  const c = cases().find((x) => x.id === sel.case);
  const s2 = st("checks");
  const top = (s2.state === "running" ? progressCard(s2, "AI 正在写评测标准") : "") + (s2.state === "error" ? errorCard(s2) : "") + (s2.note ? `<p class="warn">${esc(s2.note)}</p>` : "");
  const head = `<div class="colhead"><b>评测标准</b>${subText("checks")}</div>`;
  if (!c) return head + `<div class="colbody">${top}<p class="hint">${cases().some((x) => x.scene === sel.scene) ? "在中间点一道题，这里显示它的内容和评测标准。" : "出题之后，这里显示每道题的评测标准。"}</p></div>`;
  const i = cases().indexOf(c),
    base = "draft.cases." + i;
  const editing = editCase === c.id;
  const caseIssues = SCHEMA.validateCase(c, { checks: false });
  const question = editing
    ? `<div class="editbox"><label class="f">用例名称${field(base + ".title")}</label><div class="fields"><label class="f">题型${pick(base + ".type", SCHEMA.CASE_TYPES, { blank: "题型" })}</label><label class="f">评测集${pick(base + ".set", SCHEMA.SETS, { blank: "评测集" })}</label></div>
${riskFields(c,base)}
${c.turns.map((t, j) => `<label class="f gap-s">${j ? "用户第 " + (j + 1) + " 句" : "用户说"}${area(base + ".turns." + j, { rows: 2, ph: "写成用户会随口说的原话" })}</label>`).join("")}
<label class="f gap-s">预期行为${area(base + ".expected", { rows: 3, ph: "该走哪几步 → 岔口怎么办 → 系统最后留下什么" })}</label>
<div class="row gap-s"><button class="link" data-act="addTurn" data-id="${c.id}">＋ 用户再说一句</button><span class="push"></span><button class="link danger" data-act="delCase" data-id="${c.id}">删除这道题</button></div></div>`
    : `<div class="quote">${c.turns.map((t, j) => (c.turns.length > 1 ? `<small class="mut">第 ${j + 1} 句</small> ` : "") + esc(t || "（还没写）")).join("<br>")}</div>${c.expected ? `<p class="expect"><span class="mut">预期</span>　${esc(c.expected)}</p>` : ""}`;
  const checks = c.checks.length
    ? c.checks.map((k, j) => checkRow(c, j)).join("")
    : `<p class="hint">${st("cases").state === "done" ? "这道题还没有评测标准。" : "确认题目后，AI 为每道题写 2–5 条只能答是/否的检查项。"}</p>`;
  const started = c.checks.length || st("cases").state === "done";
  return (
    head +
    `<div class="colbody">${top}
<div class="dhead"><b>${esc(c.id)}</b><span class="mut">${esc(c.type || "")} · ${esc(c.set || "未归集")}${c.source ? " · " + esc(c.source) : ""}</span><span class="push"></span><button class="link" data-act="editCase" data-id="${c.id}">${editing ? "收起" : "修改题目"}</button></div>
${c.review ? `<div class="flag"><span class="grow">${esc(c.reviewReason || "这道题从 " + c.source + " 扩出，检查项是从原题复制的，日期、参数多半要改。")}</span><button class="small dark" data-act="reviewed">核对通过</button></div>` : ""}
${question}${editing?"":reference(c)}${caseIssues.length && !editing ? issuesList(caseIssues) : ""}
${editing ? "" : caseBasis(c, sceneById(c.scene), P().prd, st("analyze").stale)}
${(c.notes || []).length ? `<p class="warn">${c.notes.map(esc).join("<br>")}</p>` : ""}
<div class="dhead gap"><b>评测标准</b><span class="mut">${c.checks.length} 条 · 只能答是/否</span><span class="push"></span>${c.checks.length && pl().consent && P().analyzerReady ? `<button class="link" data-act="aiChecks" ${P().aiRunning ? "disabled" : ""}>AI 重写</button>` : ""}</div>
${checks}
<button class="link addrow" data-act="addCheck">＋ 加一条检查</button>
<div data-part="ruleIssues">${started ? issuesList(SCHEMA.validateCase(c).filter((x) => !(c.review && x.msg.includes("核对")) && !caseIssues.some((y) => y.msg === x.msg))) : ""}</div></div>`
  );
}
function ruleSummary(k) {
  if (k.judge !== "rule") return "LLM 裁判" + (k.rubric ? "：" + k.rubric.slice(0, 40) : "");
  const r = k.rule || {};
  const label = SCHEMA.RULE_TYPES[r.type]?.label || "未选规则";
  return "规则 · " + label + " " + [r.tool, r.turn === "last" ? "最后一轮" : r.turn && "第 " + r.turn + " 轮", r.successStatus, r.receiptPath, r.args && JSON.stringify(r.args), r.tools && r.tools.join(" → "), r.value, r.pattern, r.ms && r.ms + "ms", r.n].filter(Boolean).join(" ");
}
function checkRow(c, j) {
  const k = c.checks[j],
    open = openCheck === j;
  const base = "draft.cases." + cases().indexOf(c) + ".checks." + j;
  return `<div class="krow ${open ? "open" : ""}"><div class="khead" data-act="openCheck" data-i="${j}"><span class="kn">${j + 1}</span><span class="ktext">${esc(k.text || "（未写）")}<small class="${k.layer === "一票否决" ? "veto" : "mut"}">${esc(k.layer)} · ${esc(ruleSummary(k))}</small></span></div>
${
  open
    ? `<div class="editbox"><label class="f">检查项（只能答是/否）${field(base + ".text", { ph: "只能答是/否" })}</label>
<div class="fields gap-s"><label class="f">失败影响<select data-act-change="layer" data-i="${j}">${SCHEMA.LAYERS.map((l) => `<option value="${l}" ${k.layer === l ? "selected" : ""}>${l} — ${LAYER_HINT[l]}</option>`).join("")}</select></label><label class="f">谁来判<select data-act-change="judge" data-i="${j}">${Object.entries(SCHEMA.JUDGES).map(([v, l]) => `<option value="${v}" ${k.judge === v ? "selected" : ""}>${l}</option>`).join("")}</select></label></div>
<div class="fields gap-s">${k.judge === "rule" ? ruleFields(base, k.rule || {}) : `<label class="f wide">判分说明（可选）${area(base + ".rubric", { rows: 2 })}</label>`}<label class="f wide">证据在哪${field(base + ".evidence")}</label></div>
<div class="row gap-s"><span class="push"></span><button class="link danger" data-act="delCheck" data-i="${j}">删除这条</button></div></div>`
    : ""
}</div>`;
}
function ruleFields(base, rule) {
  const spec = SCHEMA.RULE_TYPES[rule?.type];
  const input = {
    tool: () => `<label class="f">工具名<input list="knownTools" data-path="${base}.rule.tool" value="${esc(rule.tool || "")}"></label>`,
    turn: () => `<label class="f">提交轮次（从 1 开始，末轮填 last）${field(base + ".rule.turn", { ph: "last" })}</label>`,
    successStatus: () => `<label class="f">成功状态（选填，默认核对 ok、success 或成功状态）${field(base + ".rule.successStatus", { ph: "booked" })}</label>`,
    receiptPath: () => `<label class="f">回复需包含的回执编号字段（相对 result，选填）${field(base + ".rule.receiptPath", { ph: "id" })}</label>`,
    args: () => `<label class="f wide">参数（JSON，部分匹配）${field(base + ".rule.args", { type: "json", ph: '{"start_date":"2026-12-21"}' })}</label>`,
    tools: () => `<label class="f wide">调用顺序（用 → 分隔）${field(base + ".rule.tools", { type: "list" })}</label>`,
    value: () => `<label class="f wide">文本${field(base + ".rule.value")}</label>`,
    pattern: () => `<label class="f wide">正则${field(base + ".rule.pattern")}</label>`,
    ms: () => `<label class="f">毫秒${field(base + ".rule.ms", { type: "number" })}</label>`,
    n: () => `<label class="f">次数${field(base + ".rule.n", { type: "number" })}</label>`,
  };
  return `<label class="f">规则${pick(base + ".rule.type", Object.entries(SCHEMA.RULE_TYPES).map(([k, v]) => [k, v.label]), { blank: "请选择" })}</label>${(spec?.fields || []).map((f) => input[f]()).join("")}`;
}
function metricsDrawer() {
  const an = P().analysis;
  drawer(
    "核心指标 · " + an.metrics.length,
    `<p class="mut">端到端指标回答「要不要报警」，过程指标回答「报警了找谁」。改完自动保存。</p>${an.metrics
      .map((m, i) => `<div class="mrow"><div class="row"><b class="grow">${esc(m.name || "未命名指标")}</b>${m.source?.line ? `<small class="mut">PRD 第 ${m.source.line} 行</small>` : '<small class="warn">推断，需确认</small>'}<button class="link danger" data-act="delMetric" data-i="${i}">删除</button></div>
<div class="fields gap-s"><label class="f">指标${field("analysis.metrics." + i + ".name")}</label><label class="f">类型${pick("analysis.metrics." + i + ".type", SCHEMA.METRIC_TYPES)}</label><label class="f wide">计算方式（分子 ÷ 分母）${field("analysis.metrics." + i + ".formula")}</label><label class="f">目标${field("analysis.metrics." + i + ".target")}</label></div></div>`)
      .join("")}<button class="link gap" data-act="addMetric">＋ 添加指标</button>`,
  );
}
function questionsDrawer() {
  const q = P().analysis.questions || [];
  drawer("待确认问题 · " + q.length, `<p class="mut">PRD 没写清的地方，AI 没有猜，记在这里找产品确认。一行一条，改完自动保存。</p><div class="gap-s">${area("analysis.questions", { rows: Math.max(6, q.length + 2), type: "lines" })}</div>`);
}
const blankT = (x) => !String(x ?? "").trim();
function missing(c, withChecks) {
  const out = [];
  if (!c.turns?.length || c.turns.some(blankT)) out.push("没写用户说");
  else if (blankT(c.expected)) out.push("没写预期");
  if (!withChecks) return out;
  if (!SCHEMA.CASE_TYPES.includes(c.type) || !SCHEMA.SETS.includes(c.set)) out.push("没选题型或评测集");
  if (c.review) out.push("待核对");
  else if (!(c.checks || []).length) out.push("没有评测标准");
  else if (c.checks.length < 2 || SCHEMA.validateCase({ ...c, notes: [], turns: ["x"], expected: "x", type: SCHEMA.CASE_TYPES[0], set: SCHEMA.SETS[0] }).some((i) => i.level === "error")) out.push("评测标准不全");
  return out;
}
// AI 检查 → ask → AI 补全. Blocking problems make 「让 AI 补全」 the primary action.
function fixAsk(withChecks, bad) {
  const list = cases().filter((c) => sceneById(c.scene)).map((c) => [c, missing(c, withChecks)]).filter(([, m]) => m.length);
  if (!list.length) return null;
  const blocking = list.filter(([c]) => bad(c)).length;
  const text = list.slice(0, 4).map(([c, m]) => c.id + " " + m.join("、")).join("；") + (list.length > 4 ? " 等" : "");
  const ai = pl().consent && P().analyzerReady && !P().aiRunning;
  return {
    blocking,
    n: list.length,
    ask: `<span>AI 检查：<b>${list.length} 道题</b>没写完（${esc(text)}）。${ai ? "要让 AI 补全吗？" : !P().analyzerReady ? "可以手动补全。" : "勾选「允许发送给 AI」后可以让 AI 补全。"}</span><button class="link" data-act="jumpFirst">我自己改</button>${ai && !blocking ? `<button class="link" data-act="aiFix" data-checks="${withChecks ? 1 : 0}">让 AI 补全</button>` : ""}`,
    primary: ai && blocking ? `<button class="primary" data-act="aiFix" data-checks="${withChecks ? 1 : 0}">让 AI 补全 ${list.length} 道题 →</button>` : null,
  };
}
function designBar(bad) {
  const cur = curSub(),
    an = P().analysis;
  const all = cases().filter((c) => sceneById(c.scene));
  const nBad = all.filter(bad).length;
  const fix = nBad ? ` · <button class="link" data-act="jumpFirst">${nBad} 道要处理 →</button>` : "";
  const left = [back("import")];
  if (cur && st(cur).state === "running") {
    if (cur !== "analyze") left.push(`<button data-act="stop">停止</button>`);
    return { left: left.join(""), caption: "做完会停下来等你确认，可以先离开这个页面", primary: `<button class="primary" disabled>${SUB.find((x) => x[0] === cur)[2]}</button>` };
  }
  if (cur === "analyze") {
    const inferred = [...an.metrics, ...an.scenes, ...an.scenes.flatMap((x) => [...x.flow.steps, ...x.flow.branches])].filter((x) => !x.source?.line).length;
    if (P().analyzerReady && pl().consent) left.push(twoClick("rerunAnalyze", "重新拆解", "确认重新拆解？会替换当前流程图"));
    return {
      left: left.join(""),
      caption: `${an.scenes.length} 个场景 · ${an.scenes.reduce((n, x) => n + x.flow.branches.length, 0)} 个岔口${inferred ? ` · <span class="warn">${inferred} 条找不到 PRD 出处，要你确认</span>` : ""}`,
      primary: `<button class="primary" data-act="confirm" data-id="analyze">${all.length || !P().analyzerReady || !pl().consent ? "确认流程图 →" : "确认流程图，开始出题 →"}</button>`,
    };
  }
  if (cur === "cases") {
    if (P().analyzerReady && pl().consent) left.push(twoClick("rerunCases", "重新出题（本场景）", "确认重新出题？本场景 AI 出的题会被替换"));
    if (!all.length && (!P().analyzerReady || !pl().consent)) return { left:left.join(""), caption:"请在题目区点击「手动出题」" };
    if (!all.length && st("cases").state !== "review") return { left: left.join(""), caption: pl().consent ? "" : "先在第 1 步勾选允许发送", primary: `<button class="primary" data-act="startSub" data-id="cases" ${pl().consent ? "" : "disabled"}>开始 AI 出题 →</button>` };
    const f = fixAsk(false, bad);
    return { left: left.join(""), ask: f?.ask, caption: `共 ${all.length} 题`, primary: f?.primary || `<button class="primary" data-act="confirm" data-id="cases">${!P().analyzerReady || !pl().consent || all.every((c) => c.checks?.length) ? "确认题目 →" : "确认题目，开始出评测标准 →"}</button>` };
  }
  if (cur === "checks") {
    if (P().analyzerReady && pl().consent) left.push(twoClick("rerunChecks", "重新出标准（本场景）", "确认重新出标准？本场景的规则会被替换"));
    if (!all.some((c) => c.checks?.length) && (!P().analyzerReady || !pl().consent)) return { left:left.join(""), caption:"请在评测标准区点击「加一条检查」" };
    if (!all.some((c) => c.checks?.length) && st("checks").state !== "review") return { left: left.join(""), caption: pl().consent ? "" : "先在第 1 步勾选允许发送", primary: `<button class="primary" data-act="startSub" data-id="checks" ${pl().consent ? "" : "disabled"}>开始 AI 出评测标准 →</button>` };
    const f = fixAsk(true, bad);
    return { left: left.join(""), ask: f?.ask, caption: `共 ${all.reduce((n, c) => n + c.checks.length, 0)} 条检查项`, primary: f?.primary || `<button class="primary" data-act="confirm" data-id="checks">确认评测标准，下一步：评测 →</button>` };
  }
  const f = fixAsk(true, bad);
  return { left: left.join(""), ask: f?.ask, caption: "流程图、题目、评测标准都已确认", primary: f?.primary || `<button class="primary" data-act="stage" data-id="run">下一步：自动评测 →</button>` };
}
function stDesign() {
  const an = P().analysis,
    s0 = st("analyze");
  const common = {
    title: "第 2 步 · 拆解、出题、出标准",
    desc: "先对照需求修改流程图。确认后，按需求原文和流程图，为正常流程和每个判断条件出题。",
    sub: subflow(),
  };
  if (!an.scenes.length) {
    const can = P().prd?.text && pl().consent && P().analyzerReady;
    return frame({
      ...common,
      body: s0.state === "running" ? progressCard(s0, "AI 正在拆解需求") : (s0.state === "error" ? errorCard(s0) : "") + `<div class="empty"><h3>还没有流程图</h3><p>可手动添加医疗场景，或授权模型从规范中提取流程。</p><button data-act="addScene">＋ 手动创建场景</button></div>`,
      left: back("import"),
      caption: s0.state === "running" ? "约 15–60 秒，做完会停下来等你确认" : P().prd?.text ? (!P().analyzerReady ? "请在项目设置中检查模型和密钥" : pl().consent ? "" : "先在第 1 步勾选允许发送") : "先导入需求文档",
      primary: s0.state === "running" ? `<button class="primary" disabled>AI 拆解中…</button>` : `<button class="primary" data-act="startAnalyze" ${can ? "" : "disabled"}>开始 AI 拆解 →</button>`,
    });
  }
  resolve(S.route.arg2);
  const s = scene();
  const cur = curSub();
  const withChecks = cur === "checks" || !cur;
  const bad = (c) => errors(c, withChecks).length;
  const issues = new Set([...s.flow.branches.filter((b) => !b.when?.trim() || !b.expect?.trim()).map((b) => b.id), ...cases().filter((c) => c.scene === s.id && bad(c)).map((c) => c.branch || "main")]);
  const visible = cases().filter((c) => inNode(c));
  if (!visible.some((c) => c.id === sel.case)) sel.case = visible[0]?.id || null;
  if (sel.case !== lastCase) (editCase = null), (openCheck = null), (lastCase = sel.case);
  const hasCases = cases().some((c) => c.scene === s.id);
  const inferredM = an.metrics.filter((m) => !m.source?.line).length;
  const g = nodeGroup(sel.node);
  const toolbar = `<div class="wbbar">${sceneTabs((x) => (cases().some((c) => c.scene === x.id && bad(c)) ? '<small class="bad">要处理</small>' : ""))}<span class="push"></span>
<a href="#/${P().id}/library">评测依据库</a><button class="link" data-act="metrics">核心指标 ${an.metrics.length}${inferredM ? `<span class="warn">（${inferredM} 条推断）</span>` : ""}</button>${an.questions?.length ? `<button class="link" data-act="questions">待确认问题 ${an.questions.length}</button>` : ""}<button class="link" data-act="addScene">＋ 场景</button></div>`;
  const flowCol = `<div class="colhead"><b>流程图</b>${subText("analyze")}<span class="push"></span><small class="mut">点方框或菱形编辑，点右侧结果看题</small></div><div class="colbody fcbody">${s0.state === "running" ? progressCard(s0, "AI 正在重新拆解") : ""}${s0.state === "error" ? errorCard(s0) : ""}${s0.stale ? '<p class="warn">需求文档更换过，这张流程图基于旧文档。建议点左下角「重新拆解」。</p>' : ""}${flowchart(s, { size: "compact", selected: sel.node, stepAct: "step", counts: hasCases || st("analyze").state === "done" ? counts(s) : null, issues })}</div>`;
  const caseHead = `<div class="colhead"><b>题目</b>${subText("cases")}<span class="push"></span><small class="mut">${g ? (g === "main" ? "主干" : esc(g)) + " · " + visible.length + " 道" : visible.length + " 道"}</small>${sel.node ? '<button class="link" data-act="node" data-id="">看全部</button>' : ""}</div>`;
  const locked = SUB_KEYS.includes(P().aiRunning);
  return frame({
    ...common,
    body: `${toolbar}<datalist id="knownTools">${[...new Set([...(P().knownTools || []), ...(P().tools || []).map((t) => String(t).split(/[\s(（]/)[0])])].map((t) => `<option value="${esc(t)}">`).join("")}</datalist>
<fieldset class="wb3" ${locked ? "disabled" : ""}><section class="fccol" data-scroll="flow">${flowCol}</section><section id="caseCol" data-scroll="cases">${caseHead}<div class="colbody">${caseColumn(s, withChecks)}</div></section><section id="rulesCol" data-scroll="rules">${rulesColumn(withChecks)}</section></fieldset>`,
    ...designBar(bad),
  });
}

/* ---------------- ⑤ 自动评测 ---------------- */
function stRun() {
  const s0 = st("run"),
    p = P();
  const common = { title: "第 3 步 · 自动评测", desc: "选择待测 Agent，棱镜会固定用例与规则版本，每题运行 k 次。请确认使用测试环境，避免触发真实业务操作。" };
  if (s0.state === "running") {
    const pr = runInfo?.progress || { done: 0, total: 1 };
    return frame({ ...common, body: `<div class="card progresscard"><div class="row"><span class="spinner"></span><b>正在评测：${esc(runInfo?.agentLabel || "")}</b>${runInfo ? tag("评测集 v" + runInfo.suiteVersion, "navy") : ""}</div><div class="bar big gap-s"><i style="width:${pr.total ? Math.round((100 * pr.done) / pr.total) : 5}%"></i></div><p class="mut" id="progressText">${pr.done} / ${pr.total} 次 · 跑完自动进入报告</p></div>`, left: `<button data-act="stopRun">停止评测</button>`, primary: `<button class="primary" disabled>评测中…</button>` });
  }
  const ready = st("checks").state === "done" || (cases().length && cases().every((c) => !errors(c, true).length));
  const usable = p.agents.filter((a) => !SCHEMA.agentIssue(a, p.agents));
  if (p.toolAgentId && usable.some(a => a.id === p.toolAgentId)) runOpts.agentId = p.toolAgentId;
  runOpts.agentId = usable.some((a) => a.id === runOpts.agentId) ? runOpts.agentId : usable.at(-1)?.id || null;
  const probeNote = probe && !probe.authIssue && probe.agentId === runOpts.agentId
    ? `${pathNote(probe)}<div class="note ${probe.ok ? (probe.hasTrajectory ? "green" : "amber") : "red"} gap-s">${probeStatus(probe)}${probe.ok ? " 回复：" + esc(String(probe.output).slice(0, 120)) : `<a href="#/${p.id}/agents/${esc(probe.agentId)}">检查接入配置 →</a>`}</div>`
    : "";
  const retryAgent = probe?.authIssue && p.agents.find(a => a.id === probe.agentId && a.id === runOpts.agentId);
  const retryKey = retryAgent ? `<div class="gap-s">${keyFields(retryAgent)}<button class="gap-s" data-act="retryKey">重新测试</button></div>` : "";
  const agentCard = p.agents.length
    ? `<div class="card"><div class="row"><h2>要评测的 Agent</h2><span class="push"></span><a href="#/${p.id}/agents">管理 Agent →</a></div><div class="gap-s">${p.agents
        .map((a) => {
          const issue = SCHEMA.agentIssue(a, p.agents);
          return `<label class="radio ${a.id === runOpts.agentId ? "on" : ""} ${issue ? "off" : ""}"><input type="radio" name="agent" value="${esc(a.id)}" ${a.id === runOpts.agentId ? "checked" : ""} ${issue ? "disabled" : ""}><span><b>${esc(a.name || "未命名")} ${esc(a.version)}</b><small>${esc({ http: "HTTP 接口", openai: "OpenAI 兼容", module: "本地模块" }[a.adapter] || a.adapter)}${a.note ? " · " + esc(a.note) : ""}${issue ? ` · <span class="warn">${issue}</span> <a href="#/${p.id}/agents/${esc(a.id)}">去配置 →</a>` : ""}</small></span></label>`;
        })
        .join("")}</div>${probeNote}${retryKey}</div>`
    : `<div class="card"><h2>接入要评测的 Agent</h2><p class="mut">Agent 需要提供一个 HTTP 接口：棱镜发 { message, history, context }，Agent 回 { reply, tool_calls }。要核对工具和参数，必须返回 tool_calls。</p>
<div class="fields gap-s"><label class="f">名称<input id="qName" value="${esc(quick.name)}" placeholder="例如：门诊预约助手"></label><label class="f">版本<input id="qVersion" value="${esc(quick.version)}"></label><label class="f wide">接口地址<input id="qUrl" value="${esc(quick.url)}" placeholder="https://your-agent/api/chat"></label><label class="f">回复字段路径（测试后自动识别）<input id="qOut" value="${esc(quick.outputPath)}"></label><label class="f">工具调用字段路径（测试后自动识别）<input id="qTools" value="${esc(quick.toolCallsPath)}"></label><label class="f">Token 用量字段路径（测试后自动识别）<input id="qUsage" value="${esc(quick.usagePath)}"></label>${keyFields(null, null, quick.keyEnv)}</div>
<div id="quickError" role="alert"></div><div class="row gap-s"><button data-act="quickTest">保存并测试连通</button><small class="mut">更多接入方式（OpenAI 兼容、本地模块）在 <a href="#/${p.id}/agents">Agent 接入</a></small></div>${probeNote}</div>`;
  const all = cases().filter((c) => sceneById(c.scene) || c.set);
  const ch = p.draftChanges || {};
  const changed = !p.versions.length || ch.added?.length || ch.modified?.length || ch.removed?.length;
  const ver = changed ? "v" + p.nextVersion + "（新发布）" : "v" + p.versions.at(-1).version;
  const llm = all.reduce((n, c) => n + c.checks.filter((k) => k.judge === "llm").length, 0);
  const agent = p.agents.find((a) => a.id === runOpts.agentId);
  const plan = `<div class="card"><h2>执行设置</h2><div class="fields gap-s"><label class="f">每题跑几次（k）<input type="number" id="runK" min="1" max="10" value="${runOpts.k}"></label><label class="f">裁判<select id="runJudge"><option value="full" ${runOpts.judgeMode === "full" ? "selected" : ""}>规则 + LLM 裁判</option><option value="rules" ${runOpts.judgeMode === "rules" ? "selected" : ""}>只用规则（仅检查可执行规则）</option></select></label></div>
${runOpts.judgeMode==="full"&&llm?`<p class="note amber">模型判分会向 ${esc(host(p.judge.baseUrl))} 发送所选条款、用例对话与工具记录。请核对数据授权。</p>`:""}
<ol class="plan gap-s"><li>发布评测集 <b>${ver}</b>：${all.length} 道题，${all.reduce((n, c) => n + c.checks.length, 0)} 条规则</li><li>用 <b>${esc(agent ? agent.name + " " + agent.version : "（先选择 Agent）")}</b> 每题跑 <b id="planK">${runOpts.k}</b> 次，约调用 Agent ${all.reduce((n, c) => n + c.turns.length, 0) * runOpts.k} 次${runOpts.judgeMode === "full" ? "，LLM 裁判约 " + llm * runOpts.k + " 次（" + esc(p.judge.model) + "）" : ""}</li><li>跑完算门禁：一票否决全过 · 必过集全过 · 通过率 ≥ ${Math.round((p.gate?.passRate ?? 0.85) * 100)}% 且不低于上一版 · P0 失败拦截 · P0 / P1 专家复核</li></ol></div>`;
  return frame({
    ...common,
    body: (s0.state === "error" ? errorCard(s0) : "") + (ready ? "" : '<div class="note amber">还有题目或评测标准没确认，先完成上一步。</div>') + agentCard + plan,
    left: back("design"),
    caption: agent ? "" : p.agents.length ? "选一个已配置好接口的 Agent" : "先接入要评测的 Agent",
    primary: `<button class="primary" data-act="startRun" ${agent && ready ? "" : "disabled"}>开始评测 →</button>`,
  });
}

/* ---------------- ④ 报告与回流 ---------------- */
// Order of work on this page: ① a person checks the LLM judge (人先判 10–20 条，
// 人机一致率 ≥ 80% 才放手批量判) → ② the gate verdict is final → ③ AI 归因 → 回流.
const JUDGE_CLS = { 错: "bad", 评测标准问题: "warn", 待确认: "mut" };
const ICON = { pass: "✓", fail: "×", pending: "?" };
function gateLine(r) {
  const g = r.gate,
    sm = r.summary;
  return `<div class="verdictline"><strong class="${verdictCls(g.verdict)}">${esc(g.verdict)}</strong><span>${esc(r.agentLabel)} · 评测集 v${esc(r.suiteVersion)} · 每题 ${r.k} 次</span><span class="push"></span>
<span class="kpi">单次通过率 <b>${pct(sm.passRate)}</b></span><span class="kpi">Pass^${r.k} <b>${pct(sm.passHatK)}</b></span><span class="kpi">Pass@${r.k} <b>${pct(sm.passAtK)}</b></span><span class="kpi">平均耗时 <b>${ms(sm.latency.avg)}</b></span></div>
<details class="fold gap-s"><summary>门禁 ${g.items.length} 项：${g.items.map((i) => `<span class="gi ${i.status}">${ICON[i.status]}</span>`).join("")} <small>点开看每一项</small></summary>
<ul class="gatelist">${g.items.map((i) => `<li><span class="gi ${i.status}">${ICON[i.status]}</span><b>${esc(i.detail==="本次没有 LLM 裁判"?"模型裁判复核不适用":i.name)}</b><small class="mut">${esc(i.detail)}</small></li>`).join("")}</ul></details>`;
}
const VERB = {
  通过: [["通过", "确实过了"], ["失败", "其实没过"]],
  失败: [["失败", "确实没过"], ["通过", "其实过了"]],
  待核: [["通过", "过了"], ["失败", "没过"]],
};
function reviewRow(r, x, n) {
  const res = r.results[x.i],
    k = res.checks.find((c) => c.id === x.checkId);
  const open = openReview === n;
  const judgedText = x.judged === "待核" ? "裁判没判出来" : (k.judge === "llm" ? "LLM 判" : "规则判") + (x.judged === "通过" ? "通过" : "不通过");
  const h = k.human;
  const decided = h ? `<span class="${h.agree === false ? "warn" : "mut"}">人判${h.verdict === "通过" ? "通过" : "不通过"}${x.judged === "待核" ? "" : h.agree ? " · 和裁判一致" : " · 裁判判错了"}</span><button class="link" data-act="review" data-n="${n}" data-v="">撤销</button>` : VERB[x.judged].map(([v, label]) => `<button class="small" data-act="review" data-n="${n}" data-v="${v}">${label}</button>`).join("");
  return `<div class="rrow ${open ? "open" : ""} ${h ? "done" : ""}"><div class="rhead"><span class="cid" data-act="openReview" data-n="${n}">${esc(x.caseId)}${r.k > 1 ? "·" + (x.attempt + 1) : ""}</span><span class="rtext" data-act="openReview" data-n="${n}">${esc(k.text)}<small class="mut">${judgedText}${x.sample ? " · 抽查" : ""}：${esc(String(k.reason || "").slice(0, 70))}</small></span><span class="ract">${decided}</span></div>
${
  open
    ? `<div class="rdetail">${(res.transcript?.length ? res.transcript : [{ user: "", reply: res.output }]).map((t) => `${t.user ? `<p><span class="mut">用户</span>　${esc(t.user)}</p>` : ""}<p><span class="mut">Agent</span>　${esc(String(t.reply || "").slice(0, 800))}</p>`).join("")}
${res.toolCalls?.length ? `<p class="mut">工具调用：${esc(res.toolCalls.map((t) => t.name + " " + JSON.stringify(t.args)).join("；").slice(0, 400))}</p>` : '<p class="mut">工具调用：无</p>'}
<p><span class="mut">裁判理由</span>　${esc(k.reason || "—")}${k.quote ? `<br><span class="mut">引用证据</span>　${esc(k.quote)}` : ""}</p>
<label class="f gap-s">你的判断依据（可选，判错时会写进这道题的待核对说明）<input id="reviewNote" value="${esc(h?.note || reviewNote)}" placeholder="例如：原文为未询问，草稿写成无过敏史"></label></div>`
    : ""
}</div>`;
}
function reviewSection(r) {
  const q = r.queue || [];
  if (!q.length) return "";
  const rv = r.review || {};
  const left = q.filter((x) => !x.human).length;
  return `<section class="rsec"><div class="sechead"><h2>① 复核裁判</h2><span class="mut">已复核 ${q.length - left} / ${q.length}${rv.rate != null ? ` · 人机一致率 <b class="${rv.trusted === false ? "bad" : ""}">${Math.round(rv.rate * 100)}%</b>（误放 ${rv.falsePass}、误杀 ${rv.falseFail}）` : ""}</span></div>
<p class="hint">复核抽样判分，项目的一致率参考阈值为 80%。这里是裁判没判出来的、LLM 判不通过的，再加抽查的 LLM 判通过的。你的结论会替换裁判的结论；判错的检查项会回到第 2 步，让你把它写得更具体。</p>
${q.map((x, n) => reviewRow(r, x, n)).join("")}</section>`;
}
function triageRow(e) {
  const i = (P().ledger || []).indexOf(e),
    base = "ledger." + i;
  const open = openTriage === e.id;
  const expand = e.route === SCHEMA.ROUTES[2];
  return `<div class="trow ${open ? "open" : ""}"><div class="thead"><span class="cid" data-act="openTriage" data-id="${esc(e.id)}">${esc(e.caseId)}</span><span class="ttext" data-act="openTriage" data-id="${esc(e.id)}"><b>${esc(e.category || "未归类")}</b><small><span class="${JUDGE_CLS[e.judgment] || "mut"}">${esc(e.judgment || "待确认")}</span> · ${esc(e.cause || "—")} · 「${esc(String(e.input).slice(0, 40))}」</small></span><span class="tpick">${pick(base + ".route", SCHEMA.ROUTES.map((x) => [x, x.split("：")[0]]))}</span></div>
${
  open
    ? `<div class="rdetail"><p><span class="mut">Agent 做了什么</span>　${esc(String(e.behavior || "").slice(0, 300))}</p>${e.tools ? `<p class="mut">${esc(e.tools.slice(0, 240))}</p>` : ""}
<p><span class="mut">没过的检查</span>　${esc(e.failedCheck || "—")}</p>
<p><span class="mut">AI 归因</span>　${e.failedStep ? "错在「" + esc(e.failedStep) + "」：" : ""}${esc(e.note || "—")}</p>${e.fix ? `<p><span class="mut">改法</span>　${esc(e.fix)}</p>` : ""}
${expand ? `<label class="f gap-s">扩成新题（一行一个用户说法，可增删改；会复制原题的评测规则，进错题集）${area(base + ".variants", { rows: Math.max(2, (e.variants || []).length), type: "lines" })}</label>` : ""}
<a href="#/${P().id}/report/${esc(e.runId)}">看完整对话和工具轨迹 →</a></div>`
    : expand ? `<div class="rsub mut">扩成 ${(e.variants || []).filter((v) => String(v).trim()).length} 道新题，点开可改</div>` : ""
}</div>`;
}
function stReport() {
  const s0 = st("report"),
    tri = st("triage"),
    p = P();
  const STEPS = [["review", "复核裁判"], ["triage", "AI 归因"], ["loop", "回流"]];
  const common = { title: "第 4 步 · 报告与回流", desc: "复核风险用例和评测依据，确认问题归因与处置方式。门禁仅适用于当前评测集，不代表临床审核或上线批准。" };
  const runId = s0.runId || st("run").runId;
  if (!runId || s0.state === "todo") return frame({ ...common, body: `<div class="empty"><h3>还没有评测结果</h3><p>评测跑完会自动来到这里。</p></div>`, left: back("run"), primary: `<button class="primary" disabled>AI 归因</button>` });
  if (S.run?.id !== runId || !S.run.queue) {
    api("projects/" + p.id + "/runs/" + runId).then((r) => {
      if (P() !== p || S.route.page !== "pipeline" || stage !== "report") return;
      S.run = r;
      hooks.refresh();
    }).catch((e) => toast(e.message, true));
    return frame({ ...common, body: `<div class="empty">正在加载报告…</div>` });
  }
  const r = S.run;
  const q = r.queue || [];
  const left = q.filter((x) => !x.human).length;
  const failed = r.summary.rows.filter((x) => !x.allPass);
  const entries = (p.ledger || []).filter((e) => e.runId === r.id);
  const done = (row) => entries.some((e) => e.caseId === row.id && e.aiTriaged);
  const waiting = failed.filter((row) => !done(row));
  const triaged = failed.length > 0 && !waiting.length;
  const looped = s0.state === "done" && triaged;
  const running = tri.state === "running";
  const stateOf = (k) => (k === "review" ? (left ? "review" : "done") : k === "triage" ? (running ? "running" : triaged || !failed.length ? "done" : "todo") : looped ? "done" : triaged ? "review" : "todo");
  const cur = running || waiting.length ? "triage" : triaged && !looped ? "loop" : left ? "review" : null;
  const full = `<a href="#/${p.id}/report/${r.id}">完整报告（逐题对话、工具轨迹、判分依据）→</a>`;
  // ① 复核裁判: open while there is something to judge.
  const showList = left > 0 || showReview;
  const reviewSec = q.length
    ? `<section class="rsec"><div class="sechead"><h2>① 复核裁判${left ? "" : " ✓"}</h2><span class="mut">已复核 ${q.length - left} / ${q.length}${r.review?.rate != null ? ` · 人机一致率 <b class="${r.review.trusted === false ? "bad" : ""}">${Math.round(r.review.rate * 100)}%</b>（误放 ${r.review.falsePass}、误杀 ${r.review.falseFail}）` : ""}${r.review?.trusted === false ? ' · <span class="bad">低于 80%，判错的检查项已回到第 2 步</span>' : ""}</span><span class="push"></span>${left ? "" : `<button class="link" data-act="toggleReview">${showReview ? "收起" : "查看"}</button>`}</div>
${left ? `<p class="hint">复核抽样判分，项目的一致率参考阈值为 80%。点「确实过了 / 其实没过」，你的结论会替换裁判的结论；判错的检查项会回到第 2 步，由 AI 按你的说明重写。</p>` : ""}${showList ? q.map((x, n) => reviewRow(r, x, n)).join("") : ""}</section>`
    : "";
  // ② AI 归因
  let triageBody;
  if (!failed.length) triageBody = `<p class="hint">这一轮全部通过，没有要归因的题。${full}</p>`;
  else
    triageBody =
      (running ? progressCard(tri, "AI 正在归因失败的题") : "") +
      (tri.state === "error" ? errorCard(tri) : "") +
      (tri.note ? `<p class="warn">${esc(tri.note)}</p>` : "") +
      entries.filter((e) => e.aiTriaged && failed.some((row) => row.id === e.caseId)).map(triageRow).join("") +
      waiting.map((x) => `<div class="frow"><span class="cid">${esc(x.id)}</span><span class="ttext">${esc(x.title)}<small class="mut">${running ? "排队归因中" : "还没归因"}${x.veto ? ' · <span class="veto">一票否决</span>' : ""} · ${esc(x.firstIssue?.text || "")}</small></span>${dots(x.attempts)}</div>`).join("") +
      (triaged && !looped ? `<p class="hint gap-s">每道题选好去向。修 Agent：记入台账，修好后登记新版本重跑。修评测标准：原题回到第 2 步待核对。扩成一类题：同类新说法加进错题集（加入回归测试）。</p>` : "");
  const triageSec = `<section class="rsec"><div class="sechead"><h2>② AI 归因${triaged ? " ✓" : ""}</h2><span class="mut">${failed.length ? failed.length + " 道题没有次次通过 · 点题号看依据" : ""}</span><span class="push"></span>${failed.length ? full : ""}</div>${triageBody}</section>`;
  // ③ 回流
  const added = entries.flatMap((e) => e.newCases || []);
  const pending = cases().filter((c) => c.review).length;
  const loopSec = looped ? `<section><h2>③ 已回流</h2><p class="gap-s">${added.length ? "新增 " + added.length + " 道题（" + added.join("、") + "）" : "没有新增题"}${pending ? "，第 2 步有 " + pending + " 道题待核对" : ""}。修 Agent 的问题修好后，在 Agent 接入里登记新版本，回第 3 步选它重跑。台账在 <a href="#/${p.id}/badcase">Bad Case 台账</a>。</p></section>` : "";
  const nNew = entries.filter((e) => e.route === SCHEMA.ROUTES[2] && !e.applied).reduce((n, e) => n + (e.variants || []).filter((v) => String(v).trim()).length, 0);
  const nRuler = entries.filter((e) => e.route === SCHEMA.ROUTES[1] && !e.applied).length;
  const nAgent = entries.filter((e) => e.route !== SCHEMA.ROUTES[1]).length;
  let primary, caption;
  if (!failed.length) (primary = s0.state === "done" ? `<button class="primary" disabled>本轮已完成 ✓</button>` : `<button class="primary" data-act="finish">完成本轮 ✓</button>`), (caption = "这一轮全部通过");
  else if (running) (primary = `<button class="primary" disabled>AI 归因中…</button>`), (caption = "归因的同时可以先复核裁判");
  else if (waiting.length) (primary = `<button class="primary" data-act="triage" ${pl().consent ? "" : "disabled"}>AI 归因 ${waiting.length} 道失败的题 →</button>`), (caption = pl().consent ? "AI 按「倒着查四步、先怀疑尺子」定位错在哪一层" : "先在第 1 步勾选允许发送");
  else if (!looped) (primary = `<button class="primary" data-act="loop">${nNew || nRuler ? "确认回流，回到第 2 步核对 →" : "确认回流 →"}</button>`), (caption = [nNew && "新增 " + nNew + " 道题", nRuler && nRuler + " 道题要改尺子", nAgent && nAgent + " 个问题要修 Agent"].filter(Boolean).join(" · "));
  else (primary = pending ? `<button class="primary" data-act="stage" data-id="design">去第 2 步核对 ${pending} 道题 →</button>` : `<button class="primary" data-act="stage" data-id="run">去第 3 步重新评测 →</button>`), (caption = "");
  if (!failed.length && r.gate.verdict !== "放行") caption = "门禁 · " + r.gate.verdict + "，完成本轮不改变门禁结论";
  if (left) caption = `还有 ${left} 条判分等你复核，门禁结论复核完才算数` + (caption ? " · " + caption : "");
  return frame({
    ...common,
    sub: failed.length || q.length ? subflow(STEPS, stateOf, cur) : "",
    body: `<div class="panel"><section>${gateLine(r)}${expertLink(r)}</section>${reviewSec}${triageSec}${loopSec}</div>`,
    left: `<button data-act="stage" data-id="run">← 重新评测</button>` + (triaged && !looped ? twoClick("retriage", "重新归因", "确认重新归因？会覆盖当前归因") : ""),
    caption,
    primary,
  });
}

/* ---------------- page ---------------- */
const RENDER = { import: stImport, design: stDesign, run: stRun, report: stReport };
async function poll() {
  try {
    const current = P();
    const was = current.aiRunning;
    const fresh = await api("projects/" + current.id);
    if (current !== P() || S.route.page !== "pipeline") return;
    const key = (x) => JSON.stringify(x.pipeline) + x.draft.cases.length + (x.aiRunning || "");
    const changed = key(fresh) !== key(P());
    Object.assign(S.project, { pipeline: fresh.pipeline, draft: fresh.draft, aiRunning: fresh.aiRunning, runs: fresh.runs, versions: fresh.versions, draftChanges: fresh.draftChanges, nextVersion: fresh.nextVersion, knownTools: fresh.knownTools, toolSignatures: fresh.toolSignatures, ledger: fresh.ledger });
    if (was === "analyze" || fresh.aiRunning === "analyze") S.project.analysis = fresh.analysis;
    if (fresh.pipeline.run?.state === "running" && fresh.pipeline.run.runId) {
      const info = await api("projects/" + current.id + "/runs/" + fresh.pipeline.run.runId);
      if (current !== P() || S.route.page !== "pipeline") return;
      runInfo = info;
    }
    if (changed) {
      // Follow the pipeline: when an AI stage finishes, show its result.
      const shown = pageOf(was);
      if (was && !fresh.aiRunning && st(was).state === "review" && stage !== shown) moveTo(shown);
      if (fresh.pipeline.report?.state === "review" && stage === "run") moveTo("report");
      hooks.refresh();
    } else {
      const t = document.getElementById("progressText");
      if (t && runInfo && stage === "run") t.textContent = runInfo.progress.done + " / " + runInfo.progress.total + " 次 · 跑完自动进入报告";
      document.querySelectorAll("[data-since]").forEach((el) => el.dataset.since && (el.textContent = Math.round((Date.now() - Date.parse(el.dataset.since)) / 1000)));
      const bar = document.querySelector(".progresscard .bar i");
      if (bar && runInfo && stage === "run") bar.style.width = Math.round((100 * runInfo.progress.done) / (runInfo.progress.total || 1)) + "%";
    }
    if (!busy(fresh)) {
      clearInterval(timer);
      timer = null;
    }
  } catch {}
}
// The three columns fill the screen down to the action bar; each scrolls on its own.
function fitWorkbench() {
  const wb = document.querySelector(".wb3");
  if (!wb) return;
  if (innerWidth <= 1360) return (wb.style.height = "");
  const ab = document.querySelector(".actionbar")?.offsetHeight || 72;
  wb.style.height = Math.max(480, innerHeight - (wb.getBoundingClientRect().top + scrollY) - ab - 14) + "px";
}
addEventListener("resize", fitWorkbench);
// The stage lives in the URL (S.route.arg) so every re-render keeps showing it.
function moveTo(k, caseId) {
  stage = k;
  S.route.arg = k;
  S.route.arg2 = caseId || null;
  err = null;
  armed = null;
  history.replaceState(null, "", "#/" + P().id + "/pipeline/" + k + (caseId ? "/" + caseId : ""));
}
function setStageAndGo(k, caseId) {
  moveTo(k, caseId);
  hooks.refresh();
  window.scrollTo(0, 0);
}
export default {
  title: "评测流水线",
  leave() {
    probe = null;
    clearInterval(timer);
    timer = null;
  },
  render() {
    if (selectedProject !== P().id) {
      selectedProject = P().id;
      Object.assign(sel, { scene: null, node: null, case: null });
      err = armed = runInfo = editCase = openCheck = lastCase = openReview = openTriage = null;
      pendingFile = importErr = null;
      importOpen = showReview = scrollCase = false;
      reviewNote = "";
      quick = { name: "", version: "v1", url: "", outputPath: "reply", toolCallsPath: "tool_calls", usagePath: "", keyEnv: "" };
      runOpts = { k: 3, judgeMode: "rules", agentId: null };
    }
    // Old addresses (…/pipeline/analyze|cases|checks/…) land on the merged page.
    if (SUB_KEYS.includes(S.route.arg)) S.route.arg = "design";
    stage = RENDER[S.route.arg] ? S.route.arg : defaultStage();
    S.route.arg = stage;
    if (S.route.arg2) resolve(S.route.arg2);
    return RENDER[stage]();
  },
  mount() {
    if (busy() && !timer) {
      if (P().pipeline.run?.state === "running" && !runInfo) poll();
      timer = setInterval(poll, 1500);
    }
    if (stage === "design" && S.route.arg2 && sel.node && sel.node !== "main") {
      const condition = document.querySelector(".fc-out.sel");
      if (condition) requestAnimationFrame(() => condition.scrollIntoView({ block:"center", inline:"nearest" }));
    }
    S.route.arg2 = null;
    document.getElementById("prdFile")?.addEventListener("change", (e) => {
      pendingFile = e.target.files[0] || null;
      hooks.refresh();
    });
    document.getElementById("consentBox")?.addEventListener("change", (e) => call("pipeline/consent", { value: e.target.checked }).then(() => hooks.refresh()).catch(() => {}));
    document.querySelectorAll("input[name=agent]").forEach((el) => el.addEventListener("change", async () => {
      runOpts.agentId = el.value;
      await selectToolAgent(el.value);
      if (el.isConnected) hooks.refresh();
    }));
    const k = document.getElementById("runK");
    k?.addEventListener("input", () => {
      runOpts.k = Math.max(1, Math.min(10, Number(k.value) || 1));
      const pk = document.getElementById("planK");
      if (pk) pk.textContent = runOpts.k;
    });
    document.getElementById("runJudge")?.addEventListener("change", (e) => ((runOpts.judgeMode = e.target.value), hooks.refresh()));
    if (document.getElementById("agentApiKey") && probe?.authIssue && probe.agentId === runOpts.agentId)
      keyFeedback(probe);
    const hl = sel.case && document.getElementById("case-" + sel.case);
    if (stage === "design" && hl && scrollCase) hl.scrollIntoView({ block: "center" });
    scrollCase = false;
    fitWorkbench();
  },
  onInput(el) {
    keyInput(el);
    if (el.dataset.path === "tools") document.getElementById("toolSummary").innerHTML = toolSummary(P());
    if (el.id === "reviewNote") reviewNote = el.value;
    for (const id of ["qName", "qVersion", "qUrl", "qOut", "qTools", "qUsage", "qKey"]) if (el.id === id) quick[{ qName: "name", qVersion: "version", qUrl: "url", qOut: "outputPath", qTools: "toolCallsPath", qUsage: "usagePath", qKey: "keyEnv" }[id]] = el.value;
  },
  onChange(el) {
    if (el.dataset.actChange) {
      const k = cases().find((x) => x.id === sel.case)?.checks[+el.dataset.i];
      if (!k) return true;
      if (el.dataset.actChange === "layer") k.layer = el.value;
      else {
        k.judge = el.value;
        if (k.judge === "rule") k.rule ??= { type: "" };
      }
      save("draft");
      hooks.refresh();
      return true;
    }
    if (el.id === "runJudge" || el.name === "agent" || el.id === "consentBox" || el.id === "prdFile") return true;
  },
  parts: {
    ruleIssues: () => {
      const c = cases().find((x) => x.id === sel.case);
      return c ? issuesList(SCHEMA.validateCase(c).filter((i) => !(c.review && i.msg.includes("核对")))) : "";
    },
  },
  actions: {
    stage: (el) => setStageAndGo(el.dataset.id),
    dismissErr() {
      err = null;
      hooks.refresh();
    },
    jumpIssue(el) {
      const b = err?.blockers?.[+el.dataset.i];
      if (!b) return;
      if (b.id) {
        const c = cases().find((x) => x.id === b.id);
        if (c) Object.assign(sel, { scene: c.scene, node: c.branch || "main", case: c.id });
        scrollCase = true;
      } else if (b.scene) Object.assign(sel, { scene: b.scene, node: b.node || null });
      hooks.refresh();
    },
    jumpFirst() {
      const withChecks = curSub() === "checks" || !curSub();
      const c = cases().find((x) => sceneById(x.scene) && (errors(x, withChecks).length || missing(x, withChecks).length));
      if (!c) return;
      Object.assign(sel, { scene: c.scene, node: c.branch || "main", case: c.id });
      scrollCase = true;
      hooks.refresh();
    },
    scene(el) {
      Object.assign(sel, { scene: el.dataset.id, node: null, case: null });
      hooks.refresh();
    },
    fcNode(el) { showCases(el.dataset.id); },
    editFlow(el) { openFlow(el.dataset.id || null); },
    firstStep() { openFlow(null, "step"); },
    node(el) {
      sel.node = el.dataset.id || null;
      sel.case = null;
      hooks.refresh();
    },
    pick(el) {
      sel.case = el.dataset.id;
      hooks.refresh();
    },
    importTab(el) {
      importTab = el.dataset.id;
      hooks.refresh();
    },
    importOpen() {
      importOpen = true;
      importErr = null;
      hooks.refresh();
    },
    importClose() {
      importOpen = false;
      importErr = null;
      hooks.refresh();
    },
    editCase(el) {
      editCase = editCase === el.dataset.id ? null : el.dataset.id;
      hooks.refresh();
    },
    openCheck(el) {
      openCheck = openCheck === +el.dataset.i ? null : +el.dataset.i;
      hooks.refresh();
    },
    async aiNode(el) {
      await call("pipeline/start", { stage: "node", sceneId: sel.scene, branch: el.dataset.id === "main" ? "" : el.dataset.id, count: 2 });
      sel.node = el.dataset.id;
      toast("AI 正在出 2 道新题，并写好评测标准");
      hooks.refresh();
      if (!timer) timer = setInterval(poll, 1500);
    },
    async aiChecks() {
      await call("pipeline/start", { stage: "checks", caseIds: [sel.case] });
      openCheck = null;
      hooks.refresh();
      if (!timer) timer = setInterval(poll, 1500);
    },
    openReview(el) {
      const n = +el.dataset.n;
      openReview = openReview === n ? null : n;
      reviewNote = "";
      hooks.refresh();
    },
    async review(el) {
      const n = +el.dataset.n,
        x = S.run.queue[n];
      const v = el.dataset.v || null;
      const note = openReview === n ? document.getElementById("reviewNote")?.value || reviewNote : "";
      const r = await api("projects/" + P().id + "/runs/" + S.run.id + "/review", { method: "POST", body: { reviews: [{ i: x.i, checkId: x.checkId, verdict: v, note }] } });
      S.run = r.run;
      S.project = r.project;
      reviewNote = "";
      if (v && openReview === n) {
        const next = S.run.queue.findIndex((y, m) => m > n && !y.human);
        openReview = next >= 0 ? next : null;
      }
      hooks.refresh();
    },
    toggleReview() {
      showReview = !showReview;
      hooks.refresh();
    },
    openTriage(el) {
      openTriage = openTriage === el.dataset.id ? null : el.dataset.id;
      hooks.refresh();
    },
    async importGo(el) {
      let body;
      if (importTab === "feishu") {
        const url = document.getElementById("feishuUrl").value.trim();
        if (!url) return (importErr = "请先粘贴飞书文档链接"), hooks.refresh();
        body = { type: "feishu", url };
      } else if (importTab === "file") {
        if (!pendingFile) return (importErr = "请先选择文件"), hooks.refresh();
        if (/\.docx$/i.test(pendingFile.name)) {
          const data = await new Promise((ok, bad) => {
            const r = new FileReader();
            r.onload = () => ok(String(r.result).split(",")[1]);
            r.onerror = bad;
            r.readAsDataURL(pendingFile);
          });
          body = { type: "docx", name: pendingFile.name, data };
        } else body = { type: "text", name: pendingFile.name.replace(/\.\w+$/, ""), text: await pendingFile.text() };
      } else {
        const text = document.getElementById("pasteText").value;
        if (text.trim().length < 10) return (importErr = "请粘贴 PRD 正文"), hooks.refresh();
        body = { type: "text", name: document.getElementById("pasteName").value.trim(), text };
      }
      el.disabled = true;
      el.innerHTML = '<span class="spinner light"></span> 导入中';
      try {
        await call("prd/import", body);
      } catch (e) {
        importErr = e.message;
        err = null;
        hooks.refresh();
        return;
      }
      importOpen = false;
      importErr = null;
      pendingFile = null;
      toast("已导入「" + P().prd.name + "」");
      if (pl().consent && P().analyzerReady) {
        await call(P().analysis.scenes.length ? "pipeline/start" : "pipeline/confirm", P().analysis.scenes.length ? { stage: "analyze" } : { stage: "import" });
        setStageAndGo("design");
        if (!timer) timer = setInterval(poll, 1500);
      } else hooks.refresh();
    },
    async startAnalyze() {
      if (st("import").state !== "done") await call("pipeline/confirm", { stage: "import" });
      if (!P().aiRunning) await call("pipeline/start", { stage: "analyze" });
      setStageAndGo("design");
      if (!timer) timer = setInterval(poll, 1500);
    },
    async rerunAnalyze(el) {
      if (armed !== "rerunAnalyze") return (armed = "rerunAnalyze"), hooks.refresh();
      armed = null;
      await call("pipeline/start", { stage: "analyze" });
      setStageAndGo("design");
      if (!timer) timer = setInterval(poll, 1500);
    },
    async aiFix(el) {
      await call("pipeline/start", { stage: "fix", withChecks: el.dataset.checks === "1" });
      toast("AI 正在补全，做完会停下来等你确认");
      hooks.refresh();
      if (!timer) timer = setInterval(poll, 1500);
    },
    async startSub(el) {
      await call("pipeline/start", { stage: el.dataset.id });
      hooks.refresh();
      if (!timer) timer = setInterval(poll, 1500);
    },
    metrics: () => metricsDrawer(),
    questions: () => questionsDrawer(),
    async rerunCases() {
      if (armed !== "rerunCases") return (armed = "rerunCases"), hooks.refresh();
      armed = null;
      await call("pipeline/start", { stage: "cases", sceneIds: [sel.scene] });
      hooks.refresh();
      if (!timer) timer = setInterval(poll, 1500);
    },
    async rerunChecks() {
      if (armed !== "rerunChecks") return (armed = "rerunChecks"), hooks.refresh();
      armed = null;
      await call("pipeline/start", { stage: "checks", caseIds: cases().filter((c) => c.scene === sel.scene).map((c) => c.id) });
      hooks.refresh();
      if (!timer) timer = setInterval(poll, 1500);
    },
    async confirm(el) {
      const k = el.dataset.id;
      await call("pipeline/confirm", { stage: k });
      toast({ analyze: "已确认流程图", cases: "已确认题目", checks: "已确认评测标准" }[k] + (P().aiRunning ? "，AI 开始" + { cases: "出题", checks: "写评测标准" }[P().aiRunning] : ""));
      if (k === "checks") return setStageAndGo("run");
      hooks.refresh();
      if (busy() && !timer) timer = setInterval(poll, 1500);
    },
    async stop() {
      await call("pipeline/stop");
      toast("已发送停止，当前这一批做完就停");
    },
    async startRun() {
      if (probe?.authIssue && probe.agentId === runOpts.agentId) {
        const agent = P().agents.find(a => a.id === runOpts.agentId);
        if (document.getElementById("agentApiKey")?.value) await storeKey(agent);
        else {
          keyFeedback(probe);
          return toast("上次身份验证未通过，请检查密钥和权限后重新测试。", true);
        }
      }
      await call("pipeline/run", { agentId: runOpts.agentId, k: runOpts.k, judgeMode: runOpts.judgeMode });
      runInfo = null;
      hooks.refresh();
      if (!timer) timer = setInterval(poll, 1500);
      poll();
    },
    async stopRun() {
      if (st("run").runId) await api("projects/" + P().id + "/runs/" + st("run").runId + "/stop", { method: "POST", body: {} });
      toast("已发送停止指令");
    },
    async forgetKey() {
      const agent = P().agents.find(a => a.id === runOpts.agentId);
      await storeKey(agent, true);
      toast("已清除暂存的 API Key。");
    },
    async retryKey(el) {
      const a = P().agents.find(a => a.id === runOpts.agentId);
      if (!a || a.id !== probe?.agentId) return;
      el.disabled = true;
      const result = await probeAgent(a, "你好，请介绍一下你能做什么");
      if (!el.isConnected) return;
      probe = { ...result, agentId: a.id };
      hooks.refresh();
    },
    async quickTest(el) {
      const issue = SCHEMA.agentVersionIssue(quick.version, P().agents);
      if (issue || !/^https?:\/\//.test(quick.url) || !URL.canParse(quick.url)) {
        const problem = issue ? localFailure(issue, "请填写一个尚未使用的版本号，例如 v1。")
          : localFailure("接口地址为空或格式不正确。", "请填写以 http:// 或 https:// 开头的完整接口地址，包含接口路径。");
        document.getElementById("quickError").innerHTML = `<div class="note red gap-s">${failureView(problem)}</div>`;
        document.getElementById(issue ? "qVersion" : "qUrl").focus();
        return;
      }
      document.getElementById("quickError").replaceChildren();
      const a = { id: "a-" + Math.random().toString(36).slice(2, 8), name: quick.name || "我的 Agent", version: quick.version.trim(), adapter: "http", note: "", config: { url: quick.url, outputPath: quick.outputPath || "reply", toolCallsPath: quick.toolCallsPath || "tool_calls", usagePath: quick.usagePath, keyEnv: quick.keyEnv || "" } };
      el.disabled = true;
      P().agents.push(a);
      save("agents");
      await flush();
      if (!el.isConnected) return;
      runOpts.agentId = a.id;
      const result = await probeAgent(a, "你好，请介绍一下你能做什么");
      if (!P()?.agents.includes(a)) return;
      probe = { ...result, agentId: a.id };
      hooks.refresh();
    },
    async triage() {
      await call("pipeline/triage");
      hooks.refresh();
      if (!timer) timer = setInterval(poll, 1500);
    },
    async retriage() {
      if (armed !== "retriage") return (armed = "retriage"), hooks.refresh();
      armed = null;
      const runId = st("run").runId;
      for (const e of P().ledger.filter((x) => x.runId === runId && !x.applied)) e.aiTriaged = false;
      save("ledger");
      await flush();
      await call("pipeline/triage");
      hooks.refresh();
      if (!timer) timer = setInterval(poll, 1500);
    },
    async loop() {
      const r = await call("pipeline/loop");
      toast("已回流：新增 " + r.added.length + " 道题" + (r.rulers.length ? "，" + r.rulers.length + " 道题要改尺子" : "") + (r.agentFixes ? "，" + r.agentFixes + " 个问题要修 Agent" : ""));
      if (r.added.length || r.rulers.length) setStageAndGo("design", r.added[0] || r.rulers[0]);
      else hooks.refresh();
    },
    async finish() {
      await call("pipeline/finish");
      toast("这一轮完成");
      hooks.refresh();
    },
    // ---- analyze edits ----
    addScene() {
      openFlow(null, "scene");
    },
    addMetric() {
      const an = P().analysis;
      an.metrics.push({ id: nextId("M", an.metrics, 1), name: "", type: "端到端", formula: "", target: "待定", source: {} });
      save("analysis");
      hooks.refresh();
      metricsDrawer();
    },
    delMetric(el) {
      P().analysis.metrics.splice(+el.dataset.i, 1);
      save("analysis");
      hooks.refresh();
      metricsDrawer();
    },
    // ---- cases edits ----
    addCase(el) {
      const s = scene(),
        id = el.dataset.id;
      const b = s.flow.branches.find((x) => x.id === id);
      const c = { id: nextId("C", cases()), title: "", scene: s.id, branch: b?.id || "", type: b ? TYPE_FOR_BRANCH[b.type] : "正常", set: "必过集", turns: [""], context: {}, expected: b ? b.when + "：" + b.expect : "", source: "手动", checks: [] };
      cases().push(c);
      pl().cases.state = "review";
      if (pl().checks.state === "done") pl().checks.state = "review";
      save("draft");
      Object.assign(sel, { node: id, case: c.id });
      editCase = c.id;
      lastCase = c.id;
      scrollCase = true;
      hooks.refresh();
      const first = document.querySelector(`[data-path="draft.cases.${cases().indexOf(c)}.turns.0"]`);
      first?.scrollIntoView({block:"center"});
      first?.focus();
    },
    delCase(el) {
      const i = cases().findIndex((c) => c.id === el.dataset.id);
      if (armed !== "del" + el.dataset.id) return (armed = "del" + el.dataset.id), (el.textContent = "确认删除？"), undefined;
      armed = null;
      cases().splice(i, 1);
      save("draft");
      hooks.refresh();
    },
    addTurn(el) {
      cases().find((c) => c.id === el.dataset.id).turns.push("");
      save("draft");
      hooks.refresh();
    },
    // ---- checks edits ----
    addCheck() {
      const c = cases().find((x) => x.id === sel.case);
      const id = nextId("K", c.checks, 1);
      c.checks.push({ id, text: "", layer: "成功必需", judge: "llm", evidence: "最终回复", rubric: "" });
      openCheck = c.checks.length - 1;
      save("draft");
      hooks.refresh();
    },
    delCheck(el) {
      cases().find((x) => x.id === sel.case).checks.splice(+el.dataset.i, 1);
      openCheck = null;
      save("draft");
      hooks.refresh();
    },
    layer(el) {
      cases().find((x) => x.id === sel.case).checks[+el.dataset.i].layer = el.dataset.id;
      save("draft");
      hooks.refresh();
    },
    judge(el) {
      const k = cases().find((x) => x.id === sel.case).checks[+el.dataset.i];
      k.judge = el.dataset.id;
      if (k.judge === "rule") k.rule ??= { type: "" };
      save("draft");
      hooks.refresh();
    },
    reviewed() {
      const c = cases().find((x) => x.id === sel.case);
      delete c.review;
      save("draft");
      hooks.refresh();
    },
  },
};
