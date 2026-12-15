import { mimeTypeFromFileName } from "openlib/storage/mime-type";

/**
 * MIME type for an uploaded file, inferred from its extension.
 *
 * The CLI sends this as the asset's `mimeType`, and Busabase keeps it: the
 * preview, the version history and the "is this text?" decision all read it
 * back. The map is shared with the server (`openlib/storage/mime-type`), which
 * applies the same inference when an older client declared only
 * `application/octet-stream`. `--mime-type` on the command still overrides it.
 */
export const guessMimeType = (filePath: string): string =>
  mimeTypeFromFileName(filePath) ?? "application/octet-stream";
