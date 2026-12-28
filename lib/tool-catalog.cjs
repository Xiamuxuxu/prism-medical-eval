// The editor and analyzer continue to consume project.tools. Keep its sources
// separately so refreshing a version never erases a handwritten correction.
const path = require("node:path");
const { isDeepStrictEqual: equal } = require("node:util");
const { nameOf, observed } = require("./tool-discovery.cjs");
const demo = require("../demo/medical/tools.cjs");
const bundled = new Map();
for (const [domain, tools] of Object.entries(demo)) {
  for (const version of ["v1", "v2"]) {
    const file = (domain === "appointments" ? "" : domain + "-") + version + ".cjs";
    bundled.set(path.resolve(__dirname, "../demo/medical", file), tools);
  }
}
const entry = (p, id = p.toolAgentId) => p.toolCatalog?.versions.find(v => v.id === id);
function init(p) {
  if (p.toolCatalog) return p.toolCatalog;
  const template = Object.hasOwn(demo, p.domain) ? demo[p.domain] : [];
  // Older projects do not record provenance. Keep edits and other custom lines.
  const manual = p.tools.filter(line => !template.includes(line));
  const hidden = template.filter(line => !p.tools.includes(line)).map(nameOf);
  return p.toolCatalog = { template, manual, hidden, versions: [] };
}

function automatic(p) {
  const state = p.toolCatalog;
  const current = entry(p);
  if (current?.source === "declared") return current.tools;
  // Observations are only partial. Keep template signatures for known tools.
  const names = new Set(state.template.map(nameOf));
  return state.template.concat((current?.tools || []).filter(line => !names.has(nameOf(line))));
}

function refresh(p) {
  const { manual, hidden } = p.toolCatalog;
  const skip = new Set([...hidden, ...manual.map(nameOf)]);
  const lines = [...automatic(p).filter(line => !skip.has(nameOf(line))), ...manual];
  // Preserve the user's ordering when another probe returns the same tools.
  if (!equal([...p.tools].sort(), [...lines].sort())) p.tools = lines;
}

function edit(p, lines) {
  const state = init(p);
  const next = lines.map(line => line.trim()).filter(Boolean);
  const previous = new Set(p.tools);
  const hidden = new Set(state.hidden);
  const manual = new Set(state.manual);
  for (const line of previous) if (!next.includes(line)) hidden.add(nameOf(line));
  for (const line of next) hidden.delete(nameOf(line));
  state.hidden = [...hidden];
  state.manual = next.filter(line => !previous.has(line) || manual.has(line));
  p.tools = next;
}

function activate(p, id) {
  const agent = p.agents.find(a => a.id === id);
  if (!agent) return;
  const state = init(p);
  // Only read in-package declarations at save time. External code and network
  // requests run exclusively in the existing explicit connection test.
  if (!entry(p, id) && agent.adapter === "module" && typeof agent.config?.path === "string") {
    const known = bundled.get(path.resolve(__dirname, "..", agent.config.path));
    if (known) state.versions.push({ id, source: "declared", tools: known });
  }
  p.toolAgentId = id;
  refresh(p);
}

function update(p, id, declared, calls = []) {
  const state = init(p);
  let current = entry(p, id);
  if (!current) {
    current = { id, source: "none", tools: [] };
    state.versions.push(current);
  }
  if (declared !== undefined) {
    current.source = "declared";
    current.tools = declared;
  } else if (current.source !== "declared") {
    const lines = new Map(current.tools.map(line => [nameOf(line), line]));
    for (const line of observed(calls)) {
      const name = nameOf(line);
      const prev = lines.get(name);
      if (prev) {
        const params = s => s.match(/\((.*)\)/)?.[1]?.split(", ").filter(Boolean) || [];
        const merged = [...new Set([...params(prev), ...params(line)])];
        const full = name + "(" + merged.join(", ") + ")";
        if (merged.length <= 64 && full.length <= 1024) lines.set(name, full);
      } else if (lines.size < 256) lines.set(name, line);
    }
    current.tools = [...lines.values()];
    if (current.tools.length) current.source = "observed";
  }
  activate(p, id);
}

function identity(a) {
  const c = a.config || {};
  return [a.adapter, a.version, ...(a.adapter === "module" ? [c.path] :
    a.adapter === "openai" ? [c.baseUrl, c.model] : [c.url])];
}

function reconcile(p, previous) {
  const old = new Map(previous.map(a => [a.id, a]));
  const changed = p.agents.filter(a => !old.has(a.id) || !equal(identity(a), identity(old.get(a.id))));
  if (p.toolCatalog) {
    p.toolCatalog.versions = p.toolCatalog.versions.filter(v =>
      p.agents.some(a => a.id === v.id) && !changed.some(a => a.id === v.id));
    if (!p.agents.some(a => a.id === p.toolAgentId)) p.toolAgentId = null;
    refresh(p);
  }
  for (const a of changed) activate(p, a.id);
}

function info(p) {
  const v = entry(p);
  return { tools: p.tools, toolAgentId: p.toolAgentId ?? null,
    toolSource: v?.source || "none", detectedCount: v?.tools.length || 0 };
}
// Suggestions from older runs must not override a declaration or a manual edit.
function historySignatures(p, runs) {
  const suppressed = new Set(p.toolCatalog?.hidden || []);
  const sig = new Map();
  if (entry(p)?.source === "declared") return {};
  for (const run of runs.filter(r => r.status === "done" && (!p.toolAgentId || r.agentId === p.toolAgentId)).slice(0, 5))
    for (const result of run.results)
      for (const {name, args} of result.toolCalls) {
        if (suppressed.has(name)) continue;
        if (!sig.has(name)) sig.set(name, new Set());
        if (args && typeof args === "object") for (const key of Object.keys(args)) sig.get(name).add(key);
      }
  return Object.fromEntries([...sig].map(([name, args]) => [name, [...args]]));
}

module.exports = { edit, activate, update, reconcile, info, historySignatures };
