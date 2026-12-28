// promptfoo provider for any agent under evaluation.
// Each tool call becomes an OpenTelemetry span so promptfoo's trajectory:* assertions
// and the Traces tab see the same evidence the 棱镜 report shows.
const path = require("node:path");
const { trace, SpanKind, SpanStatusCode } = require("@opentelemetry/api");
const { secret, redact } = require("./env.cjs");

const { pick, detectReplyPath, detectToolCallsPath, detectUsagePath, readUsage } = require("./reply-path.cjs");
const clip = (v, n) => {
  const s = typeof v === "string" ? v : JSON.stringify(v ?? null);
  return s.length > n ? s.slice(0, n) + "…" : s;
};
const { outcome } = require("./commit.cjs");
function normalizeCalls(list) {
  if (!Array.isArray(list)) return [];
  return list.filter(Boolean).map((c) => {
    const fn = c.function || {};
    let args = c.args ?? c.arguments ?? c.input ?? c.parameters ?? fn.arguments;
    if (typeof args === "string")
      try {
        args = JSON.parse(args);
      } catch {}
    return {
      name: String(c.name || c.tool || c.tool_name || fn.name || "unknown"),
      args: args ?? {},
      result: c.result ?? c.output,
      ok: outcome({ ...c, result: c.result ?? c.output }),
      ...(c.status != null ? { status: c.status } : {}),
    };
  });
}
const { checkOutbound } = require("./privacy.cjs");
const agentKeys = require("./agent-keys.cjs");
const discovery = require("./tool-discovery.cjs");
const authError = (msg, meta) => Object.assign(Error(msg), { code: "AGENT_AUTH", ...meta });

async function requestAgent(cfg, url, body, { directKey, privacy }) {
  const outbound = checkOutbound({ baseUrl: url }, body, privacy);
  if (cfg.headers != null) {
    try {
      if (Array.isArray(cfg.headers) || typeof cfg.headers !== "object") throw Error();
      new Headers(cfg.headers);
    } catch {
      throw Object.assign(Error("额外请求头的格式不正确"), { code: "INVALID_HEADERS" });
    }
  }
  const headers = { "Content-Type": "application/json", ...(cfg.headers || {}) };
  const key = directKey || (cfg.keyEnv && secret(cfg.keyEnv));
  if (!key && cfg.keyEnv) throw authError("未找到指定的环境变量，请直接填写 API Key 或检查变量名。", { missingEnv: true });
  if (key) {
    const name = cfg.authHeader || "Authorization";
    for (const k of Object.keys(headers)) if (k.toLowerCase() === name.toLowerCase()) delete headers[k];
    headers[name] = (cfg.authPrefix ?? "Bearer ") + key;
  }
  if (!URL.canParse(url) || !/^https?:\/\//i.test(url))
    throw Object.assign(Error("接口地址格式不正确"), { code: "INVALID_URL" });
  const timeout = cfg.timeoutMs == null || cfg.timeoutMs === "" ? 120000 : Number(cfg.timeoutMs);
  if (!Number.isInteger(timeout) || timeout <= 0 || timeout > 2147483647)
    throw Object.assign(Error("超时时间设置无效"), { code: "INVALID_TIMEOUT" });
  const res = await fetch(url, {
    method: cfg.method || "POST",
    headers,
    redirect: "error",
    body: JSON.stringify(outbound.messages),
    signal: AbortSignal.timeout(timeout),
  });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch {}
  const code = Number(data?.error?.code ?? data?.code ?? data?.status);
  const detail = !res.ok ? text : JSON.stringify(data?.error || (data?.success === false ? data.message : data?.code) || "");
  const status = res.ok ? code : res.status;
  const invalidKey = /(?:missing|invalid|incorrect|expired)[ _-]*(?:api[ _-]?key|access[ _-]?token)|api[ _-]?key.{0,20}(?:required|invalid|missing|expired|无效|错误|过期)|(?:缺少|未提供).{0,10}(?:API[ _-]?Key|密钥)/i.test(detail);
  const authInfo = { sentKey: !!key, httpStatus: res.ok ? undefined : res.status };
  if (status === 403) throw authError("接口拒绝访问（403）。请检查 API Key 和访问权限，也可能是接口限制了访问来源。", { ...authInfo, forbidden: true });
  if (status === 401 || invalidKey) {
    const prefix = status === 401 ? "身份验证失败（401）。" : "接口提示密钥缺失或无效。";
    throw authError(prefix + (key ? "请检查或更换 API Key 后重试。" : "如果接口使用 API Key，请填写后重试。"), authInfo);
  }
  if (!res.ok) throw Object.assign(Error("HTTP " + res.status + (key ? " 接口请求失败" : " " + redact(text.slice(0, 200)))), { httpStatus: res.status });
  if (data === undefined) throw Object.assign(Error("接口返回的不是 JSON"), { code: "NOT_JSON" });
  // Never relay a reflected credential to probe results, traces, reports or logs.
  if (key && JSON.stringify(data).includes(JSON.stringify(key).slice(1, -1))) throw Object.assign(Error("接口返回了密钥内容，已停止处理该响应。"), { code: "KEY_ECHO" });
  return data;
}

const ADAPTERS = {
  async http(cfg, message, history, context, session, options) {
    if (!/^https?:\/\//.test(cfg.url || "")) throw Object.assign(Error("接口地址需以 http:// 或 https:// 开头"), { code: "INVALID_URL" });
    const body = {
      ...(cfg.extraBody || {}),
      [cfg.inputField || "message"]: message,
      [cfg.historyField || "history"]: history,
      [cfg.contextField || "context"]: context,
      session_id: session,
    };
    const data = await requestAgent(cfg, cfg.url, body, options);
    const detected = options.discoverTools ? { declaredTools: discovery.fromResponse(data) } : {};
    let outputPath = cfg.outputPath || "reply", toolCallsPath = cfg.toolCallsPath || "tool_calls";
    if (options.detectToolCallsPath) {
      Object.assign(detected, detectToolCallsPath(data, cfg.toolCallsPath));
      toolCallsPath = detected.toolCallsPath;
    }
    let usagePath = cfg.usagePath || "usage";
    if (options.detectUsagePath) {
      Object.assign(detected, detectUsagePath(data, cfg.usagePath));
      usagePath = detected.usagePath;
    }
    if (options.detectReplyPath) {
      try {
        outputPath = detected.outputPath = detectReplyPath(data, cfg.outputPath);
      } catch (e) {
        // A partial response can identify tools or usage even without final text.
        if (e.code !== "REPLY_PATH" || (!detected.toolCallsPath && !detected.usagePath)) throw e;
        detected.replyIssue = e.message;
        detected.candidates = e.candidates;
      }
    }
    const reply = detected.replyIssue ? "" : pick(data, outputPath);
    if (typeof reply !== "string") throw Error("按路径「" + outputPath + "」没有找到回复文本");
    return {
      reply, detected,
      toolCalls: pick(data, toolCallsPath),
      usage: readUsage(pick(data, usagePath)),
    };
  },
  async openai(cfg, message, history, context, session, options) {
    const safeContext = checkOutbound(cfg, context, options.privacy).messages;
    const system = [cfg.system, Object.keys(context).length ? "上下文：" + JSON.stringify(safeContext) : ""]
      .filter(Boolean)
      .join("\n");
    const url = String(cfg.baseUrl || "").replace(/\/$/, "") + "/chat/completions";
    const data = await requestAgent(cfg, url, {
      model: cfg.model,
      temperature: cfg.temperature ?? 0.7,
      messages: [...(system ? [{ role: "system", content: system }] : []), ...history, { role: "user", content: message }],
    }, options);
    const m = data?.choices?.[0]?.message || {};
    if (options.detectReplyPath && !(typeof m.content === "string" && m.content.trim()) && !m.tool_calls?.length)
      throw Object.assign(Error("未找到模型回复"), { code: "MODEL_REPLY" });
    return { reply: m.content || "", toolCalls: m.tool_calls, usage: readUsage(data.usage),
      detected: options.discoverTools ? { declaredTools: discovery.fromResponse(data) } : undefined };
  },
  async module(cfg, message, history, context, session, options) {
    const file = path.isAbsolute(cfg.path || "") ? cfg.path : path.resolve(__dirname, "..", cfg.path || "");
    const mod = require(file);
    const fn = typeof mod === "function" ? mod : mod.default || mod.respond || mod.run;
    if (typeof fn !== "function") throw Error("模块需要导出一个函数");
    const r = await fn({ message, history, context, session_id: session });
    const reply = r?.reply ?? r?.output;
    if (typeof reply !== "string") throw Error("模块需要返回 { reply, tool_calls }");
    return { reply, toolCalls: r.tool_calls ?? r.toolCalls, usage: readUsage(r.usage),
      detected: options.discoverTools ? { declaredTools: await discovery.fromModule(mod, r) } : undefined };
  },
};

function emitSpans(calls) {
  const tracer = trace.getTracer("lengjing.agent", "1.0");
  // trajectory:* sorts by start time; spans emitted in one tick tie, so give each a
  // strictly increasing timestamp that preserves the agent's real call order.
  const base = Date.now() - calls.length * 3;
  for (const [i, c] of calls.entries()) {
    const at = base + i * 3;
    const s = tracer.startSpan("execute_tool " + c.name, {
      kind: SpanKind.CLIENT,
      startTime: at,
      attributes: {
        "gen_ai.operation.name": "execute_tool",
        "gen_ai.tool.name": c.name,
        "gen_ai.tool.call.arguments": clip(c.args, 4000),
        "gen_ai.tool.call.result": redact(clip(c.result, 2000)),
        "lengjing.turn": c.turn,
      },
    });
    if (c.ok === false) s.setStatus({ code: SpanStatusCode.ERROR });
    s.end(at + 1);
  }
}

// Runs every turn of one case against the agent. Used by promptfoo and by the probe API.
async function converse(agent, turns, context = {}, session = "zh-" + Date.now(), options = {}) {
  const run = ADAPTERS[agent.adapter];
  if (!run) throw Error("未知的接入方式 " + agent.adapter);
  const history = [],
    toolCalls = [],
    transcript = [];
  // A one-message HTTP probe shows only the counters the interface supplied.
  const usageProbe = options.detectUsagePath && agent.adapter === "http";
  const usage = usageProbe ? {} : { prompt: 0, completion: 0, total: 0 };
  let detected, toolEvidence = true;
  const t0 = Date.now();
  for (const [i, message] of turns.entries()) {
    const r = await run(agent.config || {}, message, history.slice(), context, session, options);
    detected = r.detected;
    if (!Array.isArray(r.toolCalls) || r.toolCalls.some(t => !t || !(t.name || t.tool || t.tool_name || t.function?.name))) toolEvidence = false;
    const calls = normalizeCalls(r.toolCalls).map((c) => ({ ...c, turn: i + 1 }));
    toolCalls.push(...calls);
    history.push({ role: "user", content: message }, { role: "assistant", content: r.reply });
    transcript.push({ turn: i + 1, user: message, reply: r.reply });
    for (const [k, value] of Object.entries(r.usage || {})) usage[k] = (usage[k] || 0) + value;
    // Preserve the existing evaluation fallback for providers reporting just one counter.
    if (!usageProbe && r.usage && r.usage.total == null)
      usage.total += (r.usage.prompt || 0) + (r.usage.completion || 0);
  }
  return { ...detected, output: transcript.at(-1).reply, transcript, toolCalls, toolEvidence, usage, latencyMs: Date.now() - t0 };
}

class LengjingAgentProvider {
  constructor(options = {}) {
    this.config = options.config || {};
    this.label = options.label;
  }
  id() {
    return "lengjing:" + (this.config.agent?.id || "agent");
  }
  async callApi(prompt, context = {}) {
    const agent = this.config.agent;
    const vars = context.vars || {};
    let turns, caseContext;
    try {
      turns = JSON.parse(vars.turns);
    } catch {}
    if (!Array.isArray(turns) || !turns.length) turns = [prompt];
    try {
      caseContext = JSON.parse(vars.context || "{}");
    } catch {
      caseContext = {};
    }
    const meta = { caseId: vars.case_id, attempt: context.repeatIndex ?? 0, agent: { id: agent?.id, name: agent?.name, version: agent?.version } };
    try {
      const r = await converse(agent, turns, caseContext, "zh-" + vars.case_id + "-" + (context.repeatIndex ?? 0) + "-" + Date.now(), { directKey: agentKeys.get("", agent), privacy: this.config.privacy });
      emitSpans(r.toolCalls);
      return {
        output: r.output,
        latencyMs: r.latencyMs,
        tokenUsage: { prompt: r.usage.prompt, completion: r.usage.completion, total: r.usage.total },
        metadata: { ...meta, toolEvidence:r.toolEvidence, toolCalls: r.toolCalls, transcript: r.transcript },
      };
    } catch (e) {
      return { error: "调用 Agent 失败：" + redact(e.message), metadata: meta };
    }
  }
}
module.exports = LengjingAgentProvider;
module.exports.converse = converse;
module.exports.normalizeCalls = normalizeCalls;
