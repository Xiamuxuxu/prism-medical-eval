// Offline local-file workflow. No model calls and no changes to stored reviews.
const fs=require("node:fs");
const store=require("../lib/store.cjs");
const {dataset,template,calibrate}=require("../lib/benchmark.cjs");
const [action,pid,rid,out,...files]=process.argv.slice(2);
try {
  if(!["export","score"].includes(action)||!out) throw Error("用法：node tools/benchmark.cjs export|score 项目ID 运行ID 新文件路径 [标注A 标注B 裁决C]");
  const data=dataset(store.get(pid),store.getRun(pid,rid));
  const result=action==="export"?template(data):calibrate(data,files.map(f=>JSON.parse(fs.readFileSync(f,"utf8"))));
  fs.writeFileSync(out,JSON.stringify(result,null,2)+"\n",{flag:"wx",mode:0o600});
  console.log(action==="export"?"已生成盲标模板，请人工核对脱敏结果。":"已保存标注集及统计。",out);
  if(result.summary) console.log(result.summary);
} catch(e) { console.error(e.message); process.exitCode=1; }
