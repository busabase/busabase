import { contentKindForMimeType } from "busabase-core/domains/assets/utils/content-kind";

/**
 * What to say after a file's bytes are stored but its text is not.
 *
 * Skills and `--help` only reach an agent that read them. This reaches every caller of an upload,
 * at the moment the next step is due. It goes to stderr: stdout is the JSON a script parses.
 *
 * Returns null for a text file, which the server indexes by itself. The server makes the same
 * decision with the same function, so the two cannot disagree about a MIME type.
 */
export const uploadTextNotice = (asset: {
  assetId?: string;
  fileName: string;
  mimeType: string;
  /** Identical bytes were already in the library, so their text may be there too. */
  duplicate?: boolean;
}): string | null => {
  if (!asset.assetId || contentKindForMimeType(asset.mimeType) === "text") return null;
  const lead = asset.duplicate
    ? `note: ${asset.fileName} was already stored. Unless \`busabase-cli assets get --asset-id ${asset.assetId}\` shows textStatus "present", its content is not searchable.`
    : `note: ${asset.fileName} is stored, but its content is not searchable yet.`;
  return `${lead} If someone may need to find it by content: attach it to its record or node, extract the text from your local copy (PDF/Office parser, OCR, speech-to-text), then run \`busabase-cli assets put-text --asset-id ${asset.assetId} --file <extracted.txt>\`. Skip this for covers and logos.`;
};
