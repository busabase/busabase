// The shared single/multi choice picker (select, member and Form choice fields).

export const choicePickerEn = {
  selectOne: "Select an option",
  selectMany: "Select options",
  none: "No options",
  selected: "{count} selected",
  done: "Done",
  clear: "Clear selection",
};

export const choicePickerZhCN: { [Key in keyof typeof choicePickerEn]: string } = {
  selectOne: "请选择",
  selectMany: "请选择（可多选）",
  none: "没有可选项",
  selected: "已选 {count} 项",
  done: "完成",
  clear: "清除选择",
};
