const test = require("node:test");
const assert = require("node:assert/strict");
const { demoProject } = require("./fixtures/seed.cjs");

// core.js installs a beforeunload listener when the browser UI loads.
globalThis.window = { addEventListener() {} };
const ui = import("../web/js/ui/case-basis.js").finally(() => { delete globalThis.window; });

test("case evidence follows each selected question and reflects edits without rewriting it", async () => {
  const { caseBasis } = await ui;
  const p = structuredClone(demoProject());
  const scene = p.analysis.scenes[0];
  const before = structuredClone(p.draft);
  const basis = id => caseBasis(p.draft.cases.find(c => c.id === id), scene, p.prd, false);
  assert.match(basis("C01"), /正常流程/);
  assert.match(basis("C03"), /需求第 21 行/);
  assert.match(basis("C08"), /需求第 23 行/);
  assert.match(basis("C08"), /用户没有明确要求提交时/);
  assert.match(basis("C08"), /data-id="B4"/);
  const b = scene.flow.branches.find(b => b.id === "B4");
  Object.assign(b, { when: "未明确要求提交", editedAt: "2026-12-26" });
  assert.match(basis("C08"), /未明确要求提交/);
  assert.match(basis("C08"), /请核对这道题/);
  assert.deepEqual(p.draft, before);
});

test("case evidence never substitutes a missing branch or cites a replaced document", async () => {
  const { caseBasis } = await ui;
  const scene = { flow: { steps: [], branches: [{ id: "B1", when: "<test>", source: { line: 1 } }] } };
  const basis = (branch, stale) => caseBasis({ branch }, scene, { text: "新文档" }, stale);
  assert.match(basis("B2", false), /已不存在/);
  assert.doesNotMatch(basis("B1", true), /新文档|<test>/);
  scene.flow.branches[0].source.inferred = true;
  assert.match(basis("B1", false), /待核对/);
  assert.doesNotMatch(basis("B1", false), /新文档/);
});
