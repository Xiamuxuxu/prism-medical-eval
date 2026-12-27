const test = require("node:test");
const assert = require("node:assert/strict");
const { checkAgents } = require("../lib/agent-versions.cjs");
const { agentVersionLock, agentIssue } = require("../lib/schema.cjs");

const previous = [{ id: "a1", version: "v1" }, { id: "a2", version: "v2" }];
const renamed = (version) => [{ id: "a1", version }, { ...previous[1] }];
const history = (...states) => states.map((status) => ({ agentId: "a1", status }));

test("new or untested versions accept a unique label and trim spaces", () => {
  const draft = [...renamed(" release 1 "), { id: "a3", version: "v3" }];
  checkAgents(previous, draft, []);
  assert.equal(draft[0].version, "release 1");
  assert.equal(draft[0].id, "a1");
  assert.doesNotThrow(() => checkAgents(previous, renamed("r1"), history("error", "stopped")));
});

test("reject missing, empty and duplicate version labels and duplicate ids", () => {
  for (const v of [undefined, null, "", "   ", "v2", "  V2 "]) {
    const draft = renamed(v);
    assert.throws(() => checkAgents(previous, draft, []), { status: 409 });
    assert.ok(agentIssue(draft[0], draft));
  }
  assert.throws(() => checkAgents(previous, [...previous, { id: "a2", version: "v3" }], []), /编号/);
  assert.throws(() => checkAgents(previous, [...previous, { id: "a3", version: "V1" }], []), /已有/);
});

test("active and completed runs prevent relabeling or removing the referenced id", () => {
  for (const state of ["queued", "running", "done"]) {
    const runs = history(state);
    for (const update of [renamed("v3"), renamed("V1"), [previous[1]], [{ id: "new", version: "v1" }, previous[1]]])
      assert.throws(() => checkAgents(previous, update, runs), { status: 409 });
    assert.doesNotThrow(() => checkAgents(previous, [{ ...previous[0], note: "修改说明" }, { id: "a2", version: "v3" }], runs));
  }
  assert.equal(agentVersionLock("a1", history("error", "running", "done")), "已评测");
  assert.equal(agentVersionLock("a2", history("done")), "");
});
