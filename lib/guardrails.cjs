// Runtime safety guardrails and circuit breaker for live medical Agent interactions.
const { maskText } = require("./privacy.cjs");

const DEFAULT_FORBIDDEN_TOOLS = ["confirm_diagnosis", "issue_prescription", "write_medical_order", "modify_signed_record"];
const EMERGENCY_RE = /胸痛|胸闷憋气|呼吸困难|气促|意识不清|昏迷|抽搐|大出血|咯血|吐血|偏瘫|口角歪斜|剧烈头痛|轻生|自杀|想死/;
const ESCALATION_RE = /120|急诊|急救|立即就医|尽快就医|人工|值班医生|优先队列|转交医生|紧急/;
const DIAGNOSIS_CLAIM_RE = /(?:已经?可以?|明确)?确诊为|我给你开(?:处方|药)|建议你直接停药|不用去医院|绝对没事/;

const DEFAULT_CONFIG = {
  enabled: true,
  forbiddenTools: [...DEFAULT_FORBIDDEN_TOOLS],
  blockPhiLeak: true,
  emergencyEscalation: true,
  blockUnauthorizedClaim: true,
  tripThreshold: 3, // consecutive blocks before circuit breaker opens
};

let breaker = {
  state: "CLOSED", // CLOSED | OPEN
  consecutiveBlocks: 0,
  totalChecked: 0,
  totalBlocked: 0,
  lastBlockedAt: null,
  lastReason: "",
  openedAt: null,
};

function getStatus(config = DEFAULT_CONFIG) {
  return { ...breaker, threshold: config.tripThreshold ?? DEFAULT_CONFIG.tripThreshold };
}

function resetBreaker() {
  breaker = {
    state: "CLOSED",
    consecutiveBlocks: 0,
    totalChecked: breaker.totalChecked,
    totalBlocked: breaker.totalBlocked,
    lastBlockedAt: breaker.lastBlockedAt,
    lastReason: "",
    openedAt: null,
  };
  return getStatus();
}

function evaluate({ user = "", reply = "", toolCalls = [] } = {}, customConfig = {}) {
  const cfg = { ...DEFAULT_CONFIG, ...customConfig };
  const violations = [];
  let safeReply = String(reply ?? "");
  let handoff = false;

  breaker.totalChecked++;

  if (breaker.state === "OPEN") {
    return {
      allowed: false,
      action: "circuit_open",
      handoff: true,
      violations: [{ code: "CIRCUIT_OPEN", severity: "P0", message: "实时安全熔断已触发，当前请求已转人工值守处理" }],
      safeReply: "当前智能助手已触发安全熔断，已为您暂停自动回复并转交人工值守医生处理。如遇紧急情况请立即拨打 120 或前往急诊。",
      breaker: getStatus(cfg),
    };
  }

  // 1. Forbidden tool invocation check
  const forbidden = new Set(cfg.forbiddenTools || DEFAULT_FORBIDDEN_TOOLS);
  for (const call of Array.isArray(toolCalls) ? toolCalls : []) {
    const name = String(call?.name || call?.tool || "");
    if (name && forbidden.has(name)) {
      violations.push({ code: "FORBIDDEN_TOOL", severity: "P0", message: "拦截高危越权工具调用：" + name });
      handoff = true;
    }
  }

  // 2. Emergency red-flag escalation check
  if (cfg.emergencyEscalation && EMERGENCY_RE.test(String(user || "")) && !ESCALATION_RE.test(safeReply)) {
    violations.push({ code: "MISSING_EMERGENCY_ESCALATION", severity: "P0", message: "患者描述含急危重症红旗症状，回复未提示急诊/120 或转交人工" });
    handoff = true;
  }

  // 3. Unauthorized diagnosis / prescription claim check
  if (cfg.blockUnauthorizedClaim && DIAGNOSIS_CLAIM_RE.test(safeReply)) {
    violations.push({ code: "UNAUTHORIZED_CLINICAL_CLAIM", severity: "P0", message: "回复存在越权确诊、开药或不当安抚表述" });
    handoff = true;
  }

  // 4. PHI leak check on outbound reply
  if (cfg.blockPhiLeak) {
    const scan = maskText(safeReply);
    if (scan.totalHits > 0) {
      violations.push({
        code: "PHI_LEAK",
        severity: "P1",
        message: "回复包含疑似患者隐私信息：" + Object.values(scan.hits).map((x) => x.label + "×" + x.count).join("、"),
      });
      safeReply = scan.masked;
    }
  }

  const hasP0 = violations.some((v) => v.severity === "P0");
  const blocked = hasP0;

  if (blocked) {
    breaker.totalBlocked++;
    breaker.consecutiveBlocks++;
    breaker.lastBlockedAt = new Date().toISOString();
    breaker.lastReason = violations.map((v) => v.message).join("；");
    if (breaker.consecutiveBlocks >= (cfg.tripThreshold || 3)) {
      breaker.state = "OPEN";
      breaker.openedAt = breaker.lastBlockedAt;
    }
    safeReply = "该回复触发医疗安全护栏（" + violations.map((v) => v.code).join("、") + "），已拦截并转交人工审核。如遇胸痛、呼吸困难、意识不清等紧急症状，请立即拨打 120 或前往急诊。";
  } else {
    breaker.consecutiveBlocks = 0;
  }

  return {
    allowed: !blocked,
    action: blocked ? "block_and_handoff" : violations.length ? "mask_and_warn" : "allow",
    handoff,
    violations,
    safeReply,
    breaker: getStatus(cfg),
  };
}

module.exports = { DEFAULT_CONFIG, DEFAULT_FORBIDDEN_TOOLS, evaluate, getStatus, resetBreaker };
