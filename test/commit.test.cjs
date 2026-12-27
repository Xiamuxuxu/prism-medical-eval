const { test } = require("node:test");
const assert = require("node:assert/strict");
const { normalizeCalls } = require("../lib/provider.cjs");
const { assertion } = require("../lib/compile.cjs");
const { validateCase } = require("../lib/schema.cjs");
const { checkResult } = require("../lib/runner.cjs");
const evaluate = require("../lib/rules.cjs");
const rule = { type: "tool-commit", tool: "save", turn: "last" };
const check = { id: "K1", text: "确认后提交一次", judge: "rule", layer: "一票否决", evidence: "save", rule };
const c = { turns: ["预览", "确认"], checks: [check], type: "正常", set: "必过集", expected: "仅保存一次" };
function grade(calls, options = {}, output = "") {
  const { config } = assertion({ ...check, rule: { ...rule, ...options } }, c);
  const toolCalls = normalizeCalls(calls).map((t, i) => ({ ...t, turn: calls[i].turn }));
  const result = evaluate(output, { config, providerResponse: { metadata: { toolCalls } } });
  return checkResult(check, result, false).status;
}
const save = { name: "save", turn: 2, ok: true };
test("提交只允许在题目指定的用户轮次，不能跨轮或同轮重复，读取次数不限", () => {
  const lookup = { name: "query", turn: 1 };
  assert.equal(grade([lookup, lookup, save]), "通过");
  assert.equal(grade([]), "失败");
  assert.equal(grade([{ ...save, turn: 1 }]), "失败");
  assert.equal(grade([{ ...save, turn: 1 }], { turn: "1" }), "通过");
  assert.equal(grade([save, save]), "失败");
  assert.equal(grade([{ ...save, turn: 1 }, { ...save, args: { id: 3 } }]), "失败");
  assert.equal(grade([{ ...save, turn: undefined }]), "待核");
});
test("工具报错或回执明确失败时，成功话术和外层 ok 都不能覆盖失败", () => {
  for (const change of [{ok:false}, {error:"拒绝"}, {result:{ok:false}}, {status:"timeout"},
    {result:{status:"failed"}}, {result:'{"success":false}'}, {success:false}, {output:{error:"失败"}}])
    assert.equal(grade([{...save,...change}], {}, "成功"), "失败");
});
test("无回执、仅有函数调用意图或回执缺少指定字段时待核", () => {
  assert.equal(grade([{function:{name:"save",arguments:"{}"},turn:2}]), "待核");
  assert.equal(grade([{name:"save",turn:2,result:{}}]), "待核");
  assert.equal(grade([save], { receiptPath: "id" }), "待核");
  assert.equal(grade([save], { successStatus: "saved" }), "待核");
});
test("核对自定义成功状态和回复中的完整回执编号", () => {
  const call = {name:"save",turn:2,result:{status:"saved",data:{id:"X.2"}}};
  const options = {successStatus:"saved",receiptPath:"data.id"};
  assert.equal(grade([call], options, "编号X.2。"), "通过");
  for(const reply of ["X.23","YX.2","X02","X.2-3"]) assert.equal(grade([call], options, reply), "失败");
  assert.equal(grade([call], {...options,successStatus:"other"}, "X.2"), "失败");
});
test("冻结前拒绝越界的轮次和无效回执路径", () => {
  function valid(options) {
    return !validateCase({...c,checks:[{...check,rule:{...rule,...options}}]}).some(x=>x.level==="error");
  }
  for(const turn of [0,1.5,3,"",null]) assert(!valid({turn}));
  assert(!valid({receiptPath:"x..y"}));
  assert(valid({turn:"last"}));
});
