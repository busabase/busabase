import type { BaseFieldVO, RecordVO } from "busabase-contract/types";
import { getAttachmentRefs, isImageRef, resolveAttachmentUrl } from "~/lib/attachment";

/** The first image in a record's cover field, as a URL the phone can load. */
export const coverImageUrl = (
  record: RecordVO,
  coverField: BaseFieldVO | null,
  serverUrl: string | null,
): string | null => {
  if (!coverField) return null;
  const ref = getAttachmentRefs(record.headCommit.payload[coverField.slug]).find(isImageRef);
  return ref ? resolveAttachmentUrl(serverUrl, ref.url) : null;
};
