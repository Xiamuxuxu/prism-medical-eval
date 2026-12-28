const test = require("node:test");
const assert = require("node:assert/strict");
const { detectUsagePath, pick, readUsage } = require("../lib/reply-path.cjs");
const { converse } = require("../lib/provider.cjs");

const options = { detectReplyPath: true, detectToolCallsPath: true, detectUsagePath: true };
const usage = { prompt_tokens: 100, completion_tokens: 30 };
test("usage discovery supports common paths and the same counter formats as evaluation", () => {
  for (const [json, expected] of [
    [{ usage }, "usage"],
    [{ token_usage: { input_tokens: 100, output_tokens: 30 } }, "token_usage"],
    [{ data: { usage } }, "data.usage"],
    [{ metrics: { tokens: { input: 100, output: 30 } } }, "metrics.tokens"],
    [{ result: { tokenUsage: { promptTokens: "100", completionTokens: 30 } } }, "result.tokenUsage"],
    [{ usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 30 } }, "usageMetadata"],
    [{ metadata: { inputTokens: 100, outputTokens: 30 } }, "metadata"],
  ]) {
    const { usagePath } = detectUsagePath(json, "usage");
    assert.equal(usagePath, expected);
    assert.deepEqual(readUsage(pick(json, usagePath)), { prompt: 100, completion: 30, total: 130 });
  }
});

test("unknown usage, reported zero and incomplete counters are distinct", () => {
  for (const bad of [null, false, -1, 3.5, "", "NaN", [], {}, "12 tokens"]) {
    assert.ok(detectUsagePath({ usage: { total_tokens: bad } }, "usage").usagePathIssue);
  }
  for (const data of [{ metrics: { total: 5 } }, { tool_calls: [{ result: { usage } }] },
    { history: [{ usage }] }, { data: { role: "user", usage } }, { usage: {} }])
    assert.ok(detectUsagePath(data).usagePathIssue);
  assert.deepEqual(readUsage({ total_tokens: 0 }), { total: 0 });
  assert.deepEqual(readUsage({ output_tokens: 13 }), { completion: 13 });
  assert.deepEqual(readUsage({ ...usage, total_tokens: 150 }), { prompt: 100, completion: 30, total: 150 });
});

test("prefer configured path and preserve original config on ambiguity", () => {
  const data = { data: { usage }, metrics: { tokens: usage }, custom: { billing: usage } };
  assert.equal(detectUsagePath(data, "custom.billing").usagePath, "custom.billing");
  const ambiguous = detectUsagePath(data, "old.usage");
  assert.equal(ambiguous.usagePath, undefined);
  assert.match(ambiguous.usagePathIssue, /多组/);
});

test("one probe discovers three paths, subsequent evaluation uses the saved usage path", async (t) => {
  let body = { data: { answer: "好", tool_calls: [], usage } };
  const fetch = t.mock.method(global, "fetch", async () => Response.json(body));
  const agent = { adapter: "http", config: { url: "http://localhost/mock" } };
  const probe = () => converse(agent, ["你好"], {}, undefined, options);
  const r = await probe();
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(r.outputPath, "data.answer");
  assert.equal(r.toolCallsPath, "data.tool_calls");
  assert.equal(r.usagePath, "data.usage");
  assert.equal(r.usage.total, 130);
  agent.config.outputPath = r.outputPath;
  assert.equal((await converse(agent, ["你好"])).usage.total, 0);
  agent.config.usagePath = r.usagePath;
  assert.equal((await converse(agent, ["你好", "再见"])).usage.total, 260);
  body = { reply: "已收到", tool_calls: [{ name: "lookup_order" }] };
  const missing = await probe();
  assert.equal(missing.output, "已收到");
  assert.equal(missing.toolCalls.length, 1);
  assert.deepEqual(missing.usage, {});
  assert.ok(missing.usagePathIssue);
  body = { usage: { total_tokens: 0 } };
  const partial = await probe();
  assert.ok(partial.replyIssue);
  assert.equal(partial.usagePath, "usage");
  assert.deepEqual(partial.usage, { total: 0 });
});
