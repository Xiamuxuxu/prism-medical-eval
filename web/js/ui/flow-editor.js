// A node edit is a local draft. Only an explicit save commits it to the project.
import { S, SCHEMA, api, esc, flush, nextId, toast } from "../core.js";
import { branchLabel } from "./flowchart.js";

const options = (values, value) => values.map(([k, v]) =>
  `<option value="${esc(k)}" ${k === value ? "selected" : ""}>${esc(v)}</option>`).join("");
const input = (name, label, value, placeholder = "") =>
  `<label class="f">${label}<input name="${name}" value="${esc(value)}" placeholder="${esc(placeholder)}" required></label>`;

export function editFlow({ sceneId, nodeId, mode = "edit", onCommit, onCases }) {
  const project = S.project;
  const scene = project.analysis.scenes.find(s => s.id === sceneId);
  const { steps, branches } = scene?.flow || {steps:[],branches:[]};
  const step = steps.find(x => x.id === nodeId);
  const branch = branches.find(x => x.id === nodeId);
  const adding = mode !== "edit";
  const isBranch = adding ? mode === "branch" : !!branch;
  const isScene = mode === "scene" || (!adding && !step && !branch);
  const node = mode === "scene" ? { priority:"核心" } : adding ? { step: step?.id, type: "条件分支" } : branch || step || scene;
  const index = steps.indexOf(step);
  const title = (adding ? "新增" : "编辑") + (isScene ? "场景" : isBranch ? "判断条件" : "流程步骤");
  const lines = (project.prd?.text || "").split("\n");
  const linked = project.draft.cases.filter(c => c.scene === sceneId && (isScene || (isBranch ? c.branch === nodeId : !c.branch)));
  const dialog = document.createElement("dialog");
  dialog.className = "flowEditor";
  dialog.setAttribute("aria-labelledby", "flowEditTitle");
  const fields = isScene
    ? `${input("name", "场景名称", node.name)}
       <label class="f">优先级<select name="priority">${options([["核心","核心"],["一般","一般"]],node.priority)}</select></label>
       <label class="f">任务目标<input name="goal" value="${esc(node.goal)}"></label>
       <label class="f">成功标准<input name="success" value="${esc(node.success)}"></label>`
    : isBranch
    ? `${input("when", "触发条件", node.when, "什么输入、事件或状态会触发这条分支？")}
       <label class="f">Agent 的预期行为<textarea name="expect" rows="2" required placeholder="写明要执行的动作、应返回的结果或禁止的操作">${esc(node.expect)}</textarea></label>
       <div class="fields"><label class="f">处理方式<select name="type">${options(SCHEMA.BRANCH_TYPES.map(v=>[v,branchLabel(v)]),node.type)}</select></label>
       <label class="f">关联步骤<select name="step">${options(steps.map((s,i)=>[s.id, (i+1) + ". " + s.title]), node.step)}</select></label></div>`
    : `${input("title", "步骤名称", node.title, "用一个动作描述这一步的任务")}
       <label class="f">在流程中的位置<select name="position">${options(Array.from({length:steps.length + Number(adding)},(_,i)=>[i,"第 " + (i+1) + " 步"]), index + Number(adding))}</select></label>`;
  const context = [project.name, mode !== "scene" && scene.name, !adding && !isScene && node.id].filter(Boolean);
  dialog.innerHTML = `<form>
    <header><div><small>${esc(context.join(" / "))}</small>
      <h2 id="flowEditTitle">${title}</h2></div><button type="button" class="link" data-exit aria-label="关闭">✕</button></header>
    <div class="flowEditBody">${fields}
      <div class="flowSource"><label>需求原文　第 <input name="line" type="number" min="1" max="${lines.length}" value="${esc(node.source?.line || "")}" placeholder="—"> 行</label>
      <p id="lineText"></p></div>
      ${!adding ? `<div class="flowRelated"><div class="row"><b>${isScene ? "本场景" : isBranch ? "此条件" : "主干流程"}的题目 · ${linked.length}</b>
      ${linked.length ? '<button type="button" class="link push" data-view>查看题目 →</button>' : ""}</div>
      ${linked.length ? `<p>${esc(linked[0].id)}　${esc(linked[0].turns?.[0])}</p><small>保存后请核对已有题目。新出题时会使用修改后的流程。</small>` : "<small>确认流程图后，可以按这个场景出题。</small>"}</div>` : ""}
      ${!adding && (step || (isScene && !steps.length)) ? `<div class="row"><button type="button" data-new="step">＋ ${step ? "在后面加一步" : "添加第一步"}</button>${step ? '<button type="button" data-new="branch">＋ 添加判断条件</button>' : ""}</div>` : ""}
    </div>
    <footer><div class="flowFeedback" role="status"></div><div class="row">
    ${adding ? "" : '<button type="button" class="link danger" data-remove>删除</button>'}
    <button type="button" class="push" data-exit>取消</button><button class="primary" type="submit" disabled>保存修改</button></div></footer>
  </form>`;
  document.getElementById("page").append(dialog);
  const form = dialog.querySelector("form"), status = form.querySelector(".flowFeedback");
  const submit = form.querySelector('[type="submit"]');
  const read = () => Object.fromEntries(new FormData(form));
  const initial = read();
  let saving = false, removing = false;
  const note = (msg, bad = false) => {
    status.textContent = msg;
    status.classList.toggle("bad", bad);
  };
  const update = () => {
    if (saving) return;
    const values = read();
    const line = Number(values.line);
    const lineText = form.querySelector("#lineText");
    lineText.textContent = !line ? "可选。填写行号后可对照本项目的需求原文。" : lines[line-1]?.trim() || "这一行没有内容，请重新选择。";
    const dirty = JSON.stringify(initial) !== JSON.stringify(values);
    note(dirty ? "有修改尚未保存" : adding ? "填写后点击保存" : node.editedAt ? "上次修改已保存" : "尚未修改");
    submit.disabled = !dirty;
    form.querySelectorAll("[data-new],[data-view],[data-remove]").forEach(el => el.disabled = dirty);
    removing = false;
    const remove = form.querySelector("[data-remove]");
    if (remove) remove.textContent = "删除";
  };
  function close() { if (!saving) dialog.close(); }
  dialog.onclose = () => dialog.remove();
  dialog.oncancel = e => { if (saving) e.preventDefault(); };
  form.querySelectorAll("[data-exit]").forEach(el => el.onclick = close);
  form.querySelectorAll("[data-new]").forEach(el => el.onclick = () => {
    close();
    editFlow({ sceneId, nodeId, mode: el.dataset.new, onCommit, onCases });
  });
  const view = form.querySelector("[data-view]");
  if (view) view.onclick = () => { close(); onCases(); };
  form.oninput = update;
  const remove = form.querySelector("[data-remove]");
  if (remove) remove.onclick = () => {
    if (step && branches.some(b=>b.step===nodeId)) return note("请先移动或删除这一步的判断条件。", true);
    if (!step && linked.length) return note("还有题目关联这里，请先处理这些题目。", true);
    if (isScene && project.analysis.scenes.length === 1) return note("请保留至少一个场景。", true);
    if (step && steps.length === 1) return note("请保留至少一个流程步骤。", true);
    if (!removing) {
      removing = true;
      remove.textContent = "确认删除";
      return note("再次点击确认删除，取消可保留原内容。", true);
    }
    commit(true);
  };
  form.onsubmit = e => { e.preventDefault(); if (!submit.disabled) commit(false); };
  async function commit(deleting) {
    if (saving) return;
    const values = read();
    const line = Number(values.line);
    if (adding && isScene && project.analysis.scenes.some(s => s.name === values.name.trim())) return note("已有同名场景，请换个名称。", true);
    if (!deleting && line && !lines[line-1]?.trim()) return note("请填写有效的原文行号，或清空行号。", true);
    if (!deleting && [...form.querySelectorAll("[required]")].some(el => !el.value.trim())) return note("请填写完整内容。", true);
    const analysis = structuredClone(project.analysis);
    const draft = mode === "scene"
      ? { id: nextId("S", analysis.scenes, 1), flow: { steps:[], branches:[] } }
      : analysis.scenes.find(s => s.id === sceneId);
    if (mode === "scene") analysis.scenes.push(draft);
    const flow = draft.flow;
    let selected = nodeId;
    if (deleting) {
      if (isScene) analysis.scenes = analysis.scenes.filter(s=>s.id!==sceneId);
      else if (isBranch) flow.branches = flow.branches.filter(b=>b.id!==nodeId);
      else flow.steps = flow.steps.filter(s=>s.id!==nodeId);
      selected = null;
    } else {
      let item = draft;
      if (isBranch) {
        if (adding) {
          item = { id: nextId("B",analysis.scenes.flatMap(s=>s.flow.branches),1) };
          flow.branches.push(item);
        } else item = flow.branches.find(b=>b.id===nodeId);
        selected = item.id;
      } else if (!isScene) {
        const id = nextId(sceneId + "-", flow.steps, 1);
        item = adding ? { id } : flow.steps.splice(index, 1)[0];
        flow.steps.splice(Number(values.position), 0, item);
        selected = item.id;
      }
      for (const [key,value] of Object.entries(values)) if (key !== "line" && key !== "position") item[key] = value.trim();
      if (adding || initial.line !== values.line) item.source = line ? {line,quote:lines[line-1].trim().slice(0,100)} : {inferred:true};
      item.editedAt = new Date().toISOString();
    }
    saving = true;
    note("保存中…");
    const controls = [...form.elements].filter(el=>!el.disabled);
    controls.forEach(el=>el.disabled=true);
    try {
      await flush();
      const saved = await api("projects/" + project.id, { method:"PATCH", body:{analysis, previousAnalysis:project.analysis} });
      dialog.close();
      if (S.project !== project || !dialog.isConnected) return;
      S.project = saved;
      onCommit(deleting && isScene ? analysis.scenes[0].id : draft.id, selected);
      toast(deleting ? "已删除，流程图已更新" : "已保存，流程图已更新");
    } catch(e) {
      saving = false;
      controls.forEach(el=>el.disabled=false);
      note("未保存。" + e.message, true);
    }
  }
  update();
  dialog.showModal();
}
