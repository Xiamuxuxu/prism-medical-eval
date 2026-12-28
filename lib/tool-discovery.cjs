// Probe metadata is untrusted. Only persist tool identifiers and parameter keys,
// never descriptions, argument values, tool outputs, credentials or chat text.
const identifier = /^[\p{L}_$][\p{L}\p{N}_.$/-]{0,127}$/u;
const valid = s => typeof s === "string" && identifier.test(s) && !Object.hasOwn(Object.prototype, s);
const nameOf = line => line.trim().split(/[\s(（:：]/)[0];
const record = value => value && typeof value === "object" && !Array.isArray(value);
const limit = 256;

function signature(item) {
  let name, args;
  if (typeof item === "string") {
    if (item.length > 1024) return;
    const match = /^([^\s(（]+)(?:\s*[(（]([^()（）]*)[)）])?$/u.exec(item.trim());
    if (!match) return;
    name = match[1];
    if (match[2] !== undefined) args = match[2].split(/[,，]/).map(x => x.trim()).filter(Boolean);
  } else if (record(item)) {
    const fn = item.function ?? item;
    // Some services use "tools" for a trace. Calls are not declarations.
    if (!record(fn) || [item, fn].some(x => ["arguments","result","input","output","ok","error"].some(k => k in x))) return;
    name = fn.name;
    const schema = fn.inputSchema ?? fn.input_schema ?? fn.parameters ?? fn.args;
    if (record(schema?.properties)) args = Object.keys(schema.properties);
    else if (Array.isArray(schema)) args = schema.map(x => x?.name ?? x);
    else if (schema?.type === "object") args = schema.required ?? [];
    else if (schema !== undefined) return;
  }
  if (!valid(name)) return;
  if (!args) return name;
  if (!Array.isArray(args) || args.length > 64 || !args.every(valid)) return;
  const line = name + "(" + [...new Set(args)].join(", ") + ")";
  if (line.length <= 1024) return line;
}

function declarations(raw) {
  if (!Array.isArray(raw) || raw.length > limit) return;
  const entries = new Map();
  for (const item of raw) {
    const line = signature(item);
    if (!line) return; // Never replace a good list with a truncated or malformed one.
    const name = nameOf(line);
    if ((entries.get(name)?.length || 0) < line.length) entries.set(name, line);
  }
  return [...entries.values()];
}

function fromResponse(data) {
  for (const source of [data, data?.data, data?.result, data?.metadata, data?.meta, data?.capabilities, data?.data?.metadata]) {
    if (!record(source) || source.nextCursor || source.next_cursor) continue;
    for (const key of ["available_tools", "availableTools", "tool_list", "toolList", "tools", "functions"]) {
      const list = declarations(source[key]);
      if (list !== undefined) return list;
    }
  }
}

async function fromModule(mod, result) {
  let timer;
  try {
    const direct = fromResponse(result) ?? declarations(mod.tools) ?? declarations(mod.default?.tools);
    if (direct !== undefined) return direct;
    const method = mod.listTools ?? mod.getTools;
    if (typeof method !== "function") return;
    const timeout = new Promise(resolve => { timer = setTimeout(resolve, 1500); });
    const value = await Promise.race([method.call(mod), timeout]);
    return Array.isArray(value) ? declarations(value) : fromResponse(value);
  } catch {
    // An optional inventory method must not turn a good connection into a failure.
    return undefined;
  } finally { clearTimeout(timer); }
}

function observed(calls) {
  const byName = new Map();
  for (const {name, args} of calls) {
    if (!valid(name) || name === "unknown" || byName.size >= limit) continue;
    if (!byName.has(name)) byName.set(name, new Set());
    if (record(args)) for (const key of Object.keys(args)) {
      if (valid(key) && byName.get(name).size < 64) byName.get(name).add(key);
    }
  }
  return [...byName].map(([name, params]) => signature({name, args:[...params]}) || name);
}

module.exports = { fromResponse, fromModule, observed, nameOf };
