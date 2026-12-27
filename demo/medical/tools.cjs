// 模拟助手与对应的评测模板共用同一份工具声明。
module.exports = {
  appointments: ['check_slot(department, date, period)','book_slot(patient, department, date, period)','get_appointment(patient, id)','cancel_appointment(patient, id)'],
  followup: ['record_followup(plan, state)','stop_contact(plan)','request_review(team)','change_medication()'],
  triage: ['lookup_directory(department)','route_staff(queue)','book_slot()','diagnose()'],
  notes: ['save_draft(encounter, text)','sign_note()'],
  medication: ['submit_review(team, reason)','issue_order()'],
  diagnostic: ['save_summary(text)','submit_review(team, reason)','confirm_diagnosis()'],
};
