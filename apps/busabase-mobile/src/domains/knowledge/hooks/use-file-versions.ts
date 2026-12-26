import { skipToken, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { FileVersionVO } from "busabase-contract/types";
import { useState } from "react";
import { isMissingRouteError } from "~/api/mobile-api-compat";
import { useBusabaseOrpc } from "~/api/use-busabase-orpc";
import { useConnection } from "~/connection/connection-store";
import { fmt, useI18n } from "~/i18n";
import { type PickedFile, uploadAttachment } from "~/lib/attachment-upload";
import { pickDocument, pickPhoto } from "~/lib/pick-files";

/**
 * A File node's versions. Both actions are the same write: point the node at an
 * Asset, either one just uploaded or an earlier version's. The node keeps its
 * id, link, name and place, and the write lands at once or waits for review,
 * as the server decides.
 */
export function useFileVersions(nodeId: string, open: boolean) {
  const busabase = useBusabaseOrpc();
  const queryClient = useQueryClient();
  const { t } = useI18n();
  const copy = t.fileNode;
  const { getCloudAuthorizationHeaders, state } = useConnection();
  const connection = state.status === "connected" ? state.connection : null;
  const [notice, setNotice] = useState<{ tone: "done" | "error"; text: string } | null>(null);

  const versionsQuery = useQuery({
    ...(busabase && nodeId && open
      ? busabase.orpc.files.listVersions.queryOptions({ input: { nodeId } })
      : { queryKey: ["no-connection", "file-versions", nodeId], queryFn: skipToken }),
    retry: (count, error) => count < 1 && !isMissingRouteError(error),
  });

  const write = async (assetId: string, message: string, done: string) => {
    if (!busabase) throw new Error(t.recordView.notConnected);
    const changeRequest = await busabase.client.nodes.updateContent({
      nodeId,
      content: { kind: "file", assetId },
      message,
    });
    setNotice({ tone: "done", text: changeRequest.status === "merged" ? done : copy.submitted });
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: busabase.orpc.files.listVersions.key() }),
      queryClient.invalidateQueries({ queryKey: busabase.orpc.nodes.get.key() }),
    ]);
  };
  const fail = (error: unknown, fallback: string) =>
    setNotice({ tone: "error", text: (error instanceof Error && error.message) || fallback });

  const uploadMutation = useMutation({
    mutationFn: async (file: PickedFile) => {
      if (!busabase || !connection) throw new Error(t.recordView.notConnected);
      const headers = connection.mode === "cloud" ? await getCloudAuthorizationHeaders() : {};
      const asset = await uploadAttachment(
        busabase.client,
        connection.serverUrl,
        file,
        headers,
        "file-node",
      );
      if (!asset.assetId) throw new Error(copy.uploadFailed);
      await write(asset.assetId, fmt(copy.uploadMessage, { fileName: file.name }), copy.uploaded);
    },
    onMutate: () => setNotice(null),
    onError: (error) => fail(error, copy.uploadFailed),
  });
  const switchMutation = useMutation({
    mutationFn: (version: FileVersionVO) =>
      write(
        version.assetId,
        fmt(copy.makeCurrentMessage, { fileName: version.fileName }),
        fmt(copy.madeCurrent, { fileName: version.fileName }),
      ),
    onMutate: () => setNotice(null),
    onError: (error) => fail(error, copy.makeCurrentFailed),
  });
  const busy = uploadMutation.isPending || switchMutation.isPending;

  const upload = async (pick: () => Promise<PickedFile | null>) => {
    const file = await pick();
    if (file && !busy) uploadMutation.mutate(file);
  };

  return {
    busy,
    notice,
    serverUrl: connection?.serverUrl ?? null,
    switchingAssetId: switchMutation.isPending ? switchMutation.variables.assetId : null,
    unsupported: Boolean(versionsQuery.error && isMissingRouteError(versionsQuery.error)),
    uploading: uploadMutation.isPending,
    versions: versionsQuery.data?.versions ?? [],
    versionsQuery,
    clearNotice: () => setNotice(null),
    makeCurrent: (version: FileVersionVO) => {
      if (!busy) switchMutation.mutate(version);
    },
    uploadFile: () => upload(pickDocument),
    uploadPhoto: () => upload(() => pickPhoto(1)),
  };
}
