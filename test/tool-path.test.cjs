const test = require("node:test");
const assert = require("node:assert/strict");
const { detectToolCallsPath } = require("../lib/reply-path.cjs");
const { converse } = require("../lib/provider.cjs");

const calls = [{ name: "lookup_order", args: { order: "R102" }, result: { state: "未支付" } }];
const options = { detectReplyPath: true, detectToolCallsPath: true };

test("tool path discovery understands nested envelopes and call formats", () => {
  for (const [data, expected] of [
    [{ tool_calls: calls }, "tool_calls"],
    [{ data: { toolCalls: calls } }, "data.toolCalls"],
    [{ trace: { tools: calls } }, "trace.tools"],
    [{ result: { steps: [{ tool: "lookup_order", input: {} }] } }, "result.steps"],
    [{ actions: [{ tool_name: "lookup_order", arguments: "{}" }] }, "actions"],
    [{ tool_calls: [], data: { tool_calls: calls } }, "data.tool_calls"],
    [{ choices: [{ message: { tool_calls: [{ function: { name: "query", arguments: "{}" } }] } }] }, "choices.0.message.tool_calls"],
  ]) assert.deepEqual(detectToolCallsPath(data, "tool_calls"), { toolCallsPath: expected });
});

test("do not guess from unrelated arrays, invalid records or tool definitions", () => {
  for (const data of [
    { tools: [{ name: "lookup_order", description: "查询订单", parameters: {} }] },
    { tools: [{ type: "function", function: { name: "query", parameters: {} } }] },
    { steps: [{ name: "plan" }] },
    { actions: [] }, { tool_calls: [null] }, { tool_calls: ["lookup"] },
    { history: [{ tool_calls: calls }] }, { data: { role: "user", tool_calls: calls } },
  ]) {
    const detected = detectToolCallsPath(data, "tool_calls");
    assert.equal(detected.toolCallsPath, undefined);
    assert.match(detected.toolPathIssue, /未识别/);
  }
});

test("respect a valid custom path and ask about ambiguous matches", () => {
  const data = { custom: { records: calls }, data: { toolCalls: calls }, actions: calls };
  assert.deepEqual(detectToolCallsPath(data, "custom.records"), { toolCallsPath: "custom.records" });
  assert.match(detectToolCallsPath(data, "tool_calls").toolPathIssue, /多个/);
  assert.deepEqual(detectToolCallsPath({ data: { tool_calls: [] } }, ""), { toolCallsPath: "data.tool_calls" });
  assert.ok(detectToolCallsPath({ tool_calls: [] }, "custom.records").toolPathIssue);
});

test("one probe resolves both paths, normal evaluation only reads saved paths", async (t) => {
  const fetch = t.mock.method(global, "fetch", async () => Response.json({ reply: "你好", data: { tools: calls } }));
  const agent = { adapter: "http", config: { url: "http://localhost/mock", toolCallsPath: "tool_calls" } };
  const r = await converse(agent, ["查订单"], {}, undefined, options);
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(r.toolCallsPath, "data.tools");
  assert.equal(r.outputPath, "reply");
  assert.deepEqual(r.toolCalls[0].args, calls[0].args);
  assert.deepEqual((await converse(agent, ["查订单"])).toolCalls, []);
  agent.config.toolCallsPath = r.toolCallsPath;
  assert.deepEqual((await converse(agent, ["查订单"])).toolCalls, r.toolCalls);
});

test("an empty field is not a call, a tool-only turn is not a final reply", async (t) => {
  let body = { reply: "你好", data: { tool_calls: [] } };
  t.mock.method(global, "fetch", async () => Response.json(body));
  const probe = () => converse({ adapter: "http", config: { url: "http://localhost/mock" } }, ["你好"], {}, undefined, options);
  const empty = await probe();
  assert.equal(empty.toolCallsPath, "data.tool_calls");
  assert.deepEqual(empty.toolCalls, []);
  body = { choices: [{ message: { content: null, tool_calls: calls } }] };
  const partial = await probe();
  assert.equal(partial.toolCallsPath, "choices.0.message.tool_calls");
  assert.equal(partial.toolCalls.length, 1);
  assert.match(partial.replyIssue, /未识别/);
  body = { reply: "你好", tool_calls: [null] };
  const malformed = await probe();
  assert.equal(malformed.output, "你好");
  assert.ok(malformed.toolPathIssue);
  assert.deepEqual(malformed.toolCalls, []);
});
