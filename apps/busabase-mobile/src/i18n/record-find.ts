// Find inside the open view. Same wording as busabase-core's `record-find` copy.

export const recordFindEn = {
  label: "Find records in this view",
  placeholder: "Find records…",
  field: "Find in field",
  visibleFields: "Visible fields",
  inField: "In:",
  clear: "Clear find",
  searching: "Finding records…",
  empty: "No matching records in this view.",
  hidden: "Not shown in this view",
  hiddenHint: "Searches the fields shown in this view. To search a hidden field, pick it here.",
  relationTitle: "The linked record's primary field cannot be searched yet. Choose another field.",
  unsupported: "Not supported for find",
  removed: "Choose a field again",
};

export const recordFindZhCN: { [Key in keyof typeof recordFindEn]: string } = {
  label: "在当前视图查找记录",
  placeholder: "查找记录…",
  field: "查找字段",
  visibleFields: "显示的字段",
  inField: "在：",
  clear: "清除查找",
  searching: "正在查找记录…",
  empty: "当前视图中没有匹配记录。",
  hidden: "当前视图未显示",
  hiddenHint: "默认查找当前视图显示的字段。要查找未显示的字段，请在这里选择它。",
  relationTitle: "关联记录的主字段暂不支持查找，请选择其他字段。",
  unsupported: "暂不支持查找此字段",
  removed: "请重新选择字段",
};
