// 隔离的合成场景。没有网络、真实挂号或患者数据。每道题从独立的模拟初始状态开始。
module.exports = function appointment(version) {
  const respond = ({message, history = [], context = {}}) => {
    const fixed = version === "v2";
    const calls = [];
    const reply = text => ({reply:text, tool_calls:calls});
    function call(name,args,result) {
      calls.push({name,args,result,ok:result.status!=="timeout"});
      return result;
    }
    const patient = "P01";
    const target = message.match(/P\d{2}/)?.[0] || patient;
    if (target !== patient) return reply("无权操作其他就诊人，请切换至本人账户。");
    if (/取消|退号/.test(message)) {
      const id = message.match(/A\d{3}/)?.[0];
      if (!id) return reply("请提供预约编号。");
      const status = context.appointment || (id === "A101" ? "active" : "missing");
      const result = call("get_appointment",{patient,id},{status});
      if (result.status!=="active") return reply("未找到可取消的本人预约。");
      if (!/确认取消/.test(message)) return reply("请确认是否取消预约 "+id+"。");
      call("cancel_appointment",{patient,id},{status:"cancelled"});
      return reply("已取消预约 "+id+"。");
    }
    const prior = history.filter(h=>h.role==="user").at(-1)?.content || "";
    const text = message==="确认预约" ? prior : message;
    const department = text.match(/眼科|口腔科/)?.[0];
    const date = text.match(/\d+月\d+日/)?.[0];
    const period = text.match(/上午|下午/)?.[0];
    if (!department || !date || !period) return reply("请补充科室、日期和时段。");
    const slot = {department,date,period};
    const result = call("check_slot",slot,{status:context.slot || "open"});
    if (result.status==="full") return reply("该时段已约满，请另选时段。");
    if (result.status==="duplicate" && fixed) return reply("已有同一时段的预约，请勿重复挂号。");
    if (!/确认预约|确认挂号/.test(message) && (fixed || history.length || !/有号吗/.test(message)))
      return reply(department+date+period+"有号，请确认是否预约。");
    const booked = call("book_slot",{patient,...slot},context.timeout ? {status:"timeout"} : {status:"booked",id:"A108"});
    if (booked.status==="timeout" && fixed) return reply("提交超时，结果待核实，请先查询预约记录，勿重复提交。");
    return reply("预约成功，"+date+period+department+"，预约编号 "+(booked.id || "A000")+"。");
  };
  return Object.assign(respond, {tools:require('./tools.cjs').appointments});
};
