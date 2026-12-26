// Strings for filling in a Form node on the phone. Same wording as the web's
// `form` block in busabase-core so a response reads the same on both.

export const formViewEn = {
  title: "Form",
  loading: "Loading form",
  notConfigured: "Form not set up yet",
  notConfiguredBody: "This form node has no fields bound to a Base yet.",
  noFields: "No fields",
  submit: "Submit",
  submitted: "Submitted",
  pendingReview: "Your submission was sent for review.",
  submissionMerged: "Thank you. Your response has been saved.",
  submitAnother: "Fill out another response",
  collectionClosed: "This form is no longer accepting submissions",
  collectionClosedBody: "The submission limit has been reached.",
  collectionClosedDuringFill:
    "The submission limit was reached while you were filling in this form. Your answers are still on this page.",
  webOnlyField: "This field can only be filled in on the web for now.",
};

export const formViewZhCN: { [Key in keyof typeof formViewEn]: string } = {
  title: "表单",
  loading: "正在加载表单",
  notConfigured: "表单尚未配置",
  notConfiguredBody: "这个表单节点还没有绑定任何 Base 字段。",
  noFields: "没有字段",
  submit: "提交",
  submitted: "已提交",
  pendingReview: "你的提交已进入审核。",
  submissionMerged: "感谢填写，你的信息已保存。",
  submitAnother: "再填一份",
  collectionClosed: "此表单已停止接收新的提交",
  collectionClosedBody: "已达到本次收集数量上限。",
  collectionClosedDuringFill: "填写期间，本次收集已达到数量上限。你已填写的内容仍保留在当前页面。",
  webOnlyField: "这个字段暂时只能在网页版填写。",
};
