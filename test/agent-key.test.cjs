const test = require("node:test");
const assert = require("node:assert/strict");
const keys = require("../lib/agent-keys.cjs");
const { converse } = require("../lib/provider.cjs");
const { checkAgents } = require("../lib/agent-versions.cjs");
const agent = { id: "a-test", version: "v1", adapter: "http", config: { url: "http://localhost/mock" } };
const sample = "local-test-value";
const probe = (directKey, a = agent) => converse(a, ["hi"], {}, undefined, { directKey });

test("切换本地模块后，连通测试不再携带之前的网络地址", async t => {
  globalThis.window = { addEventListener() {} };
  t.after(() => { delete globalThis.window; });
  const { endpoint } = await import("../web/js/ui/agent-key.js");
  const config = { url: "http://localhost/mock", baseUrl: "http://localhost/v1", path: "demo/medical/diagnostic-v1.cjs" };
  for (const adapter of ["http", "openai", "module"]) {
    const current = { adapter, config };
    assert.equal(endpoint(current), keys.endpoint(current));
  }
});

test("temporary credentials are project, version and endpoint scoped and clearable", () => {
  keys.set("p", agent, sample);
  assert.ok(keys.get("p", agent));
  assert.equal(keys.get("q", agent), undefined);
  assert.equal(keys.get("p", { ...agent, id: "a-other" }), undefined);
  const moved = { ...agent, config: { url: agent.config.url + "/next" } };
  assert.equal(keys.get("p", moved), undefined);
  keys.prune("p", [agent], [moved]);
  assert.equal(keys.get("p", agent), undefined);
  keys.set("p", agent, sample);
  keys.set("p", agent, "");
  assert.equal(keys.get("p", agent), undefined);
  assert.throws(() => keys.set("p", agent, "Bearer " + sample), /API Key/);
  assert.throws(() => checkAgents([], [{ ...agent, config: { apiKey: sample } }], []), /API Key/);
});

test("optional direct key, env fallback and OpenAI-compatible requests", async t => {
  const original = process.env.PRISM_FIXTURE_KEY;
  process.env.PRISM_FIXTURE_KEY = "fixture-env";
  t.after(() => { if (original === undefined) delete process.env.PRISM_FIXTURE_KEY; else process.env.PRISM_FIXTURE_KEY = original; });
  const seen = [];
  t.mock.method(global, "fetch", async (_, req) => {
    seen.push(req.headers.Authorization);
    assert.ok(!req.body.includes(sample));
    return Response.json({ reply: "ok", choices: [{ message: { content: "ok" } }] });
  });
  const env = { ...agent, config: { ...agent.config, keyEnv: "PRISM_FIXTURE_KEY" } };
  await probe();
  await probe(undefined, env);
  await probe(sample, env);
  await probe(sample, { adapter: "openai", config: { baseUrl: agent.config.url, model: "test" } });
  assert.deepEqual(seen, [undefined, "Bearer fixture-env", "Bearer " + sample, "Bearer " + sample]);
});

test("auth reminders distinguish missing or rejected keys from permissions and unrelated errors", async t => {
  let status = 401, data = { error: "not authorized" };
  t.mock.method(global, "fetch", async () => Response.json(data, { status }));
  await assert.rejects(probe(), { code: "AGENT_AUTH", message: /请填写/ });
  await assert.rejects(probe(sample), { code: "AGENT_AUTH", message: /更换/ });
  status = 403;
  await assert.rejects(probe(sample), { code: "AGENT_AUTH", message: /权限/ });
  status = 200;
  data = { error: { code: "invalid_api_key" } };
  await assert.rejects(probe(sample), { code: "AGENT_AUTH" });
  data = { reply: "API Key required is an error" };
  assert.equal((await probe(sample)).output, data.reply);
  data = { reply: "Bearer " + sample };
  await assert.rejects(probe(sample), e => !e.message.includes(sample) && /停止/.test(e.message));
  status = 500;
  await assert.rejects(probe(sample), e => !e.message.includes(sample) && !e.code && /500/.test(e.message));
});
