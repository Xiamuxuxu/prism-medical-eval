// Local service only. A page-entered key never becomes part of a project or suite.
const keys = new Map();
const slot = (pid, a) => JSON.stringify([pid, a.id]);
const endpoint = a => a.adapter === "http" ? a.config?.url : a.adapter === "openai" ? a.config?.baseUrl : undefined;
function binding(a) {
  return JSON.stringify([a.adapter, endpoint(a), a.config?.authHeader, a.config?.authPrefix]);
}
function get(pid, a) {
  const entry = keys.get(slot(pid, a));
  return entry?.binding === binding(a) ? entry.key : undefined;
}
function set(pid, a, key) {
  if (key === "") return keys.delete(slot(pid, a));
  if (typeof key !== "string" || !/^[\x21-\x7e]{1,4096}$/.test(key))
    throw Object.assign(Error("请检查 API Key，去掉空格、换行和 Bearer 前缀。"), { status: 400 });
  let url;
  try { url = new URL(endpoint(a)); } catch {}
  if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password)
    throw Object.assign(Error("请先填写有效的接口地址。"), { status: 400 });
  keys.set(slot(pid, a), { binding: binding(a), key });
}
function prune(pid, previous, next) {
  for (const a of previous) {
    const current = next.find(n => n.id === a.id);
    if (!current || binding(current) !== binding(a)) keys.delete(slot(pid, a));
  }
}
module.exports = { endpoint, binding, get, set, prune };
