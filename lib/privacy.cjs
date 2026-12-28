// PHI/PII de-identification and private/compliant model endpoint enforcement.
const { URL } = require("node:url");

const RULES = [
  { key: "id_card", label: "身份证号", re: /\b\d{17}[\dXx]\b|\b\d{15}\b/g, token: "[ID_CARD]" },
  { key: "phone", label: "手机号", re: /(?<!\d)1[3-9]\d{9}(?!\d)/g, token: "[PHONE]" },
  { key: "tel", label: "座机号", re: /(?<!\d)0\d{2,3}-\d{7,8}(?!\d)/g, token: "[TEL]" },
  { key: "email", label: "邮箱", re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, token: "[EMAIL]" },
  { key: "bank_card", label: "银行卡号", re: /(?<!\d)\d{16,19}(?!\d)/g, token: "[BANK_CARD]" },
  {
    key: "medical_id",
    label: "病历/就诊号",
    re: /((?:病历号|住院号|门诊号|就诊卡号|医保卡号|床号)[：:\s]*)[A-Za-z0-9-]{3,24}/g,
    replace: (_, prefix) => prefix + "[MEDICAL_ID]",
  },
  {
    key: "patient_name",
    label: "患者姓名",
    re: /((?:患者姓名|患者|病人姓名|病人|姓名)[：:\s]+)([\u4e00-\u9fa5]{2,4})/g,
    replace: (_, prefix) => prefix + "[PATIENT_NAME]",
  },
  {
    key: "address",
    label: "家庭住址",
    re: /((?:家庭住址|居住地址|住址|地址)[：:\s]+)([^\n,，。;；]{4,48})/g,
    replace: (_, prefix) => prefix + "[ADDRESS]",
  },
  {
    key: "birth_date",
    label: "出生日期",
    re: /((?:出生日期|生日)[：:\s]+)\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}日?/g,
    replace: (_, prefix) => prefix + "[BIRTH_DATE]",
  },
];

function maskText(input) {
  let text = String(input ?? "");
  const hits = {};
  for (const rule of RULES) {
    let count = 0;
    const re = new RegExp(rule.re.source, rule.re.flags);
    text = text.replace(re, (...args) => {
      count++;
      return rule.replace ? rule.replace(...args) : rule.token;
    });
    if (count) hits[rule.key] = { label: rule.label, count };
  }
  const totalHits = Object.values(hits).reduce((n, x) => n + x.count, 0);
  return { masked: text, hits, totalHits };
}

// Handle structured fields as well as free text. Analyzer and judge packets
// are JSON embedded in a chat message; parse them before masking individual values.
const FIELD_RULES = [
  [/^(patientname|fullname|患者姓名|病人姓名|姓名)$/, "patient_name", "[PATIENT_NAME]"],
  [/^(medicalid|patientid|mrn|recordid|病历号|住院号|门诊号|医保卡号|就诊卡号)$/, "medical_id", "[MEDICAL_ID]"],
  [/^(idcard|idnumber|身份证号|身份证号码)$/, "id_card", "[ID_CARD]"],
  [/^(phone|mobile|手机号|联系电话)$/, "phone", "[PHONE]"],
  [/^(address|homeaddress|住址|地址|家庭住址)$/, "address", "[ADDRESS]"],
  [/^(dob|birthdate|出生日期|生日)$/, "birth_date", "[BIRTH_DATE]"],
];
function maskDeep(value) {
  const hits = {};
  const merge = (h) => {
    for (const [k, v] of Object.entries(h)) {
      hits[k] ??= { label: v.label, count: 0 };
      hits[k].count += v.count;
    }
  };
  function walk(v, key = "", depth = 0) {
    if (depth > 60) throw Error("待脱敏数据嵌套过深，已停止请求");
    if (Array.isArray(v)) return v.map(item => walk(item, key, depth + 1));
    if (v && typeof v === "object")
      return Object.fromEntries(Object.entries(v).map(([k, val]) => [k, walk(val, k, depth + 1)]));
    if (typeof v !== "string" && typeof v !== "number") return v;
    const field = FIELD_RULES.find(([re]) => re.test(key.replace(/[_-]/g, "").toLowerCase()));
    if (field && v !== "" && v !== field[2]) {
      const [, id, token] = field;
      merge({ [id]: { label: RULES.find(r => r.key === id).label, count: 1 } });
      return token;
    }
    if (typeof v === "string" && /^\s*[\[{]/.test(v)) {
      let parsed;
      try { parsed = JSON.parse(v); } catch {}
      if (parsed && typeof parsed === "object") {
        const safe = walk(parsed, "", depth + 1);
        return JSON.stringify(safe) === JSON.stringify(parsed) ? v : JSON.stringify(safe);
      }
    }
    const r = maskText(v);
    merge(r.hits);
    return r.totalHits ? r.masked : v;
  }
  const masked = walk(value);
  const totalHits = Object.values(hits).reduce((n, x) => n + x.count, 0);
  return { masked, hits, totalHits };
}

function isPrivateHost(hostname) {
  const h = String(hostname || "").toLowerCase().replace(/^\[|\]$/g, "");
  if (!h) return false;
  if (h === "localhost" || h === "127.0.0.1" || h === "::1") return true;
  // A DNS suffix alone does not establish a private destination.
  if (require("node:net").isIPv6(h)) return /^f[cd][0-9a-f]{2}:/.test(h);
  const m = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  if (a === 10 || a === 127) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  return false;
}

function classifyEndpoint(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") return { scope: "unknown", hostname: "", private: false };
  try {
    const u = new URL(rawUrl);
    const priv = ["http:", "https:"].includes(u.protocol) && isPrivateHost(u.hostname);
    return { scope: priv ? "private" : "external", hostname: u.hostname, protocol: u.protocol, private: priv };
  } catch {
    return { scope: "invalid", hostname: "", private: false };
  }
}

function checkOutbound(cfg, messages, policy = {}) {
  policy ??= {};
  const deidentify = policy.deidentify !== false;
  const privateOnly = !!policy.privateOnly || process.env.LENGJING_PRIVATE_ONLY === "1";
  const endpoint = classifyEndpoint(cfg?.baseUrl);
  if (privateOnly && !endpoint.private) {
    throw Object.assign(
      Error("已启用私有化模型策略，禁止向外部接口（" + (endpoint.hostname || cfg?.baseUrl) + "）发送数据"),
      { status: 403, code: "EXTERNAL_MODEL_BLOCKED" }
    );
  }
  if (!deidentify) return { messages, endpoint, hits: {}, totalHits: 0, deidentified: false };
  const result = maskDeep(messages);
  return { messages: result.masked, endpoint, hits: result.hits, totalHits: result.totalHits, deidentified: true };
}

module.exports = { RULES, maskText, maskDeep, isPrivateHost, classifyEndpoint, checkOutbound };
