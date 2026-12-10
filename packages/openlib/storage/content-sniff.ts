/**
 * Does the stored object actually start like the image type it was declared as?
 *
 * The upload MIME type comes from the client. The presigned PUT binds the
 * request's `Content-Type`, but not what the bytes are: a client can declare
 * `image/png` and upload an SVG or HTML document. On the way out, an inline
 * image type is served `inline` (see `user-content-headers`), so the declared
 * type is load-bearing. This checks the magic bytes for the image types that
 * are served inline, which is where a mismatch matters.
 *
 * Returns `true` for types it has no signature for — this is a guard on the
 * inline-image path, not a general file-type detector.
 *
 * Pure and isomorphic: no node imports.
 */

type Signature = { offset: number; bytes: readonly number[] };

const ascii = (text: string): number[] => Array.from(text, (char) => char.charCodeAt(0));

const IMAGE_SIGNATURES: Record<string, readonly (readonly Signature[])[]> = {
  "image/png": [[{ offset: 0, bytes: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] }]],
  "image/jpeg": [[{ offset: 0, bytes: [0xff, 0xd8, 0xff] }]],
  "image/jpg": [[{ offset: 0, bytes: [0xff, 0xd8, 0xff] }]],
  "image/gif": [[{ offset: 0, bytes: ascii("GIF87a") }], [{ offset: 0, bytes: ascii("GIF89a") }]],
  "image/webp": [
    [
      { offset: 0, bytes: ascii("RIFF") },
      { offset: 8, bytes: ascii("WEBP") },
    ],
  ],
  // ISO-BMFF: `ftyp` box at 4, brand at 8.
  "image/avif": [
    [
      { offset: 4, bytes: ascii("ftyp") },
      { offset: 8, bytes: ascii("avif") },
    ],
    [
      { offset: 4, bytes: ascii("ftyp") },
      { offset: 8, bytes: ascii("avis") },
    ],
  ],
};

/** Bytes needed to decide any type above. */
export const CONTENT_SNIFF_BYTES = 16;

export const hasContentSignature = (mimeType: string): boolean =>
  Object.hasOwn(IMAGE_SIGNATURES, mimeType.split(";", 1)[0]?.trim().toLowerCase() ?? "");

export const matchesDeclaredImageType = (head: Uint8Array, mimeType: string): boolean => {
  const type = mimeType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  const alternatives = IMAGE_SIGNATURES[type];
  if (!alternatives) return true;
  return alternatives.some((signatures) =>
    signatures.every(({ offset, bytes }) =>
      bytes.every((byte, index) => head[offset + index] === byte),
    ),
  );
};
