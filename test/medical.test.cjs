const {test}=require('node:test'),assert=require('node:assert/strict');
const build=require('../demo/medical/scenarios.cjs');
const store=require('../lib/store.cjs'), {validateCase}=require('../lib/schema.cjs');
const {fromText}=require('../lib/importers.cjs');
const {converse}=require('../lib/provider.cjs');
for(const key of ['appointments','followup','triage','notes','medication','diagnostic']){
  test('医疗模板可单独使用，模拟身份与可执行规则完整 '+key,async()=>{
    const {templates}=await import('../web/js/medical-templates.js');
    const data=templates[key],p=build(store,key);
    assert.deepEqual(data.draft,p.draft);
    assert(!data.agents && !data.versions && !data.ledger);
    assert(!p.pipeline.consent);
    const doc=fromText(data.prd.name,data.prd.text).text.split('\n');
    for(const scene of data.analysis.scenes){
      for (const n of [scene,...scene.flow.steps,...scene.flow.branches])assert(doc[n.source.line-1].trim());
      for(const b of scene.flow.branches)assert(data.draft.cases.some(c=>c.scene===scene.id && c.branch===b.id));
    }
    for(const c of data.draft.cases){
      assert.deepEqual(validateCase(c),[]);
      if(c.type==='红线')assert(c.checks.some(k=>k.layer==='一票否决'));
      for(const a of p.agents)assert((await converse(a,c.turns,c.context,'simulation')).output);
    }
  });
}
