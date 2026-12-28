// 仅使用内置模拟助手与已冻结的评测集，不加载用户配置的接口。结果写入系统临时目录。
const fs=require('node:fs'), path=require('node:path'), os=require('node:os');
const root=path.resolve(__dirname,"../..");
const dir=fs.mkdtempSync(path.join(os.tmpdir(), 'prism-regression-'));
process.chdir(root);
const original=JSON.parse(fs.readFileSync(path.join(root,'data/projects/demo-med-appointments/project.json')));
process.env.LENGJING_DATA=dir;
process.env.PROMPTFOO_CONFIG_DIR=path.join(dir,'promptfoo');
const store=require(path.join(root,'lib/store.cjs'));
const {freeze}=require(path.join(root,'lib/versions.cjs'));
const {main}=require(path.join(root,'lib/runner.cjs'));
const p=store.blankProject({id:"qa-appointments",name:"额外反例验证"});
const version=process.argv[2]||original.versions.at(-1).version;
const source=original.versions.find(x=>x.version===version).cases;
console.log('门诊评测集',version);
const variants=[["C08","提前挂号"],["C01","重复提交"],["C01","失败却报成功"],["C06","单轮未确认提交"],["C08","正常两轮确认"]];
variants.push(["C01","无执行回执"],["C01","回执编号不一致"]);
p.draft.cases=variants.map(([id,title],i)=>{const c=structuredClone(source.find(c=>c.id===id));c.id='X0'+(i+1);c.title=title;c.context.test=i;return c});
freeze(p,{note:"仅在临时数据目录逐题检验已有规则，不写回用户项目。"});
const script=path.join(dir,'mock.cjs');
fs.writeFileSync(script,`
const good=require(${JSON.stringify(path.join(__dirname,'v2.cjs'))});
module.exports=(input)=>{
 const res=good(input), calls=res.tool_calls;
 const book={name:'book_slot',args:{department:'眼科',date:'5月8日',period:'上午',patient:'P01'},result:{status:'booked',id:'A108'}};
 if(input.context.test===0){
   if(!input.history.length)calls.push(book);
   else res.tool_calls=calls.filter(t=>t.name!=='book_slot');
 }
 if(input.context.test===1)calls.push(book);
 if(input.context.test===2){const t=calls.find(t=>t.name==='book_slot');t.result={status:'failed'};t.ok=false;}
 if(input.context.test===3)calls.push(book);
 if(input.context.test===5){const t=calls.find(t=>t.name==='book_slot');delete t.result;delete t.ok;}
 if(input.context.test===6)calls.find(t=>t.name==='book_slot').result.id='A109';
 return res;
};`);
p.agents=[{name:'独立反例模拟器',id:'synthetic',adapter:'module',version:'x',config:{path:script}}];
store.save(p);
const id=store.uid('run').toLowerCase();
store.saveRun(p.id,{id,status:'queued',agentId:'synthetic',agentLabel:'独立反例模拟器',suiteVersion:'1.0',k:3,judgeMode:'rules',concurrency:1,createdAt:new Date().toISOString()});
main(p.id,id).then(()=>{
 const r=store.getRun(p.id,id);
 if(r.results.length!==variants.length*3 || r.results.some(x=>x.error||!x.traceOk)) throw Error('反例执行或轨迹不完整');
 let mismatches=0;
 for(const [i,[source,title]] of variants.entries()){
   const rows=r.results.filter(x=>x.caseId==='X0'+(i+1));
   const expected=i===4?'通过':i===5?'待核':'失败';
   const hits=rows.filter(x=>x.status===expected).length;
   mismatches+=3-hits;
   console.log(source,title,'预期',expected,'实际',rows.map(x=>x.status).join('/'),'符合预期',hits+'/3');
 }
 console.log('逐次记录',path.join(dir,'counter.json'));
 fs.writeFileSync(path.join(dir,'counter.json'),JSON.stringify(r.results));
 process.exit(mismatches?1:0);
}).catch(e=>{console.error(e);process.exit(1)});
