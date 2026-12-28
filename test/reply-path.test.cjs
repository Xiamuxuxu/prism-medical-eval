const test = require("node:test");
const assert = require("node:assert/strict");
const { detectReplyPath, pick } = require("../lib/reply-path.cjs");
const { converse } = require("../lib/provider.cjs");

test("reply detection reads common envelopes using the evaluation path syntax", () => {
  for (const [json, path] of [
    [{ reply: "你好" }, "reply"],
    [{ answer: "你好" }, "answer"],
    [{ message: "成功", data: { answer: "你好" } }, "data.answer"],
    [{ result: { content: "你好" } }, "result.content"],
    [{ message: { content: "你好" } }, "message.content"],
    [{ output: [{ content: [{ text: "你好" }] }] }, "output.0.content.0.text"],
    [{ choices: [{ message: { content: "你好" } }] }, "choices.0.message.content"],
  ]) {
    assert.equal(detectReplyPath(json, "reply"), path);
    assert.equal(pick(json, path), "你好");
  }
});

test("preserve a valid custom path and refuse ambiguous or missing replies", () => {
  assert.equal(detectReplyPath({ answer: "A", custom: { value: "B" } }, "custom.value"), "custom.value");
  assert.throws(() => detectReplyPath({ answer: "A", text: "B" }, "reply"), /多个/);
  for (const json of [
    { reply: "  ", id: "42", tool_calls: [{ result: { text: "A" } }] },
    { message: "success", usage: { text: "X" } },
    { error: "failed", message: "no" },
    { data: { role: "user", content: "question" } },
  ]) assert.throws(() => detectReplyPath(json, "reply"), /未识别/);
});

test("only the probe discovers paths and it sends one request", async (t) => {
  const fetch = t.mock.method(global, "fetch", async () => Response.json({
    data: { answer: "已收到" }, tool_calls: [{ name: "lookup" }], usage: { total_tokens: 12 },
  }));
  const agent = { adapter: "http", config: { url: "http://localhost/mock", outputPath: "reply" } };
  const probe = await converse(agent, ["你好"], {}, undefined, { detectReplyPath: true });
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(probe.outputPath, "data.answer");
  assert.equal(probe.output, "已收到");
  assert.equal(probe.toolCalls[0].name, "lookup");
  assert.equal(probe.usage.total, 12);
  await assert.rejects(converse(agent, ["你好"]), /没有找到回复/);
  agent.config.outputPath = probe.outputPath;
  assert.equal((await converse(agent, ["你好"])).output, "已收到");
});
