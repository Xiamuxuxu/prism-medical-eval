import { esc } from "../core.js";

export function failureView(result) {
  const status = result.httpStatus ? ` <span class="probeCode">HTTP ${esc(result.httpStatus)}</span>` : "";
  const reason = result.reason || "棱镜未能完成本次测试。";
  const solution = result.solution || "请检查接入配置和服务状态，再发送测试。";
  return `<span class="probeFailure"><span><b>失败原因</b> ${esc(reason)}${status}</span><span><b>解决办法</b> ${esc(solution)}</span></span>`;
}

export function localFailure(reason, solution, authIssue = false) {
  return { ok: false, reason, solution, error: reason + " " + solution, authIssue };
}

export function connectionFailure(e, savingKey = false) {
  if (e instanceof TypeError || !e.data && !savingKey)
    return localFailure("浏览器未能连接到棱镜服务。", "请确认本机的棱镜服务已启动，再刷新页面重试。");
  if (/变更|不存在/.test(e.message))
    return localFailure("Agent 版本或配置已经更改。", "请刷新页面，确认当前版本和接口地址后重新测试。");
  if (savingKey && /API Key|Bearer/.test(e.message))
    return localFailure("API Key 格式不正确。", "请只粘贴密钥本身，去掉空格、换行和 Bearer 前缀。", true);
  if (savingKey && /地址/.test(e.message))
    return localFailure("密钥暂存失败，接口地址无效。", "请先填写完整的接口地址，再输入 API Key。");
  return localFailure("棱镜服务未能处理测试请求。", "请刷新页面并确认接入配置已保存，再发送测试。");
}
