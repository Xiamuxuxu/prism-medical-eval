import { esc } from "../core.js";

// "看全部" can contain several different branches. Always follow the case itself.
export function caseBasis(c, scene, prd, stale) {
  const branch = c.branch && scene?.flow.branches.find(b => b.id === c.branch);
  if (!scene || (c.branch && !branch))
    return '<p class="warn">这道题关联的流程已不存在，请核对题目。</p>';
  const node = branch || scene;
  const step = branch && scene.flow.steps.find(t => t.id === branch.step);
  const line = Number(node.source?.line);
  const text = !stale && !node.source?.inferred && Number.isInteger(line) && line > 0
    ? prd?.text?.split("\n")[line - 1]?.trim() : "";
  const label = text ? "需求第 " + line + " 行" : "待核对";
  const path = branch
    ? `<b>${esc(step?.title || "未关联步骤")}</b>　遇到「${esc(branch.when || "条件未填写")}」时，Agent 应当${esc(branch.expect || "（处理方式未填写）")}。`
    : `<b>正常流程</b>　${scene.flow.steps.map(t => esc(t.title)).join(" → ")}`;
  const changed = node.editedAt || (branch ? step?.editedAt : scene.flow.steps.some(t => t.editedAt));
  return `<details class="fold caseBasis">
    <summary>这道题考什么？<small class="mut">${esc(branch?.id || "主干")} · ${label}</small></summary>
    <p>${text ? esc(text) : `<span class="warn">${stale ? "需求文档已更换，原行号可能已经失效。" : "没有可核对的原文，请先确认流程。"}</span>`}</p>
    <p>${path}</p>
    ${changed ? '<p class="warn">流程改过，请核对这道题的预期行为和评测标准。</p>' : ""}
    <p class="mut">AI 出题时会把需求和流程写成用户可能说的话，参考测试数据和工具清单，并避开已有题目。</p>
    <button type="button" class="link" data-act="editFlow" data-id="${esc(branch?.id || "")}">${branch ? "编辑这条判断条件" : "编辑场景目标"}</button>
  </details>`;
}
