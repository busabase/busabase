import type { BusabaseDashboardApiClient } from "busabase-contract/api-client";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";

/** The calls an upload makes; the dashboard client has them all. */
export type AssetUploadClient = Pick<
  BusabaseDashboardApiClient,
  | "createAssetUploadUrl"
  | "confirmAsset"
  | "createAssetMultipartUpload"
  | "signAssetMultipartParts"
  | "completeAssetMultipartUpload"
  | "abortAssetMultipartUpload"
>;

/** For surfaces that are handed query utils only. */
export const assetUploadClientFromOrpc = (orpc: BusabaseQueryUtils): AssetUploadClient => ({
  abortAssetMultipartUpload: (input) => orpc.assets.abortMultipartUpload.call(input),
  completeAssetMultipartUpload: (input) => orpc.assets.completeMultipartUpload.call(input),
  confirmAsset: (input) => orpc.assets.confirm.call(input),
  createAssetMultipartUpload: (input) => orpc.assets.createMultipartUpload.call(input),
  createAssetUploadUrl: (input) => orpc.assets.createUploadUrl.call(input),
  signAssetMultipartParts: (input) => orpc.assets.signMultipartParts.call(input),
});
