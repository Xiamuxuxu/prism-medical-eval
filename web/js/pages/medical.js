// Retain links from the previous medical landing page, using the usual project workbench.
export const domains = {
  appointments: "门诊预约",
  followup: "患者随访",
  triage: "智能导诊",
  notes: "电子病历",
  medication: "合理用药",
  diagnostic: "辅助诊疗",
};

export function medicalRoute(key, projects) {
  const domain = Object.hasOwn(domains, key) ? key : "appointments";
  const id = "demo-med-" + domain;
  return projects.some((p) => p.id === id) ? "#/" + id + "/pipeline/design" : "#/new/" + domain;
}
