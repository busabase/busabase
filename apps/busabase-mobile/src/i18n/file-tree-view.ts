// A Skill's or Drive's main screen: header, list footer and the Skill overview.
// Overview wording follows busabase-core's `nodeDetail.skill*` copy.

export const fileTreeViewEn = {
  loading: "Loading {entity}…",
  notFound: "{entity} not found",
  editSettings: "Edit {entity} settings",
  newFile: "New file",
  oneFile: "1 file",
  files: "{count} files",
  oneFolder: "1 folder",
  folders: "{count} folders",
  loaded: " ({count} loaded)",
  visibilityPrivate: "Private",
  visibilityWorkspace: "Workspace",
  visibilityPublic: "Public",
  overview: "Overview",
  overviewLoading: "Loading overview…",
  overviewUnavailable: "The overview could not be loaded.",
  actionsLabel: "Common actions",
  actionsAll: "All prompts",
};

export const fileTreeViewZhCN: { [Key in keyof typeof fileTreeViewEn]: string } = {
  loading: "正在加载{entity}…",
  notFound: "找不到这个{entity}",
  editSettings: "编辑{entity}设置",
  newFile: "新建文件",
  oneFile: "1 个文件",
  files: "{count} 个文件",
  oneFolder: "1 个文件夹",
  folders: "{count} 个文件夹",
  loaded: "（已加载 {count} 个）",
  visibilityPrivate: "私有",
  visibilityWorkspace: "空间内",
  visibilityPublic: "公开",
  overview: "介绍",
  overviewLoading: "正在加载介绍…",
  overviewUnavailable: "介绍加载失败。",
  actionsLabel: "常用操作",
  actionsAll: "全部提示词",
};
