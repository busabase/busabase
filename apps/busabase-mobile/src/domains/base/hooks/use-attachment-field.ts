import type { AssetAttachmentRef, BaseFieldVO } from "busabase-contract/types";
import { useState } from "react";
import { useBusabaseOrpc } from "~/api/use-busabase-orpc";
import { useConnection } from "~/connection/connection-store";
import { fmt, useI18n } from "~/i18n";
import { type PickedFile, uploadAttachment } from "~/lib/attachment-upload";
import { formatBytes } from "~/lib/format";
import { pickDocument as pickFile, pickPhoto } from "~/lib/pick-files";
import { attachmentRefusal, documentPickerTypes } from "../utils/attachment-limits";

interface UseAttachmentFieldOptions {
  /** The field's own limits: how many files, how big, and of which types. */
  limits?: BaseFieldVO["options"]["attachment"];
  /** A Form answer is uploaded as `form-field`; every other editor writes a record field. */
  context?: "record-field" | "form-field";
  refs: AssetAttachmentRef[];
  onChange: (refs: AssetAttachmentRef[]) => void;
  /**
   * Where a freshly uploaded ref lands among the refs that stay. An `attachment`
   * cell appends it; a `drive` cell files it into the folder being viewed. Both
   * editors share this one hook so picking, uploading and the `maxFiles` rule
   * cannot drift apart between the two field types.
   */
  placeUploaded?: (
    kept: AssetAttachmentRef[],
    uploaded: AssetAttachmentRef,
  ) => AssetAttachmentRef[];
}

const appendUploaded = (kept: AssetAttachmentRef[], uploaded: AssetAttachmentRef) => [
  ...kept,
  uploaded,
];

export function useAttachmentField({
  limits,
  context = "record-field",
  refs,
  onChange,
  placeUploaded = appendUploaded,
}: UseAttachmentFieldOptions) {
  const buda = useBusabaseOrpc();
  const { t } = useI18n();
  const maxFiles = limits?.maxFiles;
  const { getCloudAuthorizationHeaders, state } = useConnection();
  const serverUrl = state.status === "connected" ? state.connection.serverUrl : null;
  const connectionMode = state.status === "connected" ? state.connection.mode : null;
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [selectedRef, setSelectedRef] = useState<AssetAttachmentRef | null>(null);

  const upload = async (file: PickedFile) => {
    if (!buda || !serverUrl) {
      setError(t.recordView.notConnected);
      return;
    }
    const refusal = attachmentRefusal(file, limits);
    if (refusal) {
      setError(
        refusal === "size"
          ? fmt(t.recordView.fileTooLarge, { limit: formatBytes(limits?.maxFileSize ?? 0) })
          : t.recordView.fileTypeNotAllowed,
      );
      return;
    }
    setUploading(true);
    setError(null);
    try {
      const headers = connectionMode === "cloud" ? await getCloudAuthorizationHeaders() : {};
      const ref = await uploadAttachment(buda.client, serverUrl, file, headers, context);
      // A single-file field swaps its file instead of growing past the limit.
      onChange(placeUploaded(maxFiles === 1 ? [] : refs, ref));
      setPickerOpen(false);
    } catch (uploadError) {
      setError(uploadError instanceof Error ? uploadError.message : t.recordView.uploadFailed);
    } finally {
      setUploading(false);
    }
  };

  const pickImage = async () => {
    const file = await pickPhoto(0.9);
    if (file) await upload(file);
  };

  const pickDocument = async () => {
    const file = await pickFile(documentPickerTypes(limits?.allowedMimeTypes));
    if (file) await upload(file);
  };

  const removeSelected = () => {
    if (selectedRef) {
      onChange(refs.filter((item) => item.id !== selectedRef.id));
    }
    setSelectedRef(null);
  };

  return {
    atLimit: typeof maxFiles === "number" && maxFiles > 0 && refs.length >= maxFiles,
    error,
    pickerOpen,
    selectedRef,
    serverUrl,
    uploading,
    pickDocument,
    pickImage,
    removeSelected,
    setError,
    setPickerOpen,
    setSelectedRef,
  };
}
