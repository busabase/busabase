import type { FieldType } from "busabase-contract/types";

const labelByFieldType: Record<FieldType, string> = {
  ai_summary: "AI summary",
  ai_tags: "AI tags",
  appUser: "App user",
  attachment: "Attachment",
  auto_number: "Auto number",
  checkbox: "Checkbox",
  code: "Code",
  created_by: "Created by",
  created_time: "Created time",
  date: "Date",
  drive: "Drive",
  email: "Email",
  embed: "Embed",
  formula: "Formula",
  html: "HTML",
  json: "JSON",
  longtext: "Long text",
  lookup: "Lookup",
  markdown: "Markdown",
  member: "Member",
  multiselect: "Multi-select",
  number: "Number",
  phone: "Phone",
  relation: "Relation",
  select: "Select",
  skill: "Skill",
  text: "Text",
  updated_by: "Updated by",
  updated_time: "Updated time",
  url: "URL",
  whiteboard: "Whiteboard",
  yaml: "YAML",
};

export const getFieldTypeLabel = (type: FieldType | string) =>
  labelByFieldType[type as FieldType] ?? type;
