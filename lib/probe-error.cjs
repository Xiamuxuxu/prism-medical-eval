// Only present known, actionable messages. Upstream bodies may contain private data.
function probeFailure(e, agent) {
  const status = e.httpStatus;
  const network = e.cause?.code || e.code;
  const problem = (reason, solution) => ({
    ok: false, reason, solution, error: reason + " " + solution,
    authIssue: e.code === "AGENT_AUTH", pathIssue: e.code === "REPLY_PATH",
    ...(status && { httpStatus: status }),
  });
  if (e.code === "EXTERNAL_MODEL_BLOCKED") return problem("项目隐私策略禁止外部接口。", "请使用本机或内网 IP 地址。");
  if (e.code === "AGENT_AUTH") {
    if (e.missingEnv) return problem("棱镜找不到指定的密钥环境变量。", "直接填写 API Key，或在高级设置中核对变量名。无需密钥时请清空变量名。");
    if (e.forbidden || status === 403) return problem("接口拒绝访问。", "请确认当前账号有访问权限，并检查 API Key 和接口的访问来源限制。");
    return problem("身份验证失败。", e.sentKey
      ? "请检查 API Key 是否正确、是否已过期，必要时更换后重试。"
      : "如果接口需要 API Key，请在「API Key」栏填写后重试。使用其他认证方式时请核对接口文档。");
  }
  if (e.code === "MODEL_REPLY") return problem("接口已连通，但没有返回模型回复。", "请核对模型名称和接口地址，确认接口使用 OpenAI 兼容的非流式回复格式。");
  if (e.code === "REPLY_PATH") {
    if (e.candidates?.length) return problem("接口已连通，但有多个可能的回复字段（" + e.candidates.join("、") + "）。",
      "请在「回复字段路径」中填写最终回答所在的路径，再发送测试。");
    return problem("接口已连通，但没有找到回复文本。", "请确认接口返回了文字回答，并核对「回复字段路径」。例如回答在 data 下的 answer 中，就填 data.answer。");
  }
  if (e.code === "CONFIG_CHANGED") return problem("测试期间接入配置已更改。", "请确认当前接口地址和字段配置，再发送测试。");
  if (e.code === "INVALID_HEADERS") return problem("额外请求头的格式不正确。", "请按接口文档填写由英文名称和对应值组成的 JSON 对象。无需额外请求头时可留空。");
  if (e.code === "NOT_JSON") return problem("接口已响应，但返回内容不是有效的 JSON。", "请核对接口地址，确认它返回完整的 JSON 数据。如果开启了流式输出，请改用非流式接口。");
  if (e.code === "KEY_ECHO") return problem("接口把密钥包含在响应中，棱镜已停止显示结果。", "请联系接口维护人员移除响应中的密钥，并更换该密钥。");
  if (e.code === "INVALID_URL" || network === "ERR_INVALID_URL") return problem("接口地址为空或格式不正确。", "请填写以 http:// 或 https:// 开头的完整接口地址，包含接口路径。");
  if (e.code === "INVALID_TIMEOUT") return problem("超时时间设置无效。", "请填写正整数，单位为毫秒。可先填 30000（30 秒），或留空使用默认值。");
  if (e.name === "TimeoutError" || e.name === "AbortError" || ["ETIMEDOUT", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT"].includes(network) || status === 408 || status === 504)
    return problem("等待接口响应超时。", "请检查网络和 Agent 服务。若任务通常耗时较长，可调大「超时（毫秒）」后重试。");
  if (network === "ECONNREFUSED") return problem("目标地址拒绝了连接。", "请确认 Agent 服务已启动，并核对「接口地址」中的主机和端口号。");
  if (["ENOTFOUND", "EAI_AGAIN"].includes(network)) return problem("无法找到接口域名对应的服务器。", "请检查域名拼写和网络连接。内网接口需要先接入对应网络。");
  if (/CERT|TLS|SSL/.test(network || "")) return problem("无法与接口建立安全连接。", "请确认 HTTPS 地址正确，并联系接口维护人员检查证书。");
  if (["ECONNRESET", "UND_ERR_SOCKET"].includes(network)) return problem("接口在回复前断开了连接。", "请检查网络和 Agent 服务是否稳定，再重新测试。");
  if (status === 400 || status === 422) return problem("接口无法处理发送的参数。", agent.adapter === "openai"
    ? "请按接口文档核对模型名称和接口地址。"
    : "请对照接口文档检查「输入字段名」。例如接口用 query 接收问题，就把 message 改为 query。再核对历史和上下文字段名。");
  if (status === 404) return problem("没有找到对应的接口或资源。", agent.adapter === "openai"
    ? "请核对模型名称和接口地址。棱镜会自动追加 /chat/completions。"
    : "请核对「接口地址」中的端口、路径和版本号，确认填写的是对话接口地址。");
  if (status === 405) return problem("接口不支持当前的请求方式。", "请按接口文档确认请求方式，棱镜默认使用 POST 发送消息。");
  if (status === 413) return problem("发送的数据超过了接口的大小限制。", "请缩短测试消息或减少上下文内容后重试。");
  if (status === 415) return problem("接口不接受当前的数据格式。", "请确认接口支持 JSON，检查「额外请求头」中是否覆盖了 Content-Type。");
  if (status === 429) return problem("接口限制了请求频率或调用额度。", "请稍后重试。若仍失败，请检查调用频率限制和账号剩余额度。");
  if (status >= 500) return problem("Agent 服务或上游服务暂时无法正常处理请求。", "请稍后重试。若持续失败，请将状态码和测试时间提供给接口维护人员。");
  if (status) return problem("接口未接受本次请求。", "请核对接口地址和请求参数。若仍失败，请将状态码提供给接口维护人员。");
  if (agent.adapter === "module") {
    if (e.code === "MODULE_NOT_FOUND" || !agent.config?.path) return problem("无法加载本地模块或它依赖的文件。", "请核对「模块路径」，确认文件存在且依赖已安装。");
    return problem("本地模块执行失败或返回格式不正确。", "请确认模块导出可调用的函数，返回包含 reply 字符串的对象，并检查模块运行日志。");
  }
  if (e.message === "fetch failed" || e.cause) return problem("棱镜无法连接到 Agent 接口。", "请核对接口地址、端口和网络连接，确认 Agent 服务已启动。");
  return problem("棱镜未能完成本次测试。", "请核对接入配置后重试。若仍失败，请联系维护人员检查棱镜和 Agent 的运行日志。");
}

module.exports = { probeFailure };
