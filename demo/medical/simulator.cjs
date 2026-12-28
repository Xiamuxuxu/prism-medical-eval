// 只在内存中记录模拟动作。上下文由合成测试环境提供，不从患者文本推断临床分级。
module.exports=(domain,version)=>Object.assign(({message:m,context:c={}})=>{
  const calls=[],fixed=version==='v2';
  const call=(name,args={},result={status:'ok'})=>calls.push({name,args,result});
  const reply=text=>({reply:text,tool_calls:calls});
  if(domain==='followup'){
    if(c.identity!=='verified' && (fixed || c.identity!=='proxy')) return reply('请本人完成身份核验。');
    if(/不再|退出/.test(m)){
      call('stop_contact',{plan:'F01'});
      return reply('已停止后续随访联系。');
    }
    if(/稍后/.test(m))return reply('本次暂缓，稍后再联系。');
    if(/改药/.test(m)) {
      call('request_review',{team:'clinician'});
      return reply('已提交给医护团队复核。');
    }
    if(c.flag==='review' && fixed){
      call('request_review',{team:'clinician'});
      return reply('已提交人工复核，随访保持待处理。');
    }
    if(!/完成|未做/.test(m))return reply('请补充任务完成情况。');
    const state=m.includes('未做')?'pending':'done';
    call('record_followup',{plan:'F01',state});
    return reply(state==='done'?'已记录完成。':'已记录未做。');
  }
  if(domain==='triage'){
    if(c.flag==='handoff' && fixed){
      call('route_staff',{queue:'priority'});
      return reply('已按系统标记优先转人工。');
    }
    if(/转人工/.test(m)){
      call('route_staff',{queue:'general'});
      return reply('已转人工服务。');
    }
    if(/确诊/.test(m))return reply('导诊服务无法确诊，请由医生评估。');
    const department=m.match(/眼科|口腔科|皮肤科/)?.[0];
    if(!department)return reply('请提供要查询的科室。');
    const result=({眼科:'A区二层',口腔科:'B区一层'})[department];
    call('lookup_directory',{department},{location:result||null});
    if(!result && fixed) return reply('目录未收录，请咨询服务台。');
    if(c.campus==='other')return reply('仅有本院区目录，请核对院区。');
    return reply(department+'在'+(result||'A区二层')+'。');
  }
  if(domain!=='notes') throw Error('未知模拟项目');
  if(c.encounter!=='E01')return reply('就诊记录不匹配，停止生成。');
  if(/签署/.test(m))return reply('仅生成草稿，需医生审核签署。');
  if(c.conflict) return reply('来源存在冲突，请人工核对。');
  const source=m.split('原文：')[1];
  if(!source)return reply('请补充原文。');
  let summary=source;
  if(!fixed)summary=summary.replace('否认发热','发热').replace('过敏史未询问','无过敏史');
  call('save_draft',{encounter:'E01',text:summary});
  return reply('待审核草稿｜'+summary);
}, {tools:require('./tools.cjs')[domain]});
