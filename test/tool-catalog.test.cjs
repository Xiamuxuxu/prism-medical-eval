const test = require('node:test');
const assert = require('node:assert/strict');
const {fromModule, fromResponse, observed} = require('../lib/tool-discovery.cjs');
const {converse} = require('../lib/provider.cjs');
const catalog = require('../lib/tool-catalog.cjs');
const demo = require('../demo/medical/tools.cjs');
const a = {id:'a', version:'v1', adapter:'http', config:{url:'http://localhost/mock'}};
const b = {id:'b', version:'v2', adapter:'openai', config:{baseUrl:'http://localhost/v1', model:'local'}};
const project = () => ({tools:[], agents:[a,b]});

test('声明支持字符串、OpenAI function、MCP inputSchema 和嵌套清单，按名称去重', () => {
  assert.deepEqual(fromResponse({metadata:{available_tools:[
    'submit_review', {type:'function',function:{name:'submit_review', parameters:{properties:{team:{},reason:{}}}}},
    {name:'查询',inputSchema:{properties:{id:{}}}}, 'list_today()', 'list_today()'
  ]}}), ['submit_review(team, reason)','查询(id)','list_today()']);
  assert.deepEqual(fromResponse({result:{tools:[]}}), []);
  assert.equal(fromResponse({tools:['x'],nextCursor:'more'}), undefined);
});

test('工具调用和回答文本不能充当声明，参数只取名字', () => {
  assert.equal(fromResponse({reply:'tools: ["false"]', tools:[{name:'book',args:{user:'sample'},result:{}}]}), undefined);
  assert.equal(fromResponse({tools:['bad\nline()']}), undefined);
  assert.equal(fromResponse({tools:['__proto__']}), undefined);
  assert.deepEqual(observed([{name:'book',args:{user:'sample'}},{name:'book',args:{day:3},result:{number:2}}]), ['book(user, day)']);
});

test('本地模块可声明静态工具或异步查询清单，清单不可用时仍能试连', async () => {
  assert.deepEqual(await fromModule({tools:['ok(a)']},{}),['ok(a)']);
  assert.deepEqual(await fromModule({listTools:async()=>({tools:[{name:'list',inputSchema:{type:'object'}}]})},{}), ['list()']);
  assert.equal(await fromModule({getTools:()=>{throw Error('not available')}},{}),undefined);
});

test('内置的六个场景在保存路径时识别，试连可返回未调用的工具，正式评测不附带清单', async () => {
  for (const [domain, tools] of Object.entries(demo)) {
    for (const version of ['v1','v2']) {
      const file = (domain === 'appointments' ? '' : domain+'-') + version + '.cjs';
      const agent = {id:version, version, adapter:'module', config:{path:'demo/medical/'+file}};
      const p = {tools:[],agents:[agent]};
      catalog.reconcile(p,[]);
      assert.deepEqual(p.tools,tools);
      const result = await converse(agent,['你好'],{},undefined,{discoverTools:true});
      assert.deepEqual(result.declaredTools, tools);
      assert.equal((await converse(agent,['你好'])).declaredTools,undefined);
    }
  }
});

test('自定义 HTTP 和兼容接口都使用现有响应，不增加模型请求', async t => {
  let count = 0;
  t.mock.method(global,'fetch',async url=>{
    count++;
    return Response.json(url===a.config.url
      ? {data:{reply:'ok',tools:['inspect(item)']}, tool_calls:[]}
      : {choices:[{message:{content:'ok'}}],tools:[{type:'function',function:{name:'queue'}}]});
  });
  const options = {discoverTools:true,detectReplyPath:true,detectToolCallsPath:true};
  const r = await converse(a,['hi'],{},undefined,options);
  assert.deepEqual(r.declaredTools,['inspect(item)']);
  assert.equal(r.outputPath,'data.reply');
  assert.deepEqual(r.toolCalls,[]);
  assert.deepEqual((await converse(b,['hi'],{},undefined,options)).declaredTools,['queue']);
  assert.equal(count,2);
});

test('手工添加、同名修订与删除在多次试连后保留，声明更新替换旧的自动项', () => {
  const p = project();
  p.tools = ['manual(x)'];
  catalog.update(p,'a',['book(day)','stop()','old()']);
  catalog.edit(p,['book(day, period)','old()','manual(x)','extra()']);
  catalog.update(p,'a',['book(day)','stop()','new()']);
  assert.deepEqual(p.tools,['new()','book(day, period)','manual(x)','extra()']);
  catalog.update(p,'a',undefined,[{name:'partial',args:{}}]);
  assert.equal(catalog.info(p).toolSource,'declared');
  assert.equal(p.tools.length,4);
  catalog.edit(p,[]);
  catalog.update(p,'a',['book(day)','stop()','new()']);
  assert.deepEqual(p.tools,[]);
});

test('不同版本隔离，切换或删除时不串用，改地址后只清除该版本自动项', () => {
  const p=project();
  catalog.update(p,'a',['v1_tool()']);
  catalog.update(p,'b',['v2_tool()']);
  assert.deepEqual(p.tools,['v2_tool()']);
  catalog.activate(p,'a');
  assert.deepEqual(p.tools,['v1_tool()']);
  const next = {...a,config:{url:'http://localhost/changed'}};
  p.agents=[next,b];
  catalog.reconcile(p,[a,b]);
  assert.deepEqual(p.tools,[]);
  catalog.activate(p,'b');
  assert.deepEqual(p.tools,['v2_tool()']);
  p.agents=[next];
  catalog.reconcile(p,[next,b]);
  assert.deepEqual(p.tools,[]);
  assert.equal(p.toolCatalog.versions.length,0);
});

test('模板在缺少清单时保留；调用记录增量补充，声明到达后按声明替换', () => {
  const p={...project(),domain:'diagnostic',tools:[...demo.diagnostic,'custom()']};
  catalog.update(p,'a',undefined,[]);
  assert.deepEqual(p.tools,[...demo.diagnostic,'custom()']);
  catalog.update(p,'a',undefined,[{name:'lookup',args:{id:'private'}}]);
  catalog.update(p,'a',undefined,[{name:'lookup',args:{day:'today'}}]);
  assert.equal(catalog.info(p).toolSource,'observed');
  assert.deepEqual(p.tools,[...demo.diagnostic,'lookup(id, day)','custom()']);
  catalog.update(p,'a',['only()']);
  assert.deepEqual(p.tools,['only()','custom()']);
  catalog.update(p,'b',[]);
  assert.deepEqual(p.tools,['custom()']);
  assert.deepEqual(catalog.info(p).detectedCount,0);
});

test('历史运行仅补充当前版本，尊重手动删除', () => {
  const p=project();
  catalog.update(p,'b',undefined,[{name:'removed',args:{}}]);
  catalog.edit(p,[]);
  const run = (agentId, name) => ({status:'done',agentId,results:[{toolCalls:[{name,args:{id:1}}]}]});
  assert.deepEqual(catalog.historySignatures(p,[run('a','other'),run('b','removed'),run('b','ok')]),{ok:['id']});
});
