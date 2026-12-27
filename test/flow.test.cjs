const test = require("node:test");
const assert = require("node:assert/strict");
const { cite, analyzePrd, generateCases } = require("../lib/analyze.cjs");

test("a missing, altered or ambiguous quotation cannot verify a rule", () => {
  const lines = ["余额不足时先追问", "阈值为1.5天", "余额不足时先追问"];
  assert.equal(cite(lines, 2, "").inferred, true);
  assert.equal(cite(lines, 2, "阈值为15天").inferred, true);
  assert.equal(cite(lines, 2, "余额不足时先追问").inferred, true);
  assert.equal(cite(lines, 1, "阈值为1.5天").line, 2);
});

test("first flow honors numbered order, resolves branch titles, and uses edits in subsequent requests", async t => {
  process.env.PRISM_TEST_STUB = "offline";
  t.after(() => { delete process.env.PRISM_TEST_STUB; });
  const b = { when:"没说提交", expect:"询问确认", step:9, stepTitle:"提交", type:"该问", line:4, quote:"没有要求提交时先询问确认" };
  const response = { scenes: [{ name:"申请年假", line:1, quote:"申请年假",
    steps:[{title:"提交", line:3, quote:"提交申请"}, {}, {title:"查余额",line:1,quote:"查询余额"}],
    branches:[b, b, {...b,stepTitle:"未知",when:"无权限"}, {...b,expect:"直接提交"}] }] };
  const requests = [];
  t.mock.method(globalThis, "fetch", async (_, opts) => {
    const msgs = JSON.parse(opts.body).messages;
    requests.push(JSON.parse(msgs[1].content));
    const content = JSON.stringify(requests.length === 1 ? response : {cases:[]});
    return {ok:true, json:async () => ({choices:[{message:{content}}]})};
  });
  const project = { prd:{text:"申请年假\n1. 查询余额\n2. 提交申请\n没有要求提交时先询问确认"},
    tools:["get_balance(user)"], analyzer:{model:"stub",baseUrl:"https://example.invalid",keyEnv:"PRISM_TEST_STUB"},
    draft:{cases:[{scene:"S1",title:"年假",turns:["明天请假"]}]} };
  project.analysis = await analyzePrd(project);
  const flow = project.analysis.scenes[0].flow;
  assert.deepEqual(requests[0].tools, ["get_balance"]);
  assert.deepEqual(flow.steps.map(s=>s.title), ["查余额","提交"]);
  assert.equal(flow.steps[0].source.line,2);
  assert.equal(flow.branches.length,1);
  assert.equal(flow.branches[0].step,flow.steps[1].id);
  assert.equal(project.analysis.questions.length,2);
  flow.branches[0].expect = "先汇总信息并询问";
  await generateCases(project,"S1",{}, {branch:"B1",count:2});
  const req = requests[1];
  assert.equal(req.focus.node.expect, "先汇总信息并询问");
  assert.equal(req.branches[0].atStep,2);
  assert.equal(req.references.find(x=>x.node==="B1").line,4);
  assert.deepEqual(req.existingCases,["年假：明天请假"]);
});
