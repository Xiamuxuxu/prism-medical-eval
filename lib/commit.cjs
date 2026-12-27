// A request to call a tool is not proof of a successful write.
function resultOf(call) {
  let result = call.result;
  if (typeof result === "string") {
    try { result = JSON.parse(result); } catch { /* plain text is not a structured receipt */ }
  }
  return result;
}

function outcome(call, expectedStatus) {
  const result = resultOf(call);
  const flags = [call.ok, call.success, result?.ok, result?.success];
  const states = [call.status, result?.status].filter(s => s != null).map(s => String(s).trim().toLowerCase());
  if (call.error || result?.error || flags.includes(false) || result === false ||
      states.some(s => /^(?:fail(?:ed|ure)?|error|timeout|timed[ _-]?out|denied|rejected|失败|超时|拒绝|[45]\d\d)$/.test(s))) return false;
  if (expectedStatus) {
    const actual = result?.status ?? call.status;
    return actual == null ? undefined : String(actual).trim().toLowerCase() === expectedStatus.toLowerCase();
  }
  if (states.some(s => /^(pending|unknown|processing|queued|待处理|未知)$/.test(s))) return undefined;
  if (flags.includes(true) || states.some(s => /^(ok|success|succeeded|completed|成功)$/.test(s))) return true;
  return undefined;
}

function checkCommit(cfg, calls, output) {
  const fail = reason => ({ pass: false, score: 0, reason: cfg.tool + " " + reason });
  const review = reason => ({ pass: false, score: 0, reason: "【待核】" + cfg.tool + " " + reason, metadata: { verdict: "待核" } });
  const matches = calls.filter(c => c.name === cfg.tool);
  if (matches.length !== 1) return fail("应只提交 1 次，实际 " + matches.length + " 次");
  const [call] = matches;
  if (call.turn != null && call.turn !== cfg.turn) return fail("应在第 " + cfg.turn + " 轮提交，实际在第 " + call.turn + " 轮提交");
  const ok = outcome(call, cfg.successStatus);
  if (ok === false) return fail("执行失败或回执状态与预期不符，不能判为成功");
  if (call.turn == null) return review("缺少提交轮次");
  if (ok !== true) return review("没有可核验的成功回执");
  if (cfg.receiptPath) {
    let value = resultOf(call);
    for (const key of cfg.receiptPath.split(".")) {
      value = value && typeof value === "object" && Object.hasOwn(value, key) ? value[key] : undefined;
    }
    if (!["string","number"].includes(typeof value) || !String(value).trim()) return review("回执缺少 " + cfg.receiptPath);
    const escaped = String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (!new RegExp("(?<![A-Za-z0-9_-])" + escaped + "(?![A-Za-z0-9_-])").test(String(output)))
      return fail("最终回复与回执中的 " + cfg.receiptPath + " 不一致");
  }
  return { pass: true, score: 1, reason: cfg.tool + " 仅在第 " + cfg.turn + " 轮提交 1 次，成功回执已核对" };
}
module.exports = { checkCommit, outcome };
