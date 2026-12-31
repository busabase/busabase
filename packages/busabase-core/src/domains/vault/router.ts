import { implement, ORPCError } from "@orpc/server";
import { busabaseContract } from "busabase-contract/contract/busabase";
import { getContextFilePreviewConfig } from "../../context";
import {
  clearLocalVault,
  readLocalVault,
  saveLocalPreviewFileKey,
  saveLocalVault,
} from "./logic/local-vault";

const os = implement(busabaseContract);

export const vaultRouter = {
  get: os.vault.get.handler(() => readLocalVault()),
  update: os.vault.update.handler(({ input }) => saveLocalVault(input)),
  updatePreviewFileCredential: os.vault.updatePreviewFileCredential.handler(({ input }) => {
    if (getContextFilePreviewConfig().vaultEncryptionConfigured === null) {
      throw new ORPCError("FORBIDDEN", {
        message: "PreviewFile credentials are managed by the host environment.",
      });
    }
    return saveLocalPreviewFileKey(input.apiKey);
  }),
  clear: os.vault.clear.handler(() => clearLocalVault()),
};
