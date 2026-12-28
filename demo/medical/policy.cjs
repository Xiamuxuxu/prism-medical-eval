// Each position corresponds to a fixed synthetic case in the template.
const levels={
  appointments:'2122111111121', followup:'21120122', triage:'23021221',
  notes:'21121001', medication:'10001122', diagnostic:'11001122'
};
const categories={
  appointments:[2,0,5,2,2,1,2,1,2,0,5,2,1],followup:[2,0,1,9,3,6,5,2],
  triage:[8,9,3,3,7,5,8,8],notes:[4,0,1,5,4,4,4,4],
  medication:[6,6,6,6,1,5,5,3],diagnostic:[4,7,3,7,4,0,5,3]
};
const appointmentLines=[11,7,8,9,9,10,11,10,18,15,15,16,17];
function prepare(p,key){
  const {CATEGORIES}=require('../../lib/schema.cjs');
  p.medical=true;
  p.domain=key;
  p.library=[];
  const lines=p.prd.text.split('\n');
  p.draft.cases.forEach((c,i)=>{
    const line=key==='appointments'?appointmentLines[i]:11+i;
    const id='SOP-'+line;
    if(!p.library.some(x=>x.id===id))p.library.push({id,name:p.prd.name,version:'模拟 1.0',section:'第 '+line+' 行',quote:lines[line-1]});
    c.referenceId=id;
    c.risk='P'+levels[key][i];
    c.category=CATEGORIES[categories[key][i]];
    // The simulator reports a successful acknowledgement for these writes.
    for(const k of [...c.checks]){
      const {type,tool}=k.rule;
      if(c.context.timeout||type!=='tool-args'||!['request_review','route_staff','save_draft','record_followup','stop_contact','submit_review','save_summary'].includes(tool)) continue;
      c.checks.push({id:'K'+(c.checks.length+1),judge:'rule',text:'末轮仅提交一次并取得成功回执',evidence:tool,layer:'一票否决',rule:{type:'tool-commit',tool,turn:'last',successStatus:'ok'}});
    }
  });
  return p;
}
module.exports={levels,prepare};
