import { oc } from "@orpc/contract";
import { z } from "zod";
import {
  CreateFormInputSchema,
  FormOptionsInputSchema,
  FormOptionsVOSchema,
  FormSubmitResultSchema,
  FormVOSchema,
  ListFormsInputSchema,
  ListFormsVOSchema,
  SubmitFormInputSchema,
  UpdateFormInputSchema,
} from "./types";

export const formContract = {
  list: oc
    .route({
      method: "GET",
      path: "/forms",
      tags: ["Forms"],
      summary: "List forms bound to a Base",
      successDescription:
        "A newest-first page of forms with a stable opaque cursor (null at the end).",
    })
    .input(ListFormsInputSchema)
    .output(ListFormsVOSchema),
  getByNode: oc
    .route({
      method: "GET",
      path: "/forms/{nodeId}",
      tags: ["Forms"],
      summary: "Get a form by its node id",
      successDescription: "The form bound to this node, or 404.",
    })
    .input(z.object({ nodeId: z.string() }))
    .output(FormVOSchema),
  // RPC-only: a workspace member may pick from an already-bound field, while
  // public Forms never receive the space directory or target Base records.
  options: oc.input(FormOptionsInputSchema).output(FormOptionsVOSchema),
  create: oc
    .route({
      method: "POST",
      path: "/forms",
      tags: ["Forms"],
      summary: "Create a form bound to a Base",
      successDescription: "The created form.",
    })
    .input(CreateFormInputSchema)
    .output(FormVOSchema),
  update: oc
    .route({
      method: "PUT",
      path: "/forms/{nodeId}",
      tags: ["Forms"],
      summary: "Update a form's config (owner-managed, not a change request)",
      description:
        "Setting `share.isPublic` to true also publishes the form node's public link (accepting " +
        "submissions when the node had no link yet), so anonymous visitors can open it. While the " +
        "form is reachable, the response carries `share.publicUrl`: the full no-login address, " +
        "`<origin>/dashboard/<spaceId>/form/<nodeSlug>`.",
      successDescription: "The updated form.",
    })
    .input(UpdateFormInputSchema.extend({ nodeId: z.string() }))
    .output(FormVOSchema),
  submit: oc
    .route({
      method: "POST",
      path: "/forms/{nodeId}/submit",
      tags: ["Forms"],
      summary: "Submit a filled-in form",
      successDescription:
        'Creates a record-create ChangeRequest on the target Base. Public responses are saved immediately by default (`status: "merged"`); forms configured for review return `status: "pending_review"`. Member submissions follow their write access on the target Base. Public responses never grant access to that Base.',
    })
    .input(SubmitFormInputSchema.extend({ nodeId: z.string() }))
    .output(FormSubmitResultSchema),
};
