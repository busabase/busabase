import type { NodeType } from "busabase-contract/domains";
import type { CoreI18nMessages } from "../../../i18n/messages";

/** What people call this kind of content in their own language. */
export const nodeTypeLabel = (type: string, messages: CoreI18nMessages): string => {
  const labels: Record<NodeType, string> = {
    skill: messages.nodeDetail.skill,
    drive: messages.nodeDetail.drive,
    airapp: messages.nodeDetail.airapp,
    file: messages.nodeDetail.file,
    doc: messages.nodeDetail.doc,
    folder: messages.nodeDetail.folder,
    base: messages.nodeDetail.base,
    form: messages.nodeDetail.form,
    whiteboard: messages.nodeDetail.whiteboard,
    workflow: messages.nodeDetail.workflow,
    html: messages.nodeDetail.html,
  };
  return labels[type as NodeType] ?? type;
};
