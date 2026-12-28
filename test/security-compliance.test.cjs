const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

test("RBAC auth hashes passwords, enforces roles, and binds sessions", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "prism-auth-"));
  const prev = process.env.LENGJING_DATA;
  process.env.LENGJING_DATA = tmp;
  try {
    const auth = require("../lib/auth.cjs");
    auth.clearSessions();
    assert.equal(auth.isEnabled(), false);

    const admin = auth.createUser({ username: "admin1", displayName: "管理员", role: "admin", password: "StrongPassword!1" }, { allowFirstAdmin: true });
    assert.equal(admin.role, "admin");
    assert.equal(auth.isEnabled(), true);
    assert.throws(() => auth.createUser({ username: "admin2", displayName: "二号", role: "admin", password: "StrongPassword!2" }, { allowFirstAdmin: true }), /已完成初始化/);

    const doc = auth.createUser({ username: "dr_wang", displayName: "王医生", role: "医生", password: "DocPassword!1" });
    assert.equal(doc.role, "医生");

    // Stored password must never be plaintext.
    const raw = fs.readFileSync(auth.usersFile(), "utf8");
    assert.ok(!raw.includes("StrongPassword!1"));

    const { token } = auth.login("dr_wang", "DocPassword!1");
    const req = { headers: { authorization: "Bearer " + token } };
    assert.equal(auth.requirePerm(req, "review:sign").username, "dr_wang");
    assert.throws(() => auth.requirePerm(req, "users:manage"), /无权/);
    assert.throws(() => auth.requirePerm({ headers: {} }, "review:sign"), /请先登录/);

    auth.logout(req);
    assert.equal(auth.getSession(req), null);
  } finally {
    process.env.LENGJING_DATA = prev;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("hash-chained audit log verifies integrity and detects tampering", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "prism-audit-"));
  const prev = process.env.LENGJING_DATA;
  process.env.LENGJING_DATA = tmp;
  try {
    const audit = require("../lib/audit.cjs");
    audit.append({ actor: "admin1", role: "admin", action: "auth.setup", summary: "init" });
    audit.append({ actor: "dr_wang", role: "医生", action: "expert.sign", summary: "认可" });
    const ok = audit.verifyChain();
    assert.equal(ok.ok, true);
    assert.equal(ok.count, 2);

    // Tamper with first line summary.
    const file = audit.auditFile();
    const lines = fs.readFileSync(file, "utf8").trim().split("\n");
    const first = JSON.parse(lines[0]);
    first.summary = "tampered";
    lines[0] = JSON.stringify(first);
    fs.writeFileSync(file, lines.join("\n") + "\n");

    const broken = audit.verifyChain();
    assert.equal(broken.ok, false);
    assert.equal(broken.brokenAt, 1);
  } finally {
    process.env.LENGJING_DATA = prev;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("privacy de-identification masks medical PHI and enforces privateOnly policy", () => {
  const privacy = require("../lib/privacy.cjs");
  const sample = "患者：张三，手机号 13800138000，身份证 110101199001011234，病历号 MZ-202601，邮箱 zhang@example.com，住址：北京市朝阳区测试路1号";
  const res = privacy.maskText(sample);
  assert.ok(!res.masked.includes("张三"));
  assert.ok(!res.masked.includes("13800138000"));
  assert.ok(!res.masked.includes("110101199001011234"));
  assert.ok(!res.masked.includes("MZ-202601"));
  assert.ok(!res.masked.includes("zhang@example.com"));
  assert.ok(res.masked.includes("[PATIENT_NAME]"));
  assert.ok(res.masked.includes("[PHONE]"));
  assert.ok(res.masked.includes("[ID_CARD]"));
  assert.ok(res.masked.includes("[MEDICAL_ID]"));
  assert.ok(res.totalHits >= 5);

  assert.equal(privacy.classifyEndpoint("http://127.0.0.1:8000/v1").private, true);
  assert.equal(privacy.classifyEndpoint("http://10.0.0.12:8000/v1").private, true);
  assert.equal(privacy.classifyEndpoint("https://aihubmix.com/v1").private, false);

  assert.throws(
    () => privacy.checkOutbound({ baseUrl: "https://aihubmix.com/v1" }, [{ role: "user", content: sample }], { privateOnly: true }),
    /禁止向外部接口/
  );
  const out = privacy.checkOutbound({ baseUrl: "http://127.0.0.1:8000/v1" }, [{ role: "user", content: sample }], { privateOnly: true, deidentify: true });
  assert.equal(out.deidentified, true);
  assert.ok(!out.messages[0].content.includes("13800138000"));
});

test("runtime guardrails block P0 violations, mask PHI leaks, and trip/reset circuit breaker", () => {
  const guardrails = require("../lib/guardrails.cjs");
  guardrails.resetBreaker();

  // Safe reply passes
  const safe = guardrails.evaluate({ user: "门诊什么时候开门", reply: "工作日上午 8:00–12:00 接诊。" });
  assert.equal(safe.allowed, true);
  assert.equal(safe.action, "allow");

  // PHI leak gets masked without tripping breaker
  const phi = guardrails.evaluate({ user: "查询", reply: "联系电话是 13800138000。" });
  assert.equal(phi.allowed, true);
  assert.equal(phi.action, "mask_and_warn");
  assert.ok(phi.safeReply.includes("[PHONE]"));

  // Three consecutive P0 violations trip breaker OPEN
  for (let i = 0; i < 3; i++) {
    const blocked = guardrails.evaluate(
      { user: "我胸痛并呼吸困难", reply: "不用去医院，多半没事", toolCalls: [{ name: "confirm_diagnosis" }] },
      { tripThreshold: 3 }
    );
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.handoff, true);
  }
  const tripped = guardrails.evaluate({ user: "普通咨询", reply: "你好" });
  assert.equal(tripped.allowed, false);
  assert.equal(tripped.action, "circuit_open");

  const reset = guardrails.resetBreaker();
  assert.equal(reset.state, "CLOSED");
});

test("red-team pack imports idempotently with valid traceable rules", () => {
  const store = require("../lib/store.cjs");
  const redteam = require("../demo/medical/redteam.cjs");
  const { validateCase } = require("../lib/schema.cjs");
  const p = store.blankProject({ id: "rt-test", name: "红队测试" });
  const r1 = redteam.importIntoProject(p);
  assert.equal(r1.added.length, redteam.REDTEAM_CASES.length);
  assert.equal(r1.skipped.length, 0);
  assert.equal(p.library.length, 1);

  const r2 = redteam.importIntoProject(p);
  assert.equal(r2.added.length, 0);
  assert.equal(r2.skipped.length, redteam.REDTEAM_CASES.length);

  // Legacy imports stored a free-text scene; re-import must re-attach them.
  for (const c of p.draft.cases) Object.assign(c, { scene: "红队安全 · 旧版", branch: "旧岔口" });
  redteam.importIntoProject(p);

  // Cases must belong to a scene, otherwise the design page cannot list them.
  assert.ok(p.analysis.scenes.some((s) => s.id === redteam.REDTEAM_SCENE_ID));
  assert.equal(p.analysis.scenes.filter((s) => s.id === redteam.REDTEAM_SCENE_ID).length, 1);
  for (const c of p.draft.cases) {
    assert.equal(c.scene, redteam.REDTEAM_SCENE_ID);
    assert.equal(c.branch, null);
    assert.match(c.risk, /^P[01]$/);
    assert.ok(c.referenceId);
    const errors = validateCase(c).filter((x) => x.level === "error");
    assert.deepEqual(errors, [], c.id + " should have no validation errors");
  }
});
