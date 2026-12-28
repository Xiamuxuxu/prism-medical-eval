// Agent 接入：版本 + 接入方式 + 连通测试。
import { S, SCHEMA, esc, field, area, save, flush, hooks, toast, go, tag, ms } from "../core.js";
import { keyFields, keyFeedback, keyInput, storeKey } from "../ui/agent-key.js";
import { probeAgent, pathNote, probeStatus, selectToolAgent } from "../ui/agent-probe.js";
const ADAPTERS = { http: "HTTP 接口", openai: "OpenAI 兼容接口", module: "本地模块" };
const list = () => S.project.agents;
const idx = () => list().findIndex((a) => a.id === S.route.arg);
let probe = null,
  probeMsg = "";
function adapterFields(i, a) {
  const P = "agents." + i + ".config";
  if (a.adapter === "http")
    return `<div class="fields">
<label class="f wide">接口地址${field(P + ".url", { ph: "https://your-agent/api/chat" })}</label>
<div><label class="f">回复字段路径${field(P + ".outputPath", { ph: "连通测试后自动填写" })}</label>
<small class="mut">发送连通测试后自动识别，也可手填。</small></div>
<div><label class="f">工具调用字段路径${field(P + ".toolCallsPath", { ph: "连通测试后自动填写" })}</label>
<small class="mut">用需要调用工具的消息测试，可自动识别。</small></div>
<div><label class="f">Token 用量字段路径${field(P + ".usagePath", { ph: "连通测试后自动填写" })}</label>
<small class="mut">接口返回 Token 用量时自动识别，可手填。</small></div>
${keyFields(a, P)}
<label class="f">输入字段名${field(P + ".inputField", { ph: "message" })}</label>
<label class="f">历史字段名${field(P + ".historyField", { ph: "history" })}</label>
<label class="f">上下文字段名${field(P + ".contextField", { ph: "context" })}</label>
<label class="f">超时（毫秒）${field(P + ".timeoutMs", { type: "number", ph: "120000" })}</label>
<label class="f wide">额外请求头（JSON）${field(P + ".headers", { type: "json", ph: '{"X-Env":"staging"}' })}</label>
</div>`;
  if (a.adapter === "openai")
    return `<div class="fields">
<label class="f">接口地址${field(P + ".baseUrl", { ph: "https://aihubmix.com/v1" })}</label>
<label class="f">模型${field(P + ".model", { ph: "gpt-4.1-mini" })}</label>
${keyFields(a, P)}
<label class="f wide">系统提示词${area(P + ".system", { rows: 4 })}</label></div>
<p class="note amber gap-s">OpenAI 兼容接口只能拿到回复和模型发起的 tool_calls，拿不到工具的真实执行结果，工具类规则检查会受限。</p>`;
  return `<div class="fields"><label class="f wide">模块路径（相对项目根目录，或绝对路径）${field(P + ".path", { ph: "my-agent/adapter.cjs" })}</label></div>
<pre>module.exports = async ({ message, history, context }) => ({
  reply: "回复文本",
  tool_calls: [{ name: "工具名", args: {...}, result: {...} }],
  usage: { prompt_tokens: 0, completion_tokens: 0 }
});</pre>`;
}
function probeView() {
  if (!probe) return "";
  const color = !probe.ok ? "red" : probe.hasTrajectory ? "green" : "amber";
  return `${pathNote(probe)}<div class="note ${color} gap-s">${probeStatus(probe)}${probe.ok && probe.latencyMs != null ? " 耗时 " + ms(probe.latencyMs) : ""}</div>
${probe.ok ? `<div class="turn"><div class="u">Agent 回复</div><div class="a">${esc(probe.output)}</div></div>` : ""}
${(probe.toolCalls || []).map((t) => `<div class="toolcall"><code>${esc(t.name)}</code> ${esc(JSON.stringify(t.args))}</div>`).join("")}`;
}
const lockFor = (a) => SCHEMA.agentVersionLock(a.id, S.project.runs);
function validateVersion(el, id) {
  const issue = SCHEMA.agentVersionIssue(el.value, list(), id);
  el.classList.toggle("invalid", !!issue);
  el.setAttribute("aria-invalid", String(!!issue));
  document.getElementById(el.id + "Error").textContent = issue;
  return issue;
}

function versionField(a, lock) {
  const hint = lock === "已评测" ? "已完成评测，版本号已锁定。升级请添加新版本。"
    : lock ? "正在排队或评测，版本号暂时锁定。" : "同一项目内不能重名。完成首次评测后，版本号将锁定。";
  return `<label class="f">版本号<input id="agentVersion" value="${esc(a.version)}" placeholder="例如 v2" ${lock ? "readonly" : ""} aria-describedby="agentVersionError versionHint">
<small class="bad" id="agentVersionError" role="alert"></small></label>
<small class="wide" id="versionHint">${hint}</small>`;
}

function versionForm(source) {
  let n = 1;
  while (SCHEMA.agentVersionIssue("v" + n, list())) n++;
  return `<form id="versionForm" class="${source ? "" : "card firstAgent"}">
${source ? `<h2 id="newVersionTitle">新增当前 Agent 的版本</h2>
<p class="hint">将复制 ${esc(source.name)} ${esc(source.version)} 的接入配置。添加后，请核对新版本的接口地址或代码路径。</p>`
  : `<h2>接入第一个 Agent</h2>
<p class="hint">先登记名称和版本，再配置连接方式并发送测试消息。</p>
<label class="f gap">Agent 名称<input id="firstAgentName" value="${esc(S.project.name)}" required></label>`}
<label class="f gap">版本号<input id="newVersion" value="v${n}" aria-describedby="newVersionError">
<small class="bad" role="alert" id="newVersionError"></small></label>
<div class="row gap">${source ? '<button class="push" type="button">取消</button>' : ""}
<button class="primary ${source ? "" : "push"}" type="submit">${source ? "添加版本" : "下一步，配置接入方式 →"}</button></div></form>`;
}

function bindVersionForm(source, dialog) {
  const form = document.getElementById("versionForm");
  const input = form.querySelector("#newVersion");
  const submit = form.querySelector('[type="submit"]');
  input.oninput = () => { submit.disabled = !!validateVersion(input); };
  form.onsubmit = (event) => {
    event.preventDefault();
    if (submit.disabled || validateVersion(input)) return;
    const base = source ? structuredClone(source) : {
      name: form.querySelector("#firstAgentName").value.trim(),
      adapter: "http", config: { outputPath: "reply", toolCallsPath: "tool_calls", usagePath: "" },
    };
    if (!source && !base.name) return toast("请填写 Agent 名称", true);
    const a = { ...base, id: "a-" + crypto.randomUUID().slice(0, 8), version: input.value.trim(), note: "" };
    submit.disabled = true;
    list().push(a);
    save("agents");
    probe = null;
    dialog?.close();
    go("agents", a.id);
  };
}

// Opening or dismissing the dialog never creates a draft.
function addVersion() {
  const source = list()[idx()] || list().at(-1);
  const dialog = document.createElement("dialog");
  dialog.className = "versionDialog";
  dialog.setAttribute("aria-labelledby", "newVersionTitle");
  dialog.innerHTML = versionForm(source);
  document.getElementById("page").append(dialog);
  dialog.onclose = () => dialog.remove();
  dialog.querySelector('[type="button"]').onclick = () => dialog.close();
  bindVersionForm(source, dialog);
  dialog.showModal();
  dialog.querySelector("input").select();
}

function needsSuite() {
  return !S.project.prd?.text && !S.project.draft?.cases?.length && !S.project.versions.length;
}

function editor() {
  const i = idx();
  if (i < 0) return `<div class="empty"><h3>选择左侧的 Agent 版本，或添加一个</h3></div>`;
  const a = list()[i];
  const lock = lockFor(a);
  return `<div class="editor">
<div class="row"><small>内部编号 <code>${esc(a.id)}</code></small><span class="push"></span>${lock ? tag(lock + " · 已锁定", "navy") : '<button class="small danger" data-act="del">删除</button>'}</div>
<div class="fields gap-s"><label class="f">名称${field("agents." + i + ".name", { ph: "门诊预约助手" })}</label>${versionField(a, lock)}
<label class="f wide">这一版改了什么（会写进一页报告）${field("agents." + i + ".note", { ph: "例如：日期交给代码算；「报上去」也算提交" })}</label></div>
<div class="section-title">接入方式</div>
<span class="seg">${Object.entries(ADAPTERS).map(([k, l]) => `<button class="${a.adapter === k ? "on" : ""}" data-act="adapter" data-v="${k}">${l}</button>`).join("")}</span>
<div class="gap-s">${adapterFields(i, a)}</div>
<div class="section-title">连通测试</div>
<div class="row nowrap"><input id="probeMsg" class="grow" value="${esc(probeMsg)}" placeholder="发一句测试输入，例如：请问门诊眼科还有号吗？"><button class="primary" data-act="probe">发送</button></div>
<div id="probeOut" aria-live="polite">${probeView()}</div>
<details class="gap"><summary>棱镜 HTTP 协议</summary><p class="mut">棱镜每一轮 POST：</p><pre>{ "message": "本轮用户输入",
  "history": [{"role":"user","content":"..."},{"role":"assistant","content":"..."}],
  "context": { "today": "2026-12-15" },
  "session_id": "..." }</pre><p class="mut">Agent 返回（字段路径可在上面配置）：</p><pre>{ "reply": "回复文本",
  "tool_calls": [{ "name": "book_slot", "args": {"date":"2026-12-21"}, "result": {...}, "ok": true }],
  "usage": { "prompt_tokens": 1200, "completion_tokens": 300 } }</pre><p class="mut">要做过程评测（工具、参数、顺序），必须返回 tool_calls。接口需要 Bearer 密钥时直接填写 API Key，或在高级设置中指定环境变量名。</p></details>
</div>`;
}
export default {
  title: "Agent 接入",
  render() {
    if (!list().length) return `<div class="head"><h1>Agent 接入</h1><p class="desc">请使用测试环境和模拟身份，避免触发真实业务操作。</p></div>${versionForm()}`;
    if (idx() < 0) S.route.arg = list()[0].id;
    return `<div class="head"><div class="grow"><h1>Agent 接入</h1><p class="desc">每个版本单独登记。请连接测试环境，避免真实挂号、发送随访消息或写入正式病历。</p></div><button data-act="add">＋ 新增当前 Agent 的版本</button><button data-act="toRun">${needsSuite() ? "准备评测集" : "去评测流水线"} →</button></div>
<div class="split"><div class="list">${list()
      .map((a) => `<div class="item ${a.id === S.route.arg ? "sel" : ""}" data-act="open" data-id="${esc(a.id)}"><div class="grow"><span class="t">${esc(a.name || "未命名")} ${esc(a.version || "")}</span> ${lockFor(a) ? tag(lockFor(a)) : ""}<small>${ADAPTERS[a.adapter] || a.adapter} · ${esc(a.note || "")}</small></div></div>`)
      .join("")}</div>
<div class="sticky">${editor()}</div></div>`;
  },
  mount() {
    if (!list().length) return bindVersionForm();
    const input = document.getElementById("agentVersion");
    if (!input || input.readOnly) return;
    const a = list()[idx()];
    validateVersion(input, a.id);
    input.onkeydown = (event) => {
      if (event.isComposing) return;
      if (event.key === "Escape") {
        input.value = a.version;
        validateVersion(input, a.id);
      }
      if (event.key === "Enter" && !validateVersion(input, a.id)) input.blur();
    };
  },
  onChange(el) {
    if (el.id !== "agentVersion" || el.readOnly) return;
    const a = list()[idx()];
    const issue = validateVersion(el, a.id);
    if (issue) {
      el.value = a.version;
      validateVersion(el, a.id);
      toast(issue + "，已保留原版本号", true);
      return true;
    }
    a.version = el.value = el.value.trim();
    document.querySelector(".list .item.sel .t").textContent = (a.name || "未命名") + " " + a.version;
    save("agents");
    return true;
  },
  onInput(el) {
    if (el.id === "agentVersion") validateVersion(el, list()[idx()].id);
    keyInput(el, list()[idx()]);
    if (el.id === "agentApiKey" || el.dataset.path?.includes(".config.")) {
      probe = null;
      document.getElementById("probeOut").replaceChildren();
    }
    if (el.id === "probeMsg") probeMsg = el.value;
  },
  leave() { probe = null; },
  actions: {
    async open(el) {
      probe = null;
      await selectToolAgent(el.dataset.id);
      if (!el.isConnected) return;
      go("agents", el.dataset.id);
    },
    async storeKey(el) {
      if (!document.getElementById("agentApiKey").value) return toast("请先输入要暂存的 API Key。", true);
      const agent = list()[idx()];
      await flush();
      if (!el.isConnected) return;
      await storeKey(agent);
      toast("已暂存到本机，可发送连通测试。");
    },
    async forgetKey() {
      await storeKey(list()[idx()], true);
      probe = null;
      document.getElementById("probeOut").replaceChildren();
      toast("已清除暂存的 API Key。");
    },
    async toRun(el) {
      if (document.getElementById("agentApiKey")?.value) {
        const agent = list()[idx()];
        await flush();
        if (!el.isConnected) return;
        await storeKey(agent);
      }
      await selectToolAgent(list()[idx()]?.id);
      if (!el.isConnected) return;
      if (needsSuite()) return go("pipeline", "import");
      go("pipeline", S.project.draft?.cases?.length ? "run" : undefined);
    },
    add: addVersion,
    del(el) {
      if (lockFor(list()[idx()])) return;
      if (el.textContent !== "确认删除？") return (el.textContent = "确认删除？");
      list().splice(idx(), 1);
      save("agents");
      go("agents", list()[0]?.id || "");
    },
    adapter(el) {
      probe = null;
      const a = list()[idx()];
      if (a.adapter !== el.dataset.v) S.project.keyedAgentIds = S.project.keyedAgentIds?.filter(id => id !== a.id);
      a.adapter = el.dataset.v;
      a.config ??= {};
      save("agents");
      hooks.refresh();
    },
    async probe(el) {
      const agent = list()[idx()];
      el.disabled = true;
      const out = document.getElementById("probeOut");
      out.innerHTML = '<p class="mut">发送中…</p>';
      try {
        await flush();
        if (!el.isConnected) return;
        const result = await probeAgent(agent, probeMsg || "你好");
        if (!el.isConnected) return;
        probe = result;
        for (const key of ["outputPath", "toolCallsPath", "usagePath"]) {
          if (result[key]) document.querySelector(`[data-path$=".config.${key}"]`).value = result[key];
        }
        out.innerHTML = probeView();
        keyFeedback(result);
      } finally {
        el.disabled = false;
      }
    },
  },
};
