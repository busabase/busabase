import { useCallback } from "react";
import { useI18n } from "~/i18n";
import { type AttachmentKind, getAttachmentKind } from "~/lib/attachment";

const KIND_KEYS = {
  image: "kindImage",
  video: "kindVideo",
  audio: "kindAudio",
  pdf: "kindPdf",
  spreadsheet: "kindSpreadsheet",
  presentation: "kindPresentation",
  document: "kindDocument",
  text: "kindText",
  file: "kindFile",
} as const satisfies Record<AttachmentKind, string>;

/** The file's kind ("图片", "PDF", "文本文件"…) in the app's language. */
export function useAttachmentKindLabel() {
  const { t } = useI18n();
  return useCallback(
    (ref: { mimeType?: string; fileName?: string }) =>
      t.recordView[KIND_KEYS[getAttachmentKind(ref)]],
    [t],
  );
}
