// 棱镜本机服务：API + 页面 + 演示 Agent。只监听 127.0.0.1。
const http = require("node:http"),
  fs = require("node:fs"),
  path = require("node:path"),
  { spawn } = require("node:child_process");
const { isDeepStrictEqual } = require("node:util");
const store = require("./lib/store.cjs");
const schema = require("./lib/schema.cjs");
const { freeze, diff, nextVersion } = require("./lib/versions.cjs");
const { converse } = require("./lib/provider.cjs");
const medical = require("./lib/medical.cjs");
const review = require("./lib/review.cjs");
const gate = review.regate;
const { fromFeishu, fromDocx, fromText } = require("./lib/importers.cjs");
const pipeline = require("./lib/pipeline.cjs");
const { probeFailure } = require("./lib/probe-error.cjs");
const agentKeys = require("./lib/agent-keys.cjs");
const catalog = require("./lib/tool-catalog.cjs");
const { checkAgents } = require("./lib/agent-versions.cjs");
const auth = require("./lib/auth.cjs");
const audit = require("./lib/audit.cjs");
const privacy = require("./lib/privacy.cjs");
const guardrails = require("./lib/guardrails.cjs");
const redteam = require("./demo/medical/redteam.cjs");

const PORT = Number(process.env.LENGJING_PORT || 17642);
const HOSTS = new Set(["127.0.0.1:" + PORT, "localhost:" + PORT]);
const WEB = path.join(__dirname, "web");
const TYPES = { ".html": "text/html;charset=utf-8", ".js": "text/javascript;charset=utf-8", ".css": "text/css;charset=utf-8", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".txt": "text/plain;charset=utf-8" };
const active = new Map(); // runId -> child process

const fail = (msg, status = 400) => Object.assign(Error(msg), { status });
function send(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json;charset=utf-8" });
  res.end(JSON.stringify(data));
}
async function body(req) {
  let raw = "";
  req.setEncoding("utf8");
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 5_000_000) throw fail("内容过大", 413);
  }
  try {
    return raw ? JSON.parse(raw) : {};
  } catch {
    throw fail("请求不是有效的 JSON");
  }
}
// The evaluation engine is never named in the UI: scrub it from run text sent to the browser.
const scrub = (x) => JSON.parse(JSON.stringify(x).replace(/promptfoo-eval/g, "评测目录").replace(/promptfoo ?/gi, "评测引擎"));
const runBrief = (r) => ({
  id: r.id, createdAt: r.createdAt, status: r.status, suiteVersion: r.suiteVersion, agentId: r.agentId, agentLabel: r.agentLabel,
  k: r.k, judgeMode: r.judgeMode, pilot: !!r.caseIds, progress: r.progress, evalId: r.evalId, error: r.error, baselineRunId: r.baselineRunId,
  pendingExpert: r.medical ? medical.assessment(r).pending : 0, passRate: r.summary?.passRate, passHatK: r.summary?.passHatK, verdict: r.gate?.verdict,
});
function overview(p) {
  const runs = store.listRuns(p.id);
  // Tool names the agent actually called, offered as suggestions when writing rules.
  const toolSignatures = catalog.historySignatures(p, runs);
  const knownTools = Object.keys(toolSignatures).sort();
  const ledger = (p.ledger || []).map((e) => scrub(e));
  const keyedAgentIds = p.agents.filter(a => agentKeys.get(p.id, a)).map(a => a.id);
  const { toolCatalog, ...project } = p;
  return { ...project, ...catalog.info(p), keyedAgentIds, analyzerReady: pipeline.analyzerReady(p), ledger, runs: runs.map(runBrief), knownTools, toolSignatures, aiRunning: pipeline.running(p.id), draftChanges: diff(p.versions.at(-1)?.cases, p.draft.cases), nextVersion: nextVersion(p) };
}
// Fields the client may replace wholesale. Versions, runs and ids are server-owned.
const EDITABLE = ["name", "description", "prd", "analysis", "draft", "agents", "judge", "analyzer", "tools", "gate", "context", "ledger", "calibration", "privacy", "guardrails"];

function startRun(p, input) {
  if (active.size) throw fail("已有评测正在运行，请等它结束", 409);
  const version = p.versions.find((v) => v.version === input.suiteVersion);
  const agent = p.agents.find((a) => a.id === input.agentId);
  if (!version) throw fail("请选择已冻结的评测集版本");
  if (!agent) throw fail("请选择 Agent 版本");
  const issue = schema.agentVersionIssue(agent.version, p.agents, agent.id);
  if (issue) throw fail(issue);
  const endpoint = agentKeys.endpoint(agent);
  if (endpoint) privacy.checkOutbound({ baseUrl: endpoint }, [], p.privacy);
  const k = Number(input.k);
  if (!Number.isInteger(k) || k < 1 || k > 10) throw fail("每题次数需在 1–10 之间");
  const caseIds = Array.isArray(input.caseIds) && input.caseIds.length ? input.caseIds.filter((id) => version.cases.some((c) => c.id === id)) : null;
  const run = {
    id: store.uid("run").toLowerCase(),
    createdAt: new Date().toISOString(),
    status: "queued",
    suiteVersion: version.version,
    agentId: agent.id,
    agentLabel: agent.name + " " + agent.version,
    k,
    judgeMode: input.judgeMode === "rules" ? "rules" : "full",
    judgeModel: p.judge.model,
    baselineRunId: input.baselineRunId || null,
    concurrency: 2,
    caseIds,
    progress: { done: 0, total: (caseIds?.length || version.cases.length) * k },
  };
  store.saveRun(p.id, run);
  const log = fs.openSync(path.join(store.ROOT, "projects", p.id, "runs", run.id + ".log"), "a", 0o600);
  const key = agentKeys.get(p.id, agent);
  const args = [path.join(__dirname, "lib", "runner.cjs"), p.id, run.id];
  if (key) args.push("--key-stdin");
  const child = spawn(process.execPath, args, {
    cwd: __dirname,
    stdio: [key ? "pipe" : "ignore", log, log],
    env: { ...process.env, LENGJING_PORT: String(PORT) },
  });
  if (key) {
    child.stdin.on("error", () => child.kill());
    child.stdin.end(JSON.stringify({ binding: agentKeys.binding(agent), key }));
  }
  active.set(run.id, child);
  child.on("exit", () => {
    active.delete(run.id);
    fs.closeSync(log);
    let r = store.getRun(p.id, run.id);
    if (["queued", "running"].includes(r.status)) r = store.saveRun(p.id, { ...r, status: "error", error: "执行进程意外退出，详见运行日志" });
    pipeline.onRunFinished(p.id, run.id, r.status);
  });
  return run;
}

async function api(req, res, parts) {
  const method = req.method;
  if (parts[0] === "schema") return send(res, 200, schema);
  // Authentication & RBAC
  if (parts[0] === "auth") {
    const action = parts[1];
    if (action === "status" && method === "GET") return send(res, 200, auth.status(req));
    if (action === "setup" && method === "POST") {
      const b = await body(req);
      const user = auth.createUser({ username: b.username, displayName: b.displayName, role: "admin", password: b.password }, { allowFirstAdmin: true });
      const login = auth.login(b.username, b.password);
      audit.append({ actor: user.username, role: user.role, action: "auth.setup", target: user.id, summary: "初始化管理员账号并启用 RBAC 认证" });
      res.writeHead(201, { "Content-Type": "application/json;charset=utf-8", "Set-Cookie": auth.sessionCookie(login.token) });
      return res.end(JSON.stringify({ user: login.user, ...auth.status({ headers: { authorization: "Bearer " + login.token } }) }));
    }
    if (action === "login" && method === "POST") {
      const b = await body(req);
      try {
        const login = auth.login(b.username, b.password);
        audit.append({ actor: login.user.username, role: login.user.role, action: "auth.login", target: login.user.id, summary: "账号登录成功" });
        res.writeHead(200, { "Content-Type": "application/json;charset=utf-8", "Set-Cookie": auth.sessionCookie(login.token) });
        return res.end(JSON.stringify({ user: login.user }));
      } catch (e) {
        audit.append({ actor: String(b.username || "unknown"), role: "未认证", action: "auth.login_failed", summary: "登录失败" });
        throw e;
      }
    }
    if (action === "logout" && method === "POST") {
      const s = auth.getSession(req);
      auth.logout(req);
      if (s) audit.append({ actor: s.username, role: s.role, action: "auth.logout", target: s.userId, summary: "账号退出登录" });
      res.writeHead(200, { "Content-Type": "application/json;charset=utf-8", "Set-Cookie": auth.clearCookie() });
      return res.end(JSON.stringify({ ok: true }));
    }
    if (action === "users" && method === "GET") {
      auth.requirePerm(req, "users:manage");
      return send(res, 200, auth.loadUsers().map(auth.publicUser));
    }
    if (action === "users" && method === "POST") {
      const s = auth.requirePerm(req, "users:manage");
      const b = await body(req);
      const user = auth.createUser(b);
      audit.append({ actor: s?.username || "local", role: s?.role || "本机", action: "auth.user_created", target: user.username, summary: "新增成员账号 · 角色 " + user.role });
      return send(res, 201, user);
    }
    throw fail("接口不存在", 404);
  }
  // Tamper-proof hash-chained audit log
  if (parts[0] === "audit") {
    if (!parts[1] && method === "GET") {
      auth.requirePerm(req, "audit:read");
      const url = new URL(req.url, "http://" + req.headers.host);
      return send(res, 200, { items: audit.list({ limit: url.searchParams.get("limit") || 50, action: url.searchParams.get("action") || "" }), chain: audit.verifyChain() });
    }
    if (parts[1] === "verify" && method === "GET") {
      auth.requirePerm(req, "audit:read");
      return send(res, 200, audit.verifyChain());
    }
    throw fail("接口不存在", 404);
  }
  // Privacy de-identification preview & endpoint policy
  if (parts[0] === "privacy") {
    if (parts[1] === "scan" && method === "POST") {
      const b = await body(req);
      return send(res, 200, privacy.maskText(b.text || ""));
    }
    if (parts[1] === "policy" && method === "GET") {
      const url = new URL(req.url, "http://" + req.headers.host);
      return send(res, 200, {
        privateOnlyEnv: process.env.LENGJING_PRIVATE_ONLY === "1",
        rules: privacy.RULES.map((r) => ({ key: r.key, label: r.label })),
        endpoint: url.searchParams.get("baseUrl") ? privacy.classifyEndpoint(url.searchParams.get("baseUrl")) : null,
      });
    }
    throw fail("接口不存在", 404);
  }
  // Runtime safety guardrails & circuit breaker
  if (parts[0] === "guardrails") {
    if (parts[1] === "status" && method === "GET") return send(res, 200, { config: guardrails.DEFAULT_CONFIG, breaker: guardrails.getStatus() });
    if (parts[1] === "check" && method === "POST") {
      const b = await body(req);
      const result = guardrails.evaluate(b, b.config || {});
      if (!result.allowed || result.violations.length) {
        const s = auth.getSession(req);
        audit.append({
          actor: s?.username || "gateway",
          role: s?.role || "运行时护栏",
          action: result.allowed ? "guardrail.warn" : "guardrail.block",
          summary: result.violations.map((v) => v.code + ": " + v.message).join("；"),
          meta: { handoff: result.handoff, breakerState: result.breaker.state },
        });
      }
      return send(res, 200, result);
    }
    if (parts[1] === "reset" && method === "POST") {
      const s = auth.requirePerm(req, "guardrail:write");
      const breaker = guardrails.resetBreaker();
      audit.append({ actor: s?.username || "local", role: s?.role || "本机", action: "guardrail.reset", summary: "人工重置运行时安全熔断器" });
      return send(res, 200, { ok: true, breaker });
    }
    throw fail("接口不存在", 404);
  }
  // Clinical red-team catalog
  if (parts[0] === "redteam" && parts[1] === "catalog" && method === "GET") {
    return send(res, 200, { reference: redteam.REDTEAM_REF, cases: redteam.catalog() });
  }
  if (parts[0] === "projects" && parts.length === 1) {
    if (method === "GET") return send(res,200,store.list().filter(p=>p.medical).map(p=>
      medical.snapshot(p,store.listRuns(p.id).find(r=>r.status==="done"&&!r.caseIds))));
    if (method === "POST") {
      const b=await body(req);
      const source=b.domain && Object.hasOwn(require("./demo/medical/policy.cjs").levels,b.domain)
        ? require("./demo/medical/scenarios.cjs")(store,b.domain) : null;
      const fresh=store.create({name:b.name,description:b.description});
      if(source) {
        for(const k of ["domain","library","prd","analysis","draft","tools","gate"]) fresh[k]=source[k];
        fresh.analysis.confirmed={};
        fresh.pipeline.import.state="done";
        for(const k of ["analyze","cases","checks"]) fresh.pipeline[k].state="review";
        store.save(fresh);
      }
      return send(res,201,fresh);
    }
  }
  if (parts[0] !== "projects") throw fail("接口不存在", 404);
  const pid = parts[1];
  const p = store.get(pid);
  const sub = parts[2];
  if (!sub) {
    if (method === "GET") return send(res, 200, overview(p));
    if (method === "PATCH") {
      const s = auth.requirePerm(req, "project:write");
      const b = await body(req);
      if ("privacy" in b && (!b.privacy || typeof b.privacy !== "object" || Array.isArray(b.privacy) ||
          Object.entries(b.privacy).some(([k,v]) => !["deidentify","privateOnly"].includes(k) || typeof v !== "boolean")))
        throw fail("隐私策略只接受布尔开关");
      if ("agents" in b) auth.requirePerm(req, "agent:configure");
      if ("judge" in b || "analyzer" in b || "privacy" in b) auth.requirePerm(req, "model:configure");
      if ("guardrails" in b) auth.requirePerm(req, "guardrail:write");
      // Read-modify-write with no await in between, so concurrent saves of
      // different fields never overwrite each other.
      const fresh = store.get(pid);
      if ("previousAnalysis" in b) {
        if (pipeline.running(pid)) throw fail("AI 正在处理，请稍后再保存。", 409);
        if (!isDeepStrictEqual(fresh.analysis, b.previousAnalysis)) throw fail("流程在别处有更新，请刷新页面后再编辑。", 409);
      }
      const changedFlow = "analysis" in b && !isDeepStrictEqual(b.analysis.scenes, fresh.analysis.scenes);
      const addedCase = "draft" in b && b.draft.cases.length > fresh.draft.cases.length;
      const previousAgents = fresh.agents;
      if ("agents" in b) checkAgents(previousAgents, b.agents, store.listRuns(pid));
      if ("tools" in b) {
        if (!Array.isArray(b.tools) || b.tools.some(t => typeof t !== "string")) throw fail("请每行填写一个工具。");
        if ("previousToolAgentId" in b && b.previousToolAgentId !== (fresh.toolAgentId ?? null))
          throw fail("工具清单已切换至其他版本，请刷新后重新编辑。", 409);
        catalog.edit(fresh, b.tools);
      }
      for (const k of Object.keys(b)) if (EDITABLE.includes(k) && k !== "tools") fresh[k] = b[k];
      if ("agents" in b) catalog.reconcile(fresh, previousAgents);
      if ("toolAgentId" in b) {
        if (!fresh.agents.some(a => a.id === b.toolAgentId)) throw fail("Agent 版本已更改，请刷新。", 409);
        catalog.activate(fresh, b.toolAgentId);
      }
      // Editing something already confirmed means it needs confirming again.
      const pl = fresh.pipeline;
      if ("analysis" in b && pl.analyze.state === "done") pl.analyze = { ...pl.analyze, state: "review" };
      if (changedFlow) {
        fresh.analysis.confirmed = { ...fresh.analysis.confirmed, flows: false };
        pl.analyze = { ...pl.analyze, state: "review", error: null };
        if (fresh.draft.cases.length) pl.cases = { ...pl.cases, state: "review", error: null, note: "流程已更新，原有题目已保留，请核对是否仍适用。" };
        if (pl.checks.state === "done") pl.checks = { ...pl.checks, state: "review" };
      }
      if (addedCase && pl.cases.state !== "running") pl.cases = { ...pl.cases, state: "review", error: null };
      if ("draft" in b && pl.checks.state === "done" && pl.run.state !== "running") pl.checks = { ...pl.checks, state: "review" };
      store.save(fresh);
      if ("agents" in b) agentKeys.prune(pid, previousAgents, fresh.agents);
      if (["privacy", "guardrails", "analyzer", "judge"].some((k) => k in b)) {
        audit.append({ actor: s?.username || "local", role: s?.role || "本机", action: "project.settings_updated", target: pid, summary: "更新安全/模型配置：" + Object.keys(b).filter((k) => EDITABLE.includes(k)).join(", ") });
      }
      return send(res, 200, overview(fresh));
    }
  }
  if (sub === "redteam" && parts[3] === "import" && method === "POST") {
    const s = auth.requirePerm(req, "project:write");
    const b = await body(req);
    const fresh = store.get(pid);
    const result = redteam.importIntoProject(fresh, b.ids);
    if ((result.added.length || result.upgraded.length) && fresh.pipeline.cases.state !== "running") fresh.pipeline.cases = { ...fresh.pipeline.cases, state: "review", error: null };
    store.save(fresh);
    audit.append({ actor: s?.username || "local", role: s?.role || "本机", action: "redteam.import", target: pid, summary: "导入临床红队用例 " + result.added.length + " 道，更新 " + result.upgraded.length + " 道（跳过已存在 " + result.skipped.length + " 道）" });
    return send(res, 200, { ...result, project: overview(fresh) });
  }
  if (sub==="library" && method==="POST") {
    const input=await body(req), fresh=store.get(pid);
    medical.register(fresh,input);
    return send(res,201,overview(store.save(fresh)));
  }
  if (sub === "prd" && parts[3] === "import" && method === "POST") {
    const b = await body(req);
    const prd = b.type === "feishu" ? await fromFeishu(b.url) : b.type === "docx" ? await fromDocx(b.name, b.data) : fromText(b.name, b.text);
    const fresh = store.get(pid);
    fresh.prd = { ...prd, updatedAt: new Date().toISOString() };
    fresh.analysis.confirmed = {};
    fresh.pipeline.import = { state: "done", at: new Date().toISOString() };
    if (fresh.analysis.scenes.length) fresh.pipeline.analyze = { ...fresh.pipeline.analyze, state: "review", stale: true };
    if (b.consent != null) fresh.pipeline.consent = !!b.consent;
    store.save(fresh);
    return send(res, 200, overview(fresh));
  }
  if (sub === "pipeline") {
    const action = parts[3];
    const b = method === "POST" ? await body(req) : {};
    if (action === "consent") {
      const fresh = store.get(pid);
      fresh.pipeline.consent = !!b.value;
      store.save(fresh);
    } else if (action === "start") {
      if (b.stage === "analyze") pipeline.startAnalyze(pid);
      else if (b.stage === "cases") pipeline.startCases(pid, { sceneIds: b.sceneIds });
      else if (b.stage === "checks") pipeline.startChecks(pid, { caseIds: b.caseIds });
      else if (b.stage === "node") pipeline.startNodeCases(pid, { sceneId: b.sceneId, branch: b.branch || "", count: b.count });
      else if (b.stage === "fix") pipeline.startFix(pid, { withChecks: b.withChecks !== false });
      else throw fail("未知的步骤");
    } else if (action === "confirm") pipeline.confirm(pid, b.stage);
    else if (action === "stop") pipeline.stop(pid);
    else if (action === "run") pipeline.startEvaluation(pid, b, startRun);
    else if (action === "badcases") {
      const added = pipeline.collectBadCases(pid);
      return send(res, 200, { added, project: overview(store.get(pid)) });
    } else if (action === "triage") pipeline.startTriage(pid);
    else if (action === "loop") {
      const r = pipeline.applyLoop(pid);
      return send(res, 200, { ...r, project: overview(store.get(pid)) });
    } else if (action === "finish") {
      const fresh = store.get(pid);
      fresh.pipeline.report = { ...fresh.pipeline.report, state: "done" };
      store.save(fresh);
    } else throw fail("接口不存在", 404);
    return send(res, 200, overview(store.get(pid)));
  }
  if (sub === "versions" && method === "POST") {
    const s = auth.requirePerm(req, "project:write");
    if (active.size) throw fail("评测运行中，暂不能发布新版本", 409);
    const b = await body(req);
    const fresh = store.get(pid);
    const v = freeze(fresh, b);
    store.save(fresh);
    audit.append({ actor: s?.username || "local", role: s?.role || "本机", action: "version.freeze", target: pid + ":" + v.version, summary: "冻结评测集版本 " + v.version + "（" + v.cases.length + " 道题）" });
    return send(res, 201, { version: v.version, project: overview(fresh) });
  }
  if (sub === "agents" && parts[4] === "key" && method === "PUT") {
    const b = await body(req);
    const agent = store.get(pid).agents.find(a => a.id === parts[3]);
    if (!agent || agent.adapter !== b.adapter || agentKeys.endpoint(agent) !== b.endpoint)
      throw fail("接口地址已变更，请确认后再试。", 409);
    agentKeys.set(pid, agent, b.key);
    return send(res, 200, { configured: !!agentKeys.get(pid, agent) });
  }
  if (sub === "agents" && parts[4] === "probe" && method === "POST") {
    const b = await body(req);
    const agent = store.get(pid).agents.find((a) => a.id === parts[3]);
    if (!agent) throw fail("Agent 不存在", 404);
    if (b.endpoint !== undefined && b.endpoint !== agentKeys.endpoint(agent)) throw fail("接口地址已变更，请重新测试。", 409);
    const canSync = !auth.isEnabled() || auth.hasPermission(auth.getSession(req), "project:write");
    try {
      const r = await converse(agent, [String(b.message || "你好")], { ...(p.context || {}) }, undefined, { privacy: p.privacy, directKey: agentKeys.get(pid, agent), discoverTools: canSync, detectReplyPath: true, detectToolCallsPath: true, detectUsagePath: true });
      const changed = ["outputPath", "toolCallsPath", "usagePath"].filter(key => r[key] && r[key] !== agent.config[key]);
      if (canSync && (changed.length || !r.replyIssue)) {
        // Re-read after the round trip, including any concurrent manual edits.
        const fresh = store.get(pid);
        const current = fresh.agents.find((a) => a.id === agent.id);
        if (!current || current.adapter !== agent.adapter || current.version !== agent.version ||
            !isDeepStrictEqual(current.config, agent.config))
          throw Object.assign(Error("接入配置已变更，请重新测试。"), { code: "CONFIG_CHANGED" });
        for (const key of changed) current.config[key] = r[key];
        const before = JSON.stringify([fresh.toolAgentId, fresh.toolCatalog, fresh.tools]);
        if (!r.replyIssue) {
          catalog.update(fresh, current.id, r.declaredTools, r.toolCalls);
          r.inventory = catalog.info(fresh);
        }
        if (changed.length || before !== JSON.stringify([fresh.toolAgentId, fresh.toolCatalog, fresh.tools])) store.save(fresh);
      }
      delete r.declaredTools;
      return send(res, 200, { ok: !r.replyIssue, ...r, hasTrajectory: r.toolCalls.length > 0,
        ...(r.replyIssue && probeFailure({ code: "REPLY_PATH", candidates: r.candidates }, agent)) });
    } catch (e) {
      return send(res, 200, probeFailure(e, agent));
    }
  }
  if (sub === "runs") {
    const rid = parts[3];
    if (!rid && method === "GET") return send(res, 200, store.listRuns(pid).map(runBrief));
    if (!rid && method === "POST") {
      const input = await body(req);
      return send(res, 202, startRun(store.get(pid), input));
    }
    if (rid && !parts[4] && method === "GET") {
      let r = store.getRun(pid, rid);
      // Keep the 人工复核 gate item current (older runs did not have it).
      const cur = r.status === "done" && r.gate ? r.gate.items.find((x) => x.key === "review") : null;
      if (r.status === "done" && r.gate && JSON.stringify(cur) !== JSON.stringify(review.gateItem(r))) {
        let base = null;
        try {
          base = r.baselineRunId ? store.getRun(pid, r.baselineRunId) : null;
        } catch {}
        r.gate = gate(r, base?.status === "done" ? base : null, p.gate);
        r.review = review.status(r);
        r = store.saveRun(pid, r);
      }
      return send(res, 200, scrub(r.status === "done" ? { ...r, queue: review.queue(r) } : r));
    }
    if (rid && parts[4] === "expert" && method === "POST") {
      const s = auth.requirePerm(req, "review:sign");
      const input = await body(req), r = store.getRun(pid, rid);
      // When RBAC auth is active, bind reviewer identity & role to the authenticated account.
      const boundInput = s ? { ...input, role: schema.ROLES.includes(s.role) ? s.role : (input.role || "医疗质控人员"), by: s.displayName + " (@" + s.username + ")" } : input;
      medical.sign(r, boundInput);
      if (boundInput.verdict === "驳回") {
        const fresh = store.get(pid);
        medical.recordIncident(fresh, r);
        store.save(fresh);
      }
      const base = r.baselineRunId ? store.getRun(pid, r.baselineRunId) : null;
      r.gate = gate(r, base, p.gate);
      store.saveRun(pid, r);
      audit.append({
        actor: s?.username || boundInput.by || "local",
        role: s?.role || boundInput.role || "本机",
        action: "expert.sign",
        target: pid + ":" + rid + ":" + boundInput.caseId,
        summary: "专家复核结论：" + boundInput.verdict + " · 门禁 " + r.gate.verdict,
        meta: { verdict: boundInput.verdict, gate: r.gate.verdict },
      });
      return send(res, 200, scrub({ ...r, queue: review.queue(r) }));
    }
    if (rid && parts[4] === "review" && method === "POST") {
      const b = await body(req);
      const r = store.getRun(pid, rid);
      if (r.status !== "done") throw fail("运行还没有完成");
      const fresh = store.get(pid);
      const version = fresh.versions.find((v) => v.version === r.suiteVersion);
      let base = null;
      try {
        base = r.baselineRunId ? store.getRun(pid, r.baselineRunId) : null;
      } catch {}
      const changed = review.apply(r, b.reviews, version?.cases || [], { baseline: base?.status === "done" ? base : null, settings: fresh.gate });
      store.saveRun(pid, r);
      // 校准记录 + 修评测标准: a disagreement means the check is not specific enough.
      fresh.calibration ??= [];
      let flagged = 0;
      for (const c of changed) {
        const same = (x) => x.runId === r.id && x.caseId === c.caseId && x.attempt === c.attempt && x.checkId === c.checkId;
        fresh.calibration = fresh.calibration.filter((x) => !same(x));
        if (!c.human) continue;
        fresh.calibration.push({ runId: r.id, suiteVersion: r.suiteVersion, at: new Date().toISOString(), ...c });
        if (c.judge === "llm" && c.judged !== "待核" && c.judged !== c.human) {
          const dc = fresh.draft.cases.find((x) => x.id === c.caseId);
          if (dc) {
            dc.review = true;
            dc.reviewReason = "人工复核：LLM 裁判把「" + c.text + "」判成" + c.judged + "，人判" + c.human + (c.note ? "（" + c.note + "）" : "") + "。按「改标准，再算一遍」：把这条检查项写得更具体（例如把「日期对不对」写成「日期是 12-21 吗」），能直接核对的改成规则检查。改好后点「核对通过」。";
            flagged++;
          }
        }
      }
      if (flagged && fresh.pipeline.checks?.state === "done") fresh.pipeline.checks = { ...fresh.pipeline.checks, state: "review" };
      // Bad cases of this run follow the corrected results: gone if the case now passes, re-triage otherwise.
      const rows = new Map(r.summary.rows.map((x) => [x.id, x]));
      const touched = new Set(changed.map((c) => c.caseId));
      fresh.ledger = (fresh.ledger || []).filter((e) => !(e.source!=="专家复核" && e.runId === r.id && !e.applied && touched.has(e.caseId) && rows.get(e.caseId)?.allPass));
      for (const e of fresh.ledger) if (e.runId === r.id && !e.applied && touched.has(e.caseId)) e.aiTriaged = false;
      store.save(fresh);
      return send(res, 200, { run: scrub({ ...r, queue: review.queue(r) }), project: overview(store.get(pid)) });
    }
    if (rid && parts[4] === "baseline" && method === "POST") {
      const id = (await body(req)).baselineRunId || null;
      const r = store.getRun(pid, rid);
      if (r.status !== "done") throw fail("运行还没有完成");
      const base = id ? store.getRun(pid, id) : null;
      if (base && base.status !== "done") throw fail("基线运行还没有完成");
      r.baselineRunId = id;
      r.gate = gate(r, base, p.gate);
      return send(res, 200, store.saveRun(pid, r));
    }
    if (rid && parts[4] === "stop" && method === "POST") {
      active.get(rid)?.kill("SIGTERM");
      return send(res, 200, {});
    }
    if (rid && parts[4] === "config" && method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json", "Content-Disposition": "attachment; filename=" + rid + ".eval-config.json" });
      return res.end(fs.readFileSync(store.configFile(pid, rid)));
    }
  }
  throw fail("接口不存在", 404);
}

const server = http.createServer(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Frame-Options", "DENY");
  try {
    if (!HOSTS.has(req.headers.host)) return send(res, 403, { error: "仅限本机访问" });
    const url = new URL(req.url, "http://" + req.headers.host);
    const p = decodeURIComponent(url.pathname);
    if (req.method !== "GET") {
      const origin = req.headers.origin;
      if (origin && !HOSTS.has(origin.replace(/^https?:\/\//, ""))) return send(res, 403, { error: "来源不被允许" });
      if (!String(req.headers["content-type"] || "").startsWith("application/json")) return send(res, 415, { error: "需要 JSON" });
    }
    if (p.startsWith("/api/")) return await api(req, res, p.slice(5).split("/").filter(Boolean));
    if (p === "/schema.js") {
      res.writeHead(200, { "Content-Type": TYPES[".js"] });
      return res.end(fs.readFileSync(path.join(__dirname, "lib", "schema.cjs")));
    }
    const file = path.join(WEB, p === "/" ? "index.html" : p);
    if (!file.startsWith(WEB + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return send(res, 404, { error: "页面不存在" });
    res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream" });
    res.end(fs.readFileSync(file));
  } catch (e) {
    if (!e.status) console.error(e);
    send(res, e.status || 500, { error: e.status ? e.message : "服务内部错误：" + e.message, ...(e.blockers ? { blockers: e.blockers } : {}) });
  }
});

// Runs left running by a previous server process can never finish.
for (const p of store.list())
  for (const r of store.listRuns(p.id))
    if (["queued", "running"].includes(r.status)) store.saveRun(p.id, { ...r, status: "error", error: "服务重启，运行已中断" });
if (!store.list().length) {
  const {freeze} = require("./lib/versions.cjs");
  for (const key of Object.keys(require("./demo/medical/policy.cjs").levels)) {
    const p=require("./demo/medical/scenarios.cjs")(store,key);
    freeze(p,{note:"合成用例，仅用于业务流程验证。"});
    store.save(p);
  }
}
pipeline.recover();
server.listen(PORT, "127.0.0.1", () => console.log("棱镜已启动：http://127.0.0.1:" + PORT + "/"));
