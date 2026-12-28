// Append-only hash-chained audit log for clinical review, auth, policy and guardrail events.
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");

const GENESIS = "GENESIS";
const auditFile = () => {
  const root = process.env.LENGJING_DATA || path.join(__dirname, "..", "data");
  return path.join(root, "audit.jsonl");
};

function canonical(obj) {
  if (obj === null || typeof obj !== "object") return JSON.stringify(obj);
  if (Array.isArray(obj)) return "[" + obj.map(canonical).join(",") + "]";
  return "{" + Object.keys(obj).sort().map((k) => JSON.stringify(k) + ":" + canonical(obj[k])).join(",") + "}";
}

function digest(prevHash, payload) {
  return createHash("sha256").update(prevHash + "|" + canonical(payload)).digest("hex");
}

function readAll() {
  const file = auditFile();
  if (!fs.existsSync(file)) return [];
  const raw = fs.readFileSync(file, "utf8").trim();
  if (!raw) return [];
  return raw.split("\n").map((line) => JSON.parse(line));
}

function append({ actor = "local", role = "本机", action, target = "", summary = "", meta = {} }) {
  const file = auditFile();
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const existing = readAll();
  const last = existing.at(-1);
  const prevHash = last ? last.hash : GENESIS;
  const seq = last ? last.seq + 1 : 1;
  const body = {
    seq,
    at: new Date().toISOString(),
    actor: String(actor || "local").slice(0, 64),
    role: String(role || "本机").slice(0, 32),
    action: String(action || "unknown").slice(0, 64),
    target: String(target || "").slice(0, 120),
    summary: String(summary || "").slice(0, 400),
    meta: meta && typeof meta === "object" ? meta : {},
    prevHash,
  };
  const entry = { ...body, hash: digest(prevHash, body) };
  fs.appendFileSync(file, JSON.stringify(entry) + "\n", { mode: 0o600 });
  return entry;
}

function verifyChain() {
  const entries = readAll();
  let expectedPrev = GENESIS;
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (entry.seq !== i + 1) return { ok: false, count: entries.length, brokenAt: entry.seq ?? i + 1, reason: "序号不连续" };
    if (entry.prevHash !== expectedPrev) return { ok: false, count: entries.length, brokenAt: entry.seq, reason: "前置哈希不匹配" };
    const { hash, ...body } = entry;
    if (hash !== digest(expectedPrev, body)) return { ok: false, count: entries.length, brokenAt: entry.seq, reason: "内容哈希被篡改" };
    expectedPrev = hash;
  }
  return { ok: true, count: entries.length, headHash: expectedPrev };
}

function list({ limit = 50, action, actor } = {}) {
  const cap = Math.max(1, Math.min(200, Number(limit) || 50));
  let entries = readAll();
  if (action) entries = entries.filter((e) => e.action === action);
  if (actor) entries = entries.filter((e) => e.actor === actor);
  return entries.slice(-cap).reverse();
}

module.exports = { GENESIS, auditFile, append, verifyChain, list, readAll };
