import { describe, expect, it } from "vitest";
import { mentionDestination } from "./mention-destination";

const operationSubject = { subjectType: "operation", subjectId: "op_2" };
const crSubject = { subjectType: "change_request", subjectId: "cr_1" };
const recordSubject = { subjectType: "record", subjectId: "rec_9" };
const commitSubject = { subjectType: "commit", subjectId: "cmt_1" };

describe("mentionDestination", () => {
  it("opens the change request an operation comment belongs to, at that operation", () => {
    expect(mentionDestination("/inbox/cr_1/op_2", operationSubject)).toEqual({
      kind: "operation",
      changeRequestId: "cr_1",
      operationId: "op_2",
    });
  });

  it("opens the change request for a change-request comment", () => {
    expect(mentionDestination("/inbox/cr_1", crSubject)).toEqual({
      kind: "change-request",
      changeRequestId: "cr_1",
    });
  });

  it("opens the record itself, not the Base, for a record comment", () => {
    // The dashboard path carries the Base slug because its record page lives
    // under the Base. The phone has a record route and does not need it.
    expect(mentionDestination("/base/contacts/rec_9", recordSubject)).toEqual({
      kind: "record",
      recordId: "rec_9",
    });
  });

  it("opens the task when somebody was named in one", () => {
    expect(mentionDestination("/tasks/tsk_4", { subjectType: "task", subjectId: "tsk_4" })).toEqual(
      { kind: "task", taskId: "tsk_4" },
    );
  });

  it("has nowhere to go for a commit-scoped comment", () => {
    // The row still renders — that is the whole point of the server returning
    // it with a null href instead of filtering it out.
    expect(mentionDestination(null, commitSubject)).toEqual({ kind: "none" });
    expect(mentionDestination(undefined, commitSubject)).toEqual({ kind: "none" });
    expect(mentionDestination("", commitSubject)).toEqual({ kind: "none" });
  });

  it("opens a node comment by the node's id, which its path does not carry", () => {
    expect(
      mentionDestination("/doc/price-list?comment=com_1", {
        subjectType: "node",
        subjectId: "nod_7",
      }),
    ).toEqual({ kind: "node", nodeId: "nod_7" });
  });

  it("refuses to guess at a shape it does not know", () => {
    // The server may grow another shape before this app ships an update for
    // it. Opening the wrong screen would be worse than opening none: the
    // reader would have no way to tell they were sent somewhere else.
    expect(mentionDestination("/whiteboard/wb_1", recordSubject)).toEqual({ kind: "none" });
    expect(mentionDestination("/inbox", crSubject)).toEqual({ kind: "none" });
    expect(mentionDestination("/base/contacts", recordSubject)).toEqual({ kind: "none" });
  });

  it("tolerates the slashes a path can legitimately carry", () => {
    expect(mentionDestination("/inbox/cr_1/", crSubject)).toEqual({
      kind: "change-request",
      changeRequestId: "cr_1",
    });
  });
});
