const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'), path=require('node:path');
test('medical bookmarks open the original project pipeline or a new template',async()=>{
  const {domains,medicalRoute}=await import('../web/js/pages/medical.js');
  for(const key of Object.keys(domains)){
    const id='demo-med-'+key;
    assert.equal(medicalRoute(key,[{id}]),'#/'+id+'/pipeline/design');
    assert.equal(medicalRoute(key,[]),'#/new/'+key);
  }
  assert.equal(medicalRoute('constructor',[]),'#/new/appointments');
});
test('医疗版沿用原版样式、默认入口与四步流水线',()=>{
  const html=fs.readFileSync(path.join(__dirname,'../web/index.html'),'utf8');
  assert.match(html,/href="\/style.css"/);
  assert.doesNotMatch(html,/medical\.css/);
  const app=fs.readFileSync(path.join(__dirname,'../web/js/app.js'),'utf8');
  assert.match(app,/S\.projects\[0\]\.id \+ "\/pipeline"/);
  assert.match(app,/overview: \["pipeline"\]/);
  assert.match(app,/el\.value \+ "\/overview"/);
  const side=app.slice(app.indexOf("function side()"), app.indexOf("function top()"));
  assert.deepEqual([...side.matchAll(/link\("(\w+)", "([^"]+)"/g)].map(x=>x[2]),
    ["评测流水线","评测记录","Bad Case 台账","版本与留档","Agent 接入","项目设置"]);
  const pipe=fs.readFileSync(path.join(__dirname,"../web/js/pages/pipeline.js"),"utf8");
  assert.deepEqual(JSON.parse(pipe.match(/const STAGES = (\[[\s\S]*?\]);/)[1].replace(/,\s*\]$/,"]")).map(x=>x[1]),
    ["导入需求","拆解 · 出题 · 出标准","自动评测","报告与回流"]);
  assert.match(pipe,/\/library/);
  const report=fs.readFileSync(path.join(__dirname,"../web/js/pages/report.js"),"utf8");
  assert.match(report,/expertLink\(r,true\)/);
  assert.match(report,/\/portfolio/);
});

const readWeb = file => fs.readFileSync(path.join(__dirname, '../web', file), 'utf8');
test('除评测记录四字标题的最小宽度外，保留原版入口、图标、主题与布局样式', () => {
  const { createHash } = require('node:crypto');
  // 来自原工程工作区。测试不依赖本机其他目录。
  const originals = {
    'index.html': '5e285ad46cfbedfe42aeb9d9efcf1b3e6bd51b8c7be67e14d3e1062f74185333',
    'prism.svg': 'ea8d107c7ad63e04e8190af68508b41acd4934a52bf31f088617c5b8ff4d2874',
    'theme.css': 'c7f9bcc478288b98240c5bfb7dabb678484c7fa279fd3b5d07557fabc6847881',
    'style.css': '945a03433af8d6fd9d2286ed9e1fc7a6840dd3e733b5e26f3aea99e68627678b',
  };
  for (const [file, hash] of Object.entries(originals)) {
    let source = readWeb(file).replace(/\r\n/g, '\n');
    if (file === 'style.css') {
      const titleWidth = '.head > .grow:has(+ #runPick) { min-width: min(100%, 96px); }\n';
      assert.ok(source.includes(titleWidth));
      source = source.replace(titleWidth, '');
    }
    assert.equal(createHash('sha256').update(source).digest('hex'), hash, file);
  }
});

test('保留原版的报告页头、分栏与流程图定位，同时可访问医疗功能', () => {
  const report = readWeb('js/pages/report.js');
  assert.match(report, /<div class="head"><div class="grow"><h1>评测记录<\/h1>[^\n]*<\/div>\s*<select id="runPick">/);
  assert.match(report, /<div class="cards c3 gap">\$\{breakdown\("按评测集"/);
  assert.match(report, /按医疗质控维度/);
  assert.match(report, /按风险等级/);
  assert.match(report, /data-act="downloadReport"/);
  const pipeline = readWeb('js/pages/pipeline.js');
  assert.match(pipeline, /if \(innerWidth <= 1100\) document\.getElementById\("caseCol"\)\?\.scrollIntoView/);
  assert.match(pipeline, /if \(innerWidth <= 1360\) return \(wb\.style\.height = ""\)/);
  assert.match(pipeline, /riskFields\(c,\s*base\)/);
  assert.match(pipeline, /expertLink\(r\)/);
  assert.match(readWeb('js/pages/agents.js'), /<\/p><\/div><button data-act="add">＋ 新增当前 Agent 的版本<\/button><button data-act="toRun">/);
});
