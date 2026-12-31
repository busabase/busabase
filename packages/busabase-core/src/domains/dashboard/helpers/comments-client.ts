import type { BusabaseDashboardApiClient } from "busabase-contract/api-client";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { CommentSubjectType } from "busabase-contract/types";
import { type AssetUploadClient, assetUploadClientFromOrpc } from "./asset-upload-client";

/** The calls a comment thread makes, so it can run from either dashboard client. */
export type CommentsClient = Pick<
  BusabaseDashboardApiClient,
  | "createComment"
  | "createTasks"
  | "deleteComment"
  | "listAgentCatalog"
  | "listComments"
  | "listMentionableMembers"
  | "reopenComment"
  | "resolveComment"
  | "updateComment"
> &
  AssetUploadClient;

/** The comments on one thing: read once, however many parts of the page show them. */
export const commentsOn = (
  client: Pick<CommentsClient, "listComments">,
  subjectType: CommentSubjectType,
  subjectId: string,
) => ({
  queryFn: () => client.listComments({ subjectId, subjectType }),
  queryKey: ["busabase", "comments", subjectType, subjectId],
});

/** For surfaces that are handed query utils only, such as a side-panel tab. */
export const commentsClientFromOrpc = (orpc: BusabaseQueryUtils): CommentsClient => ({
  ...assetUploadClientFromOrpc(orpc),
  createComment: (payload) => orpc.comments.create.call(payload),
  createTasks: (payload) => orpc.tasks.create.call(payload),
  deleteComment: (commentId) => orpc.comments.delete.call({ commentId }),
  listAgentCatalog: () => orpc.agents.catalog.call({}),
  listComments: (subject) => orpc.comments.list.call(subject),
  listMentionableMembers: (subject) => orpc.comments.mentionable.call(subject),
  reopenComment: (commentId) => orpc.comments.reopen.call({ commentId }),
  resolveComment: (commentId) => orpc.comments.resolve.call({ commentId }),
  updateComment: (payload) => orpc.comments.update.call(payload),
});
