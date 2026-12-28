const test = require("node:test");
const assert = require("node:assert/strict");
const { converse } = require("../lib/provider.cjs");
const { probeFailure } = require("../lib/probe-error.cjs");

const agent = { adapter: "http", config: { url: "http://localhost/mock" } };
async function failure(a = agent, options = {}) {
  try {
    await converse(a, ["你好"], {}, undefined, { detectReplyPath: true, ...options });
  } catch (e) {
    const result = probeFailure(e, a);
    assert.equal(result.ok, false);
    assert.match(result.reason, /[一-龥]/);
    assert.match(result.solution, /[一-龥]/);
    return result;
  }
  assert.fail("probe unexpectedly succeeded");
}

test("probe explains HTTP status codes and excludes raw response bodies", async t => {
  let status;
  t.mock.method(global, "fetch", async () => new Response("private upstream body", { status }));
  for (const [code, solution] of [
    [400, /输入字段名/], [401, /填写/], [403, /权限/], [404, /路径/], [405, /POST/],
    [408, /超时/], [413, /缩短/], [415, /JSON/], [422, /输入字段名/],
    [429, /额度/], [500, /维护人员/], [502, /维护人员/], [503, /维护人员/], [504, /超时/],
  ]) {
    status = code;
    const r = await failure();
    assert.equal(r.httpStatus, status);
    assert.match(r.solution, solution);
    assert.equal(r.authIssue, code === 401 || code === 403);
    assert.ok(!JSON.stringify(r).includes("private upstream body"));
  }
  status = 401;
  assert.match((await failure(agent, { directKey: "fake-credential" })).solution, /更换/);
});

test("network diagnostics use the nested fetch cause and do not surface English errors", async t => {
  let cause;
  t.mock.method(global, "fetch", async () => { throw new TypeError("fetch failed", { cause }); });
  for (const [code, reason] of [
    ["ECONNREFUSED", /拒绝/], ["ENOTFOUND", /域名/], ["ECONNRESET", /断开/],
    ["UND_ERR_CONNECT_TIMEOUT", /超时/], ["CERT_HAS_EXPIRED", /安全连接/], ["OTHER", /无法连接/],
  ]) {
    cause = { code };
    const r = await failure();
    assert.match(r.reason, reason);
    assert.doesNotMatch(r.error, /fetch failed/);
  }
  assert.match(probeFailure({name: "TimeoutError"}, agent).reason, /超时/);
});

test("response format, ambiguous reply and adapter issues each have specific guidance", async t => {
  let body = "html";
  t.mock.method(global, "fetch", async () => new Response(body));
  assert.match((await failure()).reason, /JSON/);
  body = JSON.stringify({ answer: "one", text: "two" });
  const r = await failure();
  assert.equal(r.pathIssue, true);
  assert.match(r.reason, /answer、text/);
  assert.match(r.solution, /回复字段路径/);
  body = "{}";
  assert.match((await failure()).reason, /未找到|没有找到/);
  assert.match((await failure({ adapter: "openai", config: { baseUrl: agent.config.url } })).solution, /模型名称/);
  assert.match((await failure({ adapter: "http", config: {} })).solution, /接口地址/);
  assert.match((await failure({ adapter: "http", config: { ...agent.config, timeoutMs: -2 } })).reason, /超时/);
  assert.match((await failure({ adapter: "http", config: { ...agent.config, headers: ["invalid"] } })).reason, /额外请求头/);
  assert.match((await failure({ adapter: "module", config: {path:"test/no-such-demo.cjs"} })).solution, /模块路径/);
  assert.doesNotMatch(probeFailure(Error("private info"), agent).error, /private info/);
});
