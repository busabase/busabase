import type { BaseFieldVO } from "busabase-contract/types";

type AttachmentLimits = BaseFieldVO["options"]["attachment"];

interface PickedFileFacts {
  name: string;
  mimeType: string;
  /** 0 when the picker could not say; the server still checks the real size. */
  size: number;
}

/** One `accept` entry, read the way a file input reads it: `image/*`, `application/pdf` or `.pdf`. */
const matchesType = (file: PickedFileFacts, entry: string): boolean => {
  const accepted = entry.trim().toLowerCase();
  const mimeType = file.mimeType.toLowerCase();
  if (!accepted || accepted === "*/*") return true;
  if (accepted.startsWith(".")) return file.name.toLowerCase().endsWith(accepted);
  if (accepted.endsWith("/*")) return mimeType.startsWith(accepted.slice(0, -1));
  return mimeType === accepted;
};

/**
 * Why this field would not take the file, before a byte is uploaded. The web
 * gets the type check from the browser's `accept`; a phone's photo library has
 * no such filter, so it is checked here.
 */
export const attachmentRefusal = (
  file: PickedFileFacts,
  limits: AttachmentLimits,
): "size" | "type" | null => {
  if (limits?.maxFileSize && file.size > limits.maxFileSize) return "size";
  const allowed = limits?.allowedMimeTypes ?? [];
  if (allowed.length > 0 && !allowed.some((entry) => matchesType(file, entry))) return "type";
  return null;
};

/** What the system file picker may offer. It only knows MIME types, not extensions. */
export const documentPickerTypes = (allowed: string[] | undefined): string | string[] =>
  !allowed?.length || allowed.some((entry) => entry.trim().startsWith(".")) ? "*/*" : allowed;
