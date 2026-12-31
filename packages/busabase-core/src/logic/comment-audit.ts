import "server-only";

import type { AuditAction } from "busabase-contract/contract/audit-actions";
import type { CommentPO } from "../db/schema";
import { type AuditDb, insertAuditEvent } from "./audit-writer";

type CommentAuditAction = Extract<AuditAction, `comment.${string}`>;

/** Which comment, never its words: they can be edited or deleted, an event cannot. */
export const recordCommentEvent = (
  tx: AuditDb,
  action: CommentAuditAction,
  comment: CommentPO,
  at?: Date,
) =>
  insertAuditEvent(
    tx,
    {
      action,
      // As the comment itself: a record's readers, not those of its latest change.
      ...(comment.subjectType === "record"
        ? { recordId: comment.recordId }
        : {
            nodeId: comment.nodeId,
            recordId: comment.recordId,
            changeRequestId: comment.changeRequestId,
            operationId: comment.operationId,
            commitId: comment.commitId,
            taskId: comment.taskId,
          }),
      metadata: {
        commentId: comment.id,
        ...(comment.rootCommentId ? { replyTo: comment.rootCommentId } : {}),
      },
    },
    at,
  );
