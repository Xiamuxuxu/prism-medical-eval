// Use the same dotted path syntax for detection and subsequent evaluation.
const pick = (obj, p) =>
  !p ? undefined : String(p).split(".").reduce((v, k) => (v == null ? undefined : v[/^\d+$/.test(k) ? +k : k]), obj);

const hasText = (value) => typeof value === "string" && value.trim().length > 0;
const fields = ["reply", "answer", "output", "output_text", "outputText", "response", "text", "content", "result", "message"];
const wrappers = ["data", "result", "response", "output", "message", "content", "payload", "choices", "reply", "answer"];

// Only walk response envelopes. History, tool arguments and results are not new calls.
function visitEnvelopes(data, inspect, keys = wrappers) {
  function visit(obj, prefix, depth) {
    if (!obj || typeof obj !== "object" || depth > 8) return;
    if (Array.isArray(obj)) {
      if (obj.length === 1 || prefix.endsWith("choices.")) visit(obj[0], prefix + "0.", depth + 1);
      return;
    }
    if (obj.error || obj.success === false || obj.ok === false || ["user", "system", "tool"].includes(obj.role)) return;
    inspect(obj, prefix);
    for (const key of keys) visit(obj[key], prefix + key + ".", depth + 1);
  }
  visit(data, "", 0);
}

function detectReplyPath(data, configured) {
  if (configured && hasText(pick(data, configured))) return configured;
  const candidates = [], messages = [];
  visitEnvelopes(data, (obj, prefix) => {
    for (const key of fields) {
      if (!hasText(obj[key])) continue;
      // APIs often use message for a status alongside the actual answer.
      if (key === "message" && /^(ok|success|successful|成功|请求成功|操作成功)$/i.test(obj[key].trim())) continue;
      (key === "message" ? messages : candidates).push(prefix + key);
    }
  });
  const paths = candidates.length ? candidates : messages;
  if (paths.length === 1) return paths[0];
  const reason = paths.length
    ? "有多个可能的回复字段（" + paths.slice(0, 4).join("、") + "），请手动填写回复字段路径后重试。"
    : "未识别到回复文本，请核对接口返回内容或手动填写回复字段路径。";
  throw Object.assign(Error(reason), { code: "REPLY_PATH", candidates: paths.slice(0, 4) });
}

const callKeys = ["tool_calls", "toolCalls", "function_calls", "functionCalls", "tool_invocations"];
const callWrappers = [...wrappers, "trace", "trajectory", "metadata", "execution"];

function looksLikeCall(call, explicit) {
  if (!call || !hasText(call.name || call.tool || call.tool_name || call.function?.name)) return false;
  // A list of available tools can also have names and parameter schemas.
  const evidence = ["args", "arguments", "input", "result", "output", "ok", "error"].some(k => Object.hasOwn(call, k))
    || call.function?.arguments != null;
  if (evidence) return true;
  if (call.description || call.function?.description || call.function?.parameters || call.parameters?.properties) return false;
  return explicit || hasText(call.tool) || hasText(call.tool_name) || call.type === "tool_call";
}

function detectToolCallsPath(data, configured) {
  const current = pick(data, configured);
  if (Array.isArray(current) && current.length && current.every(c => looksLikeCall(c, true)))
    return { toolCallsPath: configured };

  const matches = [], empty = [];
  visitEnvelopes(data, (obj, prefix) => {
    for (const key of [...callKeys, "tools", "actions", "steps", "calls"]) {
      const list = obj[key];
      if (!Array.isArray(list)) continue;
      const explicit = callKeys.includes(key);
      if (!list.length) {
        if (explicit) empty.push(prefix + key);
      } else if (list.every(c => looksLikeCall(c, explicit))) {
        matches.push(prefix + key);
      }
    }
  }, callWrappers);
  if (matches.length === 1) return { toolCallsPath: matches[0] };
  if (matches.length > 1) return { toolPathIssue: "有多个可能的工具调用字段（" + matches.slice(0, 4).join("、") + "），请手动填写路径后重试。" };
  // An empty standard field identifies the path, but provides no evidence of a call.
  if (Array.isArray(current) && !current.length && empty.includes(configured)) return { toolCallsPath: configured };
  if (empty.length === 1 && (!configured || configured === "tool_calls")) return { toolCallsPath: empty[0] };
  return { toolPathIssue: "未识别到工具调用字段，已保留原配置。请发送一条需要调用工具的消息，或手动填写路径。" };
}

const usageWrappers = [...wrappers, "metadata", "meta", "metrics", "stats", "response_metadata", "responseMetadata"];
const usageNames = ["usage", "token_usage", "tokenUsage", "tokens", "usage_metadata", "usageMetadata", "token_counts", "tokenCounts"];
const tokenFields = {
  prompt: ["prompt_tokens", "input_tokens", "promptTokens", "inputTokens", "promptTokenCount", "inputTokenCount"],
  completion: ["completion_tokens", "output_tokens", "completionTokens", "outputTokens", "candidatesTokenCount", "outputTokenCount"],
  total: ["total_tokens", "totalTokens", "totalTokenCount"],
};
const shortFields = { prompt: ["prompt", "input"], completion: ["completion", "output"], total: ["total"] };

// Probe and evaluation must understand exactly the same counters. Missing is distinct from zero.
function readUsage(obj, allowShort = true) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return;
  const usage = {};
  for (const [kind, names] of Object.entries(tokenFields)) {
    const keys = allowShort ? names.concat(shortFields[kind]) : names;
    const key = keys.find(k => obj[k] != null);
    if (!key) continue;
    const raw = obj[key];
    const n = typeof raw === "string" && /^\d+$/.test(raw.trim()) ? Number(raw) : raw;
    if (!Number.isSafeInteger(n) || n < 0) {
      // A response wrapper can contain ordinary input/output text next to total_tokens.
      if (names.includes(key)) return;
      continue;
    }
    usage[kind] = n;
  }
  if (!Object.keys(usage).length) return;
  if (usage.total == null && usage.prompt != null && usage.completion != null)
    usage.total = usage.prompt + usage.completion;
  return usage;
}

function detectUsagePath(data, configured) {
  if (configured && readUsage(pick(data, configured))) return { usagePath: configured };
  const matches = [];
  visitEnvelopes(data, (obj, prefix) => {
    // A bare "total" in metrics or a result object can be an order count.
    if (prefix && readUsage(obj, false)) matches.push(prefix.slice(0, -1));
    for (const key of usageNames) {
      if (readUsage(obj[key])) matches.push(prefix + key);
    }
  }, usageWrappers);
  if (matches.length === 1) return { usagePath: matches[0] };
  if (matches.length > 1)
    return { usagePathIssue: "找到多组 Token 用量（" + matches.slice(0, 4).join("、") + "），请手动指定路径。已保留原配置。" };
  return { usagePathIssue: "本次未识别到 Token 用量，已保留原配置。仍可评测回复和工具调用。" };
}

module.exports = { pick, detectReplyPath, detectToolCallsPath, detectUsagePath, readUsage };
