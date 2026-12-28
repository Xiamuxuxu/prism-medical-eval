import { failureView } from "./probe-error.js";
import { S, api, esc, field } from "../core.js";

export const endpoint = a => a.adapter === "http" ? a.config?.url : a.adapter === "openai" ? a.config?.baseUrl : undefined;
const hasKey = a => a && S.project.keyedAgentIds?.includes(a.id);
const placeholder = saved => saved ? "已暂存，输入新密钥可替换" : "无需密钥时留空";
const hint = saved => saved ? "已暂存于本机，重启服务或更换接口后需重填。" : "仅在本机服务运行期间暂存。";

// Deliberately no data-path, value attribute or JS draft: keys never enter autosave.
export function keyFields(agent, prefix, quickEnv) {
  const saved = hasKey(agent);
  const env = agent?.config.keyEnv || quickEnv;
  const extra = prefix ? field(prefix + ".keyEnv", { ph: "例如 AGENT_API_KEY" })
    : !agent ? `<input id="qKey" value="${esc(quickEnv)}" placeholder="例如 AGENT_API_KEY">` : "";
  return `<div class="agentKey wide">
    <div class="row"><label for="agentApiKey">API Key（可选）</label><small id="keyHint">${hint(saved)}</small></div>
    <div class="row"><input class="grow" id="agentApiKey" type="password" autocomplete="new-password" spellcheck="false" autocapitalize="none" placeholder="${placeholder(saved)}" aria-describedby="keyHint keyError">
    ${prefix ? '<button type="button" data-act="storeKey">暂存密钥</button>' : ""}
    ${agent ? `<button type="button" data-act="forgetKey" ${saved ? "" : "hidden"}>清除密钥</button>` : ""}</div>
    <small class="bad" id="keyError" role="alert"></small>
    ${extra ? `<details ${env ? "open" : ""}><summary>高级设置 · 使用环境变量</summary>
    <label class="f">密钥环境变量名${extra}</label><small>只填变量名。直接填写的 API Key 优先。</small></details>` : ""}
  </div>`;
}

export function keyFeedback(result) {
  const input = document.getElementById("agentApiKey");
  if (!input) return;
  input.classList.toggle("invalid", !!result?.authIssue);
  input.setAttribute("aria-invalid", String(!!result?.authIssue));
  document.getElementById("keyError").innerHTML = result?.authIssue ? failureView(result) : "";
  if (result?.authIssue) input.focus();
}

function updateState(agent, saved) {
  const ids = new Set(S.project.keyedAgentIds);
  if (saved) ids.add(agent.id);
  else ids.delete(agent.id);
  S.project.keyedAgentIds = [...ids];
  const input = document.getElementById("agentApiKey");
  if (!input) return;
  input.value = "";
  input.placeholder = placeholder(saved);
  document.getElementById("keyHint").textContent = hint(saved);
  const clear = document.querySelector('[data-act="forgetKey"]');
  if (clear) clear.hidden = !saved;
  keyFeedback();
}

export function keyInput(el, agent) {
  if (el.id === "agentApiKey") {
    keyFeedback();
    document.getElementById("keyHint").textContent = el.value ? "发送测试时自动暂存，优先使用此密钥。" : hint(hasKey(agent));
  } else if (el.id === "qUrl" || /\.config\.(url|baseUrl)$/.test(el.dataset.path || "")) {
    if (agent) updateState(agent, false);
    else document.getElementById("agentApiKey").value = "";
  }
}

export async function storeKey(agent, clear = false) {
  const input = document.getElementById("agentApiKey");
  if (!input || (!clear && !input.value)) return;
  const project = S.project;
  const url = endpoint(agent);
  const key = clear ? "" : input.value.trim();
  if (!clear && !key) throw Error("请输入有效的 API Key。");
  input.disabled = true;
  try {
    const result = await api("projects/" + project.id + "/agents/" + agent.id + "/key", {
      method: "PUT", body: { endpoint: url, adapter: agent.adapter, key },
    });
    if (project !== S.project || !input.isConnected || endpoint(agent) !== url) throw Error("接入配置已变更，请重新确认。");
    updateState(agent, result.configured);
  } finally {
    input.disabled = false;
  }
}
