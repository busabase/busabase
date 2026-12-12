/**
 * `busabase-cli files upload-version` — replace a File node's file with a new
 * version: same node id, link, name and place in the tree; the replaced file
 * stays in `files list-versions`.
 *
 * Three requests the server already has (upload → confirm → `PUT
 * /nodes/{nodeId}/content` with `{ kind: "file", assetId }`), chained so an
 * agent never reaches for `files create` to publish "v2" as a second node.
 *
 * The CLI and the server ship separately. A server older than file versions
 * has no `GET /files/{nodeId}/versions` and rejects the `file` content kind, so
 * this asks the versions route first: a 404 that is not the server's own error
 * (no oRPC `code` in the body) means the route does not exist, and that becomes
 * one clear "upgrade the server" error BEFORE any bytes are uploaded. A 404
 * that IS the server's own `NOT_FOUND` means the node is missing or is not a
 * File node, and is reported as such.
 */
import { CliHttpError, CliOutcomeError } from "./errors.js";

export const FILE_VERSIONS_UNSUPPORTED =
  "This server does not support file versions yet (no GET /api/v1/files/{nodeId}/versions route). Upgrade the Busabase server, then run this again. Nothing was uploaded or changed; retrying against this server will not help.";

/** A 404 the router produced for a route it does not have, not a handler's NOT_FOUND. */
export const isMissingRoute = (error: unknown): boolean =>
  error instanceof CliHttpError && error.status === 404 && error.code === undefined;

export interface UploadedVersionAsset {
  assetId?: string;
  fileName: string;
  mimeType: string;
  size: number;
}

interface ChangeRequestLike {
  id: string;
  status: string;
}

export interface FileVersionUploadDeps {
  /** `GET /api/v1/files/{nodeId}/versions` */
  listVersions: (nodeId: string) => Promise<unknown>;
  /** upload-urls → PUT bytes → confirmations */
  uploadAsset: () => Promise<UploadedVersionAsset>;
  /** `PUT /api/v1/nodes/{nodeId}/content` */
  updateContent: (nodeId: string, body: Record<string, unknown>) => Promise<unknown>;
}

export interface FileVersionUploadFlags {
  nodeId: string;
  message?: string;
  requireReview?: boolean;
}

export const uploadFileVersion = async (
  flags: FileVersionUploadFlags,
  deps: FileVersionUploadDeps,
) => {
  const nodeId = flags.nodeId.trim();
  if (!nodeId) throw new CliOutcomeError("USAGE", "--node-id needs a File node id or slug.");

  let versions: { nodeId?: unknown };
  try {
    versions = ((await deps.listVersions(nodeId)) ?? {}) as { nodeId?: unknown };
  } catch (error) {
    if (isMissingRoute(error)) throw new CliOutcomeError("NOT_FOUND", FILE_VERSIONS_UNSUPPORTED);
    throw error;
  }
  // The versions route resolves a slug; write to the id it resolved to.
  const resolvedNodeId = typeof versions.nodeId === "string" ? versions.nodeId : nodeId;

  const asset = await deps.uploadAsset();
  if (!asset.assetId) {
    throw new CliOutcomeError(
      "ERROR",
      "The server confirmed the upload without an asset id, so it cannot become a File version. Upgrade the Busabase server, then run this again.",
    );
  }
  const changeRequest = (await deps.updateContent(resolvedNodeId, {
    content: { kind: "file", assetId: asset.assetId },
    ...(flags.message ? { message: flags.message } : {}),
    ...(flags.requireReview ? { autoMerge: false } : {}),
  })) as ChangeRequestLike;

  return {
    nodeId: resolvedNodeId,
    assetId: asset.assetId,
    fileName: asset.fileName,
    mimeType: asset.mimeType,
    size: asset.size,
    changeRequestId: changeRequest.id,
    status: changeRequest.status,
    // `merged`: the node shows the new file now. Anything else: it waits for review.
    current: changeRequest.status === "merged",
  };
};
