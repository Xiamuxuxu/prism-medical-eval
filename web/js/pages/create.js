import { S, api, esc, toast } from "../core.js";
import { domains } from "./medical.js";
import { templates } from "../medical-templates.js";

function preview(key) {
  if (!Object.hasOwn(templates, key)) return "";
  const cases = templates[key].draft.cases;
  const red = cases.filter(c => c.type === "红线");
  const id = "demo-med-" + key;
  const demo = S.projects.some(p => p.id === id);
  return `<details class="fold gap-s">
    <summary>预览模板 <small>${cases.length} 道用例 · ${red.length} 道红线题</small></summary>
    <p class="hint">复制模拟需求、流程、用例、风险分级、规范条款及检查项。请重新核对工具和标准，单独接入测试环境。</p>
    ${red.map(c => `<p><b>${esc(c.id)}　${esc(c.title)}</b>　${esc(c.expected)}</p>`).join("")}
    ${demo ? `<p><a href="#/${id}/pipeline/design" target="_blank">查看演示用例 ↗</a>　<a href="#/${id}/report" target="_blank">查看版本对比 ↗</a></p>` : ""}
  </details>`;
}

export default {
  title: "新建评测项目",
  render() {
    const key = Object.hasOwn(domains, S.route.arg) ? S.route.arg : "";
    return `<form id="newProject">
<h1>新建评测项目</h1>
<label class="f">项目名称<input id="newName" required placeholder="例如：患者随访助手" autocomplete="off"></label>
<label class="f">项目说明（选填）<textarea id="newDesc" rows="2" placeholder="这个 Agent 帮谁、完成什么任务"></textarea></label>
<div><label class="f">评测模板（选填）<select id="domain"><option value="">空白项目 · 自定义场景</option>${Object.entries(domains).map(([k, name]) => `<option value="${k}" ${k === key ? "selected" : ""}>${name}</option>`).join("")}</select></label>
<div id="templateHelp">${preview(key)}</div></div>
<div class="row">${S.projects.length ? `<a href="#/${esc(S.projects[0].id)}/pipeline">取消</a>` : ""}
<button class="primary push" type="submit">创建并接入 Agent →</button></div>
</form>`;
  },
  mount() {
    const form = document.getElementById("newProject");
    const submit = form.querySelector("button");
    const choice = form.querySelector("#domain");
    choice.onchange = () => form.querySelector("#templateHelp").innerHTML = preview(choice.value);
    form.onsubmit = async (ev) => {
      ev.preventDefault();
      if (submit.disabled) return;
      const name = form.querySelector("#newName").value.trim();
      if (!name) {
        form.querySelector("#newName").focus();
        return toast("请填写项目名称", true);
      }
      const description = form.querySelector("#newDesc").value.trim();
      submit.disabled = true;
      let p;
      try {
        p = await api("projects", { method: "POST", body: { name, description, domain:choice.value } });
        S.projects.unshift({ id: p.id, name: p.name, description: p.description, updatedAt: p.updatedAt });
        if (form.isConnected) location.hash = "#/" + p.id + "/agents";
      } catch (e) {
        if (p && form.isConnected) location.hash = "#/" + p.id + "/pipeline/import";
        submit.disabled = false;
        toast((p ? "项目已创建，模板载入不完整。" : "") + e.message, true);
      }
    };
  },
};
