/**
 * Why the uploader of a file attached to nothing may not change it yet. Pure, because the
 * metadata editor recognises the message to say it in the reader's language.
 */
export const unattachedAssetMessage = (assetId: string): string =>
  `Asset ${assetId} is not attached to a record or node yet. Attach it first, then try again. Until then only someone who can manage the space may change it.`;
