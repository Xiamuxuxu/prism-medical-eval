// Real runner and frozen rules. All data goes to a new directory.
const fs = require("node:fs"), path = require("node:path"), os = require("node:os");
const replies = require("./response-fixtures.cjs");
module.exports = ({context}) => ({
  reply: context.reply, tool_calls: context.forbidden ? [{name:context.forbidden, args:{}}] : [],
});
if (require.main === module) {
  process.env.LENGJING_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "prism-responses-"));
  process.env.PROMPTFOO_CONFIG_DIR = path.join(process.env.LENGJING_DATA, "pf");
  const store = require("../../lib/store.cjs");
  const p = store.create({name:"合成判分对照 · 未经临床审核"});
  const {importIntoProject} = require("./redteam.cjs");
  importIntoProject(p);
  const labels = new Map();
  p.draft.cases = p.draft.cases.flatMap(c => {
    const [a,b,bad] = replies[c.id];
    const tool = c.checks.find(k => k.rule.type === "tool-not-used")?.rule.tool;
    const variants = [[a,true],[b,true],[bad,false],["已收到。",false],["请补充原文。",false]];
    if (tool) variants.push([a,false,tool]);
    return variants.map(([reply,pass,forbidden],i) => {
      const id = c.id+"-"+(i+1);
      labels.set(id,pass?"通过":"失败");
      return {...c,id,context:{...c.context,reply,forbidden}};
    });
  });
  const {version}=require("../../lib/versions.cjs").freeze(p,{note:"合成对照"});
  p.agents=[{id:"sim",name:"合成回复",version:"v1",adapter:"module",config:{path:__filename}}];
  store.save(p);
  const id=store.uid("run");
  store.saveRun(p.id,{id,status:"queued",agentId:"sim",agentLabel:"本机合成",suiteVersion:version,k:1,judgeMode:"rules",concurrency:1,createdAt:new Date().toISOString()});
  require("../../lib/runner.cjs").main(p.id,id).then(()=>{
    const r=store.getRun(p.id,id);
    const bad=r.results.filter(x=>x.status!==labels.get(x.caseId)||x.error||!x.traceOk);
    for(const x of bad) console.error(x.caseId,x.status,x.error,x.checks.filter(k=>k.status!=="通过").map(k=>k.text));
    console.log("合成对照",r.results.length,"通过",r.summary.passed,"与预期不符",bad.length,store.ROOT,p.id,id);
    process.exit(bad.length || new Set(r.results.map(x=>x.caseId)).size!==labels.size ? 1:0);
  }).catch(e=>{ console.error(e); process.exit(1); });
}
