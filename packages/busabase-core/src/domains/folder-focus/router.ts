import { implement } from "@orpc/server";
import { busabaseContract } from "busabase-contract/contract/busabase";
import {
  getContextActorId,
  getContextCredentialPermissionCeiling,
  getContextIsSpaceManager,
  getContextPermissionLevel,
  getContextSpaceId,
  isAnonymousVisitor,
  isEmbedVisitor,
  resolveActorId,
} from "../../context";
import { getDb } from "../../db";
import {
  type FolderFocusActor,
  getFolderFocus,
  listFolderSubtreeIds,
  setDefaultFocusFolder,
  setFolderFocus,
} from "./logic/folder-focus";

const os = implement(busabaseContract);

const actor = (): FolderFocusActor => ({
  spaceId: getContextSpaceId(),
  // Same actor fallback every per-person preference uses (favorites,
  // subscriptions): the open-source host's single local user.
  actorId: resolveActorId("local-user"),
  isSpaceManager: getContextIsSpaceManager(),
  permissionLevel: getContextPermissionLevel(),
  credentialPermissionCeiling: getContextCredentialPermissionCeiling(),
  isVisitor: isAnonymousVisitor() || isEmbedVisitor(),
  singleUser: getContextActorId() === undefined,
});

export const folderFocusRouter = {
  get: os.folderFocus.get.handler(async () => getFolderFocus(await getDb(), actor())),
  set: os.folderFocus.set.handler(async ({ input }) =>
    setFolderFocus(await getDb(), actor(), input),
  ),
  setDefault: os.folderFocus.setDefault.handler(async ({ input }) =>
    setDefaultFocusFolder(await getDb(), actor(), input),
  ),
  subtree: os.folderFocus.subtree.handler(async ({ input }) =>
    listFolderSubtreeIds(await getDb(), actor(), input),
  ),
};
