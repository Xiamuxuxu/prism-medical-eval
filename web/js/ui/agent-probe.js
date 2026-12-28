import { failureView, localFailure, connectionFailure } from "./probe-error.js";
import { endpoint, storeKey } from "./agent-key.js";
import { S, api, esc, save, flush } from "../core.js";

export async function selectToolAgent(id) {
  const project = S.project;
  if (!id || project.toolAgentId === id) return;
  await flush();
  if (project !== S.project || project.toolAgentId === id) return;
  project.toolAgentId = id;
  save("toolAgentId");
  await flush();
}

export async function probeAgent(agent, message) {
  const project = S.project;
  const snapshot = () => JSON.stringify([agent.adapter, agent.version, agent.config]);
  const config = snapshot();
  const changed = () => project !== S.project || !project.agents.includes(agent) || config !== snapshot();
  const stale = () => localFailure("测试期间接入配置已更改。", "请确认当前版本和接口地址后重新测试。");
  if (agent.adapter === "http" && document.querySelector('[data-path$=".config.headers"].invalid'))
    return localFailure("「额外请求头」的 JSON 格式不正确。", "请使用双引号并检查括号和逗号。接口没有特殊要求时可清空这一栏。");
  let result;
  try {
    await storeKey(agent);
  } catch (e) {
    return connectionFailure(e, true);
  }
  if (changed()) return stale();
  try {
    result = await api("projects/" + project.id + "/agents/" + agent.id + "/probe", { method: "POST", body: { message, endpoint: endpoint(agent) } });
  } catch (e) {
    return connectionFailure(e);
  }
  if (changed()) return stale();
  // The server saved each resolved path independently.
  if (result.inventory) Object.assign(project, result.inventory);
  for (const key of ["outputPath", "toolCallsPath", "usagePath"]) {
    if (result[key]) agent.config[key] = result[key];
  }
  return result;
}

export function pathNote(result) {
  const paths = [];
  if (result.outputPath) paths.push(`✓ 已识别回复字段路径 <code>${esc(result.outputPath)}</code>`);
  if (result.toolCallsPath) paths.push(`✓ 已识别工具调用字段路径 <code>${esc(result.toolCallsPath)}</code>`);
  if (result.usagePath) {
    const counts = [["prompt", "输入"], ["completion", "输出"], ["total", "合计"]]
      .filter(([key]) => result.usage?.[key] != null)
      .map(([key, label]) => label + " " + esc(result.usage[key])).join("，");
    paths.push(`✓ 已识别 Token 用量字段路径 <code>${esc(result.usagePath)}</code>${counts ? "（" + counts + "）" : ""}`);
  }
  const note = paths.length ? `<div class="note green gap-s">${paths.join("<br>")}</div>` : "";
  return note + (result.usagePathIssue ? `<p class="mut gap-s">${esc(result.usagePathIssue)}</p>` : "");
}

export function probeStatus(result) {
  if (!result.ok) return failureView(result);
  const status = result.toolPathIssue ? "已连通，" + esc(result.toolPathIssue)
    : result.hasTrajectory ? "已连通，收到 " + result.toolCalls.length + " 条工具调用记录，可核对工具和参数。"
    : "已连通。本次没有工具调用记录，可换一条需要调用工具的消息再试。";
  const inv = result.inventory;
  if (!inv) return status;
  if (inv.toolSource === "declared") return status + " 工具清单已同步，Agent 声明了 " + inv.detectedCount + " 个工具。";
  if (inv.toolSource === "observed") return status + " 已从调用记录识别 " + inv.detectedCount + " 个工具，清单可能不完整。";
  return status + " 未提供工具清单，可在「导入需求」中手动填写。";
}
