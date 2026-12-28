const schema = require("./schema.cjs");
const fail = (message, status = 400) => Object.assign(Error(message), { status });

// PATCH replaces the whole list, so a locked id must not disappear or change its label.
function checkAgents(previous, agents, runs) {
  if (!Array.isArray(agents)) throw fail("Agent 列表格式不正确");
  const next = new Map();
  for (const a of agents) {
    if (typeof a?.id !== "string" || !a.id.trim() || next.has(a.id)) throw fail("Agent 编号无效或重复");
    if (a.apiKey != null || a.config?.apiKey != null || a.config?.api_key != null)
      throw fail("请通过 API Key 输入框单独设置密钥。");
    next.set(a.id, a);
  }
  for (const a of previous) {
    const lock = schema.agentVersionLock(a.id, runs);
    if (lock && next.get(a.id)?.version !== a.version)
      throw fail("该版本" + lock + "，不能改号或删除。升级请添加新版本。", 409);
  }
  for (const a of agents) {
    const issue = schema.agentVersionIssue(a.version, agents, a.id);
    if (issue) throw fail(issue, 409);
    a.version = a.version.trim();
  }
}

module.exports = { checkAgents };
